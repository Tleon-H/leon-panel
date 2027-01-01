package backup

import (
	"bytes"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"leon-panel/lib/restoreguard"
)

func TestSQLiteExclusiveWindowAcrossCommitAndCleanup(t *testing.T) {
	for _, journal := range []string{"WAL", "DELETE"} {
		t.Run(journal, func(t *testing.T) {
			base, pool := restoreFixture(t)
			if _, err := pool.Exec("PRAGMA journal_mode=" + journal); err != nil {
				t.Fatal(err)
			}
			raw := buildPackage(t, base, pool, "0.1.0")
			mutateLive(t, base, pool)
			opt := restoreOpt(base, pool, "")
			opt.Window = &Window{}
			defer opt.Window.Close()
			other, err := sql.Open("sqlite3", filepath.Join(base, opt.SQLitePath)+"?_busy_timeout=0")
			if err != nil {
				t.Fatal(err)
			}
			defer other.Close()
			blocked := func() {
				t.Helper()
				if _, err := other.Exec("INSERT INTO marks VALUES ('other')"); !locked(err) {
					t.Fatalf("independent writer not blocked: %v", err)
				}
			}
			opt.BeforeInstall = func() error { blocked(); return nil }
			opt.afterApply = blocked
			if err := Restore(t.Context(), opt, bytes.NewReader(raw)); err != nil {
				t.Fatal(err)
			}
			blocked()
			opt.Window.Close()
			if _, err := other.Exec("INSERT INTO marks VALUES ('other')"); err != nil {
				t.Fatal(err)
			}
			if err := pool.Close(); err != nil {
				t.Fatal(err)
			}
			var n int
			if err := other.QueryRow("SELECT count(*) FROM marks WHERE name IN ('seed-before','other')").Scan(&n); err != nil || n != 2 {
				t.Fatal("lost write on reopen")
			}
		})
	}
}

func TestRejectBusyWriterAndRelease(t *testing.T) {
	base, pool := restoreFixture(t)
	raw := buildPackage(t, base, pool, "0.1.0")
	mutateLive(t, base, pool)
	opt := restoreOpt(base, pool, "")
	other, err := sql.Open("sqlite3", filepath.Join(base, opt.SQLitePath))
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	tx, err := other.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.Exec("INSERT INTO marks VALUES ('other')"); err != nil {
		t.Fatal(err)
	}
	if err := Restore(t.Context(), opt, bytes.NewReader(raw)); !errors.Is(err, restoreguard.ErrBusy) {
		t.Fatalf("restore with active writer: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	assertLive(t, base, pool, true)
	var n int
	if err := pool.QueryRow("SELECT count(*) FROM marks WHERE name='other'").Scan(&n); err != nil || n != 1 {
		t.Fatal("other writer did not commit")
	}
	if err := other.Close(); err != nil {
		t.Fatal(err)
	}
	if err := Restore(t.Context(), opt, bytes.NewReader(raw)); err != nil {
		t.Fatal(err)
	}
}

func TestRestoreNeverUsesAnotherDatabase(t *testing.T) {
	base, pool := restoreFixture(t)
	raw := buildPackage(t, base, pool, "0.1.0")
	mutateLive(t, base, pool)
	_, other := restoreFixture(t)
	opt := restoreOpt(base, other, "")
	if err := Restore(t.Context(), opt, bytes.NewReader(raw)); !errors.Is(err, restoreguard.ErrStorage) {
		t.Fatal("database mismatch not rejected")
	}
	assertLive(t, base, pool, true)
	if _, err := os.Stat(filepath.Join(base, "uploads", "new.txt")); err != nil {
		t.Fatal(err)
	}
}
