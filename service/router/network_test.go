package router

import (
	"fmt"
	"testing"

	"leon-panel/lib/cmn"
	"leon-panel/models"
)

func TestNetworkPolicyRoutes(t *testing.T) {
	env := setupPR1AEnv(t)
	login := func(name string, role int) string {
		user := models.User{Username: name, Name: name, Password: cmn.PasswordEncryption("samplePass123"), Role: role, Status: 1, Mail: name + "@example.test", ReferralCode: name}
		if err := env.db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}
		_, result := env.postJSON(t, "/api/login", "", fmt.Sprintf(`{"username":"%s","password":"samplePass123"}`, name))
		if result["code"] != float64(0) {
			t.Fatal("fixture login failed")
		}
		return result["data"].(map[string]interface{})["token"].(string)
	}
	admin := login("admin001", 1)
	member := login("user0002", 2)
	const get = "/api/system/network/get"
	const save = "/api/system/network/save"
	const cfg = `{"trustedOrigin":"https://panel.lan.test"}`
	for _, path := range []string{get, save} {
		if _, res := env.postJSON(t, path, "", cfg); res["code"] != float64(1000) {
			t.Fatalf("anonymous request on %s: %#v", path, res)
		}
	}
	if _, res := env.postJSON(t, save, member, cfg); res["code"] != float64(1005) {
		t.Fatalf("member save: %#v", res)
	}
	if _, res := env.postJSON(t, save, admin, cfg); res["code"] != float64(0) {
		t.Fatalf("admin save: %#v", res)
	}
	_, result := env.postJSON(t, get, member, "{}")
	value, _ := result["data"].(map[string]interface{})
	if value["trustedOrigin"] != "https://panel.lan.test" {
		t.Fatalf("member policy: %#v", result)
	}
}
