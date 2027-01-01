package system

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"leon-panel/global"
	"leon-panel/lib/cache"
	"leon-panel/lib/cmn"
	"leon-panel/lib/credential"
	"leon-panel/lib/language"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/mysql"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/schema"
)

func setupLoginTestEnv(t *testing.T) *gorm.DB {
	t.Helper()
	gin.SetMode(gin.TestMode)

	tempDir := t.TempDir()
	dbPath := filepath.Join(tempDir, "login_test.db")
	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{SingularTable: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
		t.Fatal(err)
	}

	prevGlobalDb := global.Db
	prevModelsDb := models.Db
	prevUserToken := global.UserToken
	prevCUserToken := global.CUserToken
	prevLang := global.Lang
	prevCheckHook := loginBeforeTokenCheckHook
	prevUpdateHook := loginBeforeTokenUpdateHook

	global.Db = db
	models.Db = db
	global.UserToken = cache.NewGoCache[models.User](time.Minute, time.Hour)
	global.CUserToken = cache.NewGoCache[string](time.Hour, time.Hour)
	langFile := filepath.Join(tempDir, "zh-cn.ini")
	if err := cmn.AssetsTakeFileToPath("lang/zh-cn.ini", langFile); err != nil {
		t.Fatal(err)
	}
	global.Lang = language.NewLang(langFile)
	loginBeforeTokenCheckHook = nil
	loginBeforeTokenUpdateHook = nil

	t.Cleanup(func() {
		loginBeforeTokenCheckHook = prevCheckHook
		loginBeforeTokenUpdateHook = prevUpdateHook
		global.Db = prevGlobalDb
		models.Db = prevModelsDb
		global.UserToken = prevUserToken
		global.CUserToken = prevCUserToken
		global.Lang = prevLang
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})

	return db
}

func performLoginRequest(t *testing.T, username, password string) map[string]interface{} {
	t.Helper()
	api := LoginApi{}
	body, err := json.Marshal(map[string]string{
		"username": username,
		"password": password,
	})
	if err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Request = httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewReader(body))
	ctx.Request.Header.Set("Content-Type", "application/json")
	api.Login(ctx)

	var resp map[string]interface{}
	if err := json.Unmarshal(recorder.Body.Bytes(), &resp); err != nil {
		t.Fatalf("invalid login response %q: %v", recorder.Body.String(), err)
	}
	return resp
}

