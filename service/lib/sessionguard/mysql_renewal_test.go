package sessionguard

import (
	"errors"
	"leon-panel/lib/cache"
	"leon-panel/models"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"gorm.io/driver/mysql"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/schema"
)

func TestUserSessionSlidingRenewalExpiryBoundaryUnderMySQL(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("LEON_TEST_MYSQL_DSN"))
	if dsn == "" {
		t.Skip("LEON_TEST_MYSQL_DSN is not set; skipping real MySQL sliding renewal expiry boundary test")
	}

	db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{SingularTable: true},
	})
	if err != nil {
		t.Fatalf("failed to open MySQL connection: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})

	if err := db.AutoMigrate(&models.User{}, &models.UserSession{}); err != nil {
		t.Fatalf("MySQL AutoMigrate failed: %v", err)
	}
	cleanup := func() {
		_ = db.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&models.UserSession{}).Error
		_ = db.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&models.User{}).Error
	}
	cleanup()
	t.Cleanup(cleanup)

	loadFromDB := func(tok string) (models.User, error) {
		var u models.User
		err := db.Where("token = ?", tok).First(&u).Error
		return u, err
	}

	user := models.User{
		Username: "mysql_cas_boundary",
		Password: "h",
		Name:     "MySQL Boundary",
		Role:     2,
		Status:   1,
		Token:    "btoken_mysql_cas_boundary_000001",
	}
	if err := db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}

	// 1. Direct CAS on real MySQL: rejects at exact expiry boundary (now == expiresAt) and after expiry,
	// while succeeding when valid (now < expiresAt).
	baseNow := models.NormalizeSessionExpiry(time.Now())
	expiresAt := baseNow.Add(10 * time.Second)
	tok1, err := BuildRememberToken()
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
		updated, _, casErr := models.ExtendUserSessionExpiryCAS(db, loaded.TokenHash, user.ID, user.Token, loaded.ExpiresAt, func() time.Time { return nowVal }, RememberSessionTTL)
		if casErr != nil {
			t.Fatalf("unexpected MySQL CAS error: %v", casErr)
		}
		if updated {
			t.Fatalf("MySQL CAS extended an already-expired session at now=%v (expiresAt=%v)", expiredNow, loaded.ExpiresAt)
		}
	}

	// Verify valid pre-expiry CAS succeeds on MySQL and extends to ~30d.
	extendedTarget := models.NormalizeSessionExpiry(baseNow.Add(RememberSessionTTL))
	updated, newExpiry, err := models.ExtendUserSessionExpiryCAS(db, loaded.TokenHash, user.ID, user.Token, loaded.ExpiresAt, func() time.Time { return baseNow }, RememberSessionTTL)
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

	// 2. Full ResolveSession queued past expiresAt before CAS runs on real MySQL:
	// MUST fail CAS, reject with TokenResolveInvalid, NOT extend row, and clean up expired row.
	tok2, err := BuildRememberToken()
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
	guard := NewTokenGuard()
	restoreNow := guard.SetNowFuncForTest(func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return curTime
	})
	defer restoreNow()

	restoreHook := guard.SetBeforeSessionRenewHookForTest(func(cToken string) {
		if cToken == tok2 {
			clockMu.Lock()
			curTime = shortExpiry.Add(3 * time.Second)
			clockMu.Unlock()
		}
	})
	defer restoreHook()

	userCache := cache.NewGoCache[models.User](time.Minute, time.Hour)
	cCache := cache.NewGoCache[string](72*time.Hour, 48*time.Hour)

	if _, st, resErr := guard.ResolveSession(db, userCache, cCache, tok2, loadFromDB); resErr != nil || st != TokenResolveInvalid {
		t.Fatalf("expected MySQL ResolveSession to reject session delayed past expiry, got status=%v err=%v", st, resErr)
	}
	if _, findErr := models.FindUserSessionByToken(db, tok2); !errors.Is(findErr, gorm.ErrRecordNotFound) {
		t.Fatalf("expected expired MySQL session row to be deleted without extension, got err=%v", findErr)
	}

	// 3. Real InnoDB row-lock blocking race on MySQL:
	// Tx1 acquires SELECT ... FOR UPDATE on the target user_session row while the session is still unexpired.
	// Renewal goroutine starts while unexpired and genuinely blocks on InnoDB's row lock.
	// While blocked, clock advances past expires_at, then Tx1 commits.
	// Unblocked renewal MUST sample the post-lock clock, update 0 rows, NOT extend expires_at, and reject.
	lockDB, err := gorm.Open(mysql.Open(dsn), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{SingularTable: true},
	})
	if err != nil {
		t.Fatalf("failed to open second MySQL connection: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := lockDB.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})

	tok3, err := BuildRememberToken()
	if err != nil {
		t.Fatal(err)
	}
	lockExpiry := baseNow.Add(5 * time.Second)
	if err := models.CreateUserSession(db, &models.UserSession{
		TokenHash:  models.HashSessionToken(tok3),
		UserID:     user.ID,
		BToken:     user.Token,
		RememberMe: true,
		ExpiresAt:  lockExpiry,
	}); err != nil {
		t.Fatal(err)
	}
	loaded3, err := models.FindUserSessionByToken(db, tok3)
	if err != nil {
		t.Fatal(err)
	}

	tx1 := lockDB.Begin()
	if tx1.Error != nil {
		t.Fatal(tx1.Error)
	}
	var lockedRow models.UserSession
	if err := tx1.Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("token_hash = ?", loaded3.TokenHash).
		First(&lockedRow).Error; err != nil {
		tx1.Rollback()
		t.Fatalf("Tx1 failed to acquire InnoDB FOR UPDATE lock: %v", err)
	}

	var lockClockMu sync.Mutex
	lockNow := baseNow // Strictly unexpired when renewal begins!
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
		u, _, e := models.ExtendUserSessionExpiryCAS(db, loaded3.TokenHash, user.ID, user.Token, loaded3.ExpiresAt, lockNowFn, RememberSessionTTL)
		casDone <- casRes{updated: u, err: e}
	}()

	// Prove the renewal goroutine genuinely blocked waiting on Tx1's InnoDB row lock.
	select {
	case r := <-casDone:
		tx1.Rollback()
		t.Fatalf("expected MySQL renewal to block on Tx1 FOR UPDATE lock, but completed early: %+v", r)
	case <-time.After(120 * time.Millisecond):
	}

	// Advance clock past expiry while renewal is blocked on the row lock, then release Tx1.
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
		t.Fatal("MySQL CAS extended an already-expired session after unblocking from InnoDB row lock")
	}
	afterLockRow, err := models.FindUserSessionByToken(db, tok3)
	if err != nil {
		t.Fatal(err)
	}
	if !afterLockRow.ExpiresAt.Equal(loaded3.ExpiresAt) {
		t.Fatalf("MySQL row expires_at was modified after lock-blocked expiry: got %v, want %v", afterLockRow.ExpiresAt, loaded3.ExpiresAt)
	}
}
