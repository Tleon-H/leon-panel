package cache

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	redis "github.com/redis/go-redis/v9"
)

type testRESPServer struct {
	mu           sync.Mutex
	now          time.Time // Controlled under mu so scheduling cannot expire a live lease.
	hashes       map[string]map[string]string
	strings      map[string]string
	stringExpiry map[string]time.Time
	failGetKey   map[string]string
	failHGetHash map[string]string
	afterGet     func(string) // Called with mu held.
	ln           net.Listener
}

func startTestRESPServer(t *testing.T) (*testRESPServer, string) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &testRESPServer{
		now:          time.Now(),
		hashes:       make(map[string]map[string]string),
		strings:      make(map[string]string),
		stringExpiry: make(map[string]time.Time),
		failGetKey:   make(map[string]string),
		failHGetHash: make(map[string]string),
		ln:           ln,
	}
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go srv.handleConn(conn)
		}
	}()
	t.Cleanup(func() { _ = ln.Close() })
	return srv, ln.Addr().String()
}

func (s *testRESPServer) handleConn(conn net.Conn) {
	defer conn.Close()
	r := bufio.NewReader(conn)
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
		if line == "" || line[0] != '*' {
			return
		}
		count, err := strconv.Atoi(line[1:])
		if err != nil {
			return
		}
		args := make([]string, 0, count)
		for i := 0; i < count; i++ {
			hdr, err := r.ReadString('\n')
			if err != nil {
				return
			}
			hdr = strings.TrimSuffix(strings.TrimSuffix(hdr, "\n"), "\r")
			sz, err := strconv.Atoi(hdr[1:])
			if err != nil {
				return
			}
			buf := make([]byte, sz+2)
			if _, err := io.ReadFull(r, buf); err != nil {
				return
			}
			args = append(args, string(buf[:sz]))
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
			h := s.hashes[args[1]]
			if h == nil {
				h = make(map[string]string)
				s.hashes[args[1]] = h
			}
			h[args[2]] = args[3]
			_, _ = conn.Write([]byte(":1\r\n"))
		case "HGET":
			if msg, fail := s.failHGetHash[args[1]]; fail {
				_, _ = fmt.Fprintf(conn, "-ERR %s\r\n", msg)
				s.mu.Unlock()
				continue
			}
			if h, ok := s.hashes[args[1]]; ok {
				if v, exists := h[args[2]]; exists {
					_, _ = fmt.Fprintf(conn, "$%d\r\n%s\r\n", len(v), v)
					s.mu.Unlock()
					continue
				}
			}
			_, _ = conn.Write([]byte("$-1\r\n"))
		case "HDEL":
			removed := 0
			if h, ok := s.hashes[args[1]]; ok {
				for _, f := range args[2:] {
					if _, exists := h[f]; exists {
						delete(h, f)
						removed++
					}
				}
			}
			_, _ = fmt.Fprintf(conn, ":%d\r\n", removed)
		case "SET":
			if _, exists := s.strings[args[1]]; exists && strings.EqualFold(args[len(args)-1], "NX") {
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
						s.stringExpiry[args[1]] = s.now.Add(time.Duration(n) * time.Second)
					case "PX":
						s.stringExpiry[args[1]] = s.now.Add(time.Duration(n) * time.Millisecond)
					}
				}
			}
			_, _ = conn.Write([]byte("+OK\r\n"))
		case "GET":
			if msg, fail := s.failGetKey[args[1]]; fail {
				_, _ = fmt.Fprintf(conn, "-ERR %s\r\n", msg)
				s.mu.Unlock()
				continue
			}
			if exp, hasExp := s.stringExpiry[args[1]]; hasExp && !s.now.Before(exp) {
				delete(s.strings, args[1])
				delete(s.stringExpiry, args[1])
			}
			if v, ok := s.strings[args[1]]; ok {
				_, _ = fmt.Fprintf(conn, "$%d\r\n%s\r\n", len(v), v)
			} else {
				_, _ = conn.Write([]byte("$-1\r\n"))
			}
			if s.afterGet != nil {
				s.afterGet(args[1])
			}
		case "DEL":
			removed := 0
			for _, k := range args[1:] {
				if _, ok := s.hashes[k]; ok {
					delete(s.hashes, k)
					removed++
				}
				if _, ok := s.strings[k]; ok {
					delete(s.strings, k)
					delete(s.stringExpiry, k)
					removed++
				}
			}
			_, _ = fmt.Fprintf(conn, ":%d\r\n", removed)
		default:
			_, _ = fmt.Fprintf(conn, "-ERR unsupported %s\r\n", cmd)
		}
		s.mu.Unlock()
	}
}

