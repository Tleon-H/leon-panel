package models

import (
	"errors"
	"path/filepath"
	"sync"
	"testing"

	"github.com/mattn/go-sqlite3"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestStudioSimultaneousSQLiteWriters(t *testing.T) {
	file := filepath.Join(t.TempDir(), "studio.db")
	open := func() *gorm.DB {
		db, err := gorm.Open(sqlite.Open(file), &gorm.Config{})
		if err != nil {
			t.Fatal(err)
		}
		sqlDB, err := db.DB()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = sqlDB.Close() })
		return db
	}
	writers := []*gorm.DB{open(), open()}
	if err := writers[0].AutoMigrate(&ModuleConfig{}); err != nil {
		t.Fatal(err)
	}
	makeValue := func(content string, span float64) map[string]any {
		return map[string]any{"widgets": []any{map[string]any{"id": "memo", "type": "memo", "content": content, "colSpan": span}}}
	}
	race := func(user uint, base, one, two map[string]any, want int) {
		t.Helper()
		start := make(chan struct{})
		var wg sync.WaitGroup
		var errs [2]error
		for i, next := range []map[string]any{one, two} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				save := func() error {
					return writers[i].Transaction(func(tx *gorm.DB) error {
						return SaveStudioInTx(tx, &ModuleConfig{UserId: user, Name: StudioConfigName, Value: next}, base, nil)
					})
				}
				errs[i] = save()
			}()
		}
		close(start)
		wg.Wait()
		successes := 0
		for i, err := range errs {
			// SQLite can decline a stale read transaction's lock upgrade. Retry
			// the identical request after the winner commits, retaining its base.
			var sqlErr sqlite3.Error
			if errors.As(err, &sqlErr) && sqlErr.Code == sqlite3.ErrBusy {
				err = writers[i].Transaction(func(tx *gorm.DB) error {
					return SaveStudioInTx(tx, &ModuleConfig{UserId: user, Name: StudioConfigName, Value: []map[string]any{one, two}[i]}, base, nil)
				})
			}
			if err == nil {
				successes++
			} else if !errors.Is(err, ErrStudioConflict) {
				t.Fatal(err)
			}
		}
		if successes != want {
			t.Fatalf("got %d successful writers, expected %d", successes, want)
		}
	}
	race(7, nil, makeValue("first", 1), makeValue("second", 1), 1)
	var count int64
	if err := writers[0].Model(&ModuleConfig{}).Where("user_id = ?", 7).Count(&count).Error; err != nil || count != 1 {
		t.Fatal("racing first saves produced duplicate rows", err)
	}
	base, err := ReadStudioModule(writers[0], 7, StudioConfigName)
	if err != nil {
		t.Fatal(err)
	}
	current := base["widgets"].([]any)[0].(map[string]any)["content"].(string)
	race(7, base, makeValue("changed", 1), makeValue(current, 2), 2)
	got, err := ReadStudioModule(writers[0], 7, StudioConfigName)
	if err != nil {
		t.Fatal(err)
	}
	w := got["widgets"].([]any)[0].(map[string]any)
	if w["content"] != "changed" || w["colSpan"] != float64(2) {
		t.Fatal("lost independent edit")
	}
	race(7, got, makeValue("same field A", 2), makeValue("same field B", 2), 1)
}
