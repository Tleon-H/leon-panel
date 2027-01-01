package system

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"leon-panel/global"
	"leon-panel/lib/backup"
	"leon-panel/models"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"gorm.io/gorm/schema"
)

// Calls the project's ordinary handlers in memory. No HTTP listener, router
// authentication or network. Test directories and configuration are synthetic.
func TestBackupSaveUploadRoundTrip(t *testing.T) {
	for _, mode := range []string{"wal", "after", "permissions"} {
		t.Run(mode, func(t *testing.T) {
			base, _, pool := restoreService(t)
			defer pool.Close()
			t.Chdir(base)
			check := func(e error) {
				t.Helper()
				if e != nil {
					t.Fatal(e)
				}
			}
			db, e := gorm.Open(sqlite.Dialector{Conn: pool}, &gorm.Config{NamingStrategy: schema.NamingStrategy{SingularTable: true}, Logger: logger.Default.LogMode(logger.Silent)})
			check(e)
			check(db.AutoMigrate(&models.ModuleConfig{}, &models.File{}))
			oldM, oldG := models.Db, global.Db
			models.Db, global.Db = db, db
			defer func() { models.Db, global.Db = oldM, oldG }()
			var record models.File
			submit := func() {
				save := asFileRole(t, (&ModuleConfigApi{}).Save, `{"name":"module-leonStudioConfig","value":{"layoutMode":"dock","widgets":[]}}`, 7, 2)
				upload := uploadSingleRaw(t, &FileApi{}, "marker.png", tinyPNG(t), "wallpaper", 7)
				t.Logf("save code=%v upload code=%v", save["code"], upload["code"])
				if save["code"] != float64(0) || upload["code"] != float64(0) {
					t.Fatal("ordinary handler did not report success")
				}
				check(db.Where("file_name=?", "marker.png").First(&record).Error)
			}
			state := func() (bool, int64, os.FileMode, os.FileMode) {
				cfg, e := models.ReadStudioModule(db, 7, models.StudioConfigName)
				check(e)
				var n int64
				check(db.Model(&models.File{}).Where("file_name=?", "marker.png").Count(&n).Error)
				content, e := os.ReadFile(record.Src)
				check(e)
				if !bytes.Equal(content, tinyPNG(t)) {
					t.Fatal("unexpected file content")
				}
				dir, e := os.Stat(filepath.Dir(record.Src))
				check(e)
				stat, e := os.Stat(record.Src)
				check(e)
				return cfg["layoutMode"] == "dock", n, dir.Mode().Perm(), stat.Mode().Perm()
			}
			if mode == "permissions" {
				submit()
				_, _, d, f := state()
				t.Logf("original=%04o/%04o", d, f)
			}
			raw := servicePackage(t, base, pool)
			opt := backup.RestoreOptions{BaseDir: base, DatabaseDrive: "sqlite", UploadsPath: "uploads", ConfFile: "conf/conf.ini", CustomDir: "web/custom", SQLitePath: "database/database.db", Version: "0.7.9", VersionCode: 1, DB: pool, TempParent: t.TempDir()}
			if mode == "wal" {
				_, e := pool.Exec("PRAGMA journal_mode=DELETE; PRAGMA page_size=8192; VACUUM; PRAGMA journal_mode=WAL")
				check(e)
			} else if mode == "after" {
				opt.FaultAfter = "database"
			}
			if !backup.TryBegin() {
				t.Fatal("busy")
			}
			defer backup.End()
			opt.BeforeApply = func() bool {
				if mode != "permissions" {
					submit()
				}
				v, n, _, _ := state()
				if !v || n != 1 {
					t.Fatal("changes not committed")
				}
				return true
			}
			err := backup.Restore(t.Context(), opt, bytes.NewReader(raw))
			if record.ID == 0 && mode == "wal" && err != nil {
				t.Logf("preflight stopped early: %v", err)
				return
			}
			v, n, d, f := state()
			t.Logf("result=%v saved=%v file rows=%d bytes intact, directory/file=%04o/%04o", err, v, n, d, f)
			if mode == "permissions" {
				check(err)
				if d&0077 != 0 || f&0077 != 0 {
					t.Error("upload permissions broadened")
				}
			} else if !errors.Is(err, backup.ErrApply) {
				t.Fatal("unexpected restore status")
			}
			if !v || n != 1 {
				t.Error("lost confirmed writes")
			}
		})
	}
}
