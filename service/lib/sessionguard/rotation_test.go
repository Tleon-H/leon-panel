package sessionguard

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"leon-panel/lib/cache"
	"leon-panel/models"
	"log"
	"net"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	redis "github.com/redis/go-redis/v9"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

// miniRESPServer models the Redis operations used by the session fixtures over real TCP sockets.
type miniRESPServer struct {
	mu                sync.Mutex
	hashes            map[string]map[string]string
	strings           map[string]string
	stringExpiry      map[string]time.Time
	failDelKeys       map[string]string
	failHashWriteKeys map[string]string
	failHashReadKeys  map[string]string
	failGetKeys       map[string]string
	failSetKeys       map[string]string
	dropSetReplyKey   string
	dropSetAttempts   int
	now               func() time.Time
	ln                net.Listener
}

func startMiniRESPServer(t *testing.T) (*miniRESPServer, string) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &miniRESPServer{
		hashes:            make(map[string]map[string]string),
		strings:           make(map[string]string),
		stringExpiry:      make(map[string]time.Time),
		failDelKeys:       make(map[string]string),
		failHashWriteKeys: make(map[string]string),
		failHashReadKeys:  make(map[string]string),
		failGetKeys:       make(map[string]string),
		failSetKeys:       make(map[string]string),
		now:               time.Now,
		ln:                ln,
	}
	go srv.acceptLoop()
	t.Cleanup(func() { _ = ln.Close() })
	return srv, ln.Addr().String()
}

func (s *miniRESPServer) AdvanceClock(d time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now().Add(d)
	s.now = func() time.Time { return now }
}

func (s *miniRESPServer) SetDelError(key string, errMsg string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if errMsg == "" {
		delete(s.failDelKeys, key)
		return
	}
	s.failDelKeys[key] = errMsg
}

func (s *miniRESPServer) SetHashWriteError(key string, errMsg string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if errMsg == "" {
		delete(s.failHashWriteKeys, key)
		return
	}
	s.failHashWriteKeys[key] = errMsg
}

func (s *miniRESPServer) SetHashReadError(key string, errMsg string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if errMsg == "" {
		delete(s.failHashReadKeys, key)
		return
	}
	s.failHashReadKeys[key] = errMsg
}

func (s *miniRESPServer) SetGetError(key string, errMsg string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if errMsg == "" {
		delete(s.failGetKeys, key)
		return
	}
	s.failGetKeys[key] = errMsg
}

func (s *miniRESPServer) SetStringWriteError(key string, errMsg string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if errMsg == "" {
		delete(s.failSetKeys, key)
		return
	}
	s.failSetKeys[key] = errMsg
}

func (s *miniRESPServer) getStringLocked(key string) (string, bool) {
	if expiry, ok := s.stringExpiry[key]; ok && !s.now().Before(expiry) {
		delete(s.strings, key)
		delete(s.stringExpiry, key)
	}
	value, ok := s.strings[key]
	return value, ok
}

func (s *miniRESPServer) acceptLoop() {
	for {
		conn, err := s.ln.Accept()
		if err != nil {
			return
		}
		go s.handleConn(conn)
	}
}

func (s *miniRESPServer) handleConn(conn net.Conn) {
	defer conn.Close()
	r := bufio.NewReader(conn)
	for {
		args, err := readRESPCommand(r)
		if err != nil {
			return
		}
		if len(args) == 0 {
			continue
		}
		cmd := strings.ToUpper(args[0])
		s.mu.Lock()
		switch cmd {
		case "HELLO":
			_, _ = conn.Write([]byte("-ERR unknown command 'HELLO'\r\n"))
		case "PING":
			_, _ = conn.Write([]byte("+PONG\r\n"))
		case "SELECT", "CLIENT":
			_, _ = conn.Write([]byte("+OK\r\n"))
		case "HSET":
			if len(args) >= 4 {
				if msg, fail := s.failHashWriteKeys[args[1]]; fail {
					_, _ = fmt.Fprintf(conn, "-ERR %s\r\n", msg)
					s.mu.Unlock()
					continue
				}
				h, ok := s.hashes[args[1]]
				if !ok {
					h = make(map[string]string)
					s.hashes[args[1]] = h
				}
				added := 0
				for i := 2; i+1 < len(args); i += 2 {
					if _, exists := h[args[i]]; !exists {
						added++
					}
					h[args[i]] = args[i+1]
				}
				_, _ = fmt.Fprintf(conn, ":%d\r\n", added)
			} else {
				_, _ = conn.Write([]byte("-ERR wrong number of arguments\r\n"))
			}
		case "HSETNX":
			if len(args) >= 4 {
				if msg, fail := s.failHashWriteKeys[args[1]]; fail {
					_, _ = fmt.Fprintf(conn, "-ERR %s\r\n", msg)
					s.mu.Unlock()
					continue
				}
				h, ok := s.hashes[args[1]]
				if !ok {
					h = make(map[string]string)
					s.hashes[args[1]] = h
				}
				if _, exists := h[args[2]]; exists {
					_, _ = conn.Write([]byte(":0\r\n"))
				} else {
					h[args[2]] = args[3]
					_, _ = conn.Write([]byte(":1\r\n"))
				}
			} else {
				_, _ = conn.Write([]byte("-ERR wrong number of arguments\r\n"))
			}
		case "HGET":
			if len(args) >= 3 {
				if msg, fail := s.failHashReadKeys[args[1]]; fail {
					_, _ = fmt.Fprintf(conn, "-ERR %s\r\n", msg)
					s.mu.Unlock()
					continue
				}
				if h, ok := s.hashes[args[1]]; ok {
					if val, exists := h[args[2]]; exists {
						_, _ = fmt.Fprintf(conn, "$%d\r\n%s\r\n", len(val), val)
						s.mu.Unlock()
						continue
					}
				}
				_, _ = conn.Write([]byte("$-1\r\n"))
			}
		case "HDEL":
			if len(args) >= 3 {
				if msg, fail := s.failHashWriteKeys[args[1]]; fail {
					_, _ = fmt.Fprintf(conn, "-ERR %s\r\n", msg)
					s.mu.Unlock()
					continue
				}
				removed := 0
				if h, ok := s.hashes[args[1]]; ok {
					for _, field := range args[2:] {
						if _, exists := h[field]; exists {
							delete(h, field)
							removed++
						}
					}
				}
				_, _ = fmt.Fprintf(conn, ":%d\r\n", removed)
			}
		case "HLEN":
			if len(args) >= 2 {
				_, _ = fmt.Fprintf(conn, ":%d\r\n", len(s.hashes[args[1]]))
			}
		case "HKEYS":
			if len(args) >= 2 {
				h := s.hashes[args[1]]
				_, _ = fmt.Fprintf(conn, "*%d\r\n", len(h))
				for k := range h {
					_, _ = fmt.Fprintf(conn, "$%d\r\n%s\r\n", len(k), k)
				}
			}
		case "DEL":
			var injectedErr string
			for _, key := range args[1:] {
				if msg, fail := s.failDelKeys[key]; fail {
					injectedErr = msg
					break
				}
			}
			if injectedErr != "" {
				_, _ = fmt.Fprintf(conn, "-ERR %s\r\n", injectedErr)
				s.mu.Unlock()
				continue
			}
			removed := 0
			for _, key := range args[1:] {
				if _, ok := s.hashes[key]; ok {
					delete(s.hashes, key)
					removed++
				}
				if _, ok := s.strings[key]; ok {
					delete(s.strings, key)
					delete(s.stringExpiry, key)
					removed++
				}
			}
			_, _ = fmt.Fprintf(conn, ":%d\r\n", removed)
		case "SET":
			if len(args) >= 3 {
				dropReply := args[1] == s.dropSetReplyKey
				if dropReply {
					s.dropSetAttempts++
				}
				if msg, fail := s.failSetKeys[args[1]]; fail {
					_, _ = fmt.Fprintf(conn, "-ERR %s\r\n", msg)
					s.mu.Unlock()
					continue
				}
				if _, exists := s.getStringLocked(args[1]); exists && strings.EqualFold(args[len(args)-1], "NX") {
					_, _ = conn.Write([]byte("$-1\r\n"))
					break
				}
				s.strings[args[1]] = args[2]
				delete(s.stringExpiry, args[1])
				for i := 3; i+1 < len(args); i += 2 {
					opt := strings.ToUpper(args[i])
					n, parseErr := strconv.ParseInt(args[i+1], 10, 64)
					if parseErr == nil && n > 0 {
						switch opt {
						case "EX":
							s.stringExpiry[args[1]] = s.now().Add(time.Duration(n) * time.Second)
						case "PX":
							s.stringExpiry[args[1]] = s.now().Add(time.Duration(n) * time.Millisecond)
						}
					}
				}
				if dropReply {
					s.mu.Unlock()
					return
				}
				_, _ = conn.Write([]byte("+OK\r\n"))
			}
		case "EVAL":
			// Model the single-key compare-and-refresh operation as one atomic update.
			if len(args) != 6 || args[2] != "1" {
				_, _ = conn.Write([]byte("-ERR unexpected identity refresh arguments\r\n"))
				break
			}
			key := args[3]
			if msg, fail := s.failGetKeys[key]; fail {
				_, _ = fmt.Fprintf(conn, "-ERR %s\r\n", msg)
				break
			}
			if value, ok := s.getStringLocked(key); !ok || value != args[4] {
				_, _ = conn.Write([]byte(":0\r\n"))
				break
			}
			if msg, fail := s.failSetKeys[key]; fail {
				_, _ = fmt.Fprintf(conn, "-ERR %s\r\n", msg)
				break
			}
			ttl, err := strconv.ParseInt(args[5], 10, 64)
			if err != nil || ttl <= 0 {
				_, _ = conn.Write([]byte("-ERR invalid identity TTL\r\n"))
				break
			}
			s.stringExpiry[key] = s.now().Add(time.Duration(ttl) * time.Millisecond)
			_, _ = conn.Write([]byte(":1\r\n"))
		case "EXPIRE", "PEXPIRE":
			if len(args) >= 3 {
				if _, ok := s.getStringLocked(args[1]); !ok {
					_, _ = conn.Write([]byte(":0\r\n"))
				} else {
					n, parseErr := strconv.ParseInt(args[2], 10, 64)
					if parseErr != nil || n <= 0 {
						delete(s.strings, args[1])
						delete(s.stringExpiry, args[1])
					} else if cmd == "EXPIRE" {
						s.stringExpiry[args[1]] = s.now().Add(time.Duration(n) * time.Second)
					} else {
						s.stringExpiry[args[1]] = s.now().Add(time.Duration(n) * time.Millisecond)
					}
					_, _ = conn.Write([]byte(":1\r\n"))
				}
			}
		case "GET":
			if len(args) >= 2 {
				if msg, fail := s.failGetKeys[args[1]]; fail {
					_, _ = fmt.Fprintf(conn, "-ERR %s\r\n", msg)
					s.mu.Unlock()
					continue
				}
				if val, ok := s.getStringLocked(args[1]); ok {
					_, _ = fmt.Fprintf(conn, "$%d\r\n%s\r\n", len(val), val)
				} else {
					_, _ = conn.Write([]byte("$-1\r\n"))
				}
			}
		case "EXISTS":
			if len(args) >= 2 {
				if msg, fail := s.failGetKeys[args[1]]; fail {
					_, _ = fmt.Fprintf(conn, "-ERR %s\r\n", msg)
					s.mu.Unlock()
					continue
				}
				found := 0
				for _, k := range args[1:] {
					if exp, hasExp := s.stringExpiry[k]; hasExp && !s.now().Before(exp) {
						delete(s.strings, k)
						delete(s.stringExpiry, k)
					}
					if _, ok := s.strings[k]; ok {
						found++
					} else if _, ok := s.hashes[k]; ok {
						found++
					}
				}
				_, _ = fmt.Fprintf(conn, ":%d\r\n", found)
			}
		default:
			_, _ = fmt.Fprintf(conn, "-ERR unsupported command %s\r\n", cmd)
		}
		s.mu.Unlock()
	}
}

func readRESPCommand(r *bufio.Reader) ([]string, error) {
	line, err := r.ReadString('\n')
	if err != nil {
		return nil, err
	}
	line = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
	if line == "" || line[0] != '*' {
		return nil, fmt.Errorf("expected array header, got %q", line)
	}
	count, err := strconv.Atoi(line[1:])
	if err != nil {
		return nil, err
	}
	args := make([]string, 0, count)
	for i := 0; i < count; i++ {
		bulkHeader, err := r.ReadString('\n')
		if err != nil {
			return nil, err
		}
		bulkHeader = strings.TrimSuffix(strings.TrimSuffix(bulkHeader, "\n"), "\r")
		if bulkHeader == "" || bulkHeader[0] != '$' {
			return nil, fmt.Errorf("expected bulk string, got %q", bulkHeader)
		}
		size, err := strconv.Atoi(bulkHeader[1:])
		if err != nil {
			return nil, err
		}
		buf := make([]byte, size+2)
		if _, err := io.ReadFull(r, buf); err != nil {
			return nil, err
		}
		args = append(args, string(buf[:size]))
	}
	return args, nil
}

