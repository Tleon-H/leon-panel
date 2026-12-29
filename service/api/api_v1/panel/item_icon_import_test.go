package panel

import (
	"fmt"
	"leon-panel/models"
	"testing"
)

func TestCardImportChecksPersistedCountAndRollsBackShortInsert(t *testing.T) {
	db := setupBookmarkIsolationDB(t)
	group := models.ItemIconGroup{Title: "Example", UserId: 7}
	if err := db.Create(&group).Error; err != nil {
		t.Fatal(err)
	}
	// SQLite can report no error on an incomplete multi-row INSERT.
	if err := db.Exec("CREATE TRIGGER short_insert BEFORE INSERT ON item_icons WHEN NEW.title = 'skip' BEGIN SELECT RAISE(IGNORE); END").Error; err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		second string
		want   int
	}{{"skip", 0}, {"keep", 2}} {
		body := fmt.Sprintf(`[{"itemIconGroupId":%d,"title":"first"},{"itemIconGroupId":%d,"title":"%s"}]`, group.ID, group.ID, tc.second)
		_, result := invokePanelAsUser(t, (&ItemIcon{}).AddMultiple, 7, 2, body)
		var rows []models.ItemIcon
		if err := db.Where("user_id = ? AND item_icon_group_id = ?", 7, group.ID).Find(&rows).Error; err != nil {
			t.Fatal(err)
		}
		if len(rows) != tc.want || (result["code"] == float64(0)) != (tc.want > 0) {
			t.Fatalf("code=%v, stored %d rows, want %d", result["code"], len(rows), tc.want)
		}
	}
}
