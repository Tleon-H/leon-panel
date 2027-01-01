package router

import (
	"crypto/rand"
	"os"
	"path/filepath"
	"testing"
	"time"

	"leon-panel/global"
	"leon-panel/lib/cache"
	"leon-panel/lib/iniConfig"
	"leon-panel/lib/loginguard"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"

	"github.com/redis/go-redis/v9"
)

func TestRealRedisLoginGuardCoexistsWithSessionLeases(t *testing.T) {
	addr := os.Getenv("LEON_TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("requires an isolated Redis instance")
	}
	env := setupPR1AEnv(t)
	prefix := "leon_guard_test:" + rand.Text() + ":"
	cfg := filepath.Join(t.TempDir(), "test.ini")
	if err := os.WriteFile(cfg, []byte("[base]\ncache_drive=redis\n[redis]\nprefix="+prefix+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	previousConfig, previousRedis := global.Config, global.RedisDb
	defer func() { global.Config, global.RedisDb = previousConfig, previousRedis }()
	global.Config = iniConfig.NewIniConfig(cfg)
	client := redis.NewClient(&redis.Options{Addr: addr, Password: os.Getenv("LEON_TEST_REDIS_PASSWORD")})
	defer client.Close()
	global.RedisDb = client
	global.UserToken = cache.NewRedisCache[models.User](client, prefix+"UserToken", time.Minute, 0)
	tokens := cache.NewRedisCache[string](client, prefix+"CUserToken", time.Hour, 0)
	global.CUserToken = tokens
	defer tokens.Flush()
	stop := sessionguard.StartBootLiveness(tokens, 0, 0)
	defer stop()
	secret := rand.Text()
	admin := createLoginFixture(t, env, "redis-profile", secret, 1)
	ephemeral := loginFixtureRequest(t, env, admin.Username, secret, "", false, 0)
	remembered := loginFixtureRequest(t, env, admin.Username, secret, "", true, 0)
	for _, token := range []string{ephemeral, remembered} {
		if fresh, err := loginguard.Recent(t.Context(), admin.ID, token); err != nil || !fresh {
			t.Fatal("missing confirmation for verified session")
		}
		if _, res := env.postJSON(t, "/api/user/getInfo", token, "{}"); res["code"] != float64(0) {
			t.Fatal("issued session unusable")
		}
	}
	old := models.NormalizeSessionExpiry(time.Now().Add(time.Hour))
	if err := env.db.Model(&models.UserSession{}).Where("token_hash = ?", models.HashSessionToken(remembered)).UpdateColumn("expires_at", old).Error; err != nil {
		t.Fatal(err)
	}
	stop()
	restart := sessionguard.StartBootLiveness(tokens, 0, 0)
	defer restart()
	if _, res := env.postJSON(t, "/api/user/getInfo", ephemeral, "{}"); res["code"] != float64(1001) {
		t.Fatal("temporary session survived retirement")
	}
	if _, res := env.postJSON(t, "/api/user/getInfo", remembered, "{}"); res["code"] != float64(0) {
		t.Fatal("persistent session lost on restart")
	}
	row, err := models.FindUserSessionByToken(env.db, remembered)
	if err != nil || !row.ExpiresAt.After(old) {
		t.Fatal("sliding renewal failed")
	}
	if err := sessionguard.FlushInstanceSessionNamespace(global.UserToken, tokens); err != nil {
		t.Fatal(err)
	}
	if fresh, err := loginguard.Recent(t.Context(), admin.ID, remembered); err != nil || !fresh {
		t.Fatal("lease and login namespaces interfered")
	}
	loginFixtureRequest(t, env, admin.Username, secret, "", false, 0)
}