func TestEnsureLegacySessionRotationIsIdempotentAndStrictlyScopedToRedisPrefix(t *testing.T) {
	_, addr := startMiniRESPServer(t)
	rdb := redis.NewClient(&redis.Options{
		Addr:     addr,
		Protocol: 2,
	})
	t.Cleanup(func() { _ = rdb.Close() })

	if err := rdb.Ping(context.Background()).Err(); err != nil {
		t.Fatalf("mini redis ping failed: %v", err)
	}

	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "rotation.db")), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{SingularTable: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&models.User{}, &models.SystemSetting{}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})

	u1 := models.User{Username: "admin@leon.local", Password: "p1", Status: 1, Role: 1, Token: "legacy_btoken_admin"}
	u2 := models.User{Username: "alice", Password: "p2", Status: 1, Role: 2, Token: "legacy_btoken_alice"}
	for _, u := range []*models.User{&u1, &u2} {
		if err := db.Create(u).Error; err != nil {
			t.Fatal(err)
		}
	}

	// Instance A (upgrading) and Instance B + external app sharing the same Redis DB.
	instAUserToken := cache.NewRedisCache[models.User](rdb, "leon_inst_a:UserToken", time.Minute, 0)
	instACUserToken := cache.NewRedisCache[string](rdb, "leon_inst_a:CUserToken", 72*time.Hour, 0)

	instBUserToken := cache.NewRedisCache[models.User](rdb, "leon_inst_b:UserToken", time.Minute, 0)
	instBCUserToken := cache.NewRedisCache[string](rdb, "leon_inst_b:CUserToken", 72*time.Hour, 0)

	instAUserToken.SetDefault("legacy_btoken_admin", u1)
	instACUserToken.SetDefault("ctoken_admin_old", "legacy_btoken_admin")

	instBUserToken.SetDefault("inst_b_btoken", models.User{BaseModel: models.BaseModel{ID: 99}, Status: 1, Token: "inst_b_btoken"})
	instBCUserToken.SetDefault("inst_b_ctoken", "inst_b_btoken")
	if err := rdb.Set(context.Background(), "other_service:key", "keep-me", 0).Err(); err != nil {
		t.Fatal(err)
	}

	// 1. Escape hatch skip=true keeps legacy tokens untouched (layered rollback verification).
	rotated, err := EnsureLegacySessionRotation(db, instAUserToken, instACUserToken, true)
	if err != nil || rotated {
		t.Fatalf("skip=true should not rotate: rotated=%v err=%v", rotated, err)
	}
	if _, ok := instACUserToken.Get("ctoken_admin_old"); !ok {
		t.Fatal("skip=true unexpectedly cleared CUserToken")
	}

	// 2. Old instance stops serving; new instance runs one-time rotation on cutover.
	rotated, err = EnsureLegacySessionRotation(db, instAUserToken, instACUserToken, false)
	if err != nil || !rotated {
		t.Fatalf("expected first rotation to run: rotated=%v err=%v", rotated, err)
	}

	// Verify DB tokens are cleared for all accounts.
	var users []models.User
	if err := db.Order("id").Find(&users).Error; err != nil {
		t.Fatal(err)
	}
	for _, u := range users {
		if u.Token != "" {
			t.Fatalf("user %s still has legacy bToken %q", u.Username, u.Token)
		}
	}

	// Verify Instance A hot caches are cleared.
	if _, ok := instAUserToken.Get("legacy_btoken_admin"); ok {
		t.Fatal("instA UserToken hot cache still holds legacy entry")
	}
	if _, ok := instACUserToken.Get("ctoken_admin_old"); ok {
		t.Fatal("instA CUserToken still holds legacy cToken")
	}

	// Verify Instance B and external Redis namespaces are 100% untouched!
	if _, ok := instBUserToken.Get("inst_b_btoken"); !ok {
		t.Fatal("instB UserToken was wiped by instA rotation")
	}
	if got, ok := instBCUserToken.Get("inst_b_ctoken"); !ok || got != "inst_b_btoken" {
		t.Fatalf("instB CUserToken was wiped: ok=%v got=%q", ok, got)
	}
	if val, err := rdb.Get(context.Background(), "other_service:key").Result(); err != nil || val != "keep-me" {
		t.Fatalf("external redis key affected: val=%q err=%v", val, err)
	}

	// 3. Simulate post-upgrade re-login and a subsequent container restart: second boot MUST NOT re-wipe new sessions!
	if err := db.Model(&models.User{}).Where("id = ?", u1.ID).Update("token", "fresh_crypto_btoken_admin").Error; err != nil {
		t.Fatal(err)
	}
	instACUserToken.SetDefault("ctoken_admin_fresh", "fresh_crypto_btoken_admin")

	rotatedAgain, err := EnsureLegacySessionRotation(db, instAUserToken, instACUserToken, false)
	if err != nil || rotatedAgain {
		t.Fatalf("second startup should be idempotent no-op: rotated=%v err=%v", rotatedAgain, err)
	}
	var refreshedAdmin models.User
	if err := db.First(&refreshedAdmin, "id = ?", u1.ID).Error; err != nil {
		t.Fatal(err)
	}
	if refreshedAdmin.Token != "fresh_crypto_btoken_admin" {
		t.Fatalf("second startup wiped newly issued bToken: %q", refreshedAdmin.Token)
	}
	if got, ok := instACUserToken.Get("ctoken_admin_fresh"); !ok || got != "fresh_crypto_btoken_admin" {
		t.Fatalf("second startup wiped newly issued Redis cToken: ok=%v got=%q", ok, got)
	}
}

func TestEnsureLegacySessionRotationRetriesAfterPartialCacheFlushFailure(t *testing.T) {
	srv, addr := startMiniRESPServer(t)
	rdb := redis.NewClient(&redis.Options{
		Addr:     addr,
		Protocol: 2,
	})
	t.Cleanup(func() { _ = rdb.Close() })

	if err := rdb.Ping(context.Background()).Err(); err != nil {
		t.Fatalf("mini redis ping failed: %v", err)
	}

	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "rotation_retry.db")), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{SingularTable: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&models.User{}, &models.SystemSetting{}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})

	admin := models.User{Username: "admin@leon.local", Password: "p1", Status: 1, Role: 1, Token: "legacy_retry_btoken"}
	if err := db.Create(&admin).Error; err != nil {
		t.Fatal(err)
	}

	instAUserToken := cache.NewRedisCache[models.User](rdb, "inst_a:UserToken", time.Minute, 0)
	instACUserToken := cache.NewRedisCache[string](rdb, "inst_a:CUserToken", 72*time.Hour, 0)
	instBUserToken := cache.NewRedisCache[models.User](rdb, "inst_b:UserToken", time.Minute, 0)
	instBCUserToken := cache.NewRedisCache[string](rdb, "inst_b:CUserToken", 72*time.Hour, 0)

	instAUserToken.SetDefault("legacy_retry_btoken", admin)
	instACUserToken.SetDefault("legacy_retry_ctoken", "legacy_retry_btoken")
	instBUserToken.SetDefault("inst_b_btoken", models.User{BaseModel: models.BaseModel{ID: 77}, Status: 1, Token: "inst_b_btoken"})
	instBCUserToken.SetDefault("inst_b_ctoken", "inst_b_btoken")
	if err := rdb.Set(context.Background(), "foreign_app:state", "untouched", 0).Err(); err != nil {
		t.Fatal(err)
	}

	// Inject partial cache cleanup failure: UserToken DEL succeeds, CUserToken DEL fails!
	srv.SetDelError("inst_a:CUserToken", "READONLY cannot delete CUserToken")

	rotated, err := EnsureLegacySessionRotation(db, instAUserToken, instACUserToken, false)
	if err == nil {
		t.Fatal("expected error when CUserToken Redis DEL fails, got nil")
	}
	if rotated {
		t.Fatal("rotation must NOT report rotated=true on partial cache flush failure")
	}

	// Completion marker MUST NOT be recorded as "1" after partial failure.
	var markerCount int64
	if err := db.Model(&models.SystemSetting{}).
		Where("config_name = ? AND config_value = ?", LegacyBTokenRotationV1Key, "1").
		Count(&markerCount).Error; err != nil {
		t.Fatal(err)
	}
	if markerCount != 0 {
		t.Fatalf("completion marker persisted despite flush failure: count=%d", markerCount)
	}
	// Verify partial state: UserToken was cleared, CUserToken still present, other namespaces untouched.
	if _, ok := instAUserToken.Get("legacy_retry_btoken"); ok {
		t.Fatal("expected UserToken flush to have executed during partial attempt")
	}
	if _, ok := instACUserToken.Get("legacy_retry_ctoken"); !ok {
		t.Fatal("expected failed CUserToken entry to still exist before retry")
	}
	if _, ok := instBUserToken.Get("inst_b_btoken"); !ok {
		t.Fatal("inst_b UserToken was modified during inst_a partial failure")
	}
	if got, ok := instBCUserToken.Get("inst_b_ctoken"); !ok || got != "inst_b_btoken" {
		t.Fatalf("inst_b CUserToken was modified: ok=%v got=%q", ok, got)
	}
	if val, err := rdb.Get(context.Background(), "foreign_app:state").Result(); err != nil || val != "untouched" {
		t.Fatalf("foreign_app key modified: val=%q err=%v", val, err)
	}

	// Clear injected Redis error and simulate service restart -> retry MUST succeed and finish cleanup!
	srv.SetDelError("inst_a:CUserToken", "")

	rotated, err = EnsureLegacySessionRotation(db, instAUserToken, instACUserToken, false)
	if err != nil {
		t.Fatalf("retry after Redis recovery failed: %v", err)
	}
	if !rotated {
		t.Fatal("expected retry after partial failure to complete rotation (rotated=true)")
	}

	if _, ok := instACUserToken.Get("legacy_retry_ctoken"); ok {
		t.Fatal("inst_a CUserToken still holds legacy session after retry")
	}
	if err := db.Model(&models.SystemSetting{}).
		Where("config_name = ? AND config_value = ?", LegacyBTokenRotationV1Key, "1").
		Count(&markerCount).Error; err != nil {
		t.Fatal(err)
	}
	if markerCount != 1 {
		t.Fatalf("expected completion marker after successful retry, got count=%d", markerCount)
	}

	// Other Redis namespaces remain completely untouched after successful retry.
	if _, ok := instBUserToken.Get("inst_b_btoken"); !ok {
		t.Fatal("inst_b UserToken was wiped on retry")
	}
	if got, ok := instBCUserToken.Get("inst_b_ctoken"); !ok || got != "inst_b_btoken" {
		t.Fatalf("inst_b CUserToken was wiped on retry: ok=%v got=%q", ok, got)
	}
	if val, err := rdb.Get(context.Background(), "foreign_app:state").Result(); err != nil || val != "untouched" {
		t.Fatalf("foreign_app key modified on retry: val=%q err=%v", val, err)
	}

	// Next restart after new login is a no-op and preserves fresh sessions.
	if err := db.Model(&models.User{}).Where("id = ?", admin.ID).Update("token", "post_retry_btoken").Error; err != nil {
		t.Fatal(err)
	}
	instACUserToken.SetDefault("post_retry_ctoken", "post_retry_btoken")
	rotatedAgain, err := EnsureLegacySessionRotation(db, instAUserToken, instACUserToken, false)
	if err != nil || rotatedAgain {
		t.Fatalf("post-completion restart should be no-op: rotated=%v err=%v", rotatedAgain, err)
	}
	if got, ok := instACUserToken.Get("post_retry_ctoken"); !ok || got != "post_retry_btoken" {
		t.Fatalf("post-completion restart wiped fresh session: ok=%v got=%q", ok, got)
	}
}

