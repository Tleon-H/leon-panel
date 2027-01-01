package database

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"leon-panel/lib/cmn"
	"leon-panel/lib/credential"
	"leon-panel/models"

	"gorm.io/driver/mysql"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

func TestSQLitePasswordMigrationPreservesRowsIndexesAndSequence(t *testing.T) {
	file := filepath.Join(t.TempDir(), "legacy.db")
	seedRawLegacyV041SQLiteDB(t, file, true)
	db, err := (&SQLiteConfig{Filename: file + "?_foreign_keys=on"}).Connect()
	if err != nil {
		t.Fatal(err)
	}
	pool, _ := db.DB()
	defer pool.Close()
	pool.SetMaxOpenConns(1)
	for _, ddl := range []string{
		"CREATE INDEX keep_mail ON user(mail)",
		"CREATE TRIGGER keep_names AFTER UPDATE OF name ON user BEGIN SELECT 1; END",
		"UPDATE sqlite_sequence SET seq = 81 WHERE name = 'user'",
	} {
		if err := db.Exec(ddl).Error; err != nil {
			t.Fatal(err)
		}
	}
	before := cmn.PasswordEncryption("old")
	if err := db.Model(&models.User{}).Where("id=1").UpdateColumn("password", before).Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := CreateDatabase(SQLITE, db); err != nil {
			t.Fatal(err)
		}
		if err := NotFoundAndCreateUser(db); err != nil {
			t.Fatal(err)
		}
		var ddl string
		if err := pool.QueryRow("SELECT sql FROM sqlite_master WHERE name='user'").Scan(&ddl); err != nil || !strings.Contains(ddl, "varchar(128)") {
			t.Fatalf("bad migration: %s, %v", ddl, err)
		}
		var objects, seq, enabled, violations int
		if err := pool.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE name IN ('keep_mail','keep_names','idx_username_password')").Scan(&objects); err != nil || objects != 3 {
			t.Fatal("lost user table metadata")
		}
		if err := pool.QueryRow("SELECT seq FROM sqlite_sequence WHERE name = 'user'").Scan(&seq); err != nil || seq != 81 {
			t.Fatal("sequence reset")
		}
		if err := pool.QueryRow("PRAGMA foreign_keys").Scan(&enabled); err != nil || enabled != 1 {
			t.Fatal("foreign keys disabled after migration")
		}
		if err := pool.QueryRow("SELECT COUNT(*) FROM pragma_foreign_key_check").Scan(&violations); err != nil || violations != 0 {
			t.Fatal("invalid foreign keys")
		}
		var u models.User
		if err := db.First(&u, 1).Error; err != nil || u.Password != before || u.Token != "legacy_btoken_admin_041" || u.Role != 1 {
			t.Fatal("startup changed the account")
		}
	}
}

func TestMySQLPasswordMigration(t *testing.T) {
	dsn := os.Getenv("LEON_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("requires isolated MySQL")
	}
	prefix := fmt.Sprintf("auth%d_", time.Now().UnixNano())
	db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{Logger: GetLogger(), NamingStrategy: schema.NamingStrategy{SingularTable: true, TablePrefix: prefix}, DisableForeignKeyConstraintWhenMigrating: true})
	if err != nil {
		t.Fatal(err)
	}
	pool, _ := db.DB()
	defer pool.Close()
	defer func() {
		if err := db.Migrator().DropTable(&models.ItemIcon{}, &models.UserConfig{}, &models.ModuleConfig{}, &models.File{}, &models.ItemIconGroup{}, &models.SystemSetting{}, &models.UserSession{}, &models.User{}); err != nil {
			t.Error(err)
		}
	}()
	if err := CreateDatabase(MYSQL, db); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("ALTER TABLE " + prefix + "user MODIFY COLUMN password varchar(32)").Error; err != nil {
		t.Fatal(err)
	}
	const old = "旧口令"
	u := models.User{Username: "legacy", Password: cmn.PasswordEncryption(old), Token: "active", Role: 1, Status: 1}
	if err := db.Create(&u).Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := CreateDatabase(MYSQL, db); err != nil {
			t.Fatal(err)
		}
		if err := NotFoundAndCreateUser(db); err != nil {
			t.Fatal(err)
		}
		var current models.User
		if err := db.First(&current, u.ID).Error; err != nil || current.Password != u.Password || current.Token != u.Token {
			t.Fatal("account or token changed during migration")
		}
	}
	ok, encoded, err := credential.VerifyLogin(u.Password, old)
	if !ok || err != nil {
		t.Fatal("legacy password invalid")
	}
	if err := db.Model(&u).UpdateColumn("password", encoded).Error; err != nil {
		t.Fatal(err)
	}
	if err := CreateDatabase(MYSQL, db); err != nil {
		t.Fatal(err)
	}
	var upgraded models.User
	if err := db.First(&upgraded, u.ID).Error; err != nil || upgraded.Password != encoded || upgraded.Token != "active" {
		t.Fatal("Argon2id value truncated or token changed")
	}
	if ok, err := credential.VerifyCurrentPassword(db, upgraded, old); err != nil || !ok {
		t.Fatal("upgraded account not usable")
	}
}

func TestExpiredSetupRenewalAndDisabledAdministrator(t *testing.T) {
	t.Chdir(t.TempDir())
	db := openTestSQLiteWithProdLogger(t, &syncBuffer{})
	if err := CreateDatabase(SQLITE, db); err != nil {
		t.Fatal(err)
	}
	disabled := models.User{Username: "inactive", Password: cmn.PasswordEncryption("fixture"), Role: 1, Status: 2}
	if err := db.Create(&disabled).Error; err != nil {
		t.Fatal(err)
	}
	if err := ResetAdmin(db); err == nil {
		t.Fatal("reset selected a disabled account")
	}
	if err := NotFoundAndCreateUser(db); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(credential.SetupDir); !os.IsNotExist(err) {
		t.Fatal("nonempty database was bootstrapped")
	}

	pending, err := credential.IssueSetup("pending", time.Now().Add(-2*credential.SetupLifetime))
	if err != nil {
		t.Fatal(err)
	}
	active := models.User{Username: "pending", Password: pending, Role: 1, Status: 1}
	if err := db.Create(&active).Error; err != nil {
		t.Fatal(err)
	}
	if err := NotFoundAndCreateUser(db); err != nil {
		t.Fatal(err)
	}
	var renewed models.User
	if err := db.First(&renewed, active.ID).Error; err != nil || renewed.Password == pending || credential.SetupExpired(renewed.Password, time.Now()) {
		t.Fatal("expired code was not renewed on restart")
	}
	names, err := os.ReadDir(credential.SetupDir)
	if err != nil || len(names) != 1 {
		t.Fatal("expected one renewed setup file")
	}
	file, err := os.ReadFile(filepath.Join(credential.SetupDir, names[0].Name()))
	if err != nil {
		t.Fatal(err)
	}
	code, _, _ := strings.Cut(string(file), "\n")
	if !credential.VerifySetup(renewed.Password, code, time.Now()) {
		t.Fatal("renewed code invalid")
	}
	if err := ResetAdmin(db); err != nil {
		t.Fatal(err)
	}
	var all []models.User
	if err := db.Order("id").Find(&all).Error; err != nil || len(all) != 2 || all[0].Status != 2 || all[0].Password != disabled.Password || all[1].Role != 1 || all[1].Status != 1 || credential.VerifySetup(all[1].Password, code, time.Now()) {
		t.Fatal("reset changed permissions or accepted a superseded code")
	}
}
