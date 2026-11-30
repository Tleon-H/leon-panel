package sessionguard

import (
	"context"
	"fmt"
	"leon-panel/initialize/redis"
	"leon-panel/lib/cache"
	"leon-panel/models"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

func TestRealRedisHandshakeAndSessionGuardIntegration(t *testing.T) {
	addr := strings.TrimSpace(os.Getenv("LEON_TEST_REDIS_ADDR"))
	if addr == "" {
		t.Skip("LEON_TEST_REDIS_ADDR is not set; skipping real Redis integration test")
	}
	password := os.Getenv("LEON_TEST_REDIS_PASSWORD")
	dbIndex := 2
	if rawDB := strings.TrimSpace(os.Getenv("LEON_TEST_REDIS_DB")); rawDB != "" {
		parsed, err := strconv.Atoi(rawDB)
		if err != nil {
			t.Fatalf("invalid LEON_TEST_REDIS_DB %q: %v", rawDB, err)
		}
		dbIndex = parsed
	}

	// 1) Exercise production initialize/redis.InitRedis with default go-redis v9 protocol negotiation (RESP3 on Redis 7).
	rdb, err := redis.InitRedis(redis.Options{
		Addr:     addr,
		Password: password,
		DB:       dbIndex,
	})
	if err != nil {
		t.Fatalf("InitRedis(addr=%q, db=%d) failed: %v", addr, dbIndex, err)
	}
	t.Cleanup(func() {
		_ = rdb.Close()
	})

	if opts := rdb.Options(); opts.Protocol != 0 {
		t.Fatalf("expected default go-redis protocol negotiation (Protocol=0), got %d", opts.Protocol)
	}

	ctx := context.Background()
	if pong, err := rdb.Ping(ctx).Result(); err != nil || pong != "PONG" {
		t.Fatalf("real Redis PING = (%q, %v), want (PONG, nil)", pong, err)
	}

	// Isolate hash keys per test run so concurrent runs never collide.
	ns := fmt.Sprintf("leon_ci_test:%d:", time.Now().UnixNano())
	userHashKey := ns + "UserToken"
	cUserHashKey := ns + "CUserToken"
	t.Cleanup(func() {
		_ = rdb.Del(context.Background(), userHashKey, cUserHashKey).Err()
	})

	userCache := cache.NewRedisCache[models.User](rdb, userHashKey, 5*time.Minute, 0)
	cUserCache := cache.NewRedisCache[string](rdb, cUserHashKey, 5*time.Minute, 0)

	// 2) Verify low-level RedisCache operations (Set, Get, SetIfAbsent/HSETNX, ItemCount, Delete) on real Redis.
	cToken := "real-redis-ctoken-1"
	bToken := "real_redis_btoken_active_0001"
	cUserCache.SetDefault(cToken, bToken)
	gotBToken, ok := cUserCache.Get(cToken)
	if !ok || gotBToken != bToken {
		t.Fatalf("cUserCache.Get(%q) = (%q, %v), want (%q, true)", cToken, gotBToken, ok, bToken)
	}

	inserted, err := cUserCache.SetIfAbsent(cToken, "should_not_overwrite", time.Minute)
	if err != nil {
		t.Fatalf("cUserCache.SetIfAbsent existing failed: %v", err)
	}
	if inserted {
		t.Fatalf("expected HSETNX SetIfAbsent on existing key to return false")
	}
	if count, err := cUserCache.ItemCount(); err != nil || count != 1 {
		t.Fatalf("cUserCache.ItemCount() = (%d, %v), want (1, nil)", count, err)
	}

	// 3) Seed a real SQLite DB and verify ResolveTokenUser + cross-guard revocation against real Redis.
	dbPath := filepath.Join(t.TempDir(), "real_redis_session.db")
	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{SingularTable: true},
	})
	if err != nil {
		t.Fatalf("open sqlite db failed: %v", err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatalf("db.DB() failed: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	if err := db.AutoMigrate(&models.User{}, &models.SystemSetting{}); err != nil {
		t.Fatalf("AutoMigrate failed: %v", err)
	}
	user := models.User{
		Username: "redis-alice@example.com",
		Password: "hashed-password",
		Name:     "Redis Alice",
		Status:   1,
		Role:     2,
		Mail:     "redis-alice@example.com",
		Token:    bToken,
	}
	if err := db.Create(&user).Error; err != nil {
		t.Fatalf("seed user failed: %v", err)
	}

	loadByToken := func(tok string) (models.User, error) {
		var u models.User
		err := db.Where("token = ?", tok).First(&u).Error
		return u, err
	}

	guardA := NewTokenGuard()
	guardB := NewTokenGuard()

	resolved, status, resolveErr := guardA.ResolveTokenUser(userCache, cUserCache, cToken, bToken, loadByToken)
	if resolveErr != nil || status != TokenResolveActive || resolved.ID != user.ID {
		t.Fatalf("ResolveTokenUser(active) = (id=%d, status=%v, err=%v), want active id=%d", resolved.ID, status, resolveErr, user.ID)
	}

	// Simulate revocation (e.g., password reset / logout / disable) on Process A and verify Process B rejects immediately.
	if err := db.Model(&models.User{}).Where("id = ?", user.ID).Update("token", "").Error; err != nil {
		t.Fatalf("clear user token failed: %v", err)
	}
	guardA.EvictSessionMapping(userCache, cUserCache, cToken, bToken)

	if _, stillMapped := cUserCache.Get(cToken); stillMapped {
		t.Fatalf("expected cToken %q to be deleted from real Redis after EvictSessionMapping", cToken)
	}

	_, statusB, errB := guardB.ResolveTokenUser(userCache, cUserCache, cToken, bToken, loadByToken)
	if errB != nil || statusB != TokenResolveInvalid {
		t.Fatalf("Process B ResolveTokenUser(revoked) = (status=%v, err=%v), want TokenResolveInvalid", statusB, errB)
	}

	// 4) Verify EnsureLegacySessionRotation flushes real Redis caches and is idempotent.
	if err := db.Model(&models.User{}).Where("id = ?", user.ID).Update("token", "legacy_pre_rotation_token").Error; err != nil {
		t.Fatalf("re-seed legacy token failed: %v", err)
	}
	cUserCache.SetDefault("stale-ctoken", "legacy_pre_rotation_token")
	userCache.SetDefault("legacy_pre_rotation_token", user)

	rotated, err := EnsureLegacySessionRotation(db, userCache, cUserCache, false)
	if err != nil {
		t.Fatalf("EnsureLegacySessionRotation failed: %v", err)
	}
	if !rotated {
		t.Fatalf("expected first EnsureLegacySessionRotation to report rotated=true")
	}
	if _, hit := cUserCache.Get("stale-ctoken"); hit {
		t.Fatalf("expected real Redis cUserCache hash to be flushed by EnsureLegacySessionRotation")
	}
	if _, hit := userCache.Get("legacy_pre_rotation_token"); hit {
		t.Fatalf("expected real Redis userCache hash to be flushed by EnsureLegacySessionRotation")
	}

	rotatedAgain, err := EnsureLegacySessionRotation(db, userCache, cUserCache, false)
	if err != nil {
		t.Fatalf("second EnsureLegacySessionRotation failed: %v", err)
	}
	if rotatedAgain {
		t.Fatalf("expected second EnsureLegacySessionRotation to be idempotent (rotated=false)")
	}
}