func TestCrossProcessRedisAuthoritativeAuthResistsCacheWriteFailureAndExpirationRace(t *testing.T) {
	srv, addr := startMiniRESPServer(t)

	// Two completely independent "processes": separate TokenGuards (zero shared in-process memory),
	// separate Redis TCP clients, and separate SQLite DB pools sharing the SAME DB file & Redis namespace.
	dbPath := filepath.Join(t.TempDir(), "cross_process.db")
	openDB := func() *gorm.DB {
		db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{
			NamingStrategy: schema.NamingStrategy{SingularTable: true},
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if sqlDB, err := db.DB(); err == nil {
				_ = sqlDB.Close()
			}
		})
		return db
	}
	dbA := openDB()
	dbB := openDB()
	if err := dbA.AutoMigrate(&models.User{}); err != nil {
		t.Fatal(err)
	}

	rdbA := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	rdbB := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() {
		_ = rdbA.Close()
		_ = rdbB.Close()
	})

	userTokenA := cache.NewRedisCache[models.User](rdbA, "shared_ns:UserToken", time.Minute, 0)
	cUserTokenA := cache.NewRedisCache[string](rdbA, "shared_ns:CUserToken", 72*time.Hour, 0)
	guardA := NewTokenGuard()

	userTokenB := cache.NewRedisCache[models.User](rdbB, "shared_ns:UserToken", time.Minute, 0)
	cUserTokenB := cache.NewRedisCache[string](rdbB, "shared_ns:CUserToken", 72*time.Hour, 0)
	guardB := NewTokenGuard()

	loadFrom := func(db *gorm.DB) func(string) (models.User, error) {
		return func(tok string) (models.User, error) {
			var u models.User
			err := db.Where("token = ?", tok).First(&u).Error
			return u, err
		}
	}

	// Subtest 1: Stale active UserToken entry already exists in shared Redis AND Redis rejects ALL
	// HSET/HSETNX/HDEL writes during revocation -> Process B revokes in DB -> independent Process A
	// STILL rejects immediately because shared Redis auth always checks authoritative DB.
	t.Run("RedisWriteFailureOnRevoke_StillRejectsStaleHotCacheAcrossProcesses", func(t *testing.T) {
		alice := models.User{Username: "alice_xp", Password: "h1", Name: "Alice XP", Role: 2, Status: 1, Token: "xp_alice_btoken"}
		if err := dbA.Create(&alice).Error; err != nil {
			t.Fatal(err)
		}
		cUserTokenA.SetDefault("xp_alice_ctoken", alice.Token)

		// Pre-populate a stale active hot-cache entry directly in shared Redis (simulating pre-existing cache).
		userTokenA.SetDefault(alice.Token, alice)
		if cached, hit := userTokenA.Get(alice.Token); !hit || !IsActiveTokenUser(cached) {
			t.Fatalf("expected pre-populated active entry in Redis: hit=%v cached=%+v", hit, cached)
		}

		// Inject Redis write failure on shared_ns:UserToken so ALL HSET/HSETNX/HDEL fail!
		srv.SetHashWriteError("shared_ns:UserToken", "READONLY You can't write against a read only replica")
		defer srv.SetHashWriteError("shared_ns:UserToken", "")

		// Process B commits revocation in authoritative DB and calls RevokeToken (whose Redis HDEL fails).
		if err := dbB.Model(&models.User{}).Where("id = ?", alice.ID).Updates(map[string]interface{}{
			"status": 2,
			"token":  "",
		}).Error; err != nil {
			t.Fatal(err)
		}
		guardB.RevokeToken(userTokenB, alice.Token)

		// Confirm the stale active entry is STILL sitting in Redis because Redis write failed.
		if stale, stillThere := userTokenA.Get(alice.Token); !stillThere || !IsActiveTokenUser(stale) {
			t.Fatalf("expected stale entry to remain in Redis under write failure: hit=%v stale=%+v", stillThere, stale)
		}

		// Independent Process A resolves Alice -> MUST ignore stale Redis entry and reject via authoritative DB!
		_, statusA, errA := guardA.ResolveTokenUser(userTokenA, cUserTokenA, "xp_alice_ctoken", alice.Token, loadFrom(dbA))
		if errA != nil || statusA != TokenResolveInvalid {
			t.Fatalf("Process A accepted revoked Alice under Redis write failure: status=%v err=%v", statusA, errA)
		}
	})

	// Subtest 2: Concurrent redis.go lazy-expiration cleanup (Get -> HDEL on expired entry) racing with
	// cross-process revocation MUST NEVER undo revocation on either process.
	t.Run("ConcurrentRedisExpirationCleanup_DoesNotUndoRevocation", func(t *testing.T) {
		bob := models.User{Username: "bob_exp", Password: "h2", Name: "Bob Exp", Role: 2, Status: 1, Token: "xp_bob_exp_btoken"}
		if err := dbA.Create(&bob).Error; err != nil {
			t.Fatal(err)
		}
		cUserTokenA.SetDefault("xp_bob_exp_ctoken", bob.Token)

		// Inject an already-expired entry into shared_ns:UserToken (ExpirationTimeStamp in the past)
		// so concurrent userTokenA.Get(bob.Token) triggers redis.go's lazy HDEL path.
		expiredPayload := fmt.Sprintf(`{"ExpirationTimeStamp":%d,"IsExpiration":true,"Value":{"id":%d,"status":1,"token":%q}}`,
			time.Now().Add(-time.Minute).Unix(), bob.ID, bob.Token)
		if err := rdbA.HSet(context.Background(), "shared_ns:UserToken", bob.Token, expiredPayload).Err(); err != nil {
			t.Fatal(err)
		}

		// Commit Bob's revocation in DB, then race guardB.RevokeToken against concurrent lazy-expiration Get()->HDEL!
		if err := dbB.Model(&models.User{}).Where("id = ?", bob.ID).Updates(map[string]interface{}{
			"status": 2,
			"token":  "",
		}).Error; err != nil {
			t.Fatal(err)
		}

		start := make(chan struct{})
		var wg sync.WaitGroup
		wg.Add(4)
		go func() {
			defer wg.Done()
			<-start
			guardB.RevokeToken(userTokenB, bob.Token)
		}()
		for i := 0; i < 3; i++ {
			go func() {
				defer wg.Done()
				<-start
				// Triggers redis.go:88-90 lazy expiration HDEL concurrently.
				_, _ = userTokenA.Get(bob.Token)
			}()
		}
		close(start)
		wg.Wait()

		// Both independent Process A and Process B MUST reject Bob regardless of HDEL ordering.
		if _, stA, errA := guardA.ResolveTokenUser(userTokenA, cUserTokenA, "xp_bob_exp_ctoken", bob.Token, loadFrom(dbA)); errA != nil || stA != TokenResolveInvalid {
			t.Fatalf("Process A accepted revoked Bob after concurrent expiration cleanup: status=%v err=%v", stA, errA)
		}
		if _, stB, errB := guardB.ResolveTokenUser(userTokenB, cUserTokenB, "xp_bob_exp_ctoken", bob.Token, loadFrom(dbB)); errB != nil || stB != TokenResolveInvalid {
			t.Fatalf("Process B accepted revoked Bob after concurrent expiration cleanup: status=%v err=%v", stB, errB)
		}
	})

	// Subtest 3: Process A pauses after DB lookup; Process B revokes in DB; Process A resumes ->
	// Process A NEVER backfills shared Redis UserToken, and all subsequent requests on BOTH processes reject!
	t.Run("ConcurrentLateRead_NeverBackfillsSharedRedisAcrossProcesses", func(t *testing.T) {
		carol := models.User{Username: "carol_xp", Password: "h3", Name: "Carol XP", Role: 2, Status: 1, Token: "xp_carol_btoken"}
		if err := dbA.Create(&carol).Error; err != nil {
			t.Fatal(err)
		}
		cUserTokenA.SetDefault("xp_carol_ctoken", carol.Token)

		dbLoaded := make(chan struct{})
		release := make(chan struct{})
		var once sync.Once
		restore := guardA.SetAfterDBLookupHookForTest(func(bToken string) {
			if bToken == carol.Token {
				once.Do(func() { close(dbLoaded) })
				<-release
			}
		})
		defer restore()

		doneA := make(chan struct{}, 1)
		go func() {
			_, _, _ = guardA.ResolveTokenUser(userTokenA, cUserTokenA, "xp_carol_ctoken", carol.Token, loadFrom(dbA))
			doneA <- struct{}{}
		}()

		<-dbLoaded

		if err := dbB.Model(&models.User{}).Where("id = ?", carol.ID).Updates(map[string]interface{}{
			"status": 2,
			"token":  "",
		}).Error; err != nil {
			t.Fatal(err)
		}
		guardB.RevokeToken(userTokenB, carol.Token)

		close(release)
		<-doneA

		// Shared Redis UserToken must NOT contain any backfilled active entry for Carol.
		if cached, hit := userTokenB.Get(carol.Token); hit && IsActiveTokenUser(cached) {
			t.Fatalf("shared Redis was backfilled with active Carol after cross-process revocation: %+v", cached)
		}

		// Follow-up resolution on BOTH independent Process A and Process B MUST reject Carol!
		if _, stA, errA := guardA.ResolveTokenUser(userTokenA, cUserTokenA, "xp_carol_ctoken", carol.Token, loadFrom(dbA)); errA != nil || stA != TokenResolveInvalid {
			t.Fatalf("follow-up Process A accepted revoked Carol: status=%v err=%v", stA, errA)
		}
		if _, stB, errB := guardB.ResolveTokenUser(userTokenB, cUserTokenB, "xp_carol_ctoken", carol.Token, loadFrom(dbB)); errB != nil || stB != TokenResolveInvalid {
			t.Fatalf("follow-up Process B accepted revoked Carol: status=%v err=%v", stB, errB)
		}
	})

	// Subtest 4: Transient DB failure under shared Redis mode does NOT revoke or wipe cToken and recovers cleanly.
	t.Run("TransientDBError_SharedRedisRecoversCleanly", func(t *testing.T) {
		dave := models.User{Username: "dave_xp", Password: "h4", Name: "Dave XP", Role: 2, Status: 1, Token: "xp_dave_btoken"}
		if err := dbA.Create(&dave).Error; err != nil {
			t.Fatal(err)
		}
		cUserTokenA.SetDefault("xp_dave_ctoken", dave.Token)

		transientErr := errors.New("simulated db failover")
		_, stErr, err := guardA.ResolveTokenUser(userTokenA, cUserTokenA, "xp_dave_ctoken", dave.Token, func(string) (models.User, error) {
			return models.User{}, transientErr
		})
		if stErr != TokenResolveTransientError || !errors.Is(err, transientErr) {
			t.Fatalf("expected TokenResolveTransientError under shared Redis, got status=%v err=%v", stErr, err)
		}
		if guardA.IsTokenRevoked(userTokenA, dave.Token) {
			t.Fatal("transient DB error erroneously revoked dave in shared Redis mode")
		}
		if mapped, ok := cUserTokenA.Get("xp_dave_ctoken"); !ok || mapped != dave.Token {
			t.Fatalf("transient DB error deleted shared cToken mapping: ok=%v mapped=%q", ok, mapped)
		}

		got, stOK, errOK := guardA.ResolveTokenUser(userTokenA, cUserTokenA, "xp_dave_ctoken", dave.Token, loadFrom(dbA))
		if errOK != nil || stOK != TokenResolveActive || got.ID != dave.ID {
			t.Fatalf("expected recovery after transient DB error in shared Redis mode: got=%+v status=%v err=%v", got, stOK, errOK)
		}
	})
}

func TestTransientLookupErrorDoesNotPoisonTokenAndRecovers(t *testing.T) {
	userCache := cache.NewGoCache[models.User](time.Minute, time.Hour)
	cCache := cache.NewGoCache[string](72*time.Hour, 48*time.Hour)
	guard := NewTokenGuard()

	activeUser := models.User{
		BaseModel: models.BaseModel{ID: 42},
		Username:  "transient_user",
		Status:    1,
		Role:      2,
		Token:     "stable_btoken_42",
	}
	cCache.SetDefault("ctoken_42", activeUser.Token)

	transientErr := errors.New("driver: bad connection")
	_, status, err := guard.ResolveTokenUser(userCache, cCache, "ctoken_42", activeUser.Token, func(string) (models.User, error) {
		return models.User{}, transientErr
	})
	if status != TokenResolveTransientError || !errors.Is(err, transientErr) {
		t.Fatalf("expected TokenResolveTransientError, got status=%v err=%v", status, err)
	}
	if guard.IsTokenRevoked(userCache, activeUser.Token) {
		t.Fatal("transient DB error erroneously marked bToken as revoked")
	}
	if gotTok, ok := cCache.Get("ctoken_42"); !ok || gotTok != activeUser.Token {
		t.Fatalf("transient DB error erroneously deleted cToken mapping: ok=%v got=%q", ok, gotTok)
	}

	// Once DB recovers, resolving the exact same bToken succeeds cleanly.
	gotUser, statusOK, errOK := guard.ResolveTokenUser(userCache, cCache, "ctoken_42", activeUser.Token, func(string) (models.User, error) {
		return activeUser, nil
	})
	if errOK != nil || statusOK != TokenResolveActive || gotUser.ID != activeUser.ID {
		t.Fatalf("expected recovery after transient error, got user=%+v status=%v err=%v", gotUser, statusOK, errOK)
	}
}

func TestResolveSessionColdStartAndCrossProcessLogoutWithRedis(t *testing.T) {
	_, addr := startMiniRESPServer(t)

	dbPath := filepath.Join(t.TempDir(), "redis_remember.db")
	openDB := func() *gorm.DB {
		db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{
			NamingStrategy: schema.NamingStrategy{SingularTable: true},
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if sqlDB, err := db.DB(); err == nil {
				_ = sqlDB.Close()
			}
		})
		return db
	}
	dbA := openDB()
	dbB := openDB()
	if err := dbA.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
		t.Fatal(err)
	}

	rdbA := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	rdbB := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() {
		_ = rdbA.Close()
		_ = rdbB.Close()
	})

	cUserTokenA := cache.NewRedisCache[string](rdbA, "rem_ns:CUserToken", 72*time.Hour, 0)
	guardA := NewTokenGuard()

	userTokenB := cache.NewRedisCache[models.User](rdbB, "rem_ns:UserToken", time.Minute, 0)
	cUserTokenB := cache.NewRedisCache[string](rdbB, "rem_ns:CUserToken", 72*time.Hour, 0)
	guardB := NewTokenGuard()

	loadFrom := func(db *gorm.DB) func(string) (models.User, error) {
		return func(tok string) (models.User, error) {
			var u models.User
			err := db.Where("token = ?", tok).First(&u).Error
			return u, err
		}
	}

	alice := models.User{
		Username: "alice_redis_rem",
		Password: "h1",
		Name:     "Alice Redis",
		Role:     2,
		Status:   1,
		Token:    "redis_rem_btoken_000000000000001",
	}
	if err := dbA.Create(&alice).Error; err != nil {
		t.Fatal(err)
	}

	rawCToken, err := BuildRememberToken()
	if err != nil {
		t.Fatal(err)
	}
	if err := models.CreateUserSession(dbA, &models.UserSession{
		TokenHash:  models.HashSessionToken(rawCToken),
		UserID:     alice.ID,
		BToken:     alice.Token,
		RememberMe: true,
		ExpiresAt:  time.Now().Add(RememberSessionTTL),
	}); err != nil {
		t.Fatal(err)
	}

	// Simulate Redis cold restart (both UserToken and CUserToken empty): Process B resolves from DB user_session!
	got, st, err := guardB.ResolveSession(dbB, userTokenB, cUserTokenB, rawCToken, loadFrom(dbB))
	if err != nil || st != TokenResolveActive || got.ID != alice.ID {
		t.Fatalf("Process B cold-start Redis ResolveSession failed: got=%+v status=%v err=%v", got, st, err)
	}
	// Shared Redis CUserToken must NOT be backfilled on miss (prevents cross-process logout resurrection).
	if _, hit := cUserTokenA.Get(rawCToken); hit {
		t.Fatal("shared Redis CUserToken should not be backfilled on cold-start miss")
	}

	// Process A logs out (revokes cToken + deletes user_session row) -> Process B immediately rejects!
	_ = guardA.RevokeClientSession(cUserTokenA, rawCToken)
	if err := models.DeleteUserSessionByToken(dbA, rawCToken); err != nil {
		t.Fatal(err)
	}
	if _, stAfter, errAfter := guardB.ResolveSession(dbB, userTokenB, cUserTokenB, rawCToken, loadFrom(dbB)); errAfter != nil || stAfter != TokenResolveInvalid {
		t.Fatalf("Process B accepted session after cross-process logout: status=%v err=%v", stAfter, errAfter)
	}
}

