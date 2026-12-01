package router

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"leon-panel/global"
	"leon-panel/lib/backup"
	"leon-panel/lib/cache"
	"leon-panel/lib/cmn"
	"leon-panel/lib/iniConfig"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	redis "github.com/redis/go-redis/v9"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

func simulateColdProcessRestart(t *testing.T, env *pr1aTestEnv) {
	t.Helper()
	// Replace in-memory token caches with brand-new empty instances, rotate the process boot ID,
	// and rebuild the router to model a container recreation / image upgrade.
	sessionguard.RotateBootID()
	global.UserToken = cache.NewGoCache[models.User](time.Minute, time.Hour)
	global.CUserToken = cache.NewGoCache[string](72*time.Hour, 48*time.Hour)
	webPath, uploadPath := siteFixture(t)
	env.engine = NewEngine(webPath, uploadPath)
}

func TestRememberLoginSurvivesProcessRestartAndEnforcesRevocation(t *testing.T) {
	env := setupPR1AEnv(t)

	admin := models.User{
		Username: "admin@leon.local",
		Password: cmn.PasswordEncryption("adminPass123"),
		Name:     "Admin",
		Status:   1,
		Role:     1,
	}
	alice := models.User{
		Username: "alice_remember",
		Password: cmn.PasswordEncryption("alicePass123"),
		Name:     "Alice Remember",
		Status:   1,
		Role:     2,
	}
	bob := models.User{
		Username: "bob_remember",
		Password: cmn.PasswordEncryption("bobPass123"),
		Name:     "Bob Remember",
		Status:   1,
		Role:     2,
	}
	carol := models.User{
		Username: "carol_remember",
		Password: cmn.PasswordEncryption("carolPass123"),
		Name:     "Carol Remember",
		Status:   1,
		Role:     1,
	}
	pubAccount := models.User{
		Username: "public_remember",
		Password: cmn.PasswordEncryption("pubPass123"),
		Name:     "Public Remember",
		Status:   1,
		Role:     2,
	}
	for _, u := range []*models.User{&admin, &alice, &bob, &carol, &pubAccount} {
		if err := env.db.Create(u).Error; err != nil {
			t.Fatal(err)
		}
	}

	loginWithRemember := func(username, password string, remember bool) (string, map[string]interface{}) {
		t.Helper()
		body := fmt.Sprintf(`{"username":%q,"password":%q,"remember":%v}`, username, password, remember)
		_, resp := env.postJSON(t, "/api/login", "", body)
		if resp["code"] != float64(0) {
			return "", resp
		}
		tok := resp["data"].(map[string]interface{})["token"].(string)
		return tok, resp
	}

	adminToken, adminResp := loginWithRemember("admin@leon.local", "adminPass123", true)
	if adminResp["code"] != float64(0) {
		t.Fatalf("admin login failed: %#v", adminResp)
	}
	_, setPub := env.postJSON(t, "/api/panel/users/setPublicVisitUser", adminToken, fmt.Sprintf(`{"userId":%d}`, pubAccount.ID))
	if setPub["code"] != float64(0) {
		t.Fatalf("setPublicVisitUser failed: %#v", setPub)
	}

	// 1. Alice logs in on two devices with remember=true and one ephemeral session with remember=false.
	aliceRememberA, respA := loginWithRemember("alice_remember", "alicePass123", true)
	aliceRememberB, respB := loginWithRemember("alice_remember", "alicePass123", true)
	aliceSessionOnly, respS := loginWithRemember("alice_remember", "alicePass123", false)
	if respA["code"] != float64(0) || respB["code"] != float64(0) || respS["code"] != float64(0) {
		t.Fatalf("alice logins failed: A=%#v B=%#v S=%#v", respA, respB, respS)
	}

	// Verify only hashed cTokens are stored in DB (never raw cTokens) and remember=false wrote no DB row.
	var storedSessions []models.UserSession
	if err := env.db.Where("user_id = ?", alice.ID).Find(&storedSessions).Error; err != nil {
		t.Fatal(err)
	}
	if len(storedSessions) != 2 {
		t.Fatalf("expected exactly 2 persisted sessions for Alice, got %d", len(storedSessions))
	}
	for _, s := range storedSessions {
		if s.TokenHash == aliceRememberA || s.TokenHash == aliceRememberB {
			t.Fatalf("raw cToken stored in user_session instead of hash: %q", s.TokenHash)
		}
		if len(s.TokenHash) != 64 || !s.RememberMe {
			t.Fatalf("unexpected persisted session record: %+v", s)
		}
	}

	// Non-remembered session works before restart.
	if _, resp := env.postJSON(t, "/api/user/getInfo", aliceSessionOnly, `{}`); resp["code"] != float64(0) {
		t.Fatalf("non-remembered session should work before restart: %#v", resp)
	}

	// 2. Simulate full container/process restart (empty RAM caches).
	simulateColdProcessRestart(t, env)

	// Remembered sessions survive restart on BOTH LoginInterceptor and PublicModeInterceptor!
	_, infoAfterRestart := env.postJSON(t, "/api/user/getInfo", aliceRememberA, `{}`)
	if infoAfterRestart["code"] != float64(0) {
		t.Fatalf("remembered session A rejected after restart on LoginInterceptor: %#v", infoAfterRestart)
	}
	if data := infoAfterRestart["data"].(map[string]interface{}); data["id"] != float64(alice.ID) {
		t.Fatalf("unexpected user ID after restart: %#v", data)
	}
	if _, warmed := global.CUserToken.Get(aliceRememberA); !warmed {
		t.Fatal("expected cold-start resolution to warm in-process CUserToken cache")
	}

	_, authAfterRestart := env.postJSON(t, "/api/user/getAuthInfo", aliceRememberB, `{}`)
	if authAfterRestart["code"] != float64(0) {
		t.Fatalf("remembered session B failed after restart on PublicModeInterceptor: %#v", authAfterRestart)
	}
	authData := authAfterRestart["data"].(map[string]interface{})
	authUser := authData["user"].(map[string]interface{})
	if authUser["id"] != float64(alice.ID) || authData["visitMode"] != float64(0) {
		t.Fatalf("remembered session B fell back to public mode instead of staying logged in: %#v", authData)
	}

	// Non-remembered session does NOT survive cold restart (rejected on LoginInterceptor, public fallback on PublicModeInterceptor).
	if _, resp := env.postJSON(t, "/api/user/getInfo", aliceSessionOnly, `{}`); resp["code"] != float64(1001) {
		t.Fatalf("non-remembered session survived cold restart: %#v", resp)
	}
	_, pubFallback := env.postJSON(t, "/api/user/getAuthInfo", aliceSessionOnly, `{}`)
	if pubData := pubFallback["data"].(map[string]interface{}); pubData["visitMode"] != float64(1) {
		t.Fatalf("non-remembered session did not fall back to public mode after restart: %#v", pubData)
	}

	// 3. Sliding renewal: wind back expires_at for session A past renewal window, restart, verify it extends.
	agedExpiry := time.Now().Add(10 * 24 * time.Hour)
	if err := env.db.Model(&models.UserSession{}).
		Where("token_hash = ?", models.HashSessionToken(aliceRememberA)).
		Update("expires_at", agedExpiry).Error; err != nil {
		t.Fatal(err)
	}
	simulateColdProcessRestart(t, env)
	if _, resp := env.postJSON(t, "/api/user/getInfo", aliceRememberA, `{}`); resp["code"] != float64(0) {
		t.Fatalf("aged remembered session failed: %#v", resp)
	}
	var renewed models.UserSession
	if err := env.db.Where("token_hash = ?", models.HashSessionToken(aliceRememberA)).First(&renewed).Error; err != nil {
		t.Fatal(err)
	}
	if !renewed.ExpiresAt.After(time.Now().Add(29 * 24 * time.Hour)) {
		t.Fatalf("expected sliding renewal to extend expires_at near 30d, got %v", renewed.ExpiresAt)
	}

	// 4. Explicit Logout revokes ONLY device A immediately AND across restart, while device B stays valid!
	if _, resp := env.postJSON(t, "/api/logout", aliceRememberA, `{}`); resp["code"] != float64(0) {
		t.Fatalf("logout failed: %#v", resp)
	}
	if _, resp := env.postJSON(t, "/api/user/getInfo", aliceRememberA, `{}`); resp["code"] != float64(1001) {
		t.Fatalf("logged-out session A still accepted immediately: %#v", resp)
	}
	simulateColdProcessRestart(t, env)
	if _, resp := env.postJSON(t, "/api/user/getInfo", aliceRememberA, `{}`); resp["code"] != float64(1001) {
		t.Fatalf("logged-out session A resurrected after restart: %#v", resp)
	}
	if _, resp := env.postJSON(t, "/api/user/getInfo", aliceRememberB, `{}`); resp["code"] != float64(0) {
		t.Fatalf("other device session B was broken by device A logout: %#v", resp)
	}

	// 5. Expired remembered session is rejected after restart and cleaned up from DB.
	if err := env.db.Model(&models.UserSession{}).
		Where("token_hash = ?", models.HashSessionToken(aliceRememberB)).
		Update("expires_at", time.Now().Add(-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	simulateColdProcessRestart(t, env)
	if _, resp := env.postJSON(t, "/api/user/getInfo", aliceRememberB, `{}`); resp["code"] != float64(1001) {
		t.Fatalf("expired remembered session accepted after restart: %#v", resp)
	}
	var leftoverCount int64
	if err := env.db.Model(&models.UserSession{}).Where("token_hash = ?", models.HashSessionToken(aliceRememberB)).Count(&leftoverCount).Error; err != nil {
		t.Fatal(err)
	}
	if leftoverCount != 0 {
		t.Fatalf("expected expired session row to be cleaned up, count=%d", leftoverCount)
	}

	// 6. Password change invalidates ALL remembered sessions immediately and across restart (never resurrects on re-login).
	aliceRememberC, _ := loginWithRemember("alice_remember", "alicePass123", true)
	aliceRememberD, _ := loginWithRemember("alice_remember", "alicePass123", true)
	_, updPass := env.postJSON(t, "/api/user/updatePassword", aliceRememberC, `{"oldPassword":"alicePass123","newPassword":"aliceNewPass456"}`)
	if updPass["code"] != float64(0) {
		t.Fatalf("updatePassword failed: %#v", updPass)
	}
	for label, tok := range map[string]string{"C": aliceRememberC, "D": aliceRememberD} {
		if _, resp := env.postJSON(t, "/api/user/getInfo", tok, `{}`); resp["code"] != float64(1001) {
			t.Fatalf("session %s survived password change immediately: %#v", label, resp)
		}
	}
	simulateColdProcessRestart(t, env)
	aliceAfterPass, reloginResp := loginWithRemember("alice_remember", "aliceNewPass456", true)
	if reloginResp["code"] != float64(0) {
		t.Fatalf("re-login with new password failed: %#v", reloginResp)
	}
	for label, tok := range map[string]string{"C": aliceRememberC, "D": aliceRememberD} {
		if _, resp := env.postJSON(t, "/api/user/getInfo", tok, `{}`); resp["code"] != float64(1001) {
			t.Fatalf("old session %s resurrected after restart and new login: %#v", label, resp)
		}
	}
	if _, resp := env.postJSON(t, "/api/user/getInfo", aliceAfterPass, `{}`); resp["code"] != float64(0) {
		t.Fatalf("new remembered session failed after password change: %#v", resp)
	}

	// 7. Admin disable -> re-enable keeps old remembered sessions dead before & after restart.
	bobRemember, _ := loginWithRemember("bob_remember", "bobPass123", true)
	_, disableBob := env.postJSON(t, "/api/panel/users/update", adminToken, fmt.Sprintf(
		`{"id":%d,"username":"bob_remember","name":"Bob Remember","role":2,"status":2}`,
		bob.ID,
	))
	if disableBob["code"] != float64(0) {
		t.Fatalf("disable Bob failed: %#v", disableBob)
	}
	if _, resp := env.postJSON(t, "/api/user/getInfo", bobRemember, `{}`); resp["code"] != float64(1001) {
		t.Fatalf("disabled Bob remembered session still accepted immediately: %#v", resp)
	}
	simulateColdProcessRestart(t, env)
	if _, resp := env.postJSON(t, "/api/user/getInfo", bobRemember, `{}`); resp["code"] != float64(1001) {
		t.Fatalf("disabled Bob remembered session resurrected after restart: %#v", resp)
	}
	_, reenableBob := env.postJSON(t, "/api/panel/users/update", adminToken, fmt.Sprintf(
		`{"id":%d,"username":"bob_remember","name":"Bob Remember","role":2,"status":1}`,
		bob.ID,
	))
	if reenableBob["code"] != float64(0) {
		t.Fatalf("re-enable Bob failed: %#v", reenableBob)
	}
	simulateColdProcessRestart(t, env)
	if _, resp := env.postJSON(t, "/api/user/getInfo", bobRemember, `{}`); resp["code"] != float64(1001) {
		t.Fatalf("old Bob remembered session resurrected after re-enable + restart: %#v", resp)
	}

	// 8. Admin role change (demoting Carol from admin to member) & user deletion invalidate remembered sessions across restart.
	carolRemember, _ := loginWithRemember("carol_remember", "carolPass123", true)
	_, demoteCarol := env.postJSON(t, "/api/panel/users/update", adminToken, fmt.Sprintf(
		`{"id":%d,"username":"carol_remember","name":"Carol Remember","role":2,"status":1}`,
		carol.ID,
	))
	if demoteCarol["code"] != float64(0) {
		t.Fatalf("demote Carol failed: %#v", demoteCarol)
	}
	simulateColdProcessRestart(t, env)
	if _, resp := env.postJSON(t, "/api/user/getInfo", carolRemember, `{}`); resp["code"] != float64(1001) {
		t.Fatalf("demoted Carol remembered session survived restart: %#v", resp)
	}

	bobRemember2, _ := loginWithRemember("bob_remember", "bobPass123", true)
	_, delBob := env.postJSON(t, "/api/panel/users/deletes", adminToken, fmt.Sprintf(`{"userIds":[%d]}`, bob.ID))
	if delBob["code"] != float64(0) {
		t.Fatalf("delete Bob failed: %#v", delBob)
	}
	simulateColdProcessRestart(t, env)
	if _, resp := env.postJSON(t, "/api/user/getInfo", bobRemember2, `{}`); resp["code"] != float64(1001) {
		t.Fatalf("deleted Bob remembered session survived restart: %#v", resp)
	}
	var bobSessionCount int64
	if err := env.db.Model(&models.UserSession{}).Where("user_id = ?", bob.ID).Count(&bobSessionCount).Error; err != nil {
		t.Fatal(err)
	}
	if bobSessionCount != 0 {
		t.Fatalf("expected deleted Bob's user_session rows to be removed, count=%d", bobSessionCount)
	}

	// 9. Verify no raw cTokens leaked into logs!
	logText := env.logs.String()
	for _, secret := range []string{adminToken, aliceRememberA, aliceRememberB, aliceRememberC, aliceRememberD, aliceAfterPass} {
		if secret != "" && strings.Contains(logText, secret) {
			t.Fatalf("remembered session token leaked in logs: %q", secret)
		}
	}
}

func TestRememberLoginColdStartTransientDBErrorDoesNotRevokeSession(t *testing.T) {
	env := setupPR1AEnv(t)

	alice := models.User{
		Username: "alice_cold_transient",
		Password: cmn.PasswordEncryption("alicePass123"),
		Name:     "Alice Cold Transient",
		Status:   1,
		Role:     2,
	}
	if err := env.db.Create(&alice).Error; err != nil {
		t.Fatal(err)
	}

	_, loginResp := env.postJSON(t, "/api/login", "", `{"username":"alice_cold_transient","password":"alicePass123","remember":true}`)
	if loginResp["code"] != float64(0) {
		t.Fatalf("login failed: %#v", loginResp)
	}
	cToken := loginResp["data"].(map[string]interface{})["token"].(string)

	simulateColdProcessRestart(t, env)

	var injectErr atomic.Bool
	if err := env.db.Callback().Query().Before("gorm:query").Register("test:cold_transient_db_err", func(tx *gorm.DB) {
		if injectErr.Load() {
			_ = tx.AddError(errors.New("simulated cold-start db outage"))
		}
	}); err != nil {
		t.Fatal(err)
	}

	injectErr.Store(true)
	_, errLoginResp := env.postJSON(t, "/api/user/getInfo", cToken, `{}`)
	if errLoginResp["code"] != float64(1200) {
		t.Fatalf("expected 1200 transient error on cold-start DB outage, got %#v", errLoginResp)
	}
	_, errPublicResp := env.postJSON(t, "/api/user/getAuthInfo", cToken, `{}`)
	if errPublicResp["code"] != float64(1200) {
		t.Fatalf("expected 1200 transient error on PublicModeInterceptor cold-start outage, got %#v", errPublicResp)
	}

	// Recover DB -> remembered session must work seamlessly!
	injectErr.Store(false)
	_, recovered := env.postJSON(t, "/api/user/getInfo", cToken, `{}`)
	if recovered["code"] != float64(0) {
		t.Fatalf("remembered session failed to recover after transient cold-start DB outage: %#v", recovered)
	}
}

func TestBackupRestoreRejectsBothPreRestoreLiveAndSnapshotSessions(t *testing.T) {
	for _, tc := range []struct {
		name         string
		legacyBackup bool
	}{
		{name: "new_backup_with_user_session", legacyBackup: false},
		{name: "legacy_backup_without_user_session", legacyBackup: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := setupPR1AEnv(t)

			baseDir := t.TempDir()
			for _, dir := range []string{"uploads", "conf", filepath.Join("web", "custom"), "database"} {
				if err := os.MkdirAll(filepath.Join(baseDir, dir), 0o755); err != nil {
					t.Fatal(err)
				}
			}
			confContent := "[base]\ndatabase_drive=sqlite\nsource_path=./uploads\n[sqlite]\nfile_path=./database/database.db\n"
			confPath := filepath.Join(baseDir, "conf", "conf.ini")
			if err := os.WriteFile(confPath, []byte(confContent), 0o644); err != nil {
				t.Fatal(err)
			}
			dbPath := filepath.Join(baseDir, "database", "database.db")
			liveDB, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{
				NamingStrategy: schema.NamingStrategy{SingularTable: true},
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := liveDB.AutoMigrate(&models.User{}, &models.UserSession{}, &models.SystemSetting{}); err != nil {
				t.Fatal(err)
			}
			sqlDB, err := liveDB.DB()
			if err != nil {
				t.Fatal(err)
			}
			sqlDB.SetMaxOpenConns(1)
			t.Cleanup(func() { _ = sqlDB.Close() })

			prevWD, err := os.Getwd()
			if err != nil {
				t.Fatal(err)
			}
			if err := os.Chdir(baseDir); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.Chdir(prevWD) })

			prevCfg := global.Config
			global.Config = iniConfig.NewIniConfig(confPath)
			t.Cleanup(func() { global.Config = prevCfg })

			global.Db = liveDB
			models.Db = liveDB
			env.db = liveDB

			admin := models.User{
				Username: "admin_restore",
				Password: cmn.PasswordEncryption("adminPass123"),
				Name:     "Admin Restore",
				Status:   1,
				Role:     1,
			}
			alice := models.User{
				Username: "alice_restore",
				Password: cmn.PasswordEncryption("alicePass123"),
				Name:     "Alice Restore",
				Status:   1,
				Role:     2,
			}
			if err := liveDB.Create(&admin).Error; err != nil {
				t.Fatal(err)
			}
			if err := liveDB.Create(&alice).Error; err != nil {
				t.Fatal(err)
			}

			login := func(username, password string, remember bool) string {
				t.Helper()
				_, resp := env.postJSON(t, "/api/login", "", fmt.Sprintf(`{"username":%q,"password":%q,"remember":%v}`, username, password, remember))
				if resp["code"] != float64(0) {
					t.Fatalf("login %s failed: %#v", username, resp)
				}
				return resp["data"].(map[string]interface{})["token"].(string)
			}

			// 1. Create active snapshot sessions before taking the backup.
			snapshotAdminToken := login("admin_restore", "adminPass123", true)
			snapshotAliceToken := login("alice_restore", "alicePass123", true)

			// Export backup archive (optionally dropping user_session first to model a legacy v0.4.1 backup).
			if tc.legacyBackup {
				if err := liveDB.Exec(`DROP TABLE user_session`).Error; err != nil {
					t.Fatal(err)
				}
			}
			ver := cmn.GetSysVersionInfo()
			exported, err := backup.Build(context.Background(), backup.Options{
				BaseDir:       baseDir,
				DatabaseDrive: "sqlite",
				UploadsPath:   "./uploads",
				ConfFile:      "conf/conf.ini",
				CustomDir:     "web/custom",
				SQLitePath:    "./database/database.db",
				Version:       ver.Version,
				VersionCode:   ver.Version_code,
				DB:            sqlDB,
				TempParent:    t.TempDir(),
			})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.RemoveAll(exported.Dir) })
			archiveBytes, err := os.ReadFile(exported.ZipPath)
			if err != nil {
				t.Fatal(err)
			}
			if tc.legacyBackup {
				if err := liveDB.AutoMigrate(&models.UserSession{}); err != nil {
					t.Fatal(err)
				}
			}

			// 2. Post-backup activity: Alice logs out, Admin creates a fresh pre-restore live remembered & ephemeral session,
			// and warms them in the live hot caches.
			_, _ = env.postJSON(t, "/api/logout", snapshotAliceToken, `{}`)
			liveAdminRemember := login("admin_restore", "adminPass123", true)
			liveAdminEphemeral := login("admin_restore", "adminPass123", false)
			for _, tok := range []string{liveAdminRemember, liveAdminEphemeral} {
				if _, resp := env.postJSON(t, "/api/user/getInfo", tok, `{}`); resp["code"] != float64(0) {
					t.Fatalf("pre-restore warm check failed: %#v", resp)
				}
			}

			// 3. Perform real HTTP /api/backup/restore using liveAdminRemember.
			var body bytes.Buffer
			mw := multipart.NewWriter(&body)
			_ = mw.WriteField("confirm", backup.ConfirmOverwrite)
			part, err := mw.CreateFormFile("file", "leon-panel-backup.zip")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := part.Write(archiveBytes); err != nil {
				t.Fatal(err)
			}
			_ = mw.Close()

			req := httptest.NewRequest(http.MethodPost, "/api/backup/restore", &body)
			req.Header.Set("Content-Type", mw.FormDataContentType())
			req.Header.Set("token", liveAdminRemember)
			rec := httptest.NewRecorder()
			env.engine.ServeHTTP(rec, req)
			var restoreResp map[string]interface{}
			if err := json.Unmarshal(rec.Body.Bytes(), &restoreResp); err != nil {
				t.Fatalf("invalid restore response %q: %v", rec.Body.String(), err)
			}
			if restoreResp["code"] != float64(0) {
				t.Fatalf("backup restore failed: %#v", restoreResp)
			}

			// 4. ALL pre-restore live sessions AND ALL snapshot sessions MUST be immediately rejected!
			for label, tok := range map[string]string{
				"snapshotAdmin":      snapshotAdminToken,
				"snapshotAlice":      snapshotAliceToken,
				"liveAdminRemember":  liveAdminRemember,
				"liveAdminEphemeral": liveAdminEphemeral,
			} {
				_, resp := env.postJSON(t, "/api/user/getInfo", tok, `{}`)
				if resp["code"] != float64(1001) {
					t.Fatalf("%s session survived backup restore: %#v", label, resp)
				}
			}

			// 5. Fresh login after restore works cleanly (including Remember Login on a restored legacy backup!).
			postRestoreToken := login("admin_restore", "adminPass123", true)
			simulateColdProcessRestart(t, env)
			if _, resp := env.postJSON(t, "/api/user/getInfo", postRestoreToken, `{}`); resp["code"] != float64(0) {
				t.Fatalf("fresh remembered login after restore did not survive restart: %#v", resp)
			}
		})
	}
}