func TestRedisCacheGetErrAndIsolatedNativeTTLBootLease(t *testing.T) {
	srv, addr := startTestRESPServer(t)
	rdb := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() { _ = rdb.Close() })

	c := NewRedisCache[string](rdb, "app:CUserToken", time.Hour, 0)

	// 1. Authoritative miss returns (zero, false, nil).
	if val, ok, err := c.GetErr("missing"); err != nil || ok || val != "" {
		t.Fatalf("expected authoritative miss (false, nil), got val=%q ok=%v err=%v", val, ok, err)
	}

	// 2. Transient Redis read error returns (zero, false, err), distinct from miss.
	c.Set("k1", "v1", time.Minute)
	srv.mu.Lock()
	srv.failHGetHash["app:CUserToken"] = "LOADING Redis is loading"
	srv.mu.Unlock()
	if _, ok, err := c.GetErr("k1"); err == nil || ok {
		t.Fatalf("expected transient error on HGET failure, got ok=%v err=%v", ok, err)
	}
	srv.mu.Lock()
	delete(srv.failHGetHash, "app:CUserToken")
	srv.mu.Unlock()
	if val, ok, err := c.GetErr("k1"); err != nil || !ok || val != "v1" {
		t.Fatalf("expected k1 to survive transient read error, got val=%q ok=%v err=%v", val, ok, err)
	}

	// 3. Corrupt JSON parse error returns explicit error instead of collapsing into miss.
	if err := rdb.HSet(context.Background(), "app:CUserToken", "corrupt", "{not-json").Err(); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := c.GetErr("corrupt"); err == nil || ok {
		t.Fatalf("expected JSON parse error, got ok=%v err=%v", ok, err)
	}

	// 4. Boot leases live in an isolated top-level keyspace with native Redis TTL.
	bootID := "0123456789abcdef"
	leaseKey := c.BootLeaseKey(bootID)
	if leaseKey != "app:session_boot_lease:"+bootID+":active" {
		t.Fatalf("unexpected boot lease key %q", leaseKey)
	}
	if err := c.RegisterBoot(bootID, time.Minute); err != nil {
		t.Fatal(err)
	}
	if err := c.SetBootLease(bootID, 120*time.Millisecond); err != nil {
		t.Fatal(err)
	}
	// Hash operations on CUserToken cannot read or delete the top-level boot lease.
	if _, ok, err := c.GetErr(leaseKey); err != nil || ok {
		t.Fatalf("boot lease must not exist inside CUserToken hash: ok=%v err=%v", ok, err)
	}
	if err := c.DeleteErr(leaseKey); err != nil {
		t.Fatal(err)
	}
	if state, err := c.GetBootLease(bootID); err != nil || state != BootLeaseActive {
		t.Fatalf("HDEL on CUserToken must not affect top-level boot lease: state=%v err=%v", state, err)
	}

	// A transient GET error leaves the lease intact.
	srv.mu.Lock()
	srv.failGetKey[leaseKey] = "READONLY transient"
	srv.mu.Unlock()
	if state, err := c.GetBootLease(bootID); err == nil || state != BootLeaseMissing {
		t.Fatalf("expected transient lease lookup error, got state=%v err=%v", state, err)
	}
	srv.mu.Lock()
	delete(srv.failGetKey, leaseKey)
	srv.now = srv.now.Add(119 * time.Millisecond)
	srv.mu.Unlock()

	// Native Redis TTL expiry and explicit retirement are distinct states.
	if state, err := c.GetBootLease(bootID); err != nil || state != BootLeaseActive {
		t.Fatalf("expected active heartbeat before TTL, got state=%v err=%v", state, err)
	}
	srv.mu.Lock()
	srv.now = srv.now.Add(time.Millisecond)
	srv.mu.Unlock()
	if state, err := c.GetBootLease(bootID); err != nil || state != BootLeaseIdle {
		t.Fatalf("expected the heartbeat TTL to leave a registered idle identity, got state=%v err=%v", state, err)
	}
	if err := c.RetireBootLease(bootID, time.Minute); err != nil {
		t.Fatal(err)
	}
	if err := c.RegisterBoot(bootID, time.Minute); err != redis.Nil {
		t.Fatalf("registration must never replace an existing record: %v", err)
	}
	if state, err := c.GetBootLease(bootID); err != nil || state != BootLeaseRetired {
		t.Fatalf("expected explicit retirement, got state=%v err=%v", state, err)
	}
}