func TestLogoutFailsClosedUnderRedisDeleteErrorTwoProcessCachesAndInFlightRead(t *testing.T) {
	loadFrom := func(db *gorm.DB) func(string) (models.User, error) {
		return func(tok string) (models.User, error) {
			var u models.User
			err := db.Where("token = ?", tok).First(&u).Error
			return u, err
		}
	}

	// Subtest 1: Redis Delete error during logout -> error is propagated (never silently discarded),
	// revoked rm_ session 1 is STILL rejected across processes even with stale Redis entry,
	// while the same user's other device rm_ session 2 remains valid!
	t.Run("RedisDeleteErrorDuringLogout_StillRejectsDevice1WhileDevice2StaysValid", func(t *testing.T) {
		srv, addr := startMiniRESPServer(t)
		dbPath := filepath.Join(t.TempDir(), "redis_logout_err.db")
		dbA, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{NamingStrategy: schema.NamingStrategy{SingularTable: true}})
		if err != nil {
			t.Fatal(err)
		}
		dbB, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{NamingStrategy: schema.NamingStrategy{SingularTable: true}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if s, err := dbA.DB(); err == nil {
				_ = s.Close()
			}
			if s, err := dbB.DB(); err == nil {
				_ = s.Close()
			}
		})
		if err := dbA.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
			t.Fatal(err)
		}

		rdbA := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
		rdbB := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
		t.Cleanup(func() {
			_ = rdbA.Close()
			_ = rdbB.Close()
		})

		userTokenA := cache.NewRedisCache[models.User](rdbA, "logout_err_ns:UserToken", time.Minute, 0)
		cUserTokenA := cache.NewRedisCache[string](rdbA, "logout_err_ns:CUserToken", 72*time.Hour, 0)
		guardA := NewTokenGuard()

		userTokenB := cache.NewRedisCache[models.User](rdbB, "logout_err_ns:UserToken", time.Minute, 0)
		cUserTokenB := cache.NewRedisCache[string](rdbB, "logout_err_ns:CUserToken", 72*time.Hour, 0)
		guardB := NewTokenGuard()

		alice := models.User{Username: "alice_redis_logout", Password: "h", Name: "Alice", Role: 2, Status: 1, Token: "btoken_redis_logout_000000000001"}
		if err := dbA.Create(&alice).Error; err != nil {
			t.Fatal(err)
		}

		tok1, err := BuildRememberToken()
		if err != nil {
			t.Fatal(err)
		}
		tok2, err := BuildRememberToken()
		if err != nil {
			t.Fatal(err)
		}
		for _, tok := range []string{tok1, tok2} {
			if err := models.CreateUserSession(dbA, &models.UserSession{
				TokenHash:  models.HashSessionToken(tok),
				UserID:     alice.ID,
				BToken:     alice.Token,
				RememberMe: true,
				ExpiresAt:  time.Now().Add(RememberSessionTTL),
			}); err != nil {
				t.Fatal(err)
			}
			cUserTokenA.Set(tok, alice.Token, SessionCacheMaxTTL)
		}

		// Inject Redis write/HDEL failure on CUserToken so HDEL fails during logout!
		srv.SetHashWriteError("logout_err_ns:CUserToken", "READONLY cannot delete key")
		defer srv.SetHashWriteError("logout_err_ns:CUserToken", "")

		// Process A logs out tok1: DB deletion succeeds, Redis HDEL returns explicit error.
		if err := models.DeleteUserSessionByToken(dbA, tok1); err != nil {
			t.Fatal(err)
		}
		if delErr := guardA.RevokeClientSession(cUserTokenA, tok1); delErr == nil {
			t.Fatal("expected Redis Delete error to be propagated by RevokeClientSession, got nil")
		}

		// Confirm stale tok1 entry is STILL present in Redis due to READONLY failure.
		if _, stillInRedis := cUserTokenB.Get(tok1); !stillInRedis {
			t.Fatal("expected stale tok1 to remain in Redis under injected HDEL failure")
		}

		// BOTH Process A and independent Process B MUST reject tok1 immediately!
		if _, stA, errA := guardA.ResolveSession(dbA, userTokenA, cUserTokenA, tok1, loadFrom(dbA)); errA != nil || stA != TokenResolveInvalid {
			t.Fatalf("Process A accepted logged-out tok1 under Redis Delete failure: status=%v err=%v", stA, errA)
		}
		if _, stB, errB := guardB.ResolveSession(dbB, userTokenB, cUserTokenB, tok1, loadFrom(dbB)); errB != nil || stB != TokenResolveInvalid {
			t.Fatalf("Process B accepted logged-out tok1 under Redis Delete failure: status=%v err=%v", stB, errB)
		}

		// User's separate device tok2 MUST remain valid on BOTH processes!
		if gotA, stA, errA := guardA.ResolveSession(dbA, userTokenA, cUserTokenA, tok2, loadFrom(dbA)); errA != nil || stA != TokenResolveActive || gotA.ID != alice.ID {
			t.Fatalf("Process A rejected separate device tok2: got=%+v status=%v err=%v", gotA, stA, errA)
		}
		if gotB, stB, errB := guardB.ResolveSession(dbB, userTokenB, cUserTokenB, tok2, loadFrom(dbB)); errB != nil || stB != TokenResolveActive || gotB.ID != alice.ID {
			t.Fatalf("Process B rejected separate device tok2: got=%+v status=%v err=%v", gotB, stB, errB)
		}
	})

	// Subtest 2: Two processes with warmed separate GoCaches -> Process A logs out tok1,
	// Process B immediately rejects tok1 while tok2 (other device) stays valid!
	t.Run("TwoProcessesWarmedGoCaches_ProcessBImmediatelyRejectsLoggedOutToken1", func(t *testing.T) {
		dbPath := filepath.Join(t.TempDir(), "two_proc_gocache.db")
		dbA, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{NamingStrategy: schema.NamingStrategy{SingularTable: true}})
		if err != nil {
			t.Fatal(err)
		}
		dbB, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{NamingStrategy: schema.NamingStrategy{SingularTable: true}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if s, err := dbA.DB(); err == nil {
				_ = s.Close()
			}
			if s, err := dbB.DB(); err == nil {
				_ = s.Close()
			}
		})
		if err := dbA.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
			t.Fatal(err)
		}

		userCacheA := cache.NewGoCache[models.User](time.Minute, time.Hour)
		cCacheA := cache.NewGoCache[string](72*time.Hour, 48*time.Hour)
		guardA := NewTokenGuard()

		userCacheB := cache.NewGoCache[models.User](time.Minute, time.Hour)
		cCacheB := cache.NewGoCache[string](72*time.Hour, 48*time.Hour)
		guardB := NewTokenGuard()

		bob := models.User{Username: "bob_two_proc", Password: "h", Name: "Bob", Role: 2, Status: 1, Token: "btoken_two_proc_0000000000000001"}
		if err := dbA.Create(&bob).Error; err != nil {
			t.Fatal(err)
		}

		tok1, _ := BuildRememberToken()
		tok2, _ := BuildRememberToken()
		for _, tok := range []string{tok1, tok2} {
			if err := models.CreateUserSession(dbA, &models.UserSession{
				TokenHash:  models.HashSessionToken(tok),
				UserID:     bob.ID,
				BToken:     bob.Token,
				RememberMe: true,
				ExpiresAt:  time.Now().Add(RememberSessionTTL),
			}); err != nil {
				t.Fatal(err)
			}
			// Warm BOTH independent processes' GoCaches!
			if _, st, err := guardA.ResolveSession(dbA, userCacheA, cCacheA, tok, loadFrom(dbA)); err != nil || st != TokenResolveActive {
				t.Fatalf("warm Process A failed: status=%v err=%v", st, err)
			}
			if _, st, err := guardB.ResolveSession(dbB, userCacheB, cCacheB, tok, loadFrom(dbB)); err != nil || st != TokenResolveActive {
				t.Fatalf("warm Process B failed: status=%v err=%v", st, err)
			}
		}

		// Process A logs out tok1 (DB delete + local cache revoke only).
		if err := models.DeleteUserSessionByToken(dbA, tok1); err != nil {
			t.Fatal(err)
		}
		_ = guardA.RevokeClientSession(cCacheA, tok1)

		// Process B still had tok1 warmed in its separate memory cache, yet MUST reject tok1 immediately!
		if _, stB1, errB1 := guardB.ResolveSession(dbB, userCacheB, cCacheB, tok1, loadFrom(dbB)); errB1 != nil || stB1 != TokenResolveInvalid {
			t.Fatalf("Process B with warmed GoCache accepted logged-out tok1: status=%v err=%v", stB1, errB1)
		}
		if _, cachedAfter := cCacheB.Get(tok1); cachedAfter {
			t.Fatal("expected Process B to evict logged-out tok1 from its local GoCache")
		}
		// tok2 stays valid on both processes!
		if gotB2, stB2, errB2 := guardB.ResolveSession(dbB, userCacheB, cCacheB, tok2, loadFrom(dbB)); errB2 != nil || stB2 != TokenResolveActive || gotB2.ID != bob.ID {
			t.Fatalf("Process B rejected other device tok2: got=%+v status=%v err=%v", gotB2, stB2, errB2)
		}
	})

	// Subtest 3: In-flight read interleaved with logout (both ephemeral GoCache path and remembered DB path) ->
	// deleted GoCache key is NEVER recreated and tok1 stays permanently rejected while tok2 stays valid!
	t.Run("InFlightReadInterleavedWithLogout_NeverRecreatesDeletedCacheKey", func(t *testing.T) {
		// Direct unit check on GoCache SetKeepExpiration / ReplaceKeepExpiration: never recreate deleted key!
		directCache := cache.NewGoCache[string](72*time.Hour, time.Hour)
		directCache.Set("k1", "v1", time.Hour)
		directCache.Delete("k1")
		if directCache.ReplaceKeepExpiration("k1", "v1") {
			t.Fatal("ReplaceKeepExpiration must return false for deleted key")
		}
		directCache.SetKeepExpiration("k1", "v1")
		if _, exists := directCache.Get("k1"); exists {
			t.Fatal("SetKeepExpiration recreated a deleted key in GoCache")
		}

		dbPath := filepath.Join(t.TempDir(), "inflight_logout.db")
		db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{NamingStrategy: schema.NamingStrategy{SingularTable: true}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if s, err := db.DB(); err == nil {
				_ = s.Close()
			}
		})
		if err := db.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
			t.Fatal(err)
		}

		carol := models.User{Username: "carol_inflight", Password: "h", Name: "Carol", Role: 2, Status: 1, Token: "btoken_carol_inflight_0000000001"}
		if err := db.Create(&carol).Error; err != nil {
			t.Fatal(err)
		}

		// Case A: Ephemeral (non-remembered) in-flight DB user lookup interleaved with logout!
		userCache := cache.NewGoCache[models.User](time.Minute, time.Hour)
		cCache := cache.NewGoCache[string](72*time.Hour, 48*time.Hour)
		guard := NewTokenGuard()

		epTok1, _ := guard.BuildEphemeralToken()
		epTok2, _ := guard.BuildEphemeralToken()
		cCache.Set(epTok1, carol.Token, SessionDefaultTTL)
		cCache.Set(epTok2, carol.Token, SessionDefaultTTL)

		dbLoaded := make(chan struct{})
		release := make(chan struct{})
		var once sync.Once
		restoreDBHook := guard.SetAfterDBLookupHookForTest(func(bToken string) {
			if bToken == carol.Token {
				once.Do(func() { close(dbLoaded) })
				<-release
			}
		})

		resCh := make(chan TokenResolveStatus, 1)
		go func() {
			_, st, _ := guard.ResolveSession(db, userCache, cCache, epTok1, loadFrom(db))
			resCh <- st
		}()
		<-dbLoaded

		// Logout epTok1 while Request 1 is paused before cache backfill.
		_ = guard.RevokeClientSession(cCache, epTok1)
		close(release)
		restoreDBHook()

		if st := <-resCh; st != TokenResolveInvalid {
			t.Fatalf("expected paused ephemeral read to fail with TokenResolveInvalid after logout, got %v", st)
		}
		if _, resurrected := cCache.Get(epTok1); resurrected {
			t.Fatal("in-flight read recreated deleted epTok1 in GoCache")
		}
		// Even if local fence were later pruned, key is absent from GoCache so epTok1 stays permanently dead!
		guard.mu.Lock()
		delete(guard.cTokenRevokedAt, epTok1)
		guard.mu.Unlock()
		if _, stAfter, _ := guard.ResolveSession(db, userCache, cCache, epTok1, loadFrom(db)); stAfter != TokenResolveInvalid {
			t.Fatalf("epTok1 resurrected after local fence cleared: status=%v", stAfter)
		}
		// epTok2 (other device) stays valid!
		if got2, st2, err2 := guard.ResolveSession(db, userCache, cCache, epTok2, loadFrom(db)); err2 != nil || st2 != TokenResolveActive || got2.ID != carol.ID {
			t.Fatalf("epTok2 broke after epTok1 logout: got=%+v status=%v err=%v", got2, st2, err2)
		}

		// Case B: Remembered (rm_) in-flight session lookup interleaved with logout!
		rmTok1, _ := BuildRememberToken()
		rmTok2, _ := BuildRememberToken()
		for _, tok := range []string{rmTok1, rmTok2} {
			if err := models.CreateUserSession(db, &models.UserSession{
				TokenHash:  models.HashSessionToken(tok),
				UserID:     carol.ID,
				BToken:     carol.Token,
				RememberMe: true,
				ExpiresAt:  time.Now().Add(RememberSessionTTL),
			}); err != nil {
				t.Fatal(err)
			}
			cCache.Set(tok, carol.Token, SessionCacheMaxTTL)
		}

		sessLoaded := make(chan struct{})
		releaseSess := make(chan struct{})
		var sessOnce sync.Once
		restoreSessHook := guard.SetAfterSessionLookupHookForTest(func(cToken string) {
			if cToken == rmTok1 {
				sessOnce.Do(func() { close(sessLoaded) })
				<-releaseSess
			}
		})

		rmResCh := make(chan TokenResolveStatus, 1)
		go func() {
			_, st, _ := guard.ResolveSession(db, userCache, cCache, rmTok1, loadFrom(db))
			rmResCh <- st
		}()
		<-sessLoaded

		if err := models.DeleteUserSessionByToken(db, rmTok1); err != nil {
			t.Fatal(err)
		}
		_ = guard.RevokeClientSession(cCache, rmTok1)
		close(releaseSess)
		restoreSessHook()

		if st := <-rmResCh; st != TokenResolveInvalid {
			t.Fatalf("expected paused remembered read to reject after logout, got %v", st)
		}
		if _, resurrected := cCache.Get(rmTok1); resurrected {
			t.Fatal("in-flight remembered read recreated deleted rmTok1 in GoCache")
		}
		// Clear local fence and re-verify: authoritative DB has no row so rmTok1 stays permanently rejected!
		guard.mu.Lock()
		delete(guard.cTokenRevokedAt, rmTok1)
		guard.mu.Unlock()
		if _, stAfter, _ := guard.ResolveSession(db, userCache, cCache, rmTok1, loadFrom(db)); stAfter != TokenResolveInvalid {
			t.Fatalf("rmTok1 resurrected after local fence cleared: status=%v", stAfter)
		}
		if got2, st2, err2 := guard.ResolveSession(db, userCache, cCache, rmTok2, loadFrom(db)); err2 != nil || st2 != TokenResolveActive || got2.ID != carol.ID {
			t.Fatalf("rmTok2 broke after rmTok1 logout: got=%+v status=%v err=%v", got2, st2, err2)
		}
	})
}

