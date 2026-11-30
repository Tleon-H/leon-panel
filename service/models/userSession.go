package models

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// UserSession persists hashed client session tokens (cToken) bound to a user's
// persistent bToken so remembered logins survive process restarts and container upgrades.
type UserSession struct {
	BaseModel
	TokenHash  string    `gorm:"uniqueIndex;type:varchar(64);not null" json:"-"`
	UserID     uint      `gorm:"index;not null" json:"-"`
	BToken     string    `gorm:"index;type:varchar(32);not null" json:"-"`
	RememberMe bool      `gorm:"not null;default:false" json:"-"`
	ExpiresAt  time.Time `gorm:"index;not null" json:"-"`
}

// NormalizeSessionExpiry normalizes session timestamps to UTC second precision so
// compare-and-swap predicates (`WHERE expires_at = ?`) match identically on SQLite and MySQL.
func NormalizeSessionExpiry(t time.Time) time.Time {
	return t.UTC().Truncate(time.Second)
}

// HashSessionToken returns the SHA-256 hex digest of a raw client cToken.
func HashSessionToken(cToken string) string {
	if cToken == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(cToken))
	return hex.EncodeToString(sum[:])
}

// IsMissingUserSessionTableError reports whether err is specifically a missing user_session table error
// (e.g. legacy SQLite databases or isolated unit tests that did not migrate UserSession).
// Transient DB errors (disconnects, timeouts, locks) always return false.
func IsMissingUserSessionTableError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	if !strings.Contains(msg, "user_session") {
		return false
	}
	return strings.Contains(msg, "no such table") ||
		strings.Contains(msg, "doesn't exist") ||
		strings.Contains(msg, "error 1146")
}

// CreateUserSession inserts a persisted session row and opportunistically prunes
// already-expired rows belonging to the same user.
func CreateUserSession(db *gorm.DB, session *UserSession) error {
	if db == nil {
		return errors.New("database is not initialized")
	}
	if session == nil || session.TokenHash == "" || session.UserID == 0 || session.BToken == "" {
		return errors.New("invalid user session")
	}
	session.ExpiresAt = NormalizeSessionExpiry(session.ExpiresAt)
	_ = db.Unscoped().Where("user_id = ? AND expires_at <= ?", session.UserID, NormalizeSessionExpiry(time.Now())).Delete(&UserSession{}).Error
	return db.Create(session).Error
}

// FindUserSessionByToken looks up a persisted session by the raw client cToken.
func FindUserSessionByToken(db *gorm.DB, cToken string) (UserSession, error) {
	if db == nil {
		return UserSession{}, gorm.ErrRecordNotFound
	}
	tokenHash := HashSessionToken(cToken)
	if tokenHash == "" {
		return UserSession{}, gorm.ErrRecordNotFound
	}
	var session UserSession
	err := db.Where("token_hash = ?", tokenHash).First(&session).Error
	if err != nil {
		if IsMissingUserSessionTableError(err) {
			return UserSession{}, gorm.ErrRecordNotFound
		}
		return UserSession{}, err
	}
	return session, nil
}

// DeleteUserSessionByToken permanently deletes a single persisted session by raw cToken (explicit logout).
func DeleteUserSessionByToken(db *gorm.DB, cToken string) error {
	if db == nil {
		return nil
	}
	tokenHash := HashSessionToken(cToken)
	if tokenHash == "" {
		return nil
	}
	err := db.Unscoped().Where("token_hash = ?", tokenHash).Delete(&UserSession{}).Error
	if IsMissingUserSessionTableError(err) {
		return nil
	}
	return err
}

// DeleteExpiredUserSessionByToken conditionally deletes a persisted session ONLY if its
// expires_at still equals the observed expired timestamp, preventing an expired reader from
// deleting a row that another goroutine concurrently renewed (and avoiding SQLite timezone
// string-ordering mismatches).
func DeleteExpiredUserSessionByToken(db *gorm.DB, cToken string, expectedExpiresAt time.Time) (bool, error) {
	if db == nil {
		return false, nil
	}
	tokenHash := HashSessionToken(cToken)
	if tokenHash == "" {
		return false, nil
	}
	res := db.Unscoped().
		Where("token_hash = ? AND expires_at = ?", tokenHash, expectedExpiresAt).
		Delete(&UserSession{})
	if res.Error != nil {
		if IsMissingUserSessionTableError(res.Error) {
			return false, nil
		}
		return false, res.Error
	}
	return res.RowsAffected > 0, nil
}

