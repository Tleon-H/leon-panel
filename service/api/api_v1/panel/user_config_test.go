package panel

import (
	"encoding/json"
	"leon-panel/models"
	"reflect"
	"testing"
)

func TestPanelSavePreservesOtherSettings(t *testing.T) {
	db := setupBookmarkIsolationDB(t)
	if err := db.AutoMigrate(&models.UserConfig{}); err != nil {
		t.Fatal(err)
	}
	api := &UserConfig{}
	_, get := invokePanelAsUser(t, api.Get, 7, 2, "{}")
	if get["code"] != float64(1202) {
		t.Errorf("missing config should be identifiable, got %v", get["code"])
	}
	const engine = `{"id":"custom"}`
	if err := db.Create(&models.UserConfig{UserId: 7, PanelJson: "{}", SearchEngineJson: engine}).Error; err != nil {
		t.Fatal(err)
	}
	_, set := invokePanelAsUser(t, api.Set, 7, 2, `{"userId":8,"panel":{"maxWidth":"0","footerHtml":null,"custom":false}}`)
	var cfg models.UserConfig
	if err := db.First(&cfg, "user_id = ?", 7).Error; err != nil {
		t.Fatal(err)
	}
	if set["code"] != float64(0) || cfg.SearchEngineJson != engine || cfg.PanelJson != `{"custom":false,"footerHtml":null,"maxWidth":"0"}` {
		t.Fatal("panel save modified another setting or changed field values")
	}
	_, invalid := invokePanelAsUser(t, api.Set, 7, 2, `{"panel":null}`)
	if invalid["code"] == float64(0) {
		t.Fatal("empty save reported success")
	}
}

func TestPanelStylePatchPreservesConcurrentFieldsAndRejectsConflicts(t *testing.T) {
	db := setupBookmarkIsolationDB(t)
	if err := db.AutoMigrate(&models.UserConfig{}); err != nil {
		t.Fatal(err)
	}
	api := &UserConfig{}
	save := func(body string) map[string]any {
		_, res := invokePanelAsUser(t, api.Set, 7, 2, body)
		return res
	}
	const engine = `{"id":"private"}`
	live := models.UserConfig{UserId: 7, SearchEngineJson: engine, PanelJson: `{"logoText":"new","maxWidth":1350,"footerHtml":"<br>","unknown":{"a":null,"large":9007199254740993},"cardBlur":4}`}
	if err := db.Create(&live).Error; err != nil {
		t.Fatal(err)
	}
	res := save(`{"stylesOnly":true,"panelFields":["maxWidth","logoText"],"panelBase":{"logoText":"old","maxWidth":1200,"cardBlur":4},"panel":{"logoText":"old","maxWidth":1200,"cardBlur":9}}`)
	if res["code"] != float64(0) {
		t.Fatal("independent reset rejected", res["code"])
	}
	actual := res["data"].(map[string]any)["panel"].(map[string]any)
	if actual["maxWidth"] != float64(1350) || actual["logoText"] != "new" || actual["cardBlur"] != float64(9) {
		t.Fatal("reply did not reflect persisted fields")
	}
	if save(`{"panelBase":{"logoText":"old","cardBlur":9},"panelFields":["cardBlur"],"panel":{"logoText":"old","cardBlur":10}}`)["code"] != float64(0) {
		t.Fatal("independent autosave failed")
	}
	for _, body := range []string{
		`{"stylesOnly":true,"panelBase":{"cardBlur":9},"panel":{"cardBlur":9}}`,
		`{"panelFields":["maxWidth","logoText"],"panelBase":{"maxWidth":1200,"logoText":"new"},"panel":{"maxWidth":1100,"logoText":"not saved"}}`,
		`{"panel":{"maxWidth":1200}}`,
	} {
		if save(body)["code"] != float64(models.StudioConflictCode) {
			t.Error("stale write was not rejected")
		}
	}
	var got models.UserConfig
	if err := db.First(&got, "user_id = ?", 7).Error; err != nil {
		t.Fatal(err)
	}
	var record rawPanel
	if err := json.Unmarshal([]byte(got.PanelJson), &record); err != nil {
		t.Fatal(err)
	}
	if got.SearchEngineJson != engine || string(record["unknown"]) != `{"a":null,"large":9007199254740993}` || !reflect.DeepEqual(record["logoText"], json.RawMessage(`"new"`)) || string(record["cardBlur"]) != "10" || string(record["maxWidth"]) != "1350" {
		t.Fatal("partial or unrelated write")
	}
}