func TestSlidingRenewalCASAndConditionalExpiryDelete(t *testing.T) {
	loadFrom := func(db *gorm.DB) func(string) (models.User, error) {
		return func(tok string) (models.User, error) {
			var u models.User
			err := db.Where("token = ?", tok).First(&u).Error
			return u, err
		}
	}

	openSQLite := func(t *testing.T, name string) *gorm.DB {
		t.Helper()
		db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), name)), &gorm.Config{
			NamingStrategy: schema.NamingStrategy{SingularTable: true},
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := db.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
			t.Fatal(err)
		}
		sqlDB, err := db.DB()
		if err != nil {
			t.Fatal(err)
		}
		sqlDB.SetMaxOpenConns(1)
		t.Cleanup(func() { _ = sqlDB.Close() })
		return db
	}

	// Subtest 1: Concurrent simultaneous CAS renewals -> exactly one CAS succeeds,
	// losers re-read authoritative DB expires_at and never fail or overwrite with a stale guess.
	t.Run("ConcurrentSimultaneousRenewals_SingleCASWriteAndAuthoritativeExpiry", func(t *testing.T) {
		db := openSQLite(t, "cas_concurrent.db")
		alice := models.User{Username: "alice_cas", Password: "h", Name: "Alice CAS", Role: 2, Status: 1, Token: "btoken_cas_000000000000000000001"}
		if err := db.Create(&alice).Error; err != nil {
			t.Fatal(err)
		}

		oldExpiry := models.NormalizeSessionExpiry(time.Now().Add(10 * 24 * time.Hour))
		tok, _ := BuildRememberToken()
		if err := models.CreateUserSession(db, &models.UserSession{
			TokenHash:  models.HashSessionToken(tok),
			UserID:     alice.ID,
			BToken:     alice.Token,
			RememberMe: true,
			ExpiresAt:  oldExpiry,
		}); err != nil {
			t.Fatal(err)
		}

		// Direct CAS concurrency check: 6 goroutines race ExtendUserSessionExpiryCAS with the same expected oldExpiry.
		const workers = 6
		start := make(chan struct{})
		wins := make([]bool, workers)
		errs := make([]error, workers)
		casNow := time.Now()
		var wg sync.WaitGroup
		for i := 0; i < workers; i++ {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				<-start
				ttl := RememberSessionTTL + time.Duration(idx+1)*time.Minute
				wins[idx], _, errs[idx] = models.ExtendUserSessionExpiryCAS(db, models.HashSessionToken(tok), alice.ID, alice.Token, oldExpiry, func() time.Time { return casNow }, ttl)
			}(i)
		}
		close(start)
		wg.Wait()

		winCount := 0
		for i := 0; i < workers; i++ {
			if errs[i] != nil {
				t.Fatalf("worker %d CAS error: %v", i, errs[i])
			}
			if wins[i] {
				winCount++
			}
		}
		if winCount != 1 {
			t.Fatalf("expected exactly 1 CAS winner across %d concurrent renewals, got %d", workers, winCount)
		}

		// Now test ResolveSession when a concurrent renewal happens right before CAS (RowsAffected == 0 -> re-read authoritative expires_at!).
		agedExpiry := models.NormalizeSessionExpiry(time.Now().Add(5 * 24 * time.Hour))
		if err := db.Model(&models.UserSession{}).Where("token_hash = ?", models.HashSessionToken(tok)).Update("expires_at", agedExpiry).Error; err != nil {
			t.Fatal(err)
		}
		peerNow := models.NormalizeSessionExpiry(time.Now())
		peerTTL := 20 * 24 * time.Hour
		authoritativeExpiry := models.NormalizeSessionExpiry(peerNow.Add(peerTTL))

		userCache := cache.NewGoCache[models.User](time.Minute, time.Hour)
		cCache := cache.NewGoCache[string](72*time.Hour, 48*time.Hour)
		guard := NewTokenGuard()
		restoreHook := guard.SetBeforeSessionRenewHookForTest(func(cToken string) {
			if cToken == tok {
				// Simulate a peer winning the CAS first with authoritativeExpiry.
				_, _, _ = models.ExtendUserSessionExpiryCAS(db, models.HashSessionToken(tok), alice.ID, alice.Token, agedExpiry, func() time.Time { return peerNow }, peerTTL)
			}
		})
		defer restoreHook()

		got, st, err := guard.ResolveSession(db, userCache, cCache, tok, loadFrom(db))
		if err != nil || st != TokenResolveActive || got.ID != alice.ID {
			t.Fatalf("ResolveSession after concurrent peer renewal failed: got=%+v status=%v err=%v", got, st, err)
		}
		persisted, err := models.FindUserSessionByToken(db, tok)
		if err != nil {
			t.Fatal(err)
		}
		if !persisted.ExpiresAt.Equal(authoritativeExpiry) {
			t.Fatalf("losing CAS overwrote peer's authoritative expiry %v with %v", authoritativeExpiry, persisted.ExpiresAt)
		}
	})

	// Subtest 2: Expiry-vs-renewal interleaving -> an expired reader running conditional delete
	// MUST NEVER delete a row that another goroutine concurrently renewed!
	t.Run("ExpiryVsRenewalInterleaving_ConditionalDeletePreservesRenewedRow", func(t *testing.T) {
		db := openSQLite(t, "expiry_vs_renewal.db")
		bob := models.User{Username: "bob_exp_race", Password: "h", Name: "Bob Exp", Role: 2, Status: 1, Token: "btoken_bob_exp_race_000000000001"}
		if err := db.Create(&bob).Error; err != nil {
			t.Fatal(err)
		}

		expiredAt := models.NormalizeSessionExpiry(time.Now().Add(-5 * time.Second))
		renewedAt := models.NormalizeSessionExpiry(time.Now().Add(RememberSessionTTL))
		tok, _ := BuildRememberToken()
		if err := models.CreateUserSession(db, &models.UserSession{
			TokenHash:  models.HashSessionToken(tok),
			UserID:     bob.ID,
			BToken:     bob.Token,
			RememberMe: true,
			ExpiresAt:  expiredAt,
		}); err != nil {
			t.Fatal(err)
		}

		userCache := cache.NewGoCache[models.User](time.Minute, time.Hour)
		cCache := cache.NewGoCache[string](72*time.Hour, 48*time.Hour)
		guard := NewTokenGuard()

		restoreExpHook := guard.SetBeforeExpiredDeleteHookForTest(func(cToken string) {
			if cToken == tok {
				// Simulate a concurrent renewal updating expires_at into the future right before expired cleanup runs!
				if err := db.Model(&models.UserSession{}).
					Where("token_hash = ?", models.HashSessionToken(tok)).
					Update("expires_at", renewedAt).Error; err != nil {
					t.Errorf("concurrent renewal update failed: %v", err)
				}
			}
		})
		defer restoreExpHook()

		got, st, err := guard.ResolveSession(db, userCache, cCache, tok, loadFrom(db))
		if err != nil || st != TokenResolveActive || got.ID != bob.ID {
			t.Fatalf("expected renewed session to survive expiry-vs-renewal race, got user=%+v status=%v err=%v", got, st, err)
		}
		persisted, err := models.FindUserSessionByToken(db, tok)
		if err != nil {
			t.Fatalf("conditional expiry delete wiped concurrently renewed row: %v", err)
		}
		if !persisted.ExpiresAt.Equal(renewedAt) {
			t.Fatalf("expected renewed expiry %v, got %v", renewedAt, persisted.ExpiresAt)
		}
	})

	// Subtest 3: Renewal-vs-revocation interleaving -> logout deletes the row right before CAS runs ->
	// CAS affects 0 rows -> re-read finds ErrRecordNotFound -> request is REJECTED and fenced!
	t.Run("RenewalVsRevocationInterleaving_RejectsAndFencesWhenRowDeleted", func(t *testing.T) {
		db := openSQLite(t, "renewal_vs_revoke.db")
		carol := models.User{Username: "carol_ren_rev", Password: "h", Name: "Carol", Role: 2, Status: 1, Token: "btoken_carol_ren_rev_00000000001"}
		if err := db.Create(&carol).Error; err != nil {
			t.Fatal(err)
		}

		agedExpiry := models.NormalizeSessionExpiry(time.Now().Add(10 * 24 * time.Hour))
		tok, _ := BuildRememberToken()
		if err := models.CreateUserSession(db, &models.UserSession{
			TokenHash:  models.HashSessionToken(tok),
			UserID:     carol.ID,
			BToken:     carol.Token,
			RememberMe: true,
			ExpiresAt:  agedExpiry,
		}); err != nil {
			t.Fatal(err)
		}

		userCache := cache.NewGoCache[models.User](time.Minute, time.Hour)
		cCache := cache.NewGoCache[string](72*time.Hour, 48*time.Hour)
		guard := NewTokenGuard()

		restoreRenewHook := guard.SetBeforeSessionRenewHookForTest(func(cToken string) {
			if cToken == tok {
				// Simulate concurrent logout on another process deleting the user_session row right before CAS!
				if err := models.DeleteUserSessionByToken(db, tok); err != nil {
					t.Errorf("concurrent logout delete failed: %v", err)
				}
			}
		})
		defer restoreRenewHook()

		_, st, err := guard.ResolveSession(db, userCache, cCache, tok, loadFrom(db))
		if err != nil || st != TokenResolveInvalid {
			t.Fatalf("expected TokenResolveInvalid when session was revoked before CAS renewal, got status=%v err=%v", st, err)
		}
		if _, cached := cCache.Get(tok); cached {
			t.Fatal("revoked token must not be cached after CAS renewal lost to revocation")
		}
	})
}

func TestRememberedSessionSurvivesRestartWithPersistentRedis(t *testing.T) {
	_, addr := startMiniRESPServer(t)

	dbPath := filepath.Join(t.TempDir(), "redis_restart_semantics.db")
	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{NamingStrategy: schema.NamingStrategy{SingularTable: true}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s, err := db.DB(); err == nil {
			_ = s.Close()
		}
	})
	if err := db.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
		t.Fatal(err)
	}

	rdb := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() { _ = rdb.Close() })

	userCache := cache.NewRedisCache[models.User](rdb, "restart_sem:UserToken", time.Minute, 0)
	cCache := cache.NewRedisCache[string](rdb, "restart_sem:CUserToken", 72*time.Hour, 0)

	loadFromDB := func(tok string) (models.User, error) {
		var u models.User
		err := db.Where("token = ?", tok).First(&u).Error
		return u, err
	}

	dave := models.User{Username: "dave_redis_restart", Password: "h", Name: "Dave", Role: 2, Status: 1, Token: "btoken_dave_redis_restart_000001"}
	if err := db.Create(&dave).Error; err != nil {
		t.Fatal(err)
	}

	// Process Boot 1 issues both an ephemeral (remember=false) token and a remembered (remember=true) token.
	boot1Guard := NewTokenGuard()
	stop := boot1Guard.StartBootLiveness(cCache, 0, 0)
	defer stop()
	ephemeralTok, err := boot1Guard.BuildEphemeralToken()
	if err != nil {
		t.Fatal(err)
	}
	rememberedTok, err := BuildRememberToken()
	if err != nil {
		t.Fatal(err)
	}

	cCache.Set(ephemeralTok, dave.Token, SessionDefaultTTL)
	if err := models.CreateUserSession(db, &models.UserSession{
		TokenHash:  models.HashSessionToken(rememberedTok),
		UserID:     dave.ID,
		BToken:     dave.Token,
		RememberMe: true,
		ExpiresAt:  time.Now().Add(RememberSessionTTL),
	}); err != nil {
		t.Fatal(err)
	}
	cCache.Set(rememberedTok, dave.Token, SessionCacheMaxTTL)

	// Before restart: BOTH tokens are valid on Boot 1.
	if got, st, err := boot1Guard.ResolveSession(db, userCache, cCache, ephemeralTok, loadFromDB); err != nil || st != TokenResolveActive || got.ID != dave.ID {
		t.Fatalf("Boot 1 rejected valid ephemeral token: got=%+v status=%v err=%v", got, st, err)
	}
	if got, st, err := boot1Guard.ResolveSession(db, userCache, cCache, rememberedTok, loadFromDB); err != nil || st != TokenResolveActive || got.ID != dave.ID {
		t.Fatalf("Boot 1 rejected valid remembered token: got=%+v status=%v err=%v", got, st, err)
	}

	// Simulate server restart while Redis PERSISTS all keys intact (new TokenGuard = new bootID).
	if err := rdb.Del(context.Background(), cCache.BootLeaseKey(boot1Guard.CurrentBootID())).Err(); err != nil {
		t.Fatal(err)
	}
	boot2Guard := NewTokenGuard()
	if _, stillInRedis := cCache.Get(ephemeralTok); !stillInRedis {
		t.Fatal("precondition: expected persistent Redis to still hold ephemeral token across server restart")
	}

	// Without a retirement marker the restarted process denies access with a retryable result.
	if _, st, err := boot2Guard.ResolveSession(db, userCache, cCache, ephemeralTok, loadFromDB); err == nil || st != TokenResolveTransientError {
		t.Fatalf("non-remembered ephemeral token survived server restart under persistent Redis: status=%v err=%v", st, err)
	}
	if _, leftInRedis := cCache.Get(ephemeralTok); !leftInRedis {
		t.Fatal("expected Boot 2 to preserve the mapping until its TTL without confirmation of retirement")
	}
	// - remember=true (rememberedTok) MUST stay valid across server restart!
	if got, st, err := boot2Guard.ResolveSession(db, userCache, cCache, rememberedTok, loadFromDB); err != nil || st != TokenResolveActive || got.ID != dave.ID {
		t.Fatalf("remembered token failed after server restart under persistent Redis: got=%+v status=%v err=%v", got, st, err)
	}
}

