package backup

import (
	"bytes"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"gorm.io/gorm/schema"
	"leon-panel/models"
)

// Model-level ordering probe for the reviewed tree. The callback stands in for
// another admitted request. A future HTTP gate needs a separate router test.
func TestRestorePreservesCommittedBusinessWrites(t *testing.T) {
	for _, mode := range []string{"before_sqlite_commit", "after_sqlite_commit", "before_install", "transaction_rolled_back"} {
		t.Run(mode, func(t *testing.T) {
			base, db := restoreFixture(t)
			t.Chdir(base)
			check := func(e error) {
				t.Helper()
				if e != nil {
					t.Fatal(e)
				}
			}
			m, e := gorm.Open(sqlite.Dialector{Conn: db}, &gorm.Config{NamingStrategy: schema.NamingStrategy{SingularTable: true}, Logger: logger.Default.LogMode(logger.Silent)})
			check(e)
			check(m.AutoMigrate(&models.ModuleConfig{}, &models.File{}))
			original := models.Db
			models.Db = m
			defer func() { models.Db = original }()
			save := func(target *gorm.DB, v string) error {
				return (&models.ModuleConfig{UserId: 7, Name: "module-leonStudioConfig", Value: map[string]any{"layoutMode": v}}).Save(target)
			}
			check(save(m, "initial"))
			raw := buildPackage(t, base, db, "0.7.8")
			mutateLive(t, base, db)
			check(save(m, "before"))
			opt := restoreOpt(base, db, t.TempDir())
			opt.Version = "0.7.9"
			const upload = "./uploads/late.png"
			state := func() (string, int, bool) {
				v, err := (&models.ModuleConfig{}).GetConfigByUserIdAndName(m, 7, "module-leonStudioConfig")
				check(err)
				var n int
				check(db.QueryRow("select count(*) from file where src=?", upload).Scan(&n))
				_, err = os.Stat(upload)
				return v["layoutMode"].(string), n, err == nil
			}
			switch mode {
			case "before_sqlite_commit":
				_, e := db.Exec("PRAGMA journal_mode=DELETE; PRAGMA page_size=8192; VACUUM; PRAGMA journal_mode=WAL")
				check(e)
				var journal string
				var size int
				check(db.QueryRow("pragma journal_mode").Scan(&journal))
				check(db.QueryRow("pragma page_size").Scan(&size))
				if journal != "wal" || size != 8192 {
					t.Fatal("unexpected SQLite fixture")
				}
			case "after_sqlite_commit", "transaction_rolled_back":
				opt.FaultAfter = "database"
				opt.Window = &Window{}
				defer opt.Window.Close()
				opt.afterApply = func() {
					// Only the pinned connection can see the intermediate image.
					var value string
					check(opt.Window.conn.QueryRowContext(t.Context(), "SELECT value_json FROM module_config WHERE user_id=7").Scan(&value))
					if value != `{"layoutMode":"initial"}` {
						t.Error("restored DB not visible")
					}
				}
			case "before_install":
				opt.FaultAfter = "uploads"
			}
			if !TryBegin() {
				t.Fatal("busy")
			}
			defer End()
			ran := false
			opt.BeforeApply = func() bool {
				ran = true
				if mode == "transaction_rolled_back" {
					tx := m.Begin()
					check(tx.Error)
					check(save(tx, "late"))
					check(tx.Rollback().Error)
				} else {
					check(save(m, "late"))
					check(os.WriteFile(upload, []byte("synthetic file marker"), 0600))
					_, e := (&models.File{}).AddFile(7, "late.png", ".png", upload, models.FileCategoryWallpaper)
					check(e)
					v, n, ok := state()
					if v != "late" || n != 1 || !ok {
						t.Fatal("model commits not observed")
					}
				}
				return true
			}
			err := Restore(t.Context(), opt, bytes.NewReader(raw))
			if opt.Window != nil {
				opt.Window.Close()
			}
			v, n, ok := state()
			t.Logf("err=%v admitted=%v layout=%v file_rows=%d bytes_present=%v", err, ran, v, n, ok)
			assertLive(t, base, db, true)
			if mode == "before_sqlite_commit" {
				if !errors.Is(err, ErrPageSize) || ran || v != "before" || n != 0 || ok {
					t.Fatal("incompatible WAL was not rejected before installation")
				}
				return
			}
			if mode == "before_install" && !errors.Is(err, ErrNotApplied) {
				t.Fatal("wrong precommit status")
			}
			if mode != "before_install" && !errors.Is(err, ErrReverted) {
				t.Fatal("wrong postcommit status")
			}
			if !errors.Is(err, ErrApply) || !ran {
				t.Fatal("unexpected test path")
			}
			if mode == "transaction_rolled_back" {
				if v != "before" || n != 0 || ok {
					t.Fatal("uncommitted state survived")
				}
			} else if v != "late" || n != 1 || !ok {
				t.Error("a committed change was lost")
			}
		})
	}
}

// Isolate the real SQLite write failure from the outer restore compensation.
func TestSQLiteCommitBoundary(t *testing.T) {
	base, db := restoreFixture(t)
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	src := filepath.Join(t.TempDir(), "snapshot.sqlite")
	_, err := snapshotSQLite(t.Context(), db, src)
	check(err)
	input, e := sql.Open("sqlite3", src+"?mode=ro")
	check(e)
	var ps int
	check(input.QueryRow("pragma page_size").Scan(&ps))
	check(input.Close())
	mutateLive(t, base, db)
	_, e = db.Exec("PRAGMA journal_mode=DELETE; PRAGMA page_size=8192; VACUUM; PRAGMA journal_mode=WAL")
	check(e)
	var journal string
	var size int
	check(db.QueryRow("pragma journal_mode").Scan(&journal))
	check(db.QueryRow("pragma page_size").Scan(&size))
	if journal != "wal" || size != 8192 || ps == size {
		t.Fatal("incompatible page fixture missing")
	}
	c, err := db.Conn(t.Context())
	check(err)
	var committed bool
	err = copyOnConn(t.Context(), c, src, &committed)
	check(c.Close())
	if committed {
		t.Fatal("failed SQLite copy counted as a commit")
	}
	t.Logf("source=%d destination=%d/%s copy error=%v", ps, size, journal, err)
	if err == nil {
		t.Fatal("unexpected success")
	}
	assertLive(t, base, db, true)
}