// DeleteMismatchedUserSessionByToken conditionally deletes a persisted session row matching
// the observed stale b_token (preventing accidental deletion of a concurrently replaced row).
func DeleteMismatchedUserSessionByToken(db *gorm.DB, cToken string, observedBToken string) (bool, error) {
	if db == nil {
		return false, nil
	}
	tokenHash := HashSessionToken(cToken)
	if tokenHash == "" {
		return false, nil
	}
	res := db.Unscoped().
		Where("token_hash = ? AND b_token = ?", tokenHash, observedBToken).
		Delete(&UserSession{})
	if res.Error != nil {
		if IsMissingUserSessionTableError(res.Error) {
			return false, nil
		}
		return false, res.Error
	}
	return res.RowsAffected > 0, nil
}

// DeleteUserSessionsByUserIDs permanently deletes all persisted sessions for the specified users.
func DeleteUserSessionsByUserIDs(db *gorm.DB, userIDs ...uint) error {
	if db == nil || len(userIDs) == 0 {
		return nil
	}
	err := db.Unscoped().Where("user_id IN ?", userIDs).Delete(&UserSession{}).Error
	if IsMissingUserSessionTableError(err) {
		return nil
	}
	return err
}

// DeleteAllUserSessions permanently deletes every persisted session row.
func DeleteAllUserSessions(db *gorm.DB) error {
	if db == nil {
		return nil
	}
	err := db.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&UserSession{}).Error
	if IsMissingUserSessionTableError(err) {
		return nil
	}
	return err
}

// ExtendUserSessionExpiryCAS atomically extends a remembered session while holding the database
// write/row lock so the expiry clock check is ALWAYS sampled AFTER acquiring the lock:
//   - SQLite: opens a BEGIN IMMEDIATE transaction on a pinned connection (acquiring SQLite's write
//     lock up front), then samples nowFunc(), verifies expires_at > postLockNow, and runs the CAS UPDATE.
//   - MySQL / other SQL: opens a transaction, locks the target row with SELECT ... FOR UPDATE,
//     then samples nowFunc(), verifies expires_at == expectedExpiresAt && expires_at > postLockNow,
//     and runs the CAS UPDATE.
//
// Returns (true, newExpiresAt, nil) ONLY when this call won the CAS write.
func ExtendUserSessionExpiryCAS(
	db *gorm.DB,
	tokenHash string,
	userID uint,
	bToken string,
	expectedExpiresAt time.Time,
	nowFunc func() time.Time,
	extendTTL time.Duration,
) (bool, time.Time, error) {
	if db == nil || tokenHash == "" || userID == 0 || bToken == "" || extendTTL <= 0 {
		return false, time.Time{}, nil
	}
	if nowFunc == nil {
		nowFunc = time.Now
	}

	ctx := db.Statement.Context
	if ctx == nil {
		ctx = context.Background()
	}

	dialector := ""
	if db.Dialector != nil {
		dialector = strings.ToLower(db.Dialector.Name())
	}

	if dialector == "sqlite" {
		return extendUserSessionExpiryCASSQLite(ctx, db, tokenHash, userID, bToken, expectedExpiresAt, nowFunc, extendTTL)
	}
	return extendUserSessionExpiryCASRowLock(ctx, db, tokenHash, userID, bToken, expectedExpiresAt, nowFunc, extendTTL)
}