func TestSharedRedisMultiInstanceEphemeralRoutingAndShutdown(t *testing.T) {
	srv, addr := startMiniRESPServer(t)

	dbPath := filepath.Join(t.TempDir(), "multi_inst_ephemeral.db")
	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{NamingStrategy: schema.NamingStrategy{SingularTable: true}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s, err := db.DB(); err == nil {
			_ = s.Close()
		}
	})
	if err := db.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
		t.Fatal(err)
	}

	rdbA := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	rdbB := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() {
		_ = rdbA.Close()
		_ = rdbB.Close()
	})

	userCacheA := cache.NewRedisCache[models.User](rdbA, "multi_inst:UserToken", time.Minute, 0)
	cCacheA := cache.NewRedisCache[string](rdbA, "multi_inst:CUserToken", 72*time.Hour, 0)
	userCacheB := cache.NewRedisCache[models.User](rdbB, "multi_inst:UserToken", time.Minute, 0)
	cCacheB := cache.NewRedisCache[string](rdbB, "multi_inst:CUserToken", 72*time.Hour, 0)

	loadFromDB := func(tok string) (models.User, error) {
		var u models.User
		err := db.Where("token = ?", tok).First(&u).Error
		return u, err
	}

	eva := models.User{Username: "eva_multi_inst", Password: "h", Name: "Eva", Role: 2, Status: 1, Token: "btoken_eva_multi_inst_0000000001"}
	if err := db.Create(&eva).Error; err != nil {
		t.Fatal(err)
	}

	// Start two live peer instances (A and B) sharing the same Redis namespace.
	instA := NewTokenGuard()
	stopA := instA.StartBootLiveness(cCacheA, 10*time.Second, 2*time.Second)
	defer stopA()

	instB := NewTokenGuard()
	stopB := instB.StartBootLiveness(cCacheB, 10*time.Second, 2*time.Second)
	defer stopB()

	epTok, err := instA.BuildEphemeralToken()
	if err != nil {
		t.Fatal(err)
	}
	cCacheA.Set(epTok, eva.Token, SessionDefaultTTL)

	// 1. Live routing A -> B -> A MUST succeed on BOTH instances and MUST NOT delete the shared Redis key!
	if got, st, err := instA.ResolveSession(db, userCacheA, cCacheA, epTok, loadFromDB); err != nil || st != TokenResolveActive || got.ID != eva.ID {
		t.Fatalf("live Instance A rejected its own ephemeral token: got=%+v status=%v err=%v", got, st, err)
	}
	if got, st, err := instB.ResolveSession(db, userCacheB, cCacheB, epTok, loadFromDB); err != nil || st != TokenResolveActive || got.ID != eva.ID {
		t.Fatalf("live Instance B rejected live Instance A's ephemeral token: got=%+v status=%v err=%v", got, st, err)
	}
	if _, stillInRedis := cCacheA.Get(epTok); !stillInRedis {
		t.Fatal("live Instance B erroneously deleted Instance A's shared ephemeral key from Redis")
	}
	if got, st, err := instA.ResolveSession(db, userCacheA, cCacheA, epTok, loadFromDB); err != nil || st != TokenResolveActive || got.ID != eva.ID {
		t.Fatalf("live Instance A failed after routing through Instance B: got=%+v status=%v err=%v", got, st, err)
	}

	// 2. Instance A shuts down gracefully and confirms retirement for peers and its replacement.
	// Also verify the boot lease NEVER lived inside CUserToken hash.
	if _, inHash, err := cCacheB.GetErr(cCacheA.BootLeaseKey(instA.CurrentBootID())); err != nil || inHash {
		t.Fatalf("boot lease must NEVER be stored inside CUserToken hash: inHash=%v err=%v", inHash, err)
	}
	bootA := instA.CurrentBootID()
	if state, err := cCacheB.GetBootLease(bootA); err != nil || state != cache.BootLeaseActive {
		t.Fatalf("expected Instance A lease to be active before shutdown: state=%v err=%v", state, err)
	}
	if err := cCacheA.SetBootLease(bootA, 10*time.Second); err != nil {
		t.Fatal(err)
	}
	if _, st, err := instB.ResolveSession(db, userCacheB, cCacheB, epTok, loadFromDB); err != nil || st != TokenResolveActive {
		t.Fatalf("peer rejected the session after a normal renewal: status=%v err=%v", st, err)
	}
	renewalStarted := make(chan struct{})
	finishRenewal := make(chan struct{})
	renewalResult := make(chan error, 1)
	go func() {
		close(renewalStarted)
		<-finishRenewal
		refreshed, err := cCacheA.RefreshBootIdentity(bootA, bootIdentityTTL)
		if err != nil || refreshed {
			renewalResult <- fmt.Errorf("late identity refresh: refreshed=%v err=%v", refreshed, err)
			return
		}
		renewalResult <- cCacheA.SetBootLease(bootA, 10*time.Second)
	}()
	<-renewalStarted
	stopA()
	close(finishRenewal)
	if err := <-renewalResult; err != nil {
		t.Fatal(err)
	}
	if state, err := cCacheB.GetBootLease(bootA); err != nil || state != cache.BootLeaseRetired {
		t.Fatalf("expected Instance A boot to remain retired after the pending renewal: state=%v err=%v", state, err)
	}
	if _, st, err := instB.ResolveSession(db, userCacheB, cCacheB, epTok, loadFromDB); err != nil || st != TokenResolveInvalid {
		t.Fatalf("Instance B accepted ephemeral token after Instance A shut down: status=%v err=%v", st, err)
	}
	if _, leftInRedis := cCacheB.Get(epTok); leftInRedis {
		t.Fatal("expected stale ephemeral token to be deleted after issuing instance shut down")
	}

	// Simulate restarted Instance A (fresh TokenGuard with new boot ID) even if key were still present in Redis.
	cCacheA.Set(epTok, eva.Token, SessionDefaultTTL)
	restartedA := NewTokenGuard()
	stopRestartedA := restartedA.StartBootLiveness(cCacheA, 10*time.Second, 2*time.Second)
	defer stopRestartedA()
	if _, st, err := restartedA.ResolveSession(db, userCacheA, cCacheA, epTok, loadFromDB); err != nil || st != TokenResolveInvalid {
		t.Fatalf("restarted Instance A accepted pre-restart ephemeral token: status=%v err=%v", st, err)
	}
	cCacheA.Set(epTok, eva.Token, SessionDefaultTTL)
	restartedPeer := NewTokenGuard()
	if _, st, err := restartedPeer.ResolveSession(db, userCacheB, cCacheB, epTok, loadFromDB); err != nil || st != TokenResolveInvalid {
		t.Fatalf("restarted peer accepted a token from a retired boot: status=%v err=%v", st, err)
	}

	// 3. Rotating a live boot retires the old ID and publishes the new lease.
	beforeRotation, err := restartedA.BuildEphemeralToken()
	if err != nil {
		t.Fatal(err)
	}
	cCacheA.Set(beforeRotation, eva.Token, SessionDefaultTTL)
	restartedA.RotateBootID()
	if _, st, err := instB.ResolveSession(db, userCacheB, cCacheB, beforeRotation, loadFromDB); err != nil || st != TokenResolveInvalid {
		t.Fatalf("peer accepted a token from a rotated boot: status=%v err=%v", st, err)
	}
	if state, err := cCacheB.GetBootLease(restartedA.CurrentBootID()); err != nil || state != cache.BootLeaseActive {
		t.Fatalf("peer could not see the new boot lease after rotation: state=%v err=%v", state, err)
	}
	srv.AdvanceClock(SessionDefaultTTL)
	if state, err := cCacheB.GetBootLease(bootA); err != nil || state != cache.BootLeaseRetired {
		t.Fatalf("retirement must outlast temporary sessions: state=%v err=%v", state, err)
	}
	for _, lostKey := range []string{"identity", "heartbeat", "session mapping"} {
		t.Run(lostKey, func(t *testing.T) {
			issuer := NewTokenGuard()
			stop := issuer.StartBootLiveness(cCacheA, time.Minute, 20*time.Second)
			defer stop()
			boot := issuer.CurrentBootID()
			token, err := issuer.BuildEphemeralToken()
			if err != nil {
				t.Fatal(err)
			}
			key := cCacheA.HashKey
			want := TokenResolveInvalid
			switch lostKey {
			case "identity":
				key = cCacheA.BootIdentityKey(boot)
				want = TokenResolveTransientError
			case "heartbeat":
				key = cCacheA.BootLeaseKey(boot)
			}
			cCacheA.Set(token, eva.Token, SessionDefaultTTL)
			stop()
			if state, err := cCacheA.GetBootLease(boot); err != nil || state != cache.BootLeaseRetired {
				t.Fatalf("precondition: boot retirement must be confirmed: state=%v err=%v", state, err)
			}
			if removed, err := rdbA.Del(context.Background(), key).Result(); err != nil || removed != 1 {
				t.Fatalf("precondition: exactly one key must be lost: removed=%d err=%v", removed, err)
			}
			for _, afterRenewal := range []bool{false, true} {
				if afterRenewal {
					if refreshed, err := cCacheA.RefreshBootIdentity(boot, bootIdentityTTL); err != nil || refreshed {
						t.Fatalf("late refresh recreated or changed the identity: refreshed=%v err=%v", refreshed, err)
					}
					if err := cCacheA.SetBootLease(boot, time.Minute); err != nil {
						t.Fatal(err)
					}
				}
				for _, peer := range []*TokenGuard{instB, NewTokenGuard()} {
					if lostKey == "heartbeat" {
						// Each resolver must check retirement against a still-present mapping.
						cCacheA.Set(token, eva.Token, SessionDefaultTTL)
					}
					got, status, err := peer.ResolveSession(db, userCacheB, cCacheB, token, loadFromDB)
					if status != want || got.ID != 0 || (err != nil) != (want == TokenResolveTransientError) {
						t.Fatalf("expected denial after losing %s (after renewal: %v): status=%v err=%v", lostKey, afterRenewal, status, err)
					}
				}
			}
		})
	}
}

func refreshBootLeaseForTest(issuer *TokenGuard) {
	issuer.bootLivenessMu.Lock()
	defer issuer.bootLivenessMu.Unlock()
	issuer.refreshBootLeaseLocked()
}

func TestSharedBootRegistrationAbandonsUnknownAndEvictedIdentities(t *testing.T) {
	srv, addr := startMiniRESPServer(t)
	srv.AdvanceClock(0)
	rdb := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() { _ = rdb.Close() })
	clientCache := cache.NewRedisCache[string](rdb, "boot_registration:CUserToken", time.Hour, 0)
	issuer := NewTokenGuard()
	first := issuer.CurrentBootID()
	srv.mu.Lock()
	srv.dropSetReplyKey = clientCache.BootIdentityKey(first)
	srv.mu.Unlock()
	stop := issuer.StartBootLiveness(clientCache, time.Minute, 20*time.Second)
	defer stop()
	const lostReplies = 6
	abandoned := []string{first}
	for i := 1; i < lostReplies; i++ {
		srv.AdvanceClock(DefaultBootLivenessRefresh)
		next := issuer.CurrentBootID()
		srv.mu.Lock()
		srv.dropSetReplyKey = clientCache.BootIdentityKey(next)
		srv.mu.Unlock()
		abandoned = append(abandoned, next)
		refreshBootLeaseForTest(issuer)
	}

	// Each accepted SET lost its reply. Its TTL was applied and the ID was never retried.
	srv.mu.Lock()
	attempts := srv.dropSetAttempts
	srv.dropSetReplyKey = ""
	srv.mu.Unlock()
	if attempts != lostReplies {
		t.Fatalf("expected one SET per ambiguous registration: attempts=%d", attempts)
	}
	current := issuer.CurrentBootID()
	if state, err := clientCache.GetBootLease(current); err != nil || state != cache.BootLeaseMissing {
		t.Fatalf("unregistered boot reported a usable lease: state=%v err=%v", state, err)
	}
	srv.AdvanceClock(bootIdentityTTL - (lostReplies-1)*DefaultBootLivenessRefresh - time.Millisecond)
	for _, boot := range abandoned {
		if boot == current {
			t.Fatal("an ambiguous registration must abandon the attempted boot identity")
		}
		if state, err := clientCache.GetBootLease(boot); err != nil || state != cache.BootLeaseIdle {
			t.Fatalf("abandoned identity must have no heartbeat: state=%v err=%v", state, err)
		}
		srv.AdvanceClock(time.Millisecond)
		if state, err := clientCache.GetBootLease(boot); err != nil || state != cache.BootLeaseMissing {
			t.Fatalf("abandoned identity must expire at its original deadline: state=%v err=%v", state, err)
		}
		srv.AdvanceClock(DefaultBootLivenessRefresh - time.Millisecond)
	}
	refreshBootLeaseForTest(issuer)
	if issuer.CurrentBootID() != current {
		t.Fatal("successful registration must publish the new ID")
	}
	currentKey := clientCache.BootIdentityKey(current)
	srv.SetGetError(currentKey, "LOADING temporary read failure")
	refreshBootLeaseForTest(issuer)
	if issuer.CurrentBootID() != current {
		t.Fatal("a transient read failure must preserve the registered ID")
	}
	srv.SetGetError(currentKey, "")
	if err := rdb.Del(context.Background(), currentKey).Err(); err != nil {
		t.Fatal(err)
	}
	refreshBootLeaseForTest(issuer)
	replacement := issuer.CurrentBootID()
	if replacement == current || replacement == first {
		t.Fatal("issuer must register a fresh ID after losing its identity")
	}
	if state, err := clientCache.GetBootLease(current); err != nil || state != cache.BootLeaseMissing {
		t.Fatalf("refresh recreated the lost identity: state=%v err=%v", state, err)
	}
	if state, err := clientCache.GetBootLease(replacement); err != nil || state != cache.BootLeaseActive {
		t.Fatalf("replacement identity did not become active: state=%v err=%v", state, err)
	}
}