func TestLoginRevalidatesCredentialsBeforeReplacingRevokedToken(t *testing.T) {
	t.Run("concurrent_password_reset_before_token_check", func(t *testing.T) {
		db := setupLoginTestEnv(t)
		oldPass := "OldPass#123"
		newPass := "NewPass#456"
		oldToken := "revoked_old_token_00000000000001"
		user := models.User{
			Username: "alice_reset_1",
			Password: cmn.PasswordEncryption(oldPass),
			Name:     "Alice",
			Status:   1,
			Role:     2,
			Token:    oldToken,
		}
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}

		loginBeforeTokenCheckHook = func(info models.User) {
			if err := db.Model(&models.User{}).Where("id = ?", info.ID).Updates(map[string]interface{}{
				"password": cmn.PasswordEncryption(newPass),
				"token":    "",
			}).Error; err != nil {
				t.Errorf("concurrent password reset failed: %v", err)
			}
			sessionguard.RevokeToken(global.UserToken, oldToken)
		}

		resp := performLoginRequest(t, user.Username, oldPass)
		if resp["code"] != float64(1003) {
			t.Fatalf("expected code 1003 after concurrent password reset, got %#v", resp)
		}

		var persisted models.User
		if err := db.First(&persisted, user.ID).Error; err != nil {
			t.Fatal(err)
		}
		if persisted.Token != "" {
			t.Fatalf("old-password login must not install a token after password reset, got %q", persisted.Token)
		}
		if persisted.Password != cmn.PasswordEncryption(newPass) {
			t.Fatalf("password mismatch in DB")
		}
	})

	t.Run("concurrent_password_reset_before_conditional_update", func(t *testing.T) {
		db := setupLoginTestEnv(t)
		oldPass := "OldPass#123"
		newPass := "NewPass#789"
		user := models.User{
			Username: "alice_reset_2",
			Password: cmn.PasswordEncryption(oldPass),
			Name:     "Alice2",
			Status:   1,
			Role:     2,
			Token:    "",
		}
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}

		loginBeforeTokenUpdateHook = func(info models.User) {
			if err := db.Model(&models.User{}).Where("id = ?", info.ID).Updates(map[string]interface{}{
				"password": cmn.PasswordEncryption(newPass),
				"token":    "",
			}).Error; err != nil {
				t.Errorf("concurrent password reset failed: %v", err)
			}
		}

		resp := performLoginRequest(t, user.Username, oldPass)
		if resp["code"] != float64(1003) {
			t.Fatalf("expected code 1003 when password changed before conditional update, got %#v", resp)
		}

		var persisted models.User
		if err := db.First(&persisted, user.ID).Error; err != nil {
			t.Fatal(err)
		}
		if persisted.Token != "" {
			t.Fatalf("old-password login must not install a token after password reset, got %q", persisted.Token)
		}
	})

	t.Run("concurrent_password_reset_and_new_login_preserved", func(t *testing.T) {
		db := setupLoginTestEnv(t)
		oldPass := "OldPass#123"
		newPass := "NewPass#999"
		oldToken := "revoked_old_token_00000000000002"
		freshNewToken := "fresh_valid_token_after_reset_01"
		user := models.User{
			Username: "alice_reset_3",
			Password: cmn.PasswordEncryption(oldPass),
			Name:     "Alice3",
			Status:   1,
			Role:     2,
			Token:    oldToken,
		}
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}

		loginBeforeTokenCheckHook = func(info models.User) {
			if err := db.Model(&models.User{}).Where("id = ?", info.ID).Updates(map[string]interface{}{
				"password": cmn.PasswordEncryption(newPass),
				"token":    freshNewToken,
			}).Error; err != nil {
				t.Errorf("concurrent reset+relogin failed: %v", err)
			}
			sessionguard.RevokeToken(global.UserToken, oldToken)
		}

		resp := performLoginRequest(t, user.Username, oldPass)
		if resp["code"] != float64(1003) {
			t.Fatalf("expected code 1003, got %#v", resp)
		}

		var persisted models.User
		if err := db.First(&persisted, user.ID).Error; err != nil {
			t.Fatal(err)
		}
		if persisted.Token != freshNewToken {
			t.Fatalf("old-password login clobbered new session token: got %q, want %q", persisted.Token, freshNewToken)
		}
	})

	t.Run("concurrent_account_disable_before_token_check", func(t *testing.T) {
		db := setupLoginTestEnv(t)
		pass := "UserPass#123"
		oldToken := "revoked_disabled_token_000000001"
		user := models.User{
			Username: "bob_disable_1",
			Password: cmn.PasswordEncryption(pass),
			Name:     "Bob",
			Status:   1,
			Role:     2,
			Token:    oldToken,
		}
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}

		loginBeforeTokenCheckHook = func(info models.User) {
			if err := db.Model(&models.User{}).Where("id = ?", info.ID).Updates(map[string]interface{}{
				"status": 2,
				"token":  "",
			}).Error; err != nil {
				t.Errorf("concurrent disable failed: %v", err)
			}
			sessionguard.RevokeToken(global.UserToken, oldToken)
		}

		resp := performLoginRequest(t, user.Username, pass)
		if resp["code"] != float64(1004) {
			t.Fatalf("expected code 1004 after concurrent disable, got %#v", resp)
		}

		var persisted models.User
		if err := db.First(&persisted, user.ID).Error; err != nil {
			t.Fatal(err)
		}
		if persisted.Token != "" || persisted.Status != 2 {
			t.Fatalf("disabled user must keep empty token and status=2, got token=%q status=%d", persisted.Token, persisted.Status)
		}
	})

	t.Run("concurrent_account_disable_before_conditional_update", func(t *testing.T) {
		db := setupLoginTestEnv(t)
		pass := "UserPass#123"
		user := models.User{
			Username: "bob_disable_2",
			Password: cmn.PasswordEncryption(pass),
			Name:     "Bob2",
			Status:   1,
			Role:     2,
			Token:    "",
		}
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}

		loginBeforeTokenUpdateHook = func(info models.User) {
			if err := db.Model(&models.User{}).Where("id = ?", info.ID).Updates(map[string]interface{}{
				"status": 2,
				"token":  "",
			}).Error; err != nil {
				t.Errorf("concurrent disable failed: %v", err)
			}
		}

		resp := performLoginRequest(t, user.Username, pass)
		if resp["code"] != float64(1004) {
			t.Fatalf("expected code 1004 after disable before update, got %#v", resp)
		}

		var persisted models.User
		if err := db.First(&persisted, user.ID).Error; err != nil {
			t.Fatal(err)
		}
		if persisted.Token != "" {
			t.Fatalf("disabled user must not get a fresh token, got %q", persisted.Token)
		}
	})

	t.Run("concurrent_account_delete_before_conditional_update", func(t *testing.T) {
		db := setupLoginTestEnv(t)
		pass := "UserPass#123"
		user := models.User{
			Username: "bob_delete_1",
			Password: cmn.PasswordEncryption(pass),
			Name:     "BobDel",
			Status:   1,
			Role:     2,
			Token:    "",
		}
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}

		loginBeforeTokenUpdateHook = func(info models.User) {
			if err := db.Delete(&models.User{}, info.ID).Error; err != nil {
				t.Errorf("concurrent delete failed: %v", err)
			}
		}

		resp := performLoginRequest(t, user.Username, pass)
		if resp["code"] != float64(1003) {
			t.Fatalf("expected code 1003 after concurrent delete, got %#v", resp)
		}
	})

	t.Run("concurrent_non_password_admin_update_succeeds_with_fresh_state", func(t *testing.T) {
		db := setupLoginTestEnv(t)
		pass := "SamePass#123"
		oldToken := "revoked_profile_edit_token_00001"
		user := models.User{
			Username: "carol_edit_1",
			Password: cmn.PasswordEncryption(pass),
			Name:     "CarolBefore",
			Status:   1,
			Role:     1,
			Token:    oldToken,
		}
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}

		loginBeforeTokenCheckHook = func(info models.User) {
			if err := db.Model(&models.User{}).Where("id = ?", info.ID).Updates(map[string]interface{}{
				"name":  "CarolAfter",
				"role":  2,
				"token": "",
			}).Error; err != nil {
				t.Errorf("concurrent non-password update failed: %v", err)
			}
			sessionguard.RevokeToken(global.UserToken, oldToken)
		}

		resp := performLoginRequest(t, user.Username, pass)
		if resp["code"] != float64(0) {
			t.Fatalf("expected login success when password remained valid, got %#v", resp)
		}
		data, ok := resp["data"].(map[string]interface{})
		if !ok {
			t.Fatalf("missing data payload: %#v", resp)
		}
		if data["name"] != "CarolAfter" {
			t.Fatalf("expected revalidated name CarolAfter, got %#v", data["name"])
		}
		if data["role"] != float64(2) {
			t.Fatalf("expected revalidated role 2, got %#v", data["role"])
		}

		var persisted models.User
		if err := db.First(&persisted, user.ID).Error; err != nil {
			t.Fatal(err)
		}
		if persisted.Token == "" || persisted.Token == oldToken || len(persisted.Token) != 32 {
			t.Fatalf("expected fresh 32-char token, got %q", persisted.Token)
		}
		cToken := fmt.Sprint(data["token"])
		mappedBToken, found := global.CUserToken.Get(cToken)
		if !found || mappedBToken != persisted.Token {
			t.Fatalf("expected CUserToken to map to persisted token %q, got found=%v val=%q", persisted.Token, found, mappedBToken)
		}
	})

	t.Run("concurrent_valid_login_reuses_peer_installed_token", func(t *testing.T) {
		db := setupLoginTestEnv(t)
		pass := "SamePass#123"
		peerToken := "peer_login_fresh_token_000000001"
		user := models.User{
			Username: "dave_peer_1",
			Password: cmn.PasswordEncryption(pass),
			Name:     "Dave",
			Status:   1,
			Role:     2,
			Token:    "",
		}
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}

		loginBeforeTokenUpdateHook = func(info models.User) {
			if err := db.Model(&models.User{}).Where("id = ?", info.ID).Update("token", peerToken).Error; err != nil {
				t.Errorf("peer login token update failed: %v", err)
			}
		}

		resp := performLoginRequest(t, user.Username, pass)
		if resp["code"] != float64(0) {
			t.Fatalf("expected login success reusing peer token, got %#v", resp)
		}
		data, _ := resp["data"].(map[string]interface{})
		cToken := fmt.Sprint(data["token"])
		mappedBToken, found := global.CUserToken.Get(cToken)
		if !found || mappedBToken != peerToken {
			t.Fatalf("expected CUserToken to reuse peer token %q, got found=%v val=%q", peerToken, found, mappedBToken)
		}

		var persisted models.User
		if err := db.First(&persisted, user.ID).Error; err != nil {
			t.Fatal(err)
		}
		if persisted.Token != peerToken {
			t.Fatalf("expected DB to keep peer token %q without clobbering, got %q", peerToken, persisted.Token)
		}
	})
}

