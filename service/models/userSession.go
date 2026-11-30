package models

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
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

// ExtendUserSessionExpiryCAS atomically extends a remembered session using compare-and-swap on
// the observed expires_at timestamp while also requiring expires_at > now in both Go and SQL so
// a delayed request can never extend an already-expired session.
// Returns (true, nil) ONLY when this call won the CAS write.
func ExtendUserSessionExpiryCAS(
	db *gorm.DB,
	tokenHash string,
	userID uint,
	bToken string,
	expectedExpiresAt time.Time,
	now time.Time,
	newExpiresAt time.Time,
) (bool, error) {
	if db == nil || tokenHash == "" || userID == 0 || bToken == "" {
		return false, nil
	}
	if !expectedExpiresAt.After(now) {
		return false, nil
	}
	// Align now to expectedExpiresAt's location so SQLite textual timestamp comparison and MySQL
	// DATETIME comparison evaluate expires_at > now consistently across UTC and local timezones.
	nowParam := now.In(expectedExpiresAt.Location())
	target := NormalizeSessionExpiry(newExpiresAt)
	res := db.Model(&UserSession{}).
		Where("token_hash = ? AND user_id = ? AND b_token = ? AND remember_me = ? AND expires_at = ? AND expires_at > ?",
			tokenHash, userID, bToken, true, expectedExpiresAt, nowParam).
		Update("expires_at", target)
	if res.Error != nil {
		if IsMissingUserSessionTableError(res.Error) {
			return false, nil
		}
		return false, res.Error
	}
	return res.RowsAffected == 1, nil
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