func TestSharedBootIdentityStaysLiveWhileRenewed(t *testing.T) {
	srv, addr := startMiniRESPServer(t)
	srv.AdvanceClock(0)
	rdb := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() { _ = rdb.Close() })
	clientCache := cache.NewRedisCache[string](rdb, "boot_recovery:CUserToken", time.Hour, 0)
	userCache := cache.NewRedisCache[models.User](rdb, "boot_recovery:UserToken", time.Minute, 0)
	issuer, peer := NewTokenGuard(), NewTokenGuard()
	stop := issuer.StartBootLiveness(clientCache, 0, 0)
	defer stop()
	boot := issuer.CurrentBootID()
	user := models.User{BaseModel: models.BaseModel{ID: 1}, Username: "fixture", Token: "fixture_user", Status: 1}
	loadUser := func(token string) (models.User, error) {
		if token != user.Token {
			return models.User{}, gorm.ErrRecordNotFound
		}
		return user, nil
	}
	issue := func() string {
		t.Helper()
		token, err := issuer.BuildEphemeralToken()
		if err != nil {
			t.Fatal(err)
		}
		clientCache.Set(token, user.Token, SessionDefaultTTL)
		return token
	}
	requireSession := func(guard *TokenGuard, token string, want TokenResolveStatus) {
		t.Helper()
		got, status, err := guard.ResolveSession(nil, userCache, clientCache, token, loadUser)
		if status != want || (got.ID == user.ID) != (want == TokenResolveActive) || (err != nil) != (want == TokenResolveTransientError) {
			t.Fatalf("resolve status=%v err=%v, want=%v", status, err, want)
		}
	}
	firstToken := issue()
	for elapsed := DefaultBootLivenessRefresh; elapsed <= 3*bootIdentityTTL; elapsed += DefaultBootLivenessRefresh {
		srv.AdvanceClock(DefaultBootLivenessRefresh)
		refreshBootLeaseForTest(issuer)
		if issuer.CurrentBootID() != boot {
			t.Fatalf("healthy boot rotated after %s", elapsed)
		}
		requireSession(peer, firstToken, TokenResolveActive)
	}
	requireSession(peer, issue(), TokenResolveActive)

	identityKey := clientCache.BootIdentityKey(boot)
	srv.SetStringWriteError(identityKey, "fixture identity refresh denied")
	srv.AdvanceClock(DefaultBootLivenessTTL)
	refreshBootLeaseForTest(issuer)
	requireSession(peer, firstToken, TokenResolveTransientError)
	requireSession(issuer, firstToken, TokenResolveActive)
	srv.SetStringWriteError(identityKey, "")
	refreshBootLeaseForTest(issuer)
	requireSession(peer, firstToken, TokenResolveActive)

	// An outage longer than the identity TTL must fence the old boot as well as its heartbeat.
	srv.SetGetError(identityKey, "fixture connection unavailable")
	srv.AdvanceClock(bootIdentityTTL)
	refreshBootLeaseForTest(issuer)
	if issuer.CurrentBootID() != boot {
		t.Fatal("a Redis error must not be treated as confirmed identity loss")
	}
	requireSession(issuer, firstToken, TokenResolveTransientError)
	srv.SetGetError(identityKey, "")
	refreshBootLeaseForTest(issuer)
	if issuer.CurrentBootID() == boot {
		t.Fatal("an expired identity must be replaced")
	}
	requireSession(issuer, firstToken, TokenResolveTransientError)
	requireSession(peer, firstToken, TokenResolveTransientError)
	requireSession(peer, issue(), TokenResolveActive)
}

func TestSharedRedisTemporarySessionWindowWithoutRetirement(t *testing.T) {
	for _, mode := range []string{"abrupt_exit", "retirement_write_fails"} {
		t.Run(mode, func(t *testing.T) {
			srv, addr := startMiniRESPServer(t)
			srv.AdvanceClock(0)
			rdb := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2, ContextTimeoutEnabled: true})
			t.Cleanup(func() { _ = rdb.Close() })
			clientCache := cache.NewRedisCache[string](rdb, "shutdown:CUserToken", time.Hour, 0)
			userCache := cache.NewRedisCache[models.User](rdb, "shutdown:UserToken", time.Minute, 0)
			issuer := NewTokenGuard()
			boot := issuer.CurrentBootID()
			token, err := issuer.BuildEphemeralToken()
			if err != nil {
				t.Fatal(err)
			}
			user := models.User{BaseModel: models.BaseModel{ID: 1}, Username: "fixture_shutdown_user", Token: "fixture_shutdown_btoken", Status: 1}
			clientCache.Set(token, user.Token, SessionDefaultTTL)
			loadUser := func(credential string) (models.User, error) {
				if credential != user.Token {
					return models.User{}, gorm.ErrRecordNotFound
				}
				return user, nil
			}

			const leaseAge = 8 * time.Second
			if mode == "abrupt_exit" {
				// Model the last successful renewal. A crashed issuer cannot publish retirement.
				if err := clientCache.RegisterBoot(boot, bootIdentityTTL); err != nil {
					t.Fatal(err)
				}
				if err := clientCache.SetBootLease(boot, DefaultBootLivenessTTL); err != nil {
					t.Fatal(err)
				}
				srv.AdvanceClock(leaseAge)
			} else {
				stop := issuer.StartBootLiveness(clientCache, 0, 0)
				defer stop()
				heartbeatStopped := issuer.bootLivenessStop
				srv.AdvanceClock(leaseAge)
				leaseKey := clientCache.BootIdentityKey(boot)
				srv.SetStringWriteError(leaseKey, "fixture error: "+token+" "+user.Token+" "+user.Username)
				var logs bytes.Buffer
				writer := log.Writer()
				log.SetOutput(&logs)
				stop()
				log.SetOutput(writer)
				select {
				case <-heartbeatStopped:
				default:
					t.Fatal("shutdown did not signal the heartbeat to stop")
				}
				srv.SetStringWriteError(leaseKey, "")
				warning := logs.String()
				for _, want := range []string{"WARNING", "Redis boot retirement could not be confirmed", "up to " + DefaultBootLivenessTTL.String(), "retryable", "Check Redis connectivity and SET permissions"} {
					if !strings.Contains(warning, want) {
						t.Fatalf("retirement warning missing %q", want)
					}
				}
				for _, secret := range []string{token, user.Token, user.Username, leaseKey} {
					if strings.Contains(warning, secret) {
						t.Fatal("retirement warning leaked fixture credentials or identifiers")
					}
				}
			}

			peer := NewTokenGuard()
			srv.AdvanceClock(DefaultBootLivenessTTL - leaseAge - time.Millisecond)
			if got, status, err := peer.ResolveSession(nil, userCache, clientCache, token, loadUser); err != nil || status != TokenResolveActive || got.ID != user.ID {
				t.Fatalf("otherwise-valid session rejected before the last lease expired: status=%v err=%v", status, err)
			}
			srv.AdvanceClock(time.Millisecond)
			for _, instance := range []*TokenGuard{peer, NewTokenGuard()} {
				if got, status, err := instance.ResolveSession(nil, userCache, clientCache, token, loadUser); err == nil || status != TokenResolveTransientError || got.ID != 0 {
					t.Fatalf("expected retryable denial at the original lease deadline: status=%v err=%v", status, err)
				}
			}
			if _, ok, err := clientCache.GetErr(token); err != nil || !ok {
				t.Fatalf("lease expiry removed the unexpired session: exists=%v err=%v", ok, err)
			}
			srv.AdvanceClock(bootIdentityTTL - DefaultBootLivenessTTL - time.Millisecond)
			if state, err := clientCache.GetBootLease(boot); err != nil || state != cache.BootLeaseIdle {
				t.Fatalf("identity must survive until its own deadline: state=%v err=%v", state, err)
			}
			srv.AdvanceClock(time.Millisecond)
			if state, err := clientCache.GetBootLease(boot); err != nil || state != cache.BootLeaseMissing {
				t.Fatalf("abandoned identity must expire: state=%v err=%v", state, err)
			}
		})
	}
}

func TestTokenFormatValidationAndBootLeaseIsolation(t *testing.T) {
	_, addr := startMiniRESPServer(t)

	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "token_validation.db")), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{SingularTable: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s, err := db.DB(); err == nil {
			_ = s.Close()
		}
	})

	rdb := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() { _ = rdb.Close() })
	userCache := cache.NewRedisCache[models.User](rdb, "iso_ns:UserToken", time.Minute, 0)
	cCache := cache.NewRedisCache[string](rdb, "iso_ns:CUserToken", 72*time.Hour, 0)

	instA := NewTokenGuard()
	stopA := instA.StartBootLiveness(cCache, 10*time.Second, 2*time.Second)
	defer stopA()

	rmTok, err := BuildRememberToken()
	if err != nil {
		t.Fatal(err)
	}
	epTok, err := instA.BuildEphemeralToken()
	if err != nil {
		t.Fatal(err)
	}
	legacyTok := "550e8400-e29b-41d4-a716-446655440000-0123456789abcdef0123456789abcdef"

	if ClassifyClientToken(rmTok) != ClientTokenRemember {
		t.Fatalf("expected valid remember token, got %v", ClassifyClientToken(rmTok))
	}
	if ClassifyClientToken(epTok) != ClientTokenEphemeral {
		t.Fatalf("expected valid ephemeral token, got %v", ClassifyClientToken(epTok))
	}
	if ClassifyClientToken(legacyTok) != ClientTokenLegacy {
		t.Fatalf("expected valid legacy token, got %v", ClassifyClientToken(legacyTok))
	}

	leaseKey := cCache.BootLeaseKey(instA.CurrentBootID())
	craftedTokens := []string{
		"",
		leaseKey,
		BootLivenessKey(instA.CurrentBootID()),
		"session_boot_alive:" + instA.CurrentBootID(),
		"ep_" + instA.CurrentBootID() + "_short",
		"ep_NOTHEX0000000000_" + strings.Repeat("a", 48),
		"rm_short",
		"rm_" + strings.Repeat("Z", 64),
		"iso_ns:CUserToken",
		"btoken_arbitrary_internal_id_0001",
		models.HashSessionToken(rmTok),
	}

	user := models.User{Username: "iso_user", Password: "h", Name: "Iso", Role: 2, Status: 1, Token: "0123456789abcdef0123456789abcdef"}
	if err := db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	cCache.Set(epTok, user.Token, SessionDefaultTTL)
	// Even if a rogue value were manually placed under an arbitrary field in CUserToken, validation rejects it before touching cache!
	cCache.Set(leaseKey, user.Token, SessionDefaultTTL)

	loadFromDB := func(tok string) (models.User, error) {
		var u models.User
		err := db.Where("token = ?", tok).First(&u).Error
		return u, err
	}

	for _, crafted := range craftedTokens {
		if ClassifyClientToken(crafted) != ClientTokenInvalid {
			t.Fatalf("expected crafted token %q to be classified invalid", crafted)
		}
		if _, st, err := instA.ResolveSession(db, userCache, cCache, crafted, loadFromDB); err != nil || st != TokenResolveInvalid {
			t.Fatalf("ResolveSession did not reject crafted token %q: status=%v err=%v", crafted, st, err)
		}
		if err := instA.RevokeClientSession(cCache, crafted); err != nil {
			t.Fatalf("RevokeClientSession returned unexpected error for crafted token %q: %v", crafted, err)
		}
	}

	// Boot lease and legitimate ephemeral session MUST remain untouched!
	if state, err := cCache.GetBootLease(instA.CurrentBootID()); err != nil || state != cache.BootLeaseActive {
		t.Fatalf("crafted credentials compromised Instance A boot lease: state=%v err=%v", state, err)
	}
	if got, st, err := instA.ResolveSession(db, userCache, cCache, epTok, loadFromDB); err != nil || st != TokenResolveActive || got.ID != user.ID {
		t.Fatalf("crafted credentials broke legitimate ephemeral session: got=%+v status=%v err=%v", got, st, err)
	}
}