func TestLogoutDBFailureDoesNotPoisonRetryAndRevokesAcrossInstances(t *testing.T) {
	env := setupPR1AEnv(t)

	alice := models.User{
		Username: "alice_logout_retry",
		Password: cmn.PasswordEncryption("alicePass123"),
		Name:     "Alice Retry",
		Status:   1,
		Role:     2,
	}
	if err := env.db.Create(&alice).Error; err != nil {
		t.Fatal(err)
	}

	_, loginResp := env.postJSON(t, "/api/login", "", `{"username":"alice_logout_retry","password":"alicePass123","remember":true}`)
	if loginResp["code"] != float64(0) {
		t.Fatalf("login failed: %#v", loginResp)
	}
	cToken := loginResp["data"].(map[string]interface{})["token"].(string)

	// Inject a DB deletion error on user_session for the first logout attempt.
	var failDelete atomic.Bool
	if err := env.db.Callback().Delete().Before("gorm:delete").Register("test:logout_delete_fail", func(tx *gorm.DB) {
		if failDelete.Load() {
			_ = tx.AddError(errors.New("simulated db delete failure during logout"))
		}
	}); err != nil {
		t.Fatal(err)
	}

	failDelete.Store(true)
	_, firstLogout := env.postJSON(t, "/api/logout", cToken, `{}`)
	code1 := firstLogout["code"]
	if code1 == float64(0) || code1 == float64(1000) || code1 == float64(1001) {
		t.Fatalf("first logout with DB failure must return server error (not 0/1000/1001), got %#v", firstLogout)
	}
	// Verify the user_session row is STILL in DB after failed logout.
	var countAfterFail int64
	if err := env.db.Model(&models.UserSession{}).Where("token_hash = ?", models.HashSessionToken(cToken)).Count(&countAfterFail).Error; err != nil {
		t.Fatal(err)
	}
	if countAfterFail != 1 {
		t.Fatalf("expected user_session row to remain after failed DB delete, count=%d", countAfterFail)
	}

	// Restore DB and retry /api/logout on the SAME instance:
	// MUST NOT short-circuit with false 1001; MUST succeed (code 0) and delete the DB row!
	failDelete.Store(false)
	_, retryLogout := env.postJSON(t, "/api/logout", cToken, `{}`)
	if !logoutWasConfirmed(retryLogout) {
		t.Fatalf("expected retry logout on same instance to succeed with code 0, got %#v", retryLogout)
	}
	var countAfterRetry int64
	if err := env.db.Model(&models.UserSession{}).Where("token_hash = ?", models.HashSessionToken(cToken)).Count(&countAfterRetry).Error; err != nil {
		t.Fatal(err)
	}
	if countAfterRetry != 0 {
		t.Fatalf("expected user_session row to be deleted after retry logout, count=%d", countAfterRetry)
	}

	// Verify BOTH this instance AND an independent second instance reject the revoked token!
	if _, resp := env.postJSON(t, "/api/user/getInfo", cToken, `{}`); resp["code"] != float64(1001) {
		t.Fatalf("Instance 1 accepted token after successful retry logout: %#v", resp)
	}
	inst2Guard := sessionguard.NewTokenGuard()
	inst2UserCache := cache.NewGoCache[models.User](time.Minute, time.Hour)
	inst2CCache := cache.NewGoCache[string](72*time.Hour, 48*time.Hour)
	loadFromDB := func(tok string) (models.User, error) {
		var u models.User
		err := env.db.Where("token = ?", tok).First(&u).Error
		return u, err
	}
	if _, st2, err2 := inst2Guard.ResolveSession(env.db, inst2UserCache, inst2CCache, cToken, loadFromDB); err2 != nil || st2 != sessionguard.TokenResolveInvalid {
		t.Fatalf("Instance 2 accepted token after retry logout: status=%v err=%v", st2, err2)
	}
}

