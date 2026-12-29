package system

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"leon-panel/global"
	"leon-panel/models"
)

const studioName = "module-leonStudioConfig"

func TestStudioPreservesNumbersBeyondBrowserPrecision(t *testing.T) {
	db := openModuleConfigDB(t)
	api := ModuleConfigApi{}
	const exact = `{"widgets":[{"id":"a","type":"memo","extra":9007199254740993},{"id":"b","type":"memo","extra":9007199254740992}],"other":9007199254740993}`
	if err := db.Create(&models.ModuleConfig{UserId: 7, Name: studioName, ValueJson: exact}).Error; err != nil {
		t.Fatal(err)
	}
	// The browser cannot distinguish these two numbers. Change the font,
	// reorder the widgets and verify their original extensions by ID.
	base := strings.ReplaceAll(exact, "9007199254740993", "9007199254740992")
	const next = `{"modular":{"fontPreset":"rounded-ui"},"widgets":[{"id":"b","type":"memo","extra":9007199254740992},{"id":"a","type":"memo","extra":9007199254740992}],"other":9007199254740992}`
	body := fmt.Sprintf(`{"name":"%s","studioBase":%s,"value":%s}`, studioName, base, next)
	if res := performModuleConfig(t, api.Save, body, 7, 0, false); res["code"] != float64(0) {
		t.Fatal(res)
	}
	var saved models.ModuleConfig
	if err := db.Where("user_id=? AND name=?", 7, studioName).First(&saved).Error; err != nil {
		t.Fatal(err)
	}
	var value struct {
		Other   json.Number
		Widgets []struct {
			ID    string
			Extra json.Number
		}
	}
	if err := json.Unmarshal([]byte(saved.ValueJson), &value); err != nil {
		t.Fatal(err)
	}
	if value.Other != "9007199254740993" || len(value.Widgets) != 2 ||
		value.Widgets[0].ID != "b" || value.Widgets[0].Extra != "9007199254740992" ||
		value.Widgets[1].ID != "a" || value.Widgets[1].Extra != "9007199254740993" {
		t.Fatalf("stored numbers changed: %s", saved.ValueJson)
	}
}

func TestStudioChildIDsMatchBrowserTrim(t *testing.T) {
	for _, tc := range []struct {
		name, original, submitted string
		conflict                  bool
	}{
		{"BOM", "\ufeff", "todo-2", false},
		{"next line", "\u0085", "\u0085", false},
		{"mixed whitespace", " \ufeff\t\u3000", "todo-2", false},
		{"ordinary", "b", "b", false},
		{"nonblank verbatim", " \ufeffB\u0085 ", " \ufeffB\u0085 ", false},
		{"duplicate", "a", "a", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := openModuleConfigDB(t)
			// Delete A. The browser sends B's pre-deletion ID and a rounded number.
			raw := fmt.Sprintf(`{"widgets":[{"id":"w","type":"todo","todoItems":[{"id":"a","text":"A"},{"id":%q,"text":"B","extra":9007199254740993}]}]}`, tc.original)
			if err := db.Create(&models.ModuleConfig{UserId: 7, Name: studioName, ValueJson: raw}).Error; err != nil {
				t.Fatal(err)
			}
			base := strings.ReplaceAll(raw, "9007199254740993", "9007199254740992")
			next := fmt.Sprintf(`{"widgets":[{"id":"w","type":"todo","todoItems":[{"id":%q,"text":"B","extra":9007199254740992}]}]}`, tc.submitted)
			body := fmt.Sprintf(`{"name":"%s","studioBase":%s,"value":%s}`, studioName, base, next)
			api := ModuleConfigApi{}
			res := performModuleConfig(t, api.Save, body, 7, 0, false)
			var saved models.ModuleConfig
			if err := db.Where("user_id=? AND name=?", 7, studioName).First(&saved).Error; err != nil {
				t.Fatal(err)
			}
			if tc.conflict {
				if res["code"] != float64(models.StudioConflictCode) || saved.ValueJson != raw {
					t.Fatalf("ambiguous write was not rejected: %v, %s", res, saved.ValueJson)
				}
				return
			}
			var value struct {
				Widgets []struct {
					TodoItems []struct {
						ID, Text string
						Extra    json.Number
					}
				}
			}
			if err := json.Unmarshal([]byte(saved.ValueJson), &value); err != nil {
				t.Fatal(err)
			}
			if res["code"] != float64(0) || len(value.Widgets) != 1 || len(value.Widgets[0].TodoItems) != 1 {
				t.Fatalf("unexpected deletion result: %v, %s", res, saved.ValueJson)
			}
			if item := value.Widgets[0].TodoItems[0]; item.ID != tc.submitted || item.Text != "B" || item.Extra != "9007199254740993" {
				t.Fatalf("lost entry or precision: %v, %s", res, saved.ValueJson)
			}
		})
	}
}

