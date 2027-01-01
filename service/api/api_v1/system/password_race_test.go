package system

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"leon-panel/global"
	"leon-panel/lib/cmn"
	"leon-panel/lib/credential"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"gorm.io/gorm/schema"
)

func TestSQLiteSelfServiceInterleaving(t *testing.T) {
	db := setupLoginTestEnv(t).Session(&gorm.Session{Logger: logger.Discard})
	global.Db, models.Db = db, db
	testSelfServiceInterleaving(t, db)
}

func TestMySQLSelfServiceInterleaving(t *testing.T) {
	dsn := os.Getenv("LEON_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("requires isolated MySQL")
	}
	setupLoginTestEnv(t)
	prefix := fmt.Sprintf("changes%d_", time.Now().UnixNano())
	db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{Logger: logger.Discard, NamingStrategy: schema.NamingStrategy{SingularTable: true, TablePrefix: prefix}})
	if err != nil {
		t.Fatal(err)
	}
	pool, _ := db.DB()
	defer pool.Close()
	if err := db.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
		t.Fatal(err)
	}
	defer db.Migrator().DropTable(&models.UserSession{}, &models.User{})
	global.Db, models.Db = db, db
	testSelfServiceInterleaving(t, db)
}

func testSelfServiceInterleaving(t *testing.T, db *gorm.DB) {
	// Capture a real verified-account lookup, then complete the other
	// writer before the handler can use the snapshot. No wall-clock sleeps.
	var afterRead func()
	if err := db.Callback().Query().After("gorm:query").Register("test:after_snapshot", func(tx *gorm.DB) {
		u, ok := tx.Statement.Dest.(*models.User)
		if !ok || u.Password == "" || afterRead == nil {
			return
		}
		fn := afterRead
		afterRead = nil
		fn()
	}); err != nil {
		t.Fatal(err)
	}
	failDelete := false
	if err := db.Callback().Delete().Before("gorm:delete").Register("test:session_delete_failure", func(tx *gorm.DB) {
		if failDelete {
			tx.AddError(errors.New("injected session deletion failure"))
		}
	}); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		mode     string
		code     int
		sessions int64
	}{
		{"migration_first", 0, 0}, {"change_first", 0, 0}, {"two_changes", 1011, 0},
		{"logout", 1011, 1}, {"second_change", 1011, 2}, {"demoted", 1011, 1},
		// Revalidating an inactive account also removes the invalid session.
		{"disabled", 1011, 0}, {"delete_rollback", 1200, 1},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			defer func() { afterRead = nil; failDelete = false }()
			check := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			old := "旧"
			next := rand.Text()
			user := models.User{Username: tc.mode, Password: cmn.PasswordEncryption(old), Status: 1, Role: 1, Token: rand.Text()}
			check(db.Create(&user).Error)
			token, err := sessionguard.BuildRememberToken()
			check(err)
			check(models.CreateUserSession(db, &models.UserSession{TokenHash: models.HashSessionToken(token), UserID: user.ID, BToken: user.Token, RememberMe: true, ExpiresAt: time.Now().Add(sessionguard.RememberSessionTTL)}))
			_, upgrade, err := credential.VerifyLogin(user.Password, old)
			check(err)
			other, err := credential.NewPassword(user.Username, rand.Text())
			check(err)
			peer, err := sessionguard.BuildRememberToken()
			check(err)
			migrate := func() error {
				_, err := commitLogin(db, global.UserToken, verifiedLogin{user: user, replacement: upgrade}, peer, true)
				return err
			}
			expected := user.Password
			afterRead = func() {
				switch tc.mode {
				case "migration_first", "logout", "second_change":
					check(migrate())
					expected = upgrade
					if tc.mode == "logout" {
						check(models.DeleteUserSessionByToken(db, token))
					}
					if tc.mode == "second_change" {
						afterRead = func() {
							check(db.Model(&user).UpdateColumn("password", other).Error)
							expected = other
						}
					}
				case "two_changes":
					check(db.Transaction(func(tx *gorm.DB) error { return models.ReplacePassword(tx, user, other) }))
					expected = other
				case "demoted":
					check(db.Model(&user).UpdateColumn("role", 2).Error)
				case "disabled":
					check(db.Model(&user).UpdateColumn("status", 2).Error)
				case "delete_rollback":
					failDelete = true
				}
			}
			body, err := json.Marshal(map[string]string{"oldPassword": old, "newPassword": next})
			check(err)
			recorder := httptest.NewRecorder()
			ctx, _ := gin.CreateTestContext(recorder)
			ctx.Request = httptest.NewRequest(http.MethodPost, "/api/user/updatePassword", bytes.NewReader(body))
			ctx.Request.Header.Set("token", token)
			actor := user
			actor.Password = ""
			ctx.Set("userInfo", actor)
			(&UserApi{}).UpdatePasssword(ctx)
			if afterRead != nil {
				t.Fatal("snapshot hook not exercised")
			}
			var result struct {
				Code int `json:"code"`
			}
			check(json.Unmarshal(recorder.Body.Bytes(), &result))
			if result.Code != tc.code {
				t.Fatalf("code %d, want %d", result.Code, tc.code)
			}
			if tc.mode == "change_first" && !errors.Is(migrate(), errCredentialsChanged) {
				t.Fatal("stale migration replaced new password")
			}
			var current models.User
			check(db.First(&current, user.ID).Error)
			if tc.code == 0 {
				valid, err := credential.Verify(current.Password, next)
				if err != nil || !valid || current.Token != "" {
					t.Fatal("change did not revoke binding or save new password")
				}
			} else if current.Password != expected {
				t.Fatal("conflict overwrote the concurrent writer")
			}
			if tc.mode == "delete_rollback" && current.Token != user.Token {
				t.Fatal("session deletion failure changed binding")
			}
			var count int64
			check(db.Unscoped().Model(&models.UserSession{}).Where("user_id = ?", user.ID).Count(&count).Error)
			if count != tc.sessions {
				t.Fatalf("session count %d, want %d", count, tc.sessions)
			}
		})
	}
}
