package panel

import (
	"encoding/json"
	"fmt"
	"leon-panel/models"
	"reflect"
	"testing"
)

func TestDesktopWidgetLimitRollsBackLayout(t *testing.T) {
	db := openDesktopLayoutDB(t)
	group, _, _, _ := seedDesktopLayoutFixture(t, db)
	widgets := make([]interface{}, 13)
	for i := range widgets {
		widgets[i] = map[string]interface{}{"id": fmt.Sprintf("w%d", i), "type": "memo"}
	}
	base, err := models.ReadStudioModule(db, 7, studioConfigModuleName)
	if err != nil {
		t.Fatal(err)
	}
	req := DesktopLayoutSaveRequest{
		StudioBase:   base,
		Groups:       []DesktopLayoutGroupInput{{ID: group.ID, Title: "Changed"}},
		StudioConfig: map[string]interface{}{"widgets": widgets},
	}
	if err := saveDesktopLayoutInTx(db, 7, req, nil); err == nil {
		t.Fatal("unexpected 13th widget")
	}
	var current models.ItemIconGroup
	if err := db.First(&current, group.ID).Error; err != nil || current.Title != group.Title {
		t.Fatal("layout was not rolled back", err)
	}
	old := models.ModuleConfig{UserId: 7, Name: studioConfigModuleName, Value: req.StudioConfig}
	if err := old.Save(db); err != nil {
		t.Fatal(err)
	}
	req.StudioBase = old.Value
	req.StudioConfig = map[string]interface{}{"widgets": widgets[:12]}
	if err := saveDesktopLayoutInTx(db, 7, req, nil); err == nil {
		t.Fatal("silently truncated legacy desktop")
	}
	req.StudioConfig = old.Value
	if err := saveDesktopLayoutInTx(db, 7, req, nil); err != nil {
		t.Fatal(err)
	}
	if got := len(readWidgetOrder(t, db, 7)); got != 13 {
		t.Fatalf("expected 13, got %d", got)
	}
}

func TestDesktopStudioConflictPreservesGroupAndLatestMemo(t *testing.T) {
	db := openDesktopLayoutDB(t)
	group, _, _, _ := seedDesktopLayoutFixture(t, db)
	value := func(content string) map[string]any {
		return map[string]any{"widgets": []any{map[string]any{"id": "m", "type": "memo", "content": content}}}
	}
	current := models.ModuleConfig{Name: studioConfigModuleName, UserId: 7, Value: value("confirmed")}
	if err := current.Save(db); err != nil {
		t.Fatal(err)
	}
	req := DesktopLayoutSaveRequest{
		Groups:     []DesktopLayoutGroupInput{{ID: group.ID, Title: "Should roll back"}},
		StudioBase: value("original"), StudioConfig: value("competing"),
	}
	body, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		result := performGroup(t, (&ItemIconGroup{}).SaveDesktopLayout, string(body), 7)
		if result["code"] != float64(models.StudioConflictCode) {
			t.Fatal("expected conflict", result["code"])
		}
		var got models.ItemIconGroup
		if err := db.First(&got, group.ID).Error; err != nil || got.Title != group.Title {
			t.Fatal("group changed despite conflict", err)
		}
		saved, err := models.ReadStudioModule(db, 7, studioConfigModuleName)
		if err != nil || !reflect.DeepEqual(saved, current.Value) {
			t.Fatal("latest widget was overwritten", err)
		}
	}
}