func TestLoginConditionalTokenInstallUnderMySQLConcurrency(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("LEON_TEST_MYSQL_DSN"))
	if dsn == "" {
		t.Skip("LEON_TEST_MYSQL_DSN is not set; skipping real MySQL login concurrency test")
	}

	openPool := func() *gorm.DB {
		db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{
			NamingStrategy: schema.NamingStrategy{SingularTable: true},
		})
		if err != nil {
			t.Fatalf("failed to open MySQL pool: %v", err)
		}
		t.Cleanup(func() {
			if sqlDB, err := db.DB(); err == nil {
				_ = sqlDB.Close()
			}
		})
		return db
	}

	setupDB := openPool()
	if err := setupDB.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
		t.Fatalf("MySQL AutoMigrate failed: %v", err)
	}
	cleanup := func() {
		if err := setupDB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&models.UserSession{}).Error; err != nil {
			t.Fatalf("failed to clean MySQL user_session table: %v", err)
		}
		if err := setupDB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&models.User{}).Error; err != nil {
			t.Fatalf("failed to clean MySQL user table: %v", err)
		}
	}
	t.Cleanup(cleanup)

	t.Run("parallel_valid_logins_converge_on_single_token", func(t *testing.T) {
		cleanup()
		passHash := cmn.PasswordEncryption("ValidMySQLPass#1")
		user := models.User{
			Username: "mysql_parallel_login",
			Password: passHash,
			Name:     "Parallel",
			Status:   1,
			Role:     2,
			Token:    "",
		}
		if err := setupDB.Create(&user).Error; err != nil {
			t.Fatal(err)
		}

		tokenCache := cache.NewGoCache[models.User](time.Minute, time.Hour)
		const workers = 6
		pools := make([]*gorm.DB, workers)
		for i := range pools {
			pools[i] = openPool()
		}

		start := make(chan struct{})
		results := make([]models.User, workers)
		errs := make([]error, workers)
		var wg sync.WaitGroup
		for i := 0; i < workers; i++ {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				<-start
				results[idx], errs[idx] = commitLogin(pools[idx], tokenCache, verifiedLogin{user: user}, fmt.Sprintf("mysql-test-%d", idx), true)
			}(i)
		}
		close(start)
		wg.Wait()

		var persisted models.User
		if err := setupDB.First(&persisted, user.ID).Error; err != nil {
			t.Fatal(err)
		}
		if len(persisted.Token) != 32 {
			t.Fatalf("expected 32-char persisted token, got %q", persisted.Token)
		}
		for i := 0; i < workers; i++ {
			if errs[i] != nil {
				t.Fatalf("worker %d failed: %v", i, errs[i])
			}
			if results[i].Token != persisted.Token {
				t.Fatalf("worker %d returned mismatched token %q vs DB %q", i, results[i].Token, persisted.Token)
			}
		}
	})

	t.Run("old_password_login_never_leaves_token_after_password_reset", func(t *testing.T) {
		poolA := openPool()
		poolB := openPool()
		oldHash := cmn.PasswordEncryption("OldMySQLPass#1")
		newHash := cmn.PasswordEncryption("NewMySQLPass#2")

		for iter := 0; iter < 10; iter++ {
			cleanup()
			oldTok := fmt.Sprintf("mysql_revoked_tok_%014d", iter)
			user := models.User{
				Username: fmt.Sprintf("mysql_reset_race_%d", iter),
				Password: oldHash,
				Name:     "ResetRace",
				Status:   1,
				Role:     2,
				Token:    oldTok,
			}
			if err := setupDB.Create(&user).Error; err != nil {
				t.Fatal(err)
			}

			tokenCache := cache.NewGoCache[models.User](time.Minute, time.Hour)
			start := make(chan struct{})
			var (
				loginCode int
				loginErr  error
				resetErr  error
				wg        sync.WaitGroup
			)
			wg.Add(2)
			go func() {
				defer wg.Done()
				<-start
				_, loginErr = commitLogin(poolA, tokenCache, verifiedLogin{user: user}, fmt.Sprintf("mysql-reset-%d", iter), true)
				if errors.Is(loginErr, errCredentialsChanged) {
					loginCode = 1003
					loginErr = nil
				}
			}()
			go func() {
				defer wg.Done()
				<-start
				resetErr = poolB.Model(&models.User{}).Where("id = ?", user.ID).Updates(map[string]interface{}{
					"password": newHash,
					"token":    "",
				}).Error
				sessionguard.RevokeToken(tokenCache, oldTok)
			}()
			close(start)
			wg.Wait()

			if resetErr != nil {
				t.Fatalf("iter %d reset failed: %v", iter, resetErr)
			}
			if loginErr != nil {
				t.Fatalf("iter %d login unexpected error: %v", iter, loginErr)
			}
			if loginCode != 0 && loginCode != 1003 {
				t.Fatalf("iter %d unexpected login code: %d", iter, loginCode)
			}

			var persisted models.User
			if err := setupDB.First(&persisted, user.ID).Error; err != nil {
				t.Fatal(err)
			}
			if persisted.Password != newHash {
				t.Fatalf("iter %d expected new password hash in DB", iter)
			}
			if persisted.Token != "" {
				t.Fatalf("iter %d old-password login left non-empty token %q after password reset", iter, persisted.Token)
			}
		}
	})

	t.Run("sliding_renewal_cas_expiry_boundary", func(t *testing.T) {
		cleanup()
		db := openPool()
		loadFromDB := func(tok string) (models.User, error) {
			var u models.User
			err := db.Where("token = ?", tok).First(&u).Error
			return u, err
		}

		user := models.User{
			Username: "mysql_cas_boundary_sys",
			Password: cmn.PasswordEncryption("BoundaryPass#1"),
			Name:     "MySQL Boundary",
			Role:     2,
			Status:   1,
			Token:    "btoken_mysql_cas_sys_00000000001",
		}
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}

		baseNow := models.NormalizeSessionExpiry(time.Now())
		expiresAt := baseNow.Add(10 * time.Second)
		tok1, err := sessionguard.BuildRememberToken()
		if err != nil {
			t.Fatal(err)
		}
		if err := models.CreateUserSession(db, &models.UserSession{
			TokenHash:  models.HashSessionToken(tok1),
			UserID:     user.ID,
			BToken:     user.Token,
			RememberMe: true,
			ExpiresAt:  expiresAt,
		}); err != nil {
			t.Fatal(err)
		}

		loaded, err := models.FindUserSessionByToken(db, tok1)
		if err != nil {
			t.Fatal(err)
		}

		for _, expiredNow := range []time.Time{loaded.ExpiresAt, loaded.ExpiresAt.Add(2 * time.Second)} {
			nowVal := expiredNow
			updated, _, casErr := models.ExtendUserSessionExpiryCAS(db, loaded.TokenHash, user.ID, user.Token, loaded.ExpiresAt, func() time.Time { return nowVal }, sessionguard.RememberSessionTTL)
			if casErr != nil {
				t.Fatalf("unexpected MySQL CAS error: %v", casErr)
			}
			if updated {
				t.Fatalf("MySQL CAS extended an already-expired session at now=%v (expiresAt=%v)", expiredNow, loaded.ExpiresAt)
			}
		}

		extendedTarget := models.NormalizeSessionExpiry(baseNow.Add(sessionguard.RememberSessionTTL))
		updated, newExpiry, err := models.ExtendUserSessionExpiryCAS(db, loaded.TokenHash, user.ID, user.Token, loaded.ExpiresAt, func() time.Time { return baseNow }, sessionguard.RememberSessionTTL)
		if err != nil || !updated || !newExpiry.Equal(extendedTarget) {
			t.Fatalf("expected valid MySQL CAS renewal to succeed: updated=%v newExpiry=%v err=%v", updated, newExpiry, err)
		}
		afterExtend, err := models.FindUserSessionByToken(db, tok1)
		if err != nil {
			t.Fatal(err)
		}
		if !afterExtend.ExpiresAt.Equal(extendedTarget) {
			t.Fatalf("MySQL CAS did not persist expected expiry %v, got %v", extendedTarget, afterExtend.ExpiresAt)
		}

		// Real InnoDB SELECT ... FOR UPDATE lock-blocking race on MySQL (both direct CAS and full ResolveSession):
		// Tx1 holds the InnoDB row lock while the session is still unexpired; renewal goroutine blocks on Tx1's lock;
		// while blocked, time advances past expires_at; Tx1 commits; unblocked renewal MUST sample post-lock clock,
		// update 0 rows, NOT extend expires_at, and reject the expired session!
		lockDB := openPool()
		tokLock, err := sessionguard.BuildRememberToken()
		if err != nil {
			t.Fatal(err)
		}
		lockExpiry := baseNow.Add(5 * time.Second)
		if err := models.CreateUserSession(db, &models.UserSession{
			TokenHash:  models.HashSessionToken(tokLock),
			UserID:     user.ID,
			BToken:     user.Token,
			RememberMe: true,
			ExpiresAt:  lockExpiry,
		}); err != nil {
			t.Fatal(err)
		}
		loadedLock, err := models.FindUserSessionByToken(db, tokLock)
		if err != nil {
			t.Fatal(err)
		}

		tx1 := lockDB.Begin()
		if tx1.Error != nil {
			t.Fatal(tx1.Error)
		}
		var lockedRow models.UserSession
		if err := tx1.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("token_hash = ?", loadedLock.TokenHash).
			First(&lockedRow).Error; err != nil {
			tx1.Rollback()
			t.Fatalf("Tx1 failed to acquire InnoDB FOR UPDATE lock: %v", err)
		}

		var lockClockMu sync.Mutex
		lockNow := baseNow
		lockNowFn := func() time.Time {
			lockClockMu.Lock()
			defer lockClockMu.Unlock()
			return lockNow
		}

		type casRes struct {
			updated bool
			err     error
		}
		casDone := make(chan casRes, 1)
		go func() {
			u, _, e := models.ExtendUserSessionExpiryCAS(db, loadedLock.TokenHash, user.ID, user.Token, loadedLock.ExpiresAt, lockNowFn, sessionguard.RememberSessionTTL)
			casDone <- casRes{updated: u, err: e}
		}()

		select {
		case r := <-casDone:
			tx1.Rollback()
			t.Fatalf("expected MySQL CAS to block on Tx1 InnoDB FOR UPDATE lock, completed early: %+v", r)
		case <-time.After(120 * time.Millisecond):
		}

		lockClockMu.Lock()
		lockNow = lockExpiry.Add(3 * time.Second)
		lockClockMu.Unlock()
		if err := tx1.Commit().Error; err != nil {
			t.Fatalf("Tx1 commit failed: %v", err)
		}

		res := <-casDone
		if res.err != nil {
			t.Fatalf("unexpected MySQL CAS error after lock release: %v", res.err)
		}
		if res.updated {
			t.Fatal("MySQL CAS extended an expired session after unblocking from InnoDB row lock")
		}
		afterLockRow, err := models.FindUserSessionByToken(db, tokLock)
		if err != nil {
			t.Fatal(err)
		}
		if !afterLockRow.ExpiresAt.Equal(loadedLock.ExpiresAt) {
			t.Fatalf("MySQL expires_at changed after lock-blocked expiry: got %v, want %v", afterLockRow.ExpiresAt, loadedLock.ExpiresAt)
		}

		// Full ResolveSession blocking on Tx2's InnoDB FOR UPDATE row lock while unexpired,
		// then clock advances past expires_at before Tx2 commits -> MUST reject & clean up expired row!
		tok2, err := sessionguard.BuildRememberToken()
		if err != nil {
			t.Fatal(err)
		}
		shortExpiry := baseNow.Add(5 * time.Second)
		if err := models.CreateUserSession(db, &models.UserSession{
			TokenHash:  models.HashSessionToken(tok2),
			UserID:     user.ID,
			BToken:     user.Token,
			RememberMe: true,
			ExpiresAt:  shortExpiry,
		}); err != nil {
			t.Fatal(err)
		}

		var clockMu sync.Mutex
		curTime := baseNow
		guard := sessionguard.NewTokenGuard()
		restoreNow := guard.SetNowFuncForTest(func() time.Time {
			clockMu.Lock()
			defer clockMu.Unlock()
			return curTime
		})
		defer restoreNow()

		tx2 := lockDB.Begin()
		if tx2.Error != nil {
			t.Fatal(tx2.Error)
		}
		enteredRenew := make(chan struct{}, 1)
		restoreHook := guard.SetBeforeSessionRenewHookForTest(func(cToken string) {
			if cToken == tok2 {
				var row models.UserSession
				if err := tx2.Clauses(clause.Locking{Strength: "UPDATE"}).
					Where("token_hash = ?", models.HashSessionToken(tok2)).
					First(&row).Error; err != nil {
					t.Errorf("Tx2 failed to acquire InnoDB row lock: %v", err)
				}
				enteredRenew <- struct{}{}
			}
		})
		defer restoreHook()

		userCache := cache.NewGoCache[models.User](time.Minute, time.Hour)
		cCache := cache.NewGoCache[string](72*time.Hour, 48*time.Hour)

		type resolveRes struct {
			st  sessionguard.TokenResolveStatus
			err error
		}
		resolveDone := make(chan resolveRes, 1)
		go func() {
			_, st, resErr := guard.ResolveSession(db, userCache, cCache, tok2, loadFromDB)
			resolveDone <- resolveRes{st: st, err: resErr}
		}()

		<-enteredRenew
		select {
		case r := <-resolveDone:
			tx2.Rollback()
			t.Fatalf("expected MySQL ResolveSession to block on InnoDB FOR UPDATE lock, completed early: %+v", r)
		case <-time.After(120 * time.Millisecond):
		}

		clockMu.Lock()
		curTime = shortExpiry.Add(3 * time.Second)
		clockMu.Unlock()
		if err := tx2.Commit().Error; err != nil {
			t.Fatalf("Tx2 commit failed: %v", err)
		}

		rRes := <-resolveDone
		if rRes.err != nil || rRes.st != sessionguard.TokenResolveInvalid {
			t.Fatalf("expected MySQL ResolveSession to reject session after lock wait past expiry, got status=%v err=%v", rRes.st, rRes.err)
		}
		if _, findErr := models.FindUserSessionByToken(db, tok2); !errors.Is(findErr, gorm.ErrRecordNotFound) {
			t.Fatalf("expected expired MySQL session row to be deleted without extension, got err=%v", findErr)
		}
	})
}

