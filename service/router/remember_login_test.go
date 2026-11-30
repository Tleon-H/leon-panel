package router

import (
	"errors"
	"fmt"
	"leon-panel/global"
	"leon-panel/lib/cache"
	"leon-panel/lib/cmn"
	"leon-panel/models"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/gorm"
)

func simulateColdProcessRestart(t *testing.T, env *pr1aTestEnv) {
	t.Helper()
	// Replace in-memory token caches with brand-new empty instances and rebuild the router,
	// modeling a container recreation / image upgrade where RAM is wiped while ./database persists.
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