func logoutWasConfirmed(resp map[string]interface{}) bool {
	data, _ := resp["data"].(map[string]interface{})
	return resp["code"] == float64(0) && data["revoked"] == true
}

func TestRememberedLogoutAcrossMixedRedisVersions(t *testing.T) {
	env := setupPR1AEnv(t)
	addr := startRouterMiniRESPServer(t)
	rdb := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	oldRedis := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() { _ = rdb.Close(); _ = oldRedis.Close() })
	global.UserToken = cache.NewRedisCache[models.User](rdb, "mixed:UserToken", time.Minute, 0)
	global.CUserToken = cache.NewRedisCache[string](rdb, "mixed:CUserToken", 72*time.Hour, 0)
	oldCache := cache.NewRedisCache[string](oldRedis, "mixed:CUserToken", 72*time.Hour, 0)
	user := models.User{
		Username: "mixed_version_user",
		Password: cmn.PasswordEncryption("testPass123"),
		Status:   1,
		Role:     2,
	}
	if err := env.db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	_, login := env.postJSON(t, "/api/login", "", `{"username":"mixed_version_user","password":"testPass123","remember":true}`)
	if login["code"] != float64(0) {
		t.Fatalf("remembered login failed: %#v", login)
	}
	token := login["data"].(map[string]interface{})["token"].(string)
	if _, visible, err := oldCache.GetErr(token); err != nil || visible {
		t.Fatalf("remembered login was exposed in the v0.4.1 session hash: visible=%v err=%v", visible, err)
	}

	// Model the v0.4.1 authentication gate and cache-only logout against the same Redis hash.
	legacyLogout := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		credential := r.Header.Get("token")
		if _, ok := oldCache.Get(credential); !ok {
			_, _ = io.WriteString(w, `{"code":1001,"msg":"Login expired"}`)
			return
		}
		oldCache.Delete(credential)
		_, _ = io.WriteString(w, `{"code":0,"msg":"OK"}`)
	}
	checkLegacyLogout := func(credential string, code float64) {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, "/api/logout", nil)
		request.Header.Set("token", credential)
		response := httptest.NewRecorder()
		legacyLogout(response, request)
		var legacy map[string]interface{}
		if err := json.Unmarshal(response.Body.Bytes(), &legacy); err != nil || legacy["code"] != code || logoutWasConfirmed(legacy) {
			t.Fatalf("expected v0.4.1 to return code %v without confirmation: response=%s err=%v", code, response.Body.String(), err)
		}
	}
	checkLegacyLogout(token, 1001)
	if err := env.db.First(&user, user.ID).Error; err != nil {
		t.Fatal(err)
	}
	legacyCredential := "550e8400-e29b-41d4-a716-446655440000-00000000000000000000000000000000"
	oldCache.SetDefault(legacyCredential, user.Token)
	checkLegacyLogout(legacyCredential, 0)
	if _, info := env.postJSON(t, "/api/user/getInfo", token, `{}`); info["code"] != float64(0) {
		t.Fatalf("new instance lost the remembered session after a legacy response: %#v", info)
	}
	if _, visible, err := oldCache.GetErr(token); err != nil || visible {
		t.Fatalf("new instance backfilled a persisted session into shared Redis: visible=%v err=%v", visible, err)
	}
	for i := 0; i < 2; i++ {
		if _, result := env.postJSON(t, "/api/logout", token, `{}`); !logoutWasConfirmed(result) {
			t.Fatalf("new logout did not confirm revocation (attempt %d): %#v", i+1, result)
		}
		if _, err := models.FindUserSessionByToken(env.db, token); !errors.Is(err, gorm.ErrRecordNotFound) {
			t.Fatalf("new logout confirmed before the session was removed: %v", err)
		}
	}
	if _, info := env.postJSON(t, "/api/user/getInfo", token, `{}`); info["code"] != float64(1001) {
		t.Fatalf("new instance accepted the revoked session: %#v", info)
	}
}

