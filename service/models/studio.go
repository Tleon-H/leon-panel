package models

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"strings"
	"unicode"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const StudioConfigName = "module-leonStudioConfig"
const MaxDesktopWidgets = 12
const StudioConflictCode = 1203

var ErrStudioConflict = errors.New("Studio settings changed; keep the draft and reconcile with the latest settings")

var ErrStudioConfig = errors.New("invalid Studio configuration or widget limit exceeded")

// Only a missing row can initialize an empty Studio. The generic module
// reader also returns nil for a malformed JSON row, which loses this distinction.
func ReadStudioModule(db *gorm.DB, userID uint, name string) (map[string]interface{}, error) {
	row, err := readStudioRow(db, userID, name)
	if err != nil || row == nil {
		return nil, err
	}
	return row.Value, nil
}

func readStudioRow(db *gorm.DB, userID uint, name string) (*ModuleConfig, error) {
	var rows []ModuleConfig
	if err := db.Where("user_id = ? AND name = ?", userID, name).Limit(2).Find(&rows).Error; err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, nil
	}
	if len(rows) != 1 {
		return nil, ErrStudioConfig
	}
	row := &rows[0]
	if err := json.Unmarshal([]byte(row.ValueJson), &row.Value); err != nil || row.Value == nil {
		return nil, ErrStudioConfig
	}
	if name == StudioConfigName {
		if _, err := studioWidgetIDs(row.Value, true); err != nil {
			return nil, err
		}
	}
	return row, nil
}

// Match JavaScript id.trim() === "" without changing nonblank IDs.
// ECMAScript includes the BOM and excludes NEXT LINE from whitespace.
func blankStudioID(id string) bool {
	return strings.TrimFunc(id, func(r rune) bool {
		return r == '\uFEFF' || (r != '\u0085' && unicode.IsSpace(r))
	}) == ""
}

// Resolve missing and duplicate IDs in the same order as the frontend.
func studioEntryID(entry any, index int, seen map[string]bool, prefix string) string {
	obj, _ := entry.(map[string]any)
	id, _ := obj["id"].(string)
	if blankStudioID(id) || seen[id] {
		id = fmt.Sprintf("%s-%d", prefix, index+1)
		for seen[id] {
			id += "-"
		}
	}
	seen[id] = true
	return id
}

func studioWidgetIDs(value map[string]interface{}, legacy bool) (map[string]bool, error) {
	_, effects := value["effects"].(map[string]interface{})
	_, modular := value["modular"].(map[string]interface{})
	if _, present := value["effects"]; present && !effects {
		return nil, ErrStudioConfig
	}
	if _, present := value["modular"]; present && !modular {
		return nil, ErrStudioConfig
	}
	if _, present := value["widgets"]; legacy && !present {
		// Accounts created before widgets only stored theme and layout.
		_, layout := value["layoutMode"].(string)
		_, theme := value["themePreset"].(string)
		if effects || modular || layout || theme {
			return nil, nil
		}
	}
	widgets, ok := value["widgets"].([]interface{})
	if !ok {
		return nil, ErrStudioConfig
	}
	ids := make(map[string]bool, len(widgets))
	for index, raw := range widgets {
		widget, ok := raw.(map[string]interface{})
		if !ok {
			return nil, ErrStudioConfig
		}
		switch widget["type"] {
		case "clock", "memo", "todo", "countdown", "iframe":
		default:
			return nil, ErrStudioConfig
		}
		for _, key := range []string{"title", "content"} {
			if field, present := widget[key]; present {
				if _, ok := field.(string); !ok {
					return nil, ErrStudioConfig
				}
			}
		}
		for _, key := range []string{"todoItems", "countdownEntries"} {
			if field, present := widget[key]; present {
				if _, ok := field.([]interface{}); !ok {
					return nil, ErrStudioConfig
				}
			}
		}
		if id := studioEntryID(widget, index, ids, "widget"); !legacy && id != widget["id"] {
			return nil, ErrStudioConfig
		}
	}
	return ids, nil
}