func TestTransientRedisErrorsDoNotDeleteSharedEphemeralSession(t *testing.T) {
	srv, addr := startMiniRESPServer(t)

	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "transient_redis.db")), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{SingularTable: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s, err := db.DB(); err == nil {
			_ = s.Close()
		}
	})

	rdbA := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	rdbB := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() {
		_ = rdbA.Close()
		_ = rdbB.Close()
	})

	userCacheA := cache.NewRedisCache[models.User](rdbA, "trans_ns:UserToken", time.Minute, 0)
	cCacheA := cache.NewRedisCache[string](rdbA, "trans_ns:CUserToken", 72*time.Hour, 0)
	userCacheB := cache.NewRedisCache[models.User](rdbB, "trans_ns:UserToken", time.Minute, 0)
	cCacheB := cache.NewRedisCache[string](rdbB, "trans_ns:CUserToken", 72*time.Hour, 0)

	loadFromDB := func(tok string) (models.User, error) {
		var u models.User
		err := db.Where("token = ?", tok).First(&u).Error
		return u, err
	}

	user := models.User{Username: "grace_transient", Password: "h", Name: "Grace", Role: 2, Status: 1, Token: "btoken_grace_transient_000000001"}
	if err := db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}

	instA := NewTokenGuard()
	bootA := instA.CurrentBootID()
	leaseKeyA := cCacheA.BootLeaseKey(bootA)
	srv.SetStringWriteError(leaseKeyA, "READONLY transient failure")
	stopA := instA.StartBootLiveness(cCacheA, 180*time.Millisecond, 40*time.Millisecond)
	defer stopA()
	instB := NewTokenGuard()

	epTok, err := instA.BuildEphemeralToken()
	if err != nil {
		t.Fatal(err)
	}
	cCacheA.Set(epTok, user.Token, SessionDefaultTTL)

	waitForLease := func(want cache.BootLeaseState) {
		t.Helper()
		for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
			if state, err := cCacheB.GetBootLease(bootA); err == nil && state == want {
				return
			}
		}
		t.Fatalf("boot lease did not reach state %v", want)
	}
	assertRetryable := func() {
		t.Helper()
		if _, st, err := instB.ResolveSession(db, userCacheB, cCacheB, epTok, loadFromDB); err == nil || st != TokenResolveTransientError {
			t.Fatalf("expected missing lease to be retryable: status=%v err=%v", st, err)
		}
		if got, st, err := instA.ResolveSession(db, userCacheA, cCacheA, epTok, loadFromDB); err != nil || st != TokenResolveActive || got.ID != user.ID {
			t.Fatalf("peer did not preserve the issuer's active session: status=%v err=%v", st, err)
		}
	}
	assertRecovered := func() {
		t.Helper()
		srv.SetStringWriteError(leaseKeyA, "")
		waitForLease(cache.BootLeaseActive)
		if got, st, err := instB.ResolveSession(db, userCacheB, cCacheB, epTok, loadFromDB); err != nil || st != TokenResolveActive || got.ID != user.ID {
			t.Fatalf("peer could not use the same session after lease recovery: status=%v err=%v", st, err)
		}
	}

	// Both the initial lease write and later refreshes can fail without revoking the session.
	waitForLease(cache.BootLeaseIdle)
	assertRetryable()
	assertRecovered()
	srv.SetStringWriteError(leaseKeyA, "READONLY transient failure")
	waitForLease(cache.BootLeaseIdle)
	assertRetryable()

	// A missing lease never extends a session past its own expiry or prevents explicit logout.
	for _, expired := range []bool{true, false} {
		tok, err := instA.BuildEphemeralToken()
		if err != nil {
			t.Fatal(err)
		}
		if expired {
			payload := fmt.Sprintf(`{"Value":%q,"IsExpiration":true,"ExpirationTimeStamp":%d}`, user.Token, time.Now().Add(-time.Second).Unix())
			if err := rdbA.HSet(context.Background(), cCacheA.HashKey, tok, payload).Err(); err != nil {
				t.Fatal(err)
			}
		} else {
			cCacheA.Set(tok, user.Token, SessionDefaultTTL)
			if err := instA.RevokeClientSession(cCacheA, tok); err != nil {
				t.Fatal(err)
			}
		}
		if _, st, err := instB.ResolveSession(db, userCacheB, cCacheB, tok, loadFromDB); err != nil || st != TokenResolveInvalid {
			t.Fatalf("expected invalid session during outage (expired=%v): status=%v err=%v", expired, st, err)
		}
	}
	assertRecovered()

	// Both the issuer and peers must deny access if either lease read fails.
	for _, key := range []string{leaseKeyA, cCacheA.BootIdentityKey(bootA)} {
		srv.SetGetError(key, "LOADING Redis is loading the dataset")
		if _, st, resErr := instB.ResolveSession(db, userCacheB, cCacheB, epTok, loadFromDB); resErr == nil || st != TokenResolveTransientError {
			t.Fatalf("expected a retryable error on peer lease read failure: status=%v err=%v", st, resErr)
		}
		if _, st, resErr := instA.ResolveSession(db, userCacheA, cCacheA, epTok, loadFromDB); resErr == nil || st != TokenResolveTransientError {
			t.Fatalf("expected a retryable error on issuer lease read failure: status=%v err=%v", st, resErr)
		}
		srv.SetGetError(key, "")
	}

	// After Redis recovers, the SAME ephemeral session MUST still exist and succeed on BOTH instances!
	if got, st, resErr := instB.ResolveSession(db, userCacheB, cCacheB, epTok, loadFromDB); resErr != nil || st != TokenResolveActive || got.ID != user.ID {
		t.Fatalf("Instance B failed after transient lease read error recovered: got=%+v status=%v err=%v", got, st, resErr)
	}
	if got, st, resErr := instA.ResolveSession(db, userCacheA, cCacheA, epTok, loadFromDB); resErr != nil || st != TokenResolveActive || got.ID != user.ID {
		t.Fatalf("Instance A failed after transient lease read error recovered: got=%+v status=%v err=%v", got, st, resErr)
	}

	// 2. Transient Redis error during CUserToken HGET lookup:
	// BOTH instances MUST return TokenResolveTransientError and MUST NOT delete epTok!
	srv.SetHashReadError("trans_ns:CUserToken", "READONLY transient failure")
	if _, st, resErr := instB.ResolveSession(db, userCacheB, cCacheB, epTok, loadFromDB); resErr == nil || st != TokenResolveTransientError {
		t.Fatalf("expected TokenResolveTransientError on CUserToken read failure (B), got status=%v err=%v", st, resErr)
	}
	if _, st, resErr := instA.ResolveSession(db, userCacheA, cCacheA, epTok, loadFromDB); resErr == nil || st != TokenResolveTransientError {
		t.Fatalf("expected TokenResolveTransientError on CUserToken read failure (A), got status=%v err=%v", st, resErr)
	}
	srv.SetHashReadError("trans_ns:CUserToken", "")

	if got, st, resErr := instB.ResolveSession(db, userCacheB, cCacheB, epTok, loadFromDB); resErr != nil || st != TokenResolveActive || got.ID != user.ID {
		t.Fatalf("session did not recover after transient CUserToken HGET error: got=%+v status=%v err=%v", got, st, resErr)
	}

	// 3. Concurrent keepalive refresh interleaved with peer liveness observation over > 2x TTL:
	// Native Redis TTL refresh must NEVER race with reads to produce a false expiry/deletion.
	done := make(chan struct{})
	errCh := make(chan error, 8)
	var wg sync.WaitGroup
	for w := 0; w < 4; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-done:
					return
				default:
					got, st, rErr := instB.ResolveSession(db, userCacheB, cCacheB, epTok, loadFromDB)
					if rErr != nil || st != TokenResolveActive || got.ID != user.ID {
						select {
						case errCh <- fmt.Errorf("concurrent keepalive/read race: got=%+v status=%v err=%v", got, st, rErr):
						default:
						}
						return
					}
					time.Sleep(10 * time.Millisecond)
				}
			}
		}()
	}
	time.Sleep(420 * time.Millisecond)
	close(done)
	wg.Wait()
	select {
	case raceErr := <-errCh:
		t.Fatal(raceErr)
	default:
	}
}

func TestSlidingRenewalCASRejectsAlreadyExpiredSession(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "cas_expiry_boundary.db")
	db, err := gorm.Open(sqlite.Open(dbPath+"?_busy_timeout=5000"), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{SingularTable: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s, err := db.DB(); err == nil {
			_ = s.Close()
		}
	})

	loadFromDB := func(tok string) (models.User, error) {
		var u models.User
		err := db.Where("token = ?", tok).First(&u).Error
		return u, err
	}

	frank := models.User{Username: "frank_exp_cas", Password: "h", Name: "Frank", Role: 2, Status: 1, Token: "btoken_frank_exp_cas_00000000001"}
	if err := db.Create(&frank).Error; err != nil {
		t.Fatal(err)
	}

	baseNow := models.NormalizeSessionExpiry(time.Now())
	expiresAt := baseNow.Add(5 * time.Second)
	tok, err := BuildRememberToken()
	if err != nil {
		t.Fatal(err)
	}
	if err := models.CreateUserSession(db, &models.UserSession{
		TokenHash:  models.HashSessionToken(tok),
		UserID:     frank.ID,
		BToken:     frank.Token,
		RememberMe: true,
		ExpiresAt:  expiresAt,
	}); err != nil {
		t.Fatal(err)
	}

	// 1. Direct CAS at exact expiry boundary (now == expiresAt) and after expiry (now > expiresAt) MUST NOT update!
	for _, checkTime := range []time.Time{expiresAt, expiresAt.Add(time.Second)} {
		nowVal := checkTime
		updated, _, err := models.ExtendUserSessionExpiryCAS(db, models.HashSessionToken(tok), frank.ID, frank.Token, expiresAt, func() time.Time { return nowVal }, RememberSessionTTL)
		if err != nil {
			t.Fatalf("unexpected CAS error: %v", err)
		}
		if updated {
			t.Fatalf("CAS extended an already-expired session at now=%v (expiresAt=%v)", checkTime, expiresAt)
		}
	}

	// 2. Real SQLite BEGIN IMMEDIATE write-lock blocking race (direct CAS):
	// Tx1 holds SQLite's write lock while session is unexpired; renewal goroutine blocks on BEGIN IMMEDIATE;
	// while blocked, clock advances past expiresAt; Tx1 commits; unblocked CAS samples post-lock clock -> 0 rows updated!
	lockDB, err := gorm.Open(sqlite.Open(dbPath+"?_busy_timeout=5000"), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{SingularTable: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s, err := lockDB.DB(); err == nil {
			_ = s.Close()
		}
	})
	lockSQLDB, err := lockDB.DB()
	if err != nil {
		t.Fatal(err)
	}
	lockConn, err := lockSQLDB.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer lockConn.Close()
	if _, err := lockConn.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
		t.Fatalf("Tx1 BEGIN IMMEDIATE failed: %v", err)
	}

	var casClockMu sync.Mutex
	casNow := baseNow // Strictly unexpired when renewal goroutine starts!
	casNowFn := func() time.Time {
		casClockMu.Lock()
		defer casClockMu.Unlock()
		return casNow
	}

	type casRes struct {
		updated bool
		err     error
	}
	casDone := make(chan casRes, 1)
	go func() {
		u, _, e := models.ExtendUserSessionExpiryCAS(db, models.HashSessionToken(tok), frank.ID, frank.Token, expiresAt, casNowFn, RememberSessionTTL)
		casDone <- casRes{updated: u, err: e}
	}()

	select {
	case r := <-casDone:
		_, _ = lockConn.ExecContext(context.Background(), "ROLLBACK")
		t.Fatalf("expected SQLite CAS to block on Tx1 BEGIN IMMEDIATE write lock, completed early: %+v", r)
	case <-time.After(120 * time.Millisecond):
	}

	// Advance clock past expiresAt while CAS is blocked on SQLite's write lock, then release Tx1.
	casClockMu.Lock()
	casNow = expiresAt.Add(2 * time.Second)
	casClockMu.Unlock()
	if _, err := lockConn.ExecContext(context.Background(), "COMMIT"); err != nil {
		t.Fatalf("Tx1 COMMIT failed: %v", err)
	}

	cRes := <-casDone
	if cRes.err != nil {
		t.Fatalf("unexpected SQLite CAS error after lock release: %v", cRes.err)
	}
	if cRes.updated {
		t.Fatal("SQLite CAS extended an already-expired session after unblocking from BEGIN IMMEDIATE lock")
	}
	stillRow, err := models.FindUserSessionByToken(db, tok)
	if err != nil {
		t.Fatal(err)
	}
	if !stillRow.ExpiresAt.Equal(expiresAt) {
		t.Fatalf("SQLite row expires_at was extended despite expiring while waiting for write lock: got %v, want %v", stillRow.ExpiresAt, expiresAt)
	}

	// 3. Full ResolveSession blocking on SQLite BEGIN IMMEDIATE write lock while unexpired,
	// then clock advances past expiresAt before Tx1 commits -> MUST reject & clean up expired row!
	var clockMu sync.Mutex
	curTime := baseNow
	guard := NewTokenGuard()
	restoreNow := guard.SetNowFuncForTest(func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return curTime
	})
	defer restoreNow()

	enteredRenew := make(chan struct{}, 1)
	restoreHook := guard.SetBeforeSessionRenewHookForTest(func(cToken string) {
		if cToken == tok {
			if _, err := lockConn.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
				t.Errorf("Tx2 BEGIN IMMEDIATE failed: %v", err)
			}
			enteredRenew <- struct{}{}
		}
	})
	defer restoreHook()

	userCache := cache.NewGoCache[models.User](time.Minute, time.Hour)
	cCache := cache.NewGoCache[string](72*time.Hour, 48*time.Hour)

	type resolveRes struct {
		st  TokenResolveStatus
		err error
	}
	resolveDone := make(chan resolveRes, 1)
	go func() {
		_, st, rErr := guard.ResolveSession(db, userCache, cCache, tok, loadFromDB)
		resolveDone <- resolveRes{st: st, err: rErr}
	}()

	<-enteredRenew
	select {
	case r := <-resolveDone:
		_, _ = lockConn.ExecContext(context.Background(), "ROLLBACK")
		t.Fatalf("expected SQLite ResolveSession to block on BEGIN IMMEDIATE lock, completed early: %+v", r)
	case <-time.After(120 * time.Millisecond):
	}

	clockMu.Lock()
	curTime = expiresAt.Add(2 * time.Second)
	clockMu.Unlock()
	if _, err := lockConn.ExecContext(context.Background(), "COMMIT"); err != nil {
		t.Fatalf("Tx2 COMMIT failed: %v", err)
	}

	rRes := <-resolveDone
	if rRes.err != nil || rRes.st != TokenResolveInvalid {
		t.Fatalf("expected TokenResolveInvalid after SQLite lock wait past expiresAt, got status=%v err=%v", rRes.st, rRes.err)
	}
	if _, err := models.FindUserSessionByToken(db, tok); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("expected expired session not to be extended and to be cleaned up, got err=%v", err)
	}
}