func TestPeerBootLeaseLossIsRetryableThroughHTTP(t *testing.T) {
	env := setupPR1AEnv(t)
	addr := startRouterMiniRESPServer(t)
	rdb := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() { _ = rdb.Close() })
	global.UserToken = cache.NewRedisCache[models.User](rdb, "lease_http:UserToken", time.Minute, 0)
	clientCache := cache.NewRedisCache[string](rdb, "lease_http:CUserToken", time.Hour, 0)
	global.CUserToken = clientCache
	user := models.User{Username: "temporary_peer_user", Password: "test-hash", Token: "temporary-peer-user-token", Status: 1, Role: 2}
	if err := env.db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	issuer := sessionguard.NewTokenGuard()
	boot := issuer.CurrentBootID()
	token, err := issuer.BuildEphemeralToken()
	if err != nil {
		t.Fatal(err)
	}
	clientCache.Set(token, user.Token, sessionguard.SessionDefaultTTL)
	assertCode := func(code float64) {
		t.Helper()
		for _, path := range []string{"/api/user/getInfo", "/api/user/getAuthInfo"} {
			if _, response := env.postJSON(t, path, token, `{}`); response["code"] != code {
				t.Fatalf("%s got %#v, want code %v", path, response, code)
			}
		}
	}
	assertCode(1200)
	if err := clientCache.RegisterBoot(boot, time.Minute); err != nil {
		t.Fatal(err)
	}
	if err := clientCache.SetBootLease(boot, time.Minute); err != nil {
		t.Fatal(err)
	}
	assertCode(0)
	if err := clientCache.RetireBootLease(boot, time.Minute); err != nil {
		t.Fatal(err)
	}
	if err := clientCache.SetBootLease(boot, time.Minute); err != nil {
		t.Fatal(err)
	}
	assertCode(1001)
}