func TestBootLeaseTransitionFromPreviewKey(t *testing.T) {
	_, addr := startTestRESPServer(t)
	rdb := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() { _ = rdb.Close() })
	c := NewRedisCache[string](rdb, "app:CUserToken", time.Hour, 0)
	const bootID = "0123456789abcdef"
	// Earlier previews used this key for both live leases and retirement markers.
	legacyKey := "app:session_boot_lease:" + bootID
	setPreview := func(value string, want BootLeaseState) {
		t.Helper()
		if err := rdb.Set(context.Background(), legacyKey, value, time.Minute).Err(); err != nil {
			t.Fatal(err)
		}
		if state, err := c.GetBootLease(bootID); err != nil || state != want {
			t.Fatalf("preview state: got %v and error %v, want %v", state, err, want)
		}
	}
	setPreview("", BootLeaseRetired)
	// An old live value alone is ambiguous and cannot authorize a session after cutover.
	setPreview("1", BootLeaseMissing)
	if err := rdb.Set(context.Background(), c.BootLeaseKey(bootID), "1", time.Minute).Err(); err != nil {
		t.Fatal(err)
	}
	setPreview("", BootLeaseRetired)
	if err := rdb.Del(context.Background(), legacyKey).Err(); err != nil {
		t.Fatal(err)
	}
	if state, err := c.GetBootLease(bootID); err != nil || state != BootLeaseMissing {
		t.Fatalf("a preview heartbeat with no identity must be denied: state=%v err=%v", state, err)
	}
	if err := c.RegisterBoot(bootID, time.Minute); err != nil {
		t.Fatal(err)
	}
	if state, err := c.GetBootLease(bootID); err == nil || state == BootLeaseActive {
		t.Fatalf("a preview heartbeat cannot establish a new lease: state=%v err=%v", state, err)
	}
	if err := c.SetBootLease(bootID, time.Minute); err != nil {
		t.Fatal(err)
	}
	if raw, err := rdb.Get(context.Background(), c.BootLeaseKey(bootID)).Result(); err != nil || raw == "1" {
		t.Fatalf("a preview must not recognize the new heartbeat as live: value=%q err=%v", raw, err)
	}
}

func TestBootLeaseReadsIdentityAfterHeartbeat(t *testing.T) {
	for _, want := range []BootLeaseState{BootLeaseRetired, BootLeaseMissing} {
		srv, addr := startTestRESPServer(t)
		rdb := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
		t.Cleanup(func() { _ = rdb.Close() })
		c := NewRedisCache[string](rdb, "app:CUserToken", time.Hour, 0)
		const bootID = "0123456789abcdef"
		if err := c.RegisterBoot(bootID, time.Minute); err != nil {
			t.Fatal(err)
		}
		if err := c.SetBootLease(bootID, time.Minute); err != nil {
			t.Fatal(err)
		}
		srv.mu.Lock()
		srv.afterGet = func(key string) {
			if key == c.BootLeaseKey(bootID) {
				if want == BootLeaseRetired {
					srv.strings[c.BootIdentityKey(bootID)] = ""
				} else {
					delete(srv.strings, c.BootIdentityKey(bootID))
				}
				srv.afterGet = nil
			}
		}
		srv.mu.Unlock()
		if state, err := c.GetBootLease(bootID); err != nil || state != want {
			t.Fatalf("identity changed after heartbeat read: state=%v err=%v, want=%v", state, err, want)
		}
	}
}
