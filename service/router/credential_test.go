package router

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"leon-panel/global"
	"leon-panel/initialize/database"
	"leon-panel/lib/backup"
	"leon-panel/lib/cmn"
	"leon-panel/lib/credential"
	"leon-panel/lib/loginguard"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"
)

// createLoginFixture inserts a synthetic account under the current password policy.
func createLoginFixture(t *testing.T, env *pr1aTestEnv, username, password string, role int) models.User {
	t.Helper()
	encoded, err := credential.NewPassword(username, password)
	if err != nil {
		t.Fatal(err)
	}
	user := models.User{Username: username, Password: encoded, Name: username, Status: 1, Role: role}
	if err := env.db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	return user
}

func loginFixtureRequest(t *testing.T, env *pr1aTestEnv, name, secret, next string, remember bool, code int) string {
	t.Helper()
	body, err := json.Marshal(map[string]any{"username": name, "password": secret, "remember": remember, "newPassword": next})
	if err != nil {
		t.Fatal(err)
	}
	raw, response := env.postJSON(t, "/api/login", "", string(body))
	if response["code"] != float64(code) {
		t.Fatalf("login code %v, want %d", response["code"], code)
	}
	if code != 0 {
		if response["data"] != nil {
			t.Fatal("failed login issued session data")
		}
		return ""
	}
	data := response["data"].(map[string]any)
	token := data["token"].(string)
	if token == "" || strings.Contains(raw, "$argon2id$") || strings.Contains(raw, "$setup$") {
		t.Fatal("invalid session response")
	}
	return token
}

func setupSecret(t *testing.T) string {
	t.Helper()
	names, err := filepath.Glob(filepath.Join(credential.SetupDir, "*.txt"))
	if err != nil || len(names) != 1 {
		t.Fatal("expected one protected setup credential")
	}
	content, err := os.ReadFile(names[0])
	if err != nil {
		t.Fatal(err)
	}
	code, _, _ := strings.Cut(string(content), "\n")
	return code
}

