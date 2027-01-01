package system

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"testing"
	"time"

	"leon-panel/global"
	"leon-panel/lib/backup"
	"leon-panel/lib/cache"
	"leon-panel/lib/cmn/systemSetting"
	"leon-panel/models"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

// A regular backup of one setting value and an in-memory change before restore.
// Only compare the post-restore setting read paths, no sign-in or network.
func TestBackupRestoredSetting(t *testing.T) {
	base, _, pool := restoreService(t)
	defer pool.Close()
	t.Chdir(base)
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	db, e := gorm.Open(sqlite.Dialector{Conn: pool}, &gorm.Config{NamingStrategy: schema.NamingStrategy{SingularTable: true}})
	check(e)
	check(db.AutoMigrate(&models.SystemSetting{}))
	oldM, oldG, oldC := models.Db, global.Db, global.SystemSetting
	models.Db, global.Db = db, db
	defer func() { models.Db, global.Db, global.SystemSetting = oldM, oldG, oldC }()
	global.SystemSetting = &systemSetting.SystemSettingCache{Cache: cache.NewGoCache[any](5*time.Hour, 0)}
	const k = systemSetting.PANEL_PUBLIC_USER_ID
	check(db.Create(&models.SystemSetting{ConfigName: k, ConfigValue: "7"}).Error)
	raw := servicePackage(t, base, pool)
	check(global.SystemSetting.Set(k, 8))
	var before, direct, cached int
	check(global.SystemSetting.GetValueByInterface(k, &before))
	if before != 8 {
		t.Fatal("could not prime synthetic cache")
	}
	opt := backup.RestoreOptions{BaseDir: base, DatabaseDrive: "sqlite", UploadsPath: "uploads", ConfFile: "conf/conf.ini", CustomDir: "web/custom", SQLitePath: "database/database.db", Version: "0.7.9", VersionCode: 1, DB: pool, TempParent: t.TempDir()}
	check(backup.Restore(t.Context(), opt, bytes.NewReader(raw)))
	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	finishRestore(ctx, false)
	check((&models.SystemSetting{}).GetValueByInterface(k, &direct))
	check(global.SystemSetting.GetValueByInterface(k, &cached))
	t.Logf("before=%d restored=%d cached=%d", before, direct, cached)
	if direct != 7 || cached != direct {
		t.Error("restored setting not consistently visible")
	}
}

type settingsFailure struct{ cache.Cacher[any] }

func (settingsFailure) Flush() error { return errors.New("synthetic failure") }

func TestBackupSettingsEvictionFailure(t *testing.T) {
	base, db, pool := restoreService(t)
	defer pool.Close()
	previous := global.SystemSetting
	t.Cleanup(func() { global.SystemSetting = previous })
	global.SystemSetting = &systemSetting.SystemSettingCache{Cache: settingsFailure{cache.NewGoCache[any](time.Minute, 0)}}
	raw := servicePackage(t, base, pool)
	if _, err := db.Exec("insert into marks(name) values ('late')"); err != nil {
		t.Fatal(err)
	}
	admin := models.User{BaseModel: models.BaseModel{ID: 1}, Role: 1}
	res := callRestore(t, &BackupApi{}, &admin, backup.ConfirmOverwrite, raw, base)
	if res.code == 0 {
		t.Fatal("restore should refuse stale settings before apply")
	}
	var count int
	if err := db.QueryRow("select count(*) from marks where name='late'").Scan(&count); err != nil || count != 1 {
		t.Fatal("changed application despite failed settings eviction")
	}
	w := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(w)
	finishRestore(ctx, false)
	var reply struct {
		Code int
		Data struct{ Restored, SettingsCleanupPending bool }
	}
	if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil || reply.Code != 0 || !reply.Data.Restored || !reply.Data.SettingsCleanupPending {
		t.Fatal("postcommit settings cleanup not distinguished")
	}
}
