package router

import (
	"crypto/rand"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"leon-panel/lib/cmn"
	"leon-panel/lib/credential"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"
)

func TestBackupVerificationForPreUpgradeSessions(t *testing.T) {
	for _, legacy := range []bool{true, false} {
		t.Run(fmt.Sprintf("legacy=%t", legacy), func(t *testing.T) {
			env := setupPR1AEnv(t)
			password := rand.Text()
			username := "backup_admin"
			stored := cmn.PasswordEncryption(password)
			if !legacy {
				var err error
				stored, err = credential.NewPassword(username, password)
				if err != nil {
					t.Fatal(err)
				}
			}
			actor := models.User{Username: username, Role: 1, Status: 1, Password: stored, Token: (rand.Text() + rand.Text())[:32]}
			if err := env.db.Create(&actor).Error; err != nil {
				t.Fatal(err)
			}
			remember := func(user models.User) string {
				t.Helper()
				token, err := sessionguard.BuildRememberToken()
				if err != nil {
					t.Fatal(err)
				}
				err = models.CreateUserSession(env.db, &models.UserSession{TokenHash: models.HashSessionToken(token), UserID: user.ID, BToken: user.Token, RememberMe: true, ExpiresAt: models.NormalizeSessionExpiry(time.Now().Add(24 * time.Hour))})
				if err != nil {
					t.Fatal(err)
				}
				return token
			}
			first, second := remember(actor), remember(actor)
			const verify = "/api/backup/verification"
			check := func(token, body string, want bool) {
				t.Helper()
				raw, res := env.postJSON(t, verify, token, body)
				data, ok := res["data"].(map[string]interface{})
				if res["code"] != float64(0) || !ok || data["recent"] != want {
					t.Fatal("unexpected verification result")
				}
				if strings.Contains(raw, password) || strings.Contains(raw, token) || strings.Contains(raw, stored) {
					t.Fatal("sensitive verification response")
				}
			}
			check(first, "{}", false)
			for _, endpoint := range []string{"/api/backup/export", "/api/backup/restore"} {
				raw, res := env.postJSON(t, endpoint, first, "{}")
				if res["code"] != float64(-1) || !strings.Contains(raw, "verificationRequired") {
					t.Fatal("old session authorized without verification")
				}
			}
			check(first, fmt.Sprintf(`{"password":%q}`, password), true)
			check(first, "{}", true)
			check(second, "{}", false)
			var live models.User
			if err := env.db.First(&live, actor.ID).Error; err != nil || live.Password != stored || live.Token != actor.Token {
				t.Fatal("read-only verification mutated credentials")
			}
			for _, token := range []string{first, second} {
				if _, res := env.postJSON(t, "/api/user/getInfo", token, "{}"); res["code"] != float64(0) {
					t.Fatal("existing login was revoked")
				}
			}
			if strings.Contains(env.logs.String(), password) {
				t.Fatal("confirmation entered logs")
			}
			_, _ = env.postJSON(t, "/api/logout", first, "{}")
			if _, res := env.postJSON(t, verify, first, "{}"); res["code"] != float64(1001) {
				t.Fatal("confirmation replaced session authorization")
			}
			regular := models.User{Username: "backup_member", Role: 2, Status: 1, Password: stored, Token: (rand.Text() + rand.Text())[:32]}
			if err := env.db.Create(&regular).Error; err != nil {
				t.Fatal(err)
			}
			token := remember(regular)
			for _, endpoint := range []string{verify, "/api/backup/export", "/api/backup/restore"} {
				if _, res := env.postJSON(t, endpoint, token, "{}"); res["code"] != float64(1005) {
					t.Fatal("member reached admin operation")
				}
				req := httptest.NewRequest(http.MethodPost, endpoint, nil)
				w := httptest.NewRecorder()
				env.engine.ServeHTTP(w, req)
				if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" || !strings.Contains(w.Body.String(), `"code":1000`) {
					t.Fatal("visitor response unprotected")
				}
			}
		})
	}
}

// Use the actual login and backup routes, with no sleeps on the wall clock.
func TestBackupConfirmationExpiresWithoutExpiringLogin(t *testing.T) {
	env := setupPR1AEnv(t)
	pass := rand.Text()
	username := "clock-admin"
	stored, err := credential.NewPassword(username, pass)
	if err != nil {
		t.Fatal(err)
	}
	if err := env.db.Create(&models.User{Username: username, Password: stored, Status: 1, Role: 1}).Error; err != nil {
		t.Fatal(err)
	}
	synctest.Test(t, func(t *testing.T) {
		_, login := env.postJSON(t, "/api/login", "", fmt.Sprintf(`{"username":%q,"password":%q}`, username, pass))
		if login["code"] != float64(0) {
			t.Fatal("sign-in failed")
		}
		token := login["data"].(map[string]any)["token"].(string)
		const path = "/api/backup/verification"
		check := func(want bool) {
			t.Helper()
			_, state := env.postJSON(t, path, token, "{}")
			if state["code"] != float64(0) || state["data"].(map[string]any)["recent"] != want {
				t.Fatal("unexpected freshness")
			}
		}
		check(true)
		time.Sleep(4*time.Minute + 59*time.Second)
		check(true)
		time.Sleep(time.Second)
		check(false)
		for _, route := range []string{"export", "restore"} {
			raw, _ := env.postJSON(t, "/api/backup/"+route, token, "{}")
			if !strings.Contains(raw, "verificationRequired") {
				t.Fatal("approval survived beyond five minutes")
			}
		}
		_, state := env.postJSON(t, path, token, fmt.Sprintf(`{"password":%q}`, pass))
		if state["code"] != float64(0) {
			t.Fatal("current password rejected")
		}
		check(true)
		if _, state := env.postJSON(t, "/api/user/getInfo", token, "{}"); state["code"] != float64(0) {
			t.Fatal("session changed")
		}
	})
}