func TestStudioReadMissingAndInvalidAreDistinct(t *testing.T) {
	db := openModuleConfigDB(t)
	api := ModuleConfigApi{}
	read := func() map[string]interface{} {
		return performModuleConfig(t, api.GetByName, `{"name":"module-leonStudioConfig"}`, 7, 0, false)
	}
	result := read()
	if value, ok := result["data"]; !ok || value != nil || result["code"] != float64(0) {
		t.Fatalf("missing record must be an explicit null, got %v", result)
	}
	for _, raw := range []string{
		"null", "{", "[]", "{}", `{"widgets":null}`, `{"widgets":{}}`,
		`{"widgets":[null]}`, `{"widgets":[{"type":"bogus"}]}`,
		`{"widgets":[{"type":"memo","content":{}}]}`, `{"modular":[]}`, `{"effects":"bad"}`,
	} {
		if err := db.Create(&models.ModuleConfig{UserId: 7, Name: studioName, ValueJson: raw}).Error; err != nil {
			t.Fatal(err)
		}
		if read()["code"] == float64(0) {
			t.Fatalf("invalid record %q was reported as missing or valid", raw)
		}
		if performModuleConfig(t, api.Save, `{"name":"module-leonStudioConfig","value":{"widgets":[]}}`, 7, 0, false)["code"] == float64(0) {
			t.Fatalf("default write replaced malformed row %q", raw)
		}
		if err := db.Where("user_id = ?", 7).Delete(&models.ModuleConfig{}).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Create(&models.ModuleConfig{UserId: 7, Name: studioName, ValueJson: `{"layoutMode":"dock","themePreset":"bauhaus-grid"}`}).Error; err != nil {
		t.Fatal(err)
	}
	if read()["code"] != float64(0) {
		t.Fatal("pre-widget account must still load")
	}
	if performModuleConfig(t, api.Save, `{"name":"module-leonStudioConfig","studioBase":{"layoutMode":"dock","themePreset":"bauhaus-grid"},"value":{"layoutMode":"dock","modular":{"iconShape":"sharp"}}}`, 7, 0, false)["code"] != float64(0) {
		t.Fatal("a style edit should not force a widget migration")
	}
}

func TestStudioProtectWidgetCountOnSave(t *testing.T) {
	openModuleConfigDB(t)
	api := ModuleConfigApi{}
	widgets := make([]interface{}, 14)
	for i := range widgets {
		widgets[i] = map[string]interface{}{"id": fmt.Sprintf("w%d", i), "type": "memo", "content": "original"}
	}
	save := func(user uint, list interface{}, deleted ...string) bool {
		t.Helper()
		base, err := models.ReadStudioModule(global.Db, user, studioName)
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(map[string]interface{}{
			"name": studioName, "deletedWidgetIds": deleted, "studioBase": base,
			"value": map[string]interface{}{"widgets": list},
		})
		if err != nil {
			t.Fatal(err)
		}
		return performModuleConfig(t, api.Save, string(raw), user, 0, false)["code"] == float64(0)
	}
	if !save(7, widgets[:11]) || !save(7, widgets[:12]) || save(7, widgets[:13]) {
		t.Fatal("should permit 11 → 12 and reject 12 → 13")
	}
	old := models.ModuleConfig{UserId: 8, Name: studioName, Value: map[string]interface{}{"widgets": widgets}}
	if err := old.Save(global.Db); err != nil {
		t.Fatal(err)
	}
	if save(8, widgets[:12]) || save(8, []interface{}{}) || save(8, nil) || save(7, widgets) {
		t.Fatal("a stale or malformed client should not overwrite a legacy record or borrow another account's capacity")
	}
	widgets[13].(map[string]interface{})["content"] = "edited"
	widgets[0], widgets[13] = widgets[13], widgets[0]
	if !save(8, widgets) || !save(8, widgets[:13], "w0") {
		t.Fatal("legacy widgets should remain editable, movable and individually removable")
	}
	cfg, err := (&models.ModuleConfig{}).GetConfigByUserIdAndName(global.Db, 8, studioName)
	if err != nil {
		t.Fatal(err)
	}
	got := cfg["widgets"].([]interface{})
	if len(got) != 13 || got[0].(map[string]interface{})["content"] != "edited" {
		t.Fatalf("lost widget data %v", got)
	}
	widgets[1].(map[string]interface{})["id"] = "new"
	if save(8, widgets[:13], "w1") || !save(8, widgets[:12], "w1", "w12") {
		t.Fatal("new widgets must wait until count is within limit")
	}
}

func TestStudioLegacyWidgetIdentityOnExplicitSave(t *testing.T) {
	db := openModuleConfigDB(t)
	api := ModuleConfigApi{}
	widgets := make([]interface{}, 14)
	for i := range widgets {
		widgets[i] = map[string]interface{}{"id": "dup", "type": "memo", "content": fmt.Sprint(i)}
	}
	widgets[0].(map[string]interface{})["id"] = "widget-2"
	delete(widgets[1].(map[string]interface{}), "id")
	config := models.ModuleConfig{UserId: 7, Name: studioName, Value: map[string]interface{}{"widgets": widgets}}
	if err := config.Save(db); err != nil {
		t.Fatal(err)
	}
	got := performModuleConfig(t, api.GetByName, `{"name":"module-leonStudioConfig"}`, 7, 0, false)
	original := got["data"].(map[string]interface{})["widgets"].([]interface{})
	if len(original) != 14 || original[1].(map[string]interface{})["id"] != nil {
		t.Fatal("read rewrote a legacy ID")
	}
	body, err := json.Marshal(map[string]interface{}{"name": studioName, "studioBase": got["data"], "value": map[string]interface{}{"widgets": original, "modular": map[string]interface{}{"fontPreset": "studio-mono"}}})
	if err != nil {
		t.Fatal(err)
	}
	if performModuleConfig(t, api.Save, string(body), 7, 0, false)["code"] != float64(0) {
		t.Fatal("an unrelated style save must not force a legacy widget ID migration")
	}
	widgets[1].(map[string]interface{})["id"] = "widget-2-"
	for i := 3; i < len(widgets); i++ {
		widgets[i].(map[string]interface{})["id"] = fmt.Sprintf("widget-%d", i+1)
	}
	base, err := models.ReadStudioModule(db, 7, studioName)
	if err != nil {
		t.Fatal(err)
	}
	body, err = json.Marshal(map[string]interface{}{"name": studioName, "studioBase": base, "value": config.Value})
	if err != nil {
		t.Fatal(err)
	}
	if performModuleConfig(t, api.Save, string(body), 7, 0, false)["code"] != float64(0) {
		t.Fatal("frontend stable IDs rejected")
	}
}
