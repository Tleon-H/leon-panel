package system

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"leon-panel/api/api_v1/common/base"
	"leon-panel/models"

	"github.com/gin-gonic/gin"
)

func TestNetworkConfigAuthorizationAndIsolation(t *testing.T) {
	openModuleConfigDB(t)
	api := ModuleConfigApi{}
	const payload = `{"trustedOrigin":"https://panel.lan.test:8443","endpoint":"https://check.lan.test/id","marker":"sample_marker_123","mode":"auto"}`
	save := func(role, visit int, body string) float64 {
		recorder := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(recorder)
		ctx.Request = httptest.NewRequest("POST", "/", bytes.NewBufferString(body))
		ctx.Set("userInfo", models.User{BaseModel: models.BaseModel{ID: 7}, Role: role})
		ctx.Set(base.GIN_GET_VISIT_MODE, visit)
		api.SaveNetwork(ctx)
		var result struct{ Code float64 }
		if err := json.Unmarshal(recorder.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result.Code
	}
	if save(2, base.VISIT_MODE_LOGIN, payload) != 1005 || save(1, base.VISIT_MODE_PUBLIC, payload) != 1005 {
		t.Fatal("member or public visitor could edit the instance policy")
	}
	if save(1, base.VISIT_MODE_LOGIN, payload) != 0 {
		t.Fatal("admin could not save")
	}
	if save(1, base.VISIT_MODE_LOGIN, `{"trustedOrigin":"https://panel.test/path"}`) != 1400 {
		t.Fatal("accepted invalid policy")
	}
	// A generic module of the same name can only affect the caller's own row.
	performModuleConfig(t, api.Save, `{"userId":0,"name":"leon-network-v1","value":{"endpoint":"https://other.test"}}`, 8, base.VISIT_MODE_LOGIN, true)
	res := performModuleConfig(t, api.GetNetwork, "{}", 8, base.VISIT_MODE_LOGIN, true)
	value, _ := res["data"].(map[string]interface{})
	if len(value) != 3 || value["endpoint"] != "https://check.lan.test/id" || value["marker"] != "sample_marker_123" || value["trustedOrigin"] != "https://panel.lan.test:8443" {
		t.Fatalf("instance policy mismatch: %#v", res)
	}
	if performModuleConfig(t, api.GetNetwork, "{}", 7, base.VISIT_MODE_PUBLIC, true)["data"] != nil ||
		performModuleConfig(t, api.GetNetwork, "{}", 0, 0, false)["data"] != nil {
		t.Fatal("exposed policy to unauthenticated reader")
	}
	if save(1, base.VISIT_MODE_LOGIN, `{}`) != 0 {
		t.Fatal("admin could not clear policy")
	}
	if cleared := performModuleConfig(t, api.GetNetwork, "{}", 8, base.VISIT_MODE_LOGIN, true)["data"].(map[string]interface{}); cleared["endpoint"] != "" {
		t.Fatal("endpoint persisted after clearing")
	}
}

func TestNetworkPolicyFormat(t *testing.T) {
	const marker = "sample_marker_123"
	for _, policy := range []networkConfig{
		{TrustedOrigin: "https://panel.test/"},
		{TrustedOrigin: "http://[::1]:8080"},
		{Endpoint: "https://check.lan.test/identity", Marker: marker},
	} {
		if !policy.valid() {
			t.Errorf("rejected valid policy %#v", policy)
		}
	}
	for _, policy := range []networkConfig{
		{TrustedOrigin: "https://panel.test/.."},
		{TrustedOrigin: "//panel.test"},
		{TrustedOrigin: "https://panel.test:65536"},
		{Endpoint: "http://check.test", Marker: marker},
		{Endpoint: "https://user:pass@check.test", Marker: marker},
		{Endpoint: "https://check.test/?token=x", Marker: marker},
		{Endpoint: "https://check.test/#x", Marker: marker},
		{Endpoint: "https://check.test"},
		{Endpoint: "https://check.test", Marker: "short"},
		{Marker: marker},
	} {
		if policy.valid() {
			t.Errorf("accepted invalid policy %#v", policy)
		}
	}
}