func TestOneTimeAdministratorSetupAndLocalReset(t *testing.T) {
	t.Chdir(t.TempDir())
	env := setupPR1AEnv(t)
	if err := database.NotFoundAndCreateUser(env.db); err != nil {
		t.Fatal(err)
	}
	original := setupSecret(t)
	if err := database.NotFoundAndCreateUser(env.db); err != nil || setupSecret(t) != original {
		t.Fatal("restart rotated a current setup code")
	}
	const name = "admin@leon.local"
	pass := rand.Text()
	loginFixtureRequest(t, env, name, original, "", true, 1008)
	loginFixtureRequest(t, env, name, original, original, true, 1009)
	loginFixtureRequest(t, env, name, original, "too short", true, 1009)
	if err := env.db.Exec("CREATE TRIGGER reject_session BEFORE INSERT ON user_session BEGIN SELECT RAISE(ABORT, 'test'); END").Error; err != nil {
		t.Fatal(err)
	}
	loginFixtureRequest(t, env, name, original, pass, true, 1200)
	if setupSecret(t) != original {
		t.Fatal("failed session consumed code")
	}
	if err := env.db.Exec("DROP TRIGGER reject_session").Error; err != nil {
		t.Fatal(err)
	}
	persistent := loginFixtureRequest(t, env, name, original, pass, true, 0)
	loginFixtureRequest(t, env, name, original, rand.Text(), false, 1003)
	if files, _ := os.ReadDir(credential.SetupDir); len(files) != 0 {
		t.Fatal("setup code file still present")
	}
	temporary := loginFixtureRequest(t, env, name, pass, "", false, 0)
	var admin models.User
	if err := env.db.First(&admin).Error; err != nil || !strings.HasPrefix(admin.Password, "$argon2id$") || admin.Role != 1 {
		t.Fatal("invalid admin after enrollment")
	}
	if err := database.NotFoundAndCreateUser(env.db); err != nil {
		t.Fatal(err)
	}
	for _, token := range []string{persistent, temporary} {
		if _, res := env.postJSON(t, "/api/user/getInfo", token, "{}"); res["code"] != float64(0) {
			t.Fatal("new session missing")
		}
		if fresh, err := loginguard.Recent(t.Context(), admin.ID, token); err != nil || !fresh {
			t.Fatal("successful login did not mark this session recent")
		}
	}
	if err := env.db.Exec("CREATE TRIGGER reject_delete BEFORE DELETE ON user_session BEGIN SELECT RAISE(ABORT,'test'); END").Error; err != nil {
		t.Fatal(err)
	}
	if err := database.ResetAdmin(env.db); err == nil {
		t.Fatal("reset ignored failed session revocation")
	}
	if files, _ := os.ReadDir(credential.SetupDir); len(files) != 0 {
		t.Fatal("rollback left a new setup file")
	}
	if err := env.db.Exec("DROP TRIGGER reject_delete").Error; err != nil {
		t.Fatal(err)
	}
	var unchanged models.User
	if err := env.db.First(&unchanged).Error; err != nil || unchanged.Password != admin.Password || unchanged.Token != admin.Token {
		t.Fatal("rollback changed credentials")
	}
	// This reset has no access to the server's hot in-memory cache, like the CLI.
	if err := database.ResetAdmin(env.db); err != nil {
		t.Fatal(err)
	}
	reset := setupSecret(t)
	if reset == original {
		t.Fatal("reused code")
	}
	for _, token := range []string{temporary, persistent} {
		if _, res := env.postJSON(t, "/api/user/getInfo", token, "{}"); res["code"] != float64(1001) {
			t.Fatal("old session survived CLI reset")
		}
	}
	loginFixtureRequest(t, env, name, pass, "", true, 1003)
	loginFixtureRequest(t, env, name, reset, rand.Text(), true, 0)
	for _, secret := range []string{original, pass, reset, admin.Password, admin.Token, temporary, persistent} {
		if strings.Contains(env.logs.String(), secret) {
			t.Fatal("application log contained a credential")
		}
	}
}

