package router

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"leon-panel/lib/cmn"
	"leon-panel/models"
)

func TestKomariAdminIsolation(t *testing.T) {
	t.Setenv("KOMARI_BASE_URL", "https://127.0.0.1:0")
	env := setupPR1AEnv(t)
	login := func(name string, role int) (string, uint) {
		u := models.User{Username: name, Name: name, Password: cmn.PasswordEncryption("sample1234"), Status: 1, Role: role}
		if err := env.db.Create(&u).Error; err != nil {
			t.Fatal(err)
		}
		_, res := env.postJSON(t, "/api/login", "", `{"username":"`+name+`","password":"sample1234"}`)
		if res["code"] != float64(0) {
			t.Fatal("login failed")
		}
		return res["data"].(map[string]any)["token"].(string), u.ID
	}
	admin, id := login("sampleadmin", 1)
	member, _ := login("samplemember", 2)
	check := func(token string, code int, wantID uint) {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/api/system/komari/overview", nil)
		req.Header.Set("token", token)
		w := httptest.NewRecorder()
		env.engine.ServeHTTP(w, req)
		var result struct {
			Code int
			Data *struct {
				AccountID uint
				Overview  struct{ Unavailable bool }
			}
		}
		if w.Code != 200 || w.Header().Get("Cache-Control") != "private, no-store" || json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Code != code {
			t.Fatalf("got code %d want %d", result.Code, code)
		}
		if wantID == 0 && result.Data != nil || wantID != 0 && (result.Data == nil || result.Data.AccountID != wantID || !result.Data.Overview.Unavailable) {
			t.Error("wrong identity or fallback")
		}
	}
	check("", 1000, 0)
	check(member, 1005, 0)
	_, enabled := env.postJSON(t, "/api/system/komari/overview?enabledOnly=1", admin, "{}")
	if data, ok := enabled["data"].(map[string]any); !ok || len(data) != 1 || data["accountId"] != float64(id) {
		t.Fatal("hidden view should only confirm the admin identity")
	}
	check(admin, 0, id)
	check(member, 1005, 0)
	_, logout := env.postJSON(t, "/api/logout", admin, "{}")
	if logout["code"] != float64(0) {
		t.Fatal("logout failed")
	}
	check(admin, 1001, 0)
	t.Setenv("KOMARI_BASE_URL", "")
	env = setupPR1AEnv(t)
	admin, _ = login("sampleadmin", 1)
	check(admin, 0, 0)
}