func extendUserSessionExpiryCASSQLite(
	ctx context.Context,
	db *gorm.DB,
	tokenHash string,
	userID uint,
	bToken string,
	expectedExpiresAt time.Time,
	nowFunc func() time.Time,
	extendTTL time.Duration,
) (bool, time.Time, error) {
	// If already inside a caller transaction, check post-lock clock directly on db.
	if _, inTx := db.Statement.ConnPool.(gorm.TxCommitter); inTx {
		postLockNow := nowFunc()
		if !expectedExpiresAt.After(postLockNow) {
			return false, time.Time{}, nil
		}
		target := NormalizeSessionExpiry(postLockNow.Add(extendTTL))
		if !target.After(expectedExpiresAt) {
			return false, time.Time{}, nil
		}
		nowParam := postLockNow.In(expectedExpiresAt.Location())
		res := db.Model(&UserSession{}).
			Where("token_hash = ? AND user_id = ? AND b_token = ? AND remember_me = ? AND expires_at = ? AND expires_at > ?",
				tokenHash, userID, bToken, true, expectedExpiresAt, nowParam).
			Update("expires_at", target)
		if res.Error != nil {
			if IsMissingUserSessionTableError(res.Error) {
				return false, time.Time{}, nil
			}
			return false, time.Time{}, res.Error
		}
		if res.RowsAffected == 1 {
			return true, target, nil
		}
		return false, time.Time{}, nil
	}

	sqlDB, err := db.DB()
	if err != nil {
		return false, time.Time{}, err
	}
	conn, err := sqlDB.Conn(ctx)
	if err != nil {
		return false, time.Time{}, err
	}
	defer conn.Close()

	// Ensure SQLite waits for concurrent writers rather than failing immediately with SQLITE_BUSY,
	// then acquire SQLite's write lock up front via BEGIN IMMEDIATE before sampling the clock.
	_, _ = conn.ExecContext(ctx, "PRAGMA busy_timeout = 5000")
	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		return false, time.Time{}, err
	}
	committed := false
	defer func() {
		if !committed {
			_, _ = conn.ExecContext(context.Background(), "ROLLBACK")
		}
	}()

	// Sample clock STRICTLY AFTER acquiring SQLite's write lock.
	postLockNow := nowFunc()
	if !expectedExpiresAt.After(postLockNow) {
		return false, time.Time{}, nil
	}
	target := NormalizeSessionExpiry(postLockNow.Add(extendTTL))
	if !target.After(expectedExpiresAt) {
		return false, time.Time{}, nil
	}
	nowParam := postLockNow.In(expectedExpiresAt.Location())

	lockedDB := db.Session(&gorm.Session{
		NewDB:                  true,
		SkipDefaultTransaction: true,
		Context:                ctx,
	})
	lockedDB.Config.ConnPool = conn
	lockedDB.Statement.ConnPool = conn

	res := lockedDB.Model(&UserSession{}).
		Where("token_hash = ? AND user_id = ? AND b_token = ? AND remember_me = ? AND expires_at = ? AND expires_at > ?",
			tokenHash, userID, bToken, true, expectedExpiresAt, nowParam).
		Update("expires_at", target)
	if res.Error != nil {
		if IsMissingUserSessionTableError(res.Error) {
			return false, time.Time{}, nil
		}
		return false, time.Time{}, res.Error
	}

	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		return false, time.Time{}, err
	}
	committed = true
	if res.RowsAffected == 1 {
		return true, target, nil
	}
	return false, time.Time{}, nil
}

func extendUserSessionExpiryCASRowLock(
	ctx context.Context,
	db *gorm.DB,
	tokenHash string,
	userID uint,
	bToken string,
	expectedExpiresAt time.Time,
	nowFunc func() time.Time,
	extendTTL time.Duration,
) (bool, time.Time, error) {
	var (
		updated       bool
		updatedExpiry time.Time
	)

	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Acquire InnoDB exclusive row lock BEFORE sampling the clock.
		var locked UserSession
		findErr := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("token_hash = ? AND user_id = ? AND b_token = ? AND remember_me = ?",
				tokenHash, userID, bToken, true).
			First(&locked).Error
		if findErr != nil {
			if errors.Is(findErr, gorm.ErrRecordNotFound) || IsMissingUserSessionTableError(findErr) {
				return nil
			}
			return findErr
		}

		// Sample clock STRICTLY AFTER acquiring the row lock.
		postLockNow := nowFunc()
		if !locked.ExpiresAt.Equal(expectedExpiresAt) || !locked.ExpiresAt.After(postLockNow) {
			return nil
		}
		target := NormalizeSessionExpiry(postLockNow.Add(extendTTL))
		if !target.After(locked.ExpiresAt) {
			return nil
		}
		nowParam := postLockNow.In(locked.ExpiresAt.Location())
		res := tx.Model(&UserSession{}).
			Where("id = ? AND token_hash = ? AND user_id = ? AND b_token = ? AND remember_me = ? AND expires_at = ? AND expires_at > ?",
				locked.ID, tokenHash, userID, bToken, true, locked.ExpiresAt, nowParam).
			Update("expires_at", target)
		if res.Error != nil {
			if IsMissingUserSessionTableError(res.Error) {
				return nil
			}
			return res.Error
		}
		if res.RowsAffected == 1 {
			updated = true
			updatedExpiry = target
		}
		return nil
	})
	if err != nil {
		if IsMissingUserSessionTableError(err) {
			return false, time.Time{}, nil
		}
		return false, time.Time{}, err
	}
	return updated, updatedExpiry, nil
}

// PruneExpiredUserSessions permanently removes all sessions whose expiration time has passed.
func PruneExpiredUserSessions(db *gorm.DB, now time.Time) error {
	if db == nil {
		return nil
	}
	err := db.Unscoped().Where("expires_at <= ?", NormalizeSessionExpiry(now)).Delete(&UserSession{}).Error
	if IsMissingUserSessionTableError(err) {
		return nil
	}
	return err
}