func TestPasswordPolicyAndConcurrentSelfService(t *testing.T) {
	env := setupPR1AEnv(t)
	secret := rand.Text()
	admin := createLoginFixture(t, env, "policy-admin", secret, 1)
	adminSession := loginFixtureRequest(t, env, admin.Username, secret, "", true, 0)
	member := models.User{Username: "legacy-member", Password: cmn.PasswordEncryption("旧"), Status: 1, Role: 2}
	if err := env.db.Create(&member).Error; err != nil {
		t.Fatal(err)
	}
	memberSession := loginFixtureRequest(t, env, member.Username, "旧", "", false, 0)
	for _, req := range []struct{ path, token, body string }{
		{"/api/panel/users/create", adminSession, `{"username":"weak-new","password":"weak"}`},
		{"/api/panel/users/update", adminSession, fmt.Sprintf(`{"id":%d,"username":"legacy-member","password":"weak"}`, member.ID)},
		{"/api/user/updatePassword", memberSession, `{"oldPassword":"旧","newPassword":"weak"}`},
	} {
		if _, res := env.postJSON(t, req.path, req.token, req.body); res["code"] != float64(1009) {
			t.Fatalf("%s: policy was not applied, code %v", req.path, res["code"])
		}
	}
	var before models.User
	if err := env.db.First(&before, member.ID).Error; err != nil {
		t.Fatal(err)
	}
	long := " " + strings.Repeat("🍋长", 63) + " "
	_, res := env.postJSON(t, "/api/user/updatePassword", memberSession, fmt.Sprintf(`{"oldPassword":"旧","newPassword":%q}`, long))
	if res["code"] != float64(0) {
		t.Fatalf("valid long password failed: %v", res["code"])
	}
	fresh := loginFixtureRequest(t, env, member.Username, long, "", true, 0)
	encoded, err := credential.NewPassword(member.Username, rand.Text())
	if err != nil {
		t.Fatal(err)
	}
	if err := env.db.Transaction(func(tx *gorm.DB) error { return models.ReplacePassword(tx, before, encoded) }); err == nil {
		t.Fatal("stale password change won")
	}
	if _, resp := env.postJSON(t, "/api/user/getInfo", fresh, "{}"); resp["code"] != float64(0) {
		t.Fatal("stale writer evicted a new session")
	}
	for _, path := range []string{"create", "deletes"} {
		if _, resp := env.postJSON(t, "/api/panel/users/"+path, fresh, "{}"); resp["code"] != float64(1005) {
			t.Fatal("member reached administrator operation")
		}
	}
	next := rand.Text()
	if _, resp := env.postJSON(t, "/api/panel/users/update", adminSession, fmt.Sprintf(`{"id":%d,"username":"legacy-member","password":%q}`, member.ID, next)); resp["code"] != float64(0) {
		t.Fatal("admin reset failed")
	}
	if _, resp := env.postJSON(t, "/api/user/getInfo", fresh, "{}"); resp["code"] != float64(1001) {
		t.Fatal("admin reset retained session")
	}
	loginFixtureRequest(t, env, member.Username, next, "", true, 0)
	if _, resp := env.postJSON(t, "/api/panel/users/create", adminSession, fmt.Sprintf(`{"username":"new-member","password":%q}`, long)); resp["code"] != float64(0) {
		t.Fatal("create failed")
	}
	loginFixtureRequest(t, env, "new-member", long, "", false, 0)
	var created models.User
	if err := env.db.First(&created, "username=?", "new-member").Error; err != nil || created.Role != 2 || !strings.HasPrefix(created.Password, "$argon2id$") {
		t.Fatal("invalid default role or digest")
	}
}