type bootBoundarySessionCache struct {
	*cache.RedisCacheStruct[string]
	beforeSet            func(string)
	beforeRegisterReturn func()
}

func (c bootBoundarySessionCache) Set(key, value string, ttl time.Duration) {
	if c.beforeSet != nil {
		c.beforeSet(key)
	}
	c.RedisCacheStruct.Set(key, value, ttl)
}

func (c bootBoundarySessionCache) RegisterBoot(boot string, ttl time.Duration) error {
	err := c.RedisCacheStruct.RegisterBoot(boot, ttl)
	if c.beforeRegisterReturn != nil {
		c.beforeRegisterReturn()
	}
	return err
}

func TestSharedTemporaryLoginRequiresAcknowledgedCurrentBoot(t *testing.T) {
	env := setupPR1AEnv(t)
	addr := startRouterMiniRESPServer(t)
	rdb := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() { _ = rdb.Close() })
	global.UserToken = cache.NewRedisCache[models.User](rdb, "login_rotation:UserToken", time.Minute, 0)
	clientCache := cache.NewRedisCache[string](rdb, "login_rotation:CUserToken", time.Hour, 0)
	global.CUserToken = clientCache
	user := models.User{Username: "temporary_login_user", Password: cmn.PasswordEncryption("fixture-password"), Status: 1, Role: 2}
	if err := env.db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	const request = `{"username":"temporary_login_user","password":"fixture-password","remember":false}`
	registered, release := make(chan struct{}), make(chan struct{})
	var firstRegistration, releaseRegistration sync.Once
	finishRegistration := func() { releaseRegistration.Do(func() { close(release) }) }
	lifecycleCache := bootBoundarySessionCache{
		RedisCacheStruct: clientCache,
		beforeRegisterReturn: func() {
			firstRegistration.Do(func() {
				close(registered)
				<-release
			})
		},
	}
	started := make(chan func(), 1)
	defer func() {
		finishRegistration()
		(<-started)()
	}()
	go func() { started <- sessionguard.StartBootLiveness(lifecycleCache, 0, 0) }()
	select {
	case <-registered:
	case stop := <-started:
		started <- stop
		t.Fatal("boot liveness started without waiting for registration")
	}
	if _, response := env.postJSON(t, "/api/login", "", request); response["code"] != float64(-1) || response["data"] != nil {
		t.Fatalf("expected no session before registration was acknowledged: %#v", response)
	}
	if _, response := env.postJSON(t, "/api/login", "", strings.Replace(request, "false", "true", 1)); response["code"] != float64(0) {
		t.Fatalf("remembered sign-in must work before temporary-session initialization: %#v", response)
	}
	// Release initialization before testing rotation during session persistence.
	finishRegistration()
	stop := <-started
	started <- stop
	for _, tc := range []struct {
		name      string
		beforeSet func(string)
	}{
		{"rotation", func(string) { sessionguard.RotateBootID() }},
		{"identity eviction", func(token string) {
			id, ok := sessionguard.ExtractEphemeralBootID(token)
			if !ok {
				t.Fatal("expected a temporary token")
			}
			if err := rdb.Del(context.Background(), clientCache.BootIdentityKey(id)).Err(); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		global.CUserToken = bootBoundarySessionCache{RedisCacheStruct: clientCache, beforeSet: tc.beforeSet}
		if _, response := env.postJSON(t, "/api/login", "", request); response["code"] != float64(-1) || response["data"] != nil {
			t.Fatalf("expected a retry without session data after %s: %#v", tc.name, response)
		}
	}
	sessionguard.RotateBootID()
	global.CUserToken = clientCache
	if _, response := env.postJSON(t, "/api/login", "", request); response["code"] != float64(0) {
		t.Fatalf("temporary sign-in failed after rotation: %#v", response)
	}
}

func startRouterMiniRESPServer(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	var (
		mu       sync.Mutex
		hashes   = make(map[string]map[string]string)
		stringsM = make(map[string]string)
		expiry   = make(map[string]time.Time)
	)

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				r := bufio.NewReader(c)
				for {
					line, err := r.ReadString('\n')
					if err != nil {
						return
					}
					line = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
					if line == "" || line[0] != '*' {
						return
					}
					n, err := strconv.Atoi(line[1:])
					if err != nil {
						return
					}
					args := make([]string, 0, n)
					for i := 0; i < n; i++ {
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
					mu.Lock()
					switch cmd {
					case "HELLO":
						_, _ = c.Write([]byte("-ERR unknown command 'HELLO'\r\n"))
					case "PING":
						_, _ = c.Write([]byte("+PONG\r\n"))
					case "SELECT", "CLIENT":
						_, _ = c.Write([]byte("+OK\r\n"))
					case "HSET":
						h := hashes[args[1]]
						if h == nil {
							h = make(map[string]string)
							hashes[args[1]] = h
						}
						h[args[2]] = args[3]
						_, _ = c.Write([]byte(":1\r\n"))
					case "HGET":
						if h, ok := hashes[args[1]]; ok {
							if v, exists := h[args[2]]; exists {
								_, _ = fmt.Fprintf(c, "$%d\r\n%s\r\n", len(v), v)
								mu.Unlock()
								continue
							}
						}
						_, _ = c.Write([]byte("$-1\r\n"))
					case "HDEL":
						removed := 0
						if h, ok := hashes[args[1]]; ok {
							for _, f := range args[2:] {
								if _, exists := h[f]; exists {
									delete(h, f)
									removed++
								}
							}
						}
						_, _ = fmt.Fprintf(c, ":%d\r\n", removed)
					case "SET":
						if _, exists := stringsM[args[1]]; exists && strings.EqualFold(args[len(args)-1], "NX") {
							_, _ = c.Write([]byte("$-1\r\n"))
							break
						}
						stringsM[args[1]] = args[2]
						delete(expiry, args[1])
						for i := 3; i+1 < len(args); i += 2 {
							opt := strings.ToUpper(args[i])
							ttlVal, parseErr := strconv.ParseInt(args[i+1], 10, 64)
							if parseErr == nil && ttlVal > 0 {
								if opt == "EX" {
									expiry[args[1]] = time.Now().Add(time.Duration(ttlVal) * time.Second)
								} else if opt == "PX" {
									expiry[args[1]] = time.Now().Add(time.Duration(ttlVal) * time.Millisecond)
								}
							}
						}
						_, _ = c.Write([]byte("+OK\r\n"))
					case "GET":
						if exp, ok := expiry[args[1]]; ok && !time.Now().Before(exp) {
							delete(stringsM, args[1])
							delete(expiry, args[1])
						}
						if v, ok := stringsM[args[1]]; ok {
							_, _ = fmt.Fprintf(c, "$%d\r\n%s\r\n", len(v), v)
						} else {
							_, _ = c.Write([]byte("$-1\r\n"))
						}
					case "DEL":
						removed := 0
						for _, k := range args[1:] {
							if _, ok := hashes[k]; ok {
								delete(hashes, k)
								removed++
							}
							if _, ok := stringsM[k]; ok {
								delete(stringsM, k)
								delete(expiry, k)
								removed++
							}
						}
						_, _ = fmt.Fprintf(c, ":%d\r\n", removed)
					default:
						_, _ = fmt.Fprintf(c, "-ERR unsupported %s\r\n", cmd)
					}
					mu.Unlock()
				}
			}(conn)
		}
	}()
	return ln.Addr().String()
}