// The client sends the last snapshot it actually saw and its proposed value.
// Apply only changed fields to the locked row. Absent keys and JSON null are
// distinct. Concurrent edits of the same field require explicit reconciliation.
func mergeStudioFields(base, live, want map[string]any, root bool) (map[string]any, error) {
	out := maps.Clone(live)
	keys := maps.Clone(base)
	if keys == nil {
		keys = make(map[string]any)
	}
	maps.Copy(keys, want)
	for key := range keys {
		old, had := base[key]
		next, has := want[key]
		now, exists := live[key]
		if (had == has && reflect.DeepEqual(old, next)) || (exists == has && reflect.DeepEqual(now, next)) {
			continue
		}
		if had == exists && reflect.DeepEqual(old, now) {
			if has {
				out[key] = next
			} else {
				delete(out, key)
			}
			continue
		}
		if !root {
			return nil, ErrStudioConflict
		}
		var err error
		switch key {
		case "modular", "effects":
			before, ok := old.(map[string]any)
			current, okLive := now.(map[string]any)
			proposed, okWant := next.(map[string]any)
			if (had && !ok) || !okLive || !okWant {
				return nil, ErrStudioConflict
			}
			out[key], err = mergeStudioFields(before, current, proposed, false)
		case "widgets":
			out[key], err = mergeStudioWidgets(old, now, next)
		default:
			return nil, ErrStudioConflict
		}
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Accept independent edits within stable widgets. When two writers both
// change a list and its membership, order or legacy IDs differ, do not guess.
func mergeStudioWidgets(old, now, next any) ([]any, error) {
	base, a := old.([]any)
	live, b := now.([]any)
	want, c := next.([]any)
	if !a || !b || !c || len(base) != len(live) || len(base) != len(want) {
		return nil, ErrStudioConflict
	}
	out := make([]any, len(base))
	seen := map[string]bool{}
	for i, entry := range base {
		before, a := entry.(map[string]any)
		current, b := live[i].(map[string]any)
		proposed, c := want[i].(map[string]any)
		id, _ := before["id"].(string)
		if !a || !b || !c || id == "" || seen[id] || id != current["id"] || id != proposed["id"] ||
			before["type"] != current["type"] || before["type"] != proposed["type"] {
			return nil, ErrStudioConflict
		}
		seen[id] = true
		merged, err := mergeStudioFields(before, current, proposed, false)
		if err != nil {
			return nil, err
		}
		out[i] = merged
	}
	return out, nil
}

// A field explicitly edited by the user remains a target even when a
// retry or a reset puts its proposed value back at the old baseline.
type StudioTarget struct {
	Section  string `json:"section"`
	WidgetID string `json:"widgetId,omitempty"`
	Field    string `json:"field"`
}

func matchesStudioTargets(want, actual map[string]any, targets []StudioTarget) bool {
	fields := func(record map[string]any, target StudioTarget) map[string]any {
		if target.Section == "widgets" {
			widgets, _ := record["widgets"].([]any)
			for _, raw := range widgets {
				w, _ := raw.(map[string]any)
				if w["id"] == target.WidgetID {
					return w
				}
			}
			return nil
		}
		section, _ := record[target.Section].(map[string]any)
		return section
	}
	for _, target := range targets {
		if target.Section != "widgets" && target.Section != "effects" && target.Section != "modular" {
			return false
		}
		left, right := fields(want, target), fields(actual, target)
		if target.Section == "widgets" && (left == nil || right == nil) {
			return false
		}
		expected, has := left[target.Field]
		got, exists := right[target.Field]
		if has != exists || !reflect.DeepEqual(got, expected) {
			return false
		}
	}
	return true
}

// The browser and the merge use float64. Reuse the locked row's exact JSON
// numbers when their browser representation hasn't changed. Match entries
// by ID so a reorder cannot swap two extensions that round to the same value.
func studioNumbers(stored, previous, next any, field string) (any, error) {
	if reflect.DeepEqual(previous, next) {
		return stored, nil
	}
	switch old := stored.(type) {
	case map[string]any:
		if obj, ok := next.(map[string]any); ok {
			prior := previous.(map[string]any)
			out := maps.Clone(obj)
			for key, value := range obj {
				if before, exists := old[key]; exists {
					merged, err := studioNumbers(before, prior[key], value, key)
					if err != nil {
						return nil, err
					}
					out[key] = merged
				}
			}
			return out, nil
		}
	case []any:
		if list, ok := next.([]any); ok {
			prefix := "widget"
			switch field {
			case "todoItems":
				prefix = "todo"
			case "countdownEntries":
				prefix = "cd"
			}
			childList := prefix != "widget"
			prior := previous.([]any)
			seen := make(map[string]bool)
			byID := make(map[string]int)
			for i, row := range old {
				id := studioEntryID(row, i, seen, prefix)
				obj, _ := row.(map[string]any)
				original, _ := obj["id"].(string)
				if childList && (obj == nil || (!blankStudioID(original) && original != id)) {
					return nil, ErrStudioConflict
				}
				byID[id] = i
			}
			clear(seen)
			out := make([]any, len(list))
			for i, row := range list {
				id := studioEntryID(row, i, seen, prefix)
				obj, _ := row.(map[string]any)
				// An edited child list must carry the pre-edit IDs. Never
				// infer them from positions after a deletion.
				if childList && obj["id"] != id {
					return nil, ErrStudioConflict
				}
				out[i] = row
				if index, found := byID[id]; found {
					merged, err := studioNumbers(old[index], prior[index], row, "")
					if err != nil {
						return nil, err
					}
					out[i] = merged
				}
			}
			return out, nil
		}
	}
	return next, nil
}

// Called inside the module or desktop transaction. SQLite rejects promotion
// of a stale read transaction to a writer. In MySQL, lock the account even
// when its first module row does not yet exist, then use a current read.
func SaveStudioInTx(tx *gorm.DB, config *ModuleConfig, base map[string]any, deletedIDs []string, targets ...StudioTarget) error {
	if config.Name != StudioConfigName || config.UserId == 0 || config.Value == nil {
		return ErrStudioConfig
	}
	lock := clause.Locking{Strength: "UPDATE"}
	if tx.Dialector.Name() == "mysql" {
		var owner User
		if err := tx.Clauses(lock).Select("id").Take(&owner, config.UserId).Error; err != nil {
			return err
		}
	}
	row, err := readStudioRow(tx.Clauses(lock), config.UserId, StudioConfigName)
	if err != nil {
		return err
	}
	var previous map[string]any
	if row != nil {
		previous = row.Value
	}
	if !reflect.DeepEqual(previous, base) {
		if reflect.DeepEqual(previous, config.Value) {
			return nil
		}
		if previous == nil || base == nil {
			return ErrStudioConflict
		}
		if _, err := studioWidgetIDs(base, true); err != nil {
			return err
		}
		merged, err := mergeStudioFields(base, previous, config.Value, true)
		if err != nil {
			return err
		}
		if !matchesStudioTargets(config.Value, merged, targets) {
			return ErrStudioConflict
		}
		config.Value = merged
	}
	// An unrelated style save must not force an ID migration or introduce
	// widgets into a pre-widget account.
	unchanged := previous != nil && reflect.DeepEqual(previous["widgets"], config.Value["widgets"])
	next, err := studioWidgetIDs(config.Value, unchanged)
	if err != nil {
		return err
	}
	existing, _ := previous["widgets"].([]interface{})
	if len(existing) > MaxDesktopWidgets || len(next) > MaxDesktopWidgets {
		old, err := studioWidgetIDs(previous, true)
		if err != nil {
			return err
		}
		if len(next) > MaxDesktopWidgets {
			for id := range next {
				if !old[id] {
					return ErrStudioConfig
				}
			}
		}
		for _, id := range deletedIDs {
			delete(old, id)
		}
		for id := range old {
			if !next[id] {
				return ErrStudioConfig
			}
		}
	}
	if reflect.DeepEqual(previous, config.Value) {
		return nil
	}
	var value any = config.Value
	if row != nil {
		var stored map[string]any
		decoder := json.NewDecoder(strings.NewReader(row.ValueJson))
		decoder.UseNumber()
		if err := decoder.Decode(&stored); err != nil {
			return ErrStudioConfig
		}
		value, err = studioNumbers(stored, previous, config.Value, "")
		if err != nil {
			return err
		}
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return err
	}
	config.ValueJson = string(encoded)
	var result *gorm.DB
	if row == nil {
		result = tx.Create(config)
	} else {
		result = tx.Model(&ModuleConfig{}).Where("id = ? AND user_id = ? AND name = ?", row.ID, config.UserId, StudioConfigName).Update("value_json", config.ValueJson)
	}
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrStudioConflict
	}
	// Confirm the actual write inside the same transaction, including
	// before desktop group/card updates become visible.
	saved, err := readStudioRow(tx.Clauses(lock), config.UserId, StudioConfigName)
	if err != nil {
		return err
	}
	if saved == nil || saved.ValueJson != config.ValueJson {
		return ErrStudioConflict
	}
	return nil
}
