package backup

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"testing"
)

func TestBackupRoundTripKeepsLegacyStudioWidgets(t *testing.T) {
	base, db := restoreFixture(t)
	if _, err := db.Exec("CREATE TABLE module_config(id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT, value_json TEXT)"); err != nil {
		t.Fatal(err)
	}
	widgets := make([]interface{}, 14)
	for i := range widgets {
		widgets[i] = map[string]interface{}{
			"id": fmt.Sprintf("w%d", i), "type": "memo",
			"title": fmt.Sprintf("Note %d", i), "content": fmt.Sprintf("Text %d", i),
			"enabled": i%2 == 0, "colSpan": 1, "custom": nil,
		}
	}
	value, err := json.Marshal(map[string]interface{}{"widgets": widgets, "legacy": 0})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO module_config (user_id,name,value_json) VALUES(7, 'module-leonStudioConfig', ?)", string(value)); err != nil {
		t.Fatal(err)
	}
	archive := buildPackage(t, base, db, "0.7.3")
	if _, err := db.Exec("DELETE FROM module_config"); err != nil {
		t.Fatal(err)
	}
	opts := restoreOpt(base, db, t.TempDir())
	opts.Version = "0.7.4"
	if err := Restore(context.Background(), opts, bytes.NewReader(archive)); err != nil {
		t.Fatal(err)
	}
	var got string
	if err := db.QueryRow("SELECT value_json FROM module_config WHERE user_id=7 AND name='module-leonStudioConfig'").Scan(&got); err != nil {
		t.Fatal(err)
	}
	if got != string(value) {
		t.Fatal("restoring an older backup changed the stored Studio JSON")
	}
}
