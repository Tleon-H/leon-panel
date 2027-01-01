package credential

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
	"leon-panel/lib/cmn"
	"leon-panel/models"
)

func TestPasswordProfilesAndBounds(t *testing.T) {
	username := "user@example.invalid"
	password := " " + strings.Repeat("📦温", 63) + " "
	first, err := NewPassword(username, password)
	if err != nil {
		t.Fatal(err)
	}
	second, err := NewPassword(username, password)
	if err != nil || first == second || !strings.HasPrefix(first, "$argon2id$v=19$m=19456,t=2,p=1$") || len(first) > 128 {
		t.Fatal("unexpected Argon2id profile or duplicate salts")
	}
	if ok, next, err := VerifyLogin(first, password); err != nil || !ok || next != "" {
		t.Fatal("current password was altered")
	}
	if ok, _ := Verify(first, strings.TrimSpace(password)); ok {
		t.Fatal("password trimmed")
	}
	for _, invalid := range []string{"", "short", strings.Repeat("长", 129), strings.Repeat("a", 20), username, strings.Repeat("password", 2), "               ", "invalid\nnew password"} {
		if _, err := NewPassword(username, invalid); !errors.Is(err, ErrPolicy) {
			t.Fatal("invalid new password accepted")
		}
	}
	for _, malformed := range []string{first + "!", strings.Replace(first, "19456", "99999", 1), strings.Replace(first, "v=19", "v=18", 1), strings.Replace(first, "p=1", "p=0", 1), profile + "$" + strings.Repeat("A", 160), first[:len(first)-1] + "!", strings.Repeat("0", 32)} {
		if ok, _, err := VerifyLogin(malformed, password); ok || err != nil {
			t.Fatal("invalid record accepted")
		}
	}
	old := "旧"
	ok, upgraded, err := VerifyLogin(cmn.PasswordEncryption(old), old)
	if !ok || err != nil || !strings.HasPrefix(upgraded, profile) {
		t.Fatal("legacy conversion failed")
	}
	if valid, err := Verify(upgraded, old); !valid || err != nil {
		t.Fatal("migration locked out an old account")
	}
	for range cap(requests) {
		requests <- struct{}{}
	}
	defer func() {
		for range cap(requests) {
			<-requests
		}
	}()
	if _, err := Verify(first, password); !errors.Is(err, ErrBusy) {
		t.Fatal("work queue was not bounded")
	}
}

func TestVerifyCurrentPasswordReadOnly(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "accounts.db")), &gorm.Config{NamingStrategy: schema.NamingStrategy{SingularTable: true}})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := db.AutoMigrate(&models.User{}); err != nil {
		t.Fatal(err)
	}
	const secret = "local test phrase 🍋"
	encoded, err := NewPassword("profile", secret)
	if err != nil {
		t.Fatal(err)
	}
	for i, password := range []string{cmn.PasswordEncryption(secret), encoded} {
		u := models.User{Username: []string{"old", "new"}[i], Password: password, Token: "bound", Role: 1, Status: 1}
		if err := db.Create(&u).Error; err != nil {
			t.Fatal(err)
		}
		actor := u
		actor.Password = ""
		if ok, err := VerifyCurrentPassword(db, actor, secret); err != nil || !ok {
			t.Fatal("valid password rejected")
		}
		if ok, err := VerifyCurrentPassword(db, actor, "mismatch"); err != nil || ok {
			t.Fatal("incorrect password accepted")
		}
		var current models.User
		if err := db.First(&current, u.ID).Error; err != nil || current.Password != password || !current.UpdatedAt.Equal(u.UpdatedAt) {
			t.Fatal("verification changed the account")
		}
		for _, updates := range []map[string]any{{"role": 2}, {"role": 1, "status": 2}, {"status": 1, "token": "other"}} {
			if err := db.Model(&u).Updates(updates).Error; err != nil {
				t.Fatal(err)
			}
			if ok, err := VerifyCurrentPassword(db, actor, secret); err != nil || ok {
				t.Fatal("stale session accepted")
			}
		}
	}
}

func TestSetupCredentialsArePrivateAndExpire(t *testing.T) {
	t.Chdir(t.TempDir())
	now := time.Unix(1800000000, 0)
	stored, err := IssueSetup("synthetic", now)
	if err != nil {
		t.Fatal(err)
	}
	files, err := os.ReadDir(SetupDir)
	if err != nil || len(files) != 1 {
		t.Fatal("missing setup credential")
	}
	path := filepath.Join(SetupDir, files[0].Name())
	info, err := os.Stat(path)
	if err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		t.Fatal("unsafe setup permissions")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	code, _, _ := strings.Cut(string(data), "\n")
	if strings.Contains(stored, code) || !VerifySetup(stored, code, now) || VerifySetup(stored, code, now.Add(SetupLifetime)) || !SetupExpired(stored, now.Add(SetupLifetime)) {
		t.Fatal("incorrect setup code lifetime")
	}
	if valid, _ := Verify(stored, code); valid {
		t.Fatal("setup code treated as a password")
	}
	if err := RemoveSetup(stored); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("consumed file left behind")
	}
	if runtime.GOOS == "windows" {
		return
	}
	if err := os.Chmod(SetupDir, 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := IssueSetup("synthetic", now); err == nil {
		t.Fatal("unsafe setup directory accepted")
	}
}