func TestCraftedCredentialsCannotDeleteBootLeaseOrOtherSessions(t *testing.T) {
	env := setupPR1AEnv(t)
	addr := startRouterMiniRESPServer(t)

	rdb := redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	t.Cleanup(func() { _ = rdb.Close() })

	redisUserCache := cache.NewRedisCache[models.User](rdb, "router_sec:UserToken", time.Minute, 0)
	redisCCache := cache.NewRedisCache[string](rdb, "router_sec:CUserToken", 72*time.Hour, 0)
	global.UserToken = redisUserCache
	global.CUserToken = redisCCache

	stopLiveness := sessionguard.StartBootLiveness(global.CUserToken, 10*time.Second, 2*time.Second)
	defer stopLiveness()

	alice := models.User{
		Username: "alice_crafted_sec",
		Password: cmn.PasswordEncryption("alicePass123"),
		Name:     "Alice Sec",
		Status:   1,
		Role:     2,
	}
	bob := models.User{
		Username: "bob_crafted_sec",
		Password: cmn.PasswordEncryption("bobPass123"),
		Name:     "Bob Sec",
		Status:   1,
		Role:     2,
	}
	if err := env.db.Create(&alice).Error; err != nil {
		t.Fatal(err)
	}
	if err := env.db.Create(&bob).Error; err != nil {
		t.Fatal(err)
	}

	// Alice logs in temporarily (ephemeral), Bob logs in with remember=true.
	_, aliceLogin := env.postJSON(t, "/api/login", "", `{"username":"alice_crafted_sec","password":"alicePass123","remember":false}`)
	if aliceLogin["code"] != float64(0) {
		t.Fatalf("alice login failed: %#v", aliceLogin)
	}
	aliceEpTok := aliceLogin["data"].(map[string]interface{})["token"].(string)
	aliceBootID, ok := sessionguard.ExtractEphemeralBootID(aliceEpTok)
	if !ok {
		t.Fatalf("expected valid ephemeral token for alice, got %q", aliceEpTok)
	}

	_, bobLogin := env.postJSON(t, "/api/login", "", `{"username":"bob_crafted_sec","password":"bobPass123","remember":true}`)
	if bobLogin["code"] != float64(0) {
		t.Fatalf("bob login failed: %#v", bobLogin)
	}
	bobRmTok := bobLogin["data"].(map[string]interface{})["token"].(string)

	// Reload persisted bTokens for crafted attack payloads and legacy token test.
	if err := env.db.First(&alice, alice.ID).Error; err != nil {
		t.Fatal(err)
	}
	if err := env.db.First(&bob, bob.ID).Error; err != nil {
		t.Fatal(err)
	}

	// Also seed a real pre-PR #13 legacy token for Alice to verify backward compatibility.
	legacyTok := "550e8400-e29b-41d4-a716-446655440000-0123456789abcdef0123456789abcdef"
	redisCCache.Set(legacyTok, alice.Token, sessionguard.SessionDefaultTTL)

	// Crafted credentials an attacker might send to /api/logout or auth endpoints:
	craftedPayloads := []string{
		redisCCache.BootLeaseKey(aliceBootID),
		sessionguard.BootLivenessKey(aliceBootID),
		"session_boot_alive:" + aliceBootID,
		"router_sec:CUserToken",
		bob.Token,                         // Bob's internal 32-char bToken
		models.HashSessionToken(bobRmTok), // Bob's internal user_session token_hash
		"ep_" + aliceBootID + "_bad",
		"rm_not_valid_hex",
	}

	for _, crafted := range craftedPayloads {
		if _, logoutResp := env.postJSON(t, "/api/logout", crafted, `{}`); logoutResp["code"] != float64(1001) {
			t.Fatalf("POST /api/logout did not reject crafted token %q with 1001: %#v", crafted, logoutResp)
		}
		if _, authResp := env.postJSON(t, "/api/user/getInfo", crafted, `{}`); authResp["code"] != float64(1001) {
			t.Fatalf("POST /api/user/getInfo did not reject crafted token %q with 1001: %#v", crafted, authResp)
		}
	}

	// Verify instance boot lease is STILL intact in Redis!
	if state, err := redisCCache.GetBootLease(aliceBootID); err != nil || state != cache.BootLeaseActive {
		t.Fatalf("crafted logout/auth compromised boot lease for bootID %s: state=%v err=%v", aliceBootID, state, err)
	}
	// Verify Alice's ephemeral session STILL works on this instance AND a live peer instance!
	if _, infoResp := env.postJSON(t, "/api/user/getInfo", aliceEpTok, `{}`); infoResp["code"] != float64(0) {
		t.Fatalf("Alice ephemeral session broke after crafted logout/auth attempts: %#v", infoResp)
	}
	peerGuard := sessionguard.NewTokenGuard()
	loadFromDB := func(tok string) (models.User, error) {
		var u models.User
		err := env.db.Where("token = ?", tok).First(&u).Error
		return u, err
	}
	if got, st, err := peerGuard.ResolveSession(env.db, redisUserCache, redisCCache, aliceEpTok, loadFromDB); err != nil || st != sessionguard.TokenResolveActive || got.ID != alice.ID {
		t.Fatalf("peer instance rejected Alice ephemeral session after crafted attempts: got=%+v status=%v err=%v", got, st, err)
	}
	// Verify Bob's remembered session STILL works!
	if _, bobInfo := env.postJSON(t, "/api/user/getInfo", bobRmTok, `{}`); bobInfo["code"] != float64(0) {
		t.Fatalf("Bob remembered session broke after crafted attempts: %#v", bobInfo)
	}
	// Verify legitimate pre-PR #13 legacy token authenticates AND logs out cleanly!
	if _, legInfo := env.postJSON(t, "/api/user/getInfo", legacyTok, `{}`); legInfo["code"] != float64(0) {
		t.Fatalf("legitimate pre-PR #13 legacy token failed auth: %#v", legInfo)
	}
	if _, legLogout := env.postJSON(t, "/api/logout", legacyTok, `{}`); !logoutWasConfirmed(legLogout) {
		t.Fatalf("legitimate pre-PR #13 legacy token failed logout: %#v", legLogout)
	}
	if _, legAfter := env.postJSON(t, "/api/user/getInfo", legacyTok, `{}`); legAfter["code"] != float64(1001) {
		t.Fatalf("logged-out legacy token was still accepted: %#v", legAfter)
	}
}