func TestLegacySignInRechecksWarmTokenAndConcurrentConversion(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change string
		want   int
	}{
		{"another login migrated the hash", "migration", 0},
		{"password changed", "password", 1003},
		{"administrator disabled account", "disabled", 1004},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := setupLoginTestEnv(t)
			const old = "historical credential"
			user := models.User{Username: "warm-" + tc.change, Role: 2, Status: 1, Password: cmn.PasswordEncryption(old), Token: "valid-" + tc.change}
			if err := db.Create(&user).Error; err != nil {
				t.Fatal(err)
			}
			var expected string
			loginBeforeTokenCheckHook = func(snapshot models.User) {
				loginBeforeTokenCheckHook = nil
				changes := map[string]any{}
				if tc.change == "disabled" {
					expected = user.Password
					changes["status"] = 2
					changes["token"] = ""
				} else {
					password := old
					if tc.change == "password" {
						password = "replacement credential"
						changes["token"] = ""
					}
					var err error
					expected, err = credential.NewPassword(snapshot.Username, password)
					if err != nil {
						t.Fatal(err)
					}
					changes["password"] = expected
				}
				if err := db.Model(&models.User{}).Where("id=?", snapshot.ID).Updates(changes).Error; err != nil {
					t.Fatal(err)
				}
			}
			result := performLoginRequest(t, user.Username, old)
			if result["code"] != float64(tc.want) {
				t.Fatalf("login returned %v, want %d", result["code"], tc.want)
			}
			var stored models.User
			if err := db.First(&stored, user.ID).Error; err != nil || stored.Password != expected {
				t.Fatal("concurrent writer overwritten")
			}
			if tc.want == 0 && stored.Token != user.Token || tc.want != 0 && stored.Token != "" {
				t.Fatal("incorrect session binding after concurrent change")
			}
		})
	}
}
