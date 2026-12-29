package system

import (
	"encoding/json"
	"reflect"
	"testing"

	"leon-panel/models"
)

func TestStudioIndependentWritesAndConflicts(t *testing.T) {
	db := openModuleConfigDB(t)
	api := ModuleConfigApi{}
	type config = map[string]any
	makeConfig := func(text string, width float64) config {
		return config{"widgets": []any{config{"id": "m", "type": "memo", "content": text, "colSpan": width}}}
	}
	save := func(base, next config, userID uint) int {
		t.Helper()
		body, err := json.Marshal(config{"name": studioName, "studioBase": base, "value": next})
		if err != nil {
			t.Fatal(err)
		}
		return int(performModuleConfig(t, api.Save, string(body), userID, 0, false)["code"].(float64))
	}
	old := makeConfig("old", 1)
	if save(nil, old, 7) != 0 || save(nil, makeConfig("racing first write", 1), 7) != 1203 {
		t.Fatal("a second initialization must not replace the first")
	}
	if save(old, makeConfig("A", 1), 7) != 0 || save(old, makeConfig("old", 2), 7) != 0 {
		t.Fatal("independent changes must merge")
	}
	b := makeConfig("old", 2)
	font := makeConfig("old", 2)
	font["modular"] = config{"fontPreset": "studio-mono"}
	if save(b, font, 7) != 0 || save(font, makeConfig("B", 2), 7) != 1203 || save(font, makeConfig("B", 2), 7) != 1203 {
		t.Fatal("later saves and retries must not overwrite another tab")
	}
	if save(old, makeConfig("foreign", 1), 8) != 1203 {
		t.Fatal("a different account has no corresponding base")
	}
	got, err := models.ReadStudioModule(db, 7, studioName)
	if err != nil {
		t.Fatal(err)
	}
	w := got["widgets"].([]any)[0].(config)
	if w["content"] != "A" || w["colSpan"] != float64(2) || got["modular"].(config)["fontPreset"] != "studio-mono" {
		t.Fatal("server did not preserve each confirmed field")
	}
}

func TestStudioExplicitTargetsCannotSilentlyRevertToBaseline(t *testing.T) {
	db := openModuleConfigDB(t)
	api := ModuleConfigApi{}
	type object = map[string]any
	makeValue := func(title, font string) object {
		return object{"widgets": []any{object{"id": "m", "type": "memo", "title": title}}, "modular": object{"fontPreset": font}}
	}
	old := makeValue("NOTE", "modern-sans")
	live := makeValue("new title", "rounded-ui")
	row := models.ModuleConfig{Name: studioName, UserId: 7, Value: live}
	if err := row.Save(db); err != nil {
		t.Fatal(err)
	}
	write := func(base, value object, targets ...object) int {
		raw, err := json.Marshal(object{"name": studioName, "studioBase": base, "value": value, "studioTargets": targets})
		if err != nil {
			t.Fatal(err)
		}
		return int(performModuleConfig(t, api.Save, string(raw), 7, 0, false)["code"].(float64))
	}
	for _, target := range []object{
		{"section": "widgets", "widgetId": "m", "field": "title"},
		{"section": "modular", "field": "fontPreset"},
	} {
		next := makeValue("NOTE", "modern-sans")
		next["effects"] = object{"gridOverlay": true}
		if write(old, next, target) != models.StudioConflictCode {
			t.Fatal("explicit stale target confirmed")
		}
	}
	got, err := models.ReadStudioModule(db, 7, studioName)
	if err != nil || !reflect.DeepEqual(got, live) {
		t.Fatal("unconfirmed change reached database")
	}
	if err := db.Exec("CREATE TRIGGER alter_studio AFTER UPDATE ON module_configs BEGIN UPDATE module_configs SET value_json='{}' WHERE id=NEW.id; END").Error; err != nil {
		t.Fatal(err)
	}
	if write(live, old) == 0 {
		t.Fatal("failed persisted-value check reported success")
	}
	got, err = models.ReadStudioModule(db, 7, studioName)
	if err != nil || !reflect.DeepEqual(got, live) {
		t.Fatal("did not roll back invalid result")
	}
}