func TestLoginGuardAdmissionAndSharedProxy(t *testing.T) {
	env := setupPR1AEnv(t)
	first := rand.Text()
	second := rand.Text()
	password := rand.Text()
	createLoginFixture(t, env, second, password, 2)
	for range 4 {
		// Feed known business outcomes to the guard, without guessing passwords.
		ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
		ctx.Request = httptest.NewRequest(http.MethodPost, "/api/login", nil)
		a, ok := loginguard.Begin(ctx, first)
		if !ok {
			t.Fatal("unexpected denial")
		}
		a.Fail()
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/login", strings.NewReader(fmt.Sprintf(`{"username":" %s ","password":"unused"}`, first)))
	env.engine.ServeHTTP(rec, req)
	if rec.Header().Get("Retry-After") == "" || !strings.Contains(rec.Body.String(), `"code":-1`) {
		t.Fatal("missing retry guidance")
	}
	loginFixtureRequest(t, env, second, password, "", false, 0)
}

func TestLegacyBackupLoginAndForwardRecovery(t *testing.T) {
	env := setupPR1AEnv(t)
	root := t.TempDir()
	t.Chdir(root)
	file := filepath.Join(root, "database", "database.db")
	open := func() *gorm.DB {
		db, err := (&database.SQLiteConfig{Filename: file}).Connect()
		if err != nil {
			t.Fatal(err)
		}
		pool, _ := db.DB()
		t.Cleanup(func() { pool.Close() })
		models.Db, global.Db = db, db
		return db
	}
	db := open()
	if err := database.CreateDatabase(database.SQLITE, db); err != nil {
		t.Fatal(err)
	}
	// Recreate a 0.7.8 column declaration before taking the snapshot.
	if err := db.Migrator().AlterColumn(&oldUserColumn{}, "Password"); err != nil {
		t.Fatal(err)
	}
	user := models.User{Username: "backup-legacy", Name: "Before", Password: cmn.PasswordEncryption("原口令"), Status: 1, Role: 1, Token: "old-binding"}
	if err := db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"conf", "web/custom", "uploads"} {
		if err := os.MkdirAll(path, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile("conf/conf.ini", []byte("[base]\ndatabase_drive=sqlite\nsource_path=./uploads\n[sqlite]\nfile_path=./database/database.db\n"), 0600); err != nil {
		t.Fatal(err)
	}
	pool, _ := db.DB()
	take := func(version string) []byte {
		result, err := backup.Build(t.Context(), backup.Options{BaseDir: root, DatabaseDrive: "sqlite", UploadsPath: "uploads", ConfFile: "conf/conf.ini", CustomDir: "web/custom", SQLitePath: "database/database.db", Version: version, VersionCode: 1, DB: pool, TempParent: t.TempDir()})
		if err != nil {
			t.Fatal(err)
		}
		defer os.RemoveAll(result.Dir)
		data, err := os.ReadFile(result.ZipPath)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	restore := func(data []byte) {
		err := backup.Restore(t.Context(), backup.RestoreOptions{BaseDir: root, DatabaseDrive: "sqlite", UploadsPath: "uploads", ConfFile: "conf/conf.ini", CustomDir: "web/custom", SQLitePath: "database/database.db", Version: "0.7.9", VersionCode: 1, DB: pool, TempParent: t.TempDir()}, bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		if err := sessionguard.FlushInstanceSessionNamespace(global.UserToken, global.CUserToken); err != nil {
			t.Fatal(err)
		}
	}
	previous := take("0.7.8")
	if err := database.CreateDatabase(database.SQLITE, db); err != nil {
		t.Fatal(err)
	}
	remembered, err := sessionguard.BuildRememberToken()
	if err != nil {
		t.Fatal(err)
	}
	if err := models.CreateUserSession(db, &models.UserSession{TokenHash: models.HashSessionToken(remembered), UserID: user.ID, BToken: user.Token, RememberMe: true, ExpiresAt: time.Now().Add(sessionguard.RememberSessionTTL)}); err != nil {
		t.Fatal(err)
	}
	loginFixtureRequest(t, env, user.Username, "原口令", "", false, 0)
	if _, resp := env.postJSON(t, "/api/user/getInfo", remembered, "{}"); resp["code"] != float64(0) {
		t.Fatal("hash migration dropped remembered session")
	}
	if err := db.Model(&user).Update("name", "After").Error; err != nil {
		t.Fatal(err)
	}
	latest := take("0.7.9")
	restore(previous)
	var legacy models.User
	if err := db.First(&legacy, user.ID).Error; err != nil || legacy.Name != "Before" || legacy.Password != user.Password || legacy.Token != "" {
		t.Fatal("pre-upgrade snapshot not usable")
	}
	// Before restart, the restored VARCHAR(32) must hold the complete Argon2id string.
	loginFixtureRequest(t, env, user.Username, "原口令", "", true, 0)
	if err := pool.Close(); err != nil {
		t.Fatal(err)
	}
	db = open()
	pool, _ = db.DB()
	if err := database.CreateDatabase(database.SQLITE, db); err != nil {
		t.Fatal(err)
	}
	var migrated models.User
	if err := db.First(&migrated, user.ID).Error; err != nil || migrated.Name != "Before" || !strings.HasPrefix(migrated.Password, "$argon2id$") {
		t.Fatal("restart lost migrated user")
	}
	loginFixtureRequest(t, env, user.Username, "原口令", "", false, 0)
	restore(latest)
	var recovered models.User
	if err := db.First(&recovered, user.ID).Error; err != nil || recovered.Name != "After" || !strings.HasPrefix(recovered.Password, "$argon2id$") {
		t.Fatal("post-upgrade write not recovered")
	}
	loginFixtureRequest(t, env, user.Username, "原口令", "", false, 0)
}

type oldUserColumn struct {
	Password string `gorm:"type:varchar(32)"`
}

func (oldUserColumn) TableName() string { return "user" }