func TestPanelSaveConfirmsActualWrite(t *testing.T) {
	db := setupBookmarkIsolationDB(t)
	if err := db.AutoMigrate(&models.UserConfig{}); err != nil {
		t.Fatal(err)
	}
	api := &UserConfig{}
	_, first := invokePanelAsUser(t, api.Set, 7, 2, `{"stylesOnly":true,"panelBase":null,"panel":{"cardBlur":4,"logoText":"must not persist"}}`)
	if first["code"] != float64(0) {
		t.Fatal("first reset failed")
	}
	if err := db.Exec("CREATE TRIGGER ignore_panel BEFORE UPDATE ON user_configs BEGIN SELECT RAISE(IGNORE); END").Error; err != nil {
		t.Fatal(err)
	}
	_, res := invokePanelAsUser(t, api.Set, 7, 2, `{"panelBase":{"cardBlur":4},"panelFields":["cardBlur"],"panel":{"cardBlur":7}}`)
	if res["code"] == float64(0) {
		t.Fatal("silent skip reported success")
	}
	var saved models.UserConfig
	if err := db.First(&saved, "user_id = ?", 7).Error; err != nil || saved.PanelJson != `{"cardBlur":4}` {
		t.Fatal("unexpected stored fields", err)
	}
}

func TestPresetUndoOnlyRestoresDeclaredAppearanceFields(t *testing.T) {
	db := setupBookmarkIsolationDB(t)
	if err := db.AutoMigrate(&models.UserConfig{}); err != nil {
		t.Fatal(err)
	}
	const original = `{"iconTextInfoHideDescription":false,"iconTextIconHideTitle":false,"iconMonochrome":false,"logoText":"another tab","other":null}`
	if err := db.Create(&models.UserConfig{UserId: 7, PanelJson: original, SearchEngineJson: "{}"}).Error; err != nil {
		t.Fatal(err)
	}
	save := func(body string) int {
		_, res := invokePanelAsUser(t, (&UserConfig{}).Set, 7, 2, body)
		return int(res["code"].(float64))
	}
	for _, body := range []string{
		`{"styleUndo":true,"panelFields":["logoText"],"panelBase":{"logoText":"another tab"},"panel":{"logoText":"old"}}`,
		`{"styleUndo":true,"panelFields":["other"],"panelBase":{"other":null},"panel":{}}`,
		`{"styleUndo":true,"panel":{"iconStyle":1}}`,
		`{"styleUndo":true,"stylesOnly":true,"panelFields":["iconStyle"],"panel":{"iconStyle":1}}`,
		`{"styleUndo":true,"panelFields":["iconStyle"],"panel":{"iconStyle":1},"searchEngine":{}}`,
		`{"panelFields":["other"],"panelBase":{"other":null},"panel":{"other":1}}`,
	} {
		if save(body) != 1400 {
			t.Errorf("invalid scope accepted: %s", body)
		}
	}
	body := `{"styleUndo":true,"panelFields":["iconTextInfoHideDescription","iconMonochrome"],"panelBase":{"iconTextInfoHideDescription":false,"iconMonochrome":false},"panel":{"iconTextInfoHideDescription":true}}`
	if save(body) != 0 || save(body) != 0 {
		t.Fatal("could not undo or retry the same patch")
	}
	var row models.UserConfig
	if err := db.First(&row, "user_id = ?", 7).Error; err != nil {
		t.Fatal(err)
	}
	if row.PanelJson != `{"iconTextIconHideTitle":false,"iconTextInfoHideDescription":true,"logoText":"another tab","other":null}` {
		t.Fatal("undeclared key changed")
	}
	if len(panelStyleKeys) != 14 {
		t.Fatal("reset must remain limited to 14 fields")
	}
}
