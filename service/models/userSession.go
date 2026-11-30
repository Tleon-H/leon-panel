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
	_ = db.Unscoped().Where("user_id = ? AND expires_at <= ?", session.UserID, time.Now()).Delete(&UserSession{}).Error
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

// DeleteUserSessionByToken permanently deletes a single persisted session by raw cToken.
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

// ExtendUserSessionExpiry conditionally extends a remembered session's expiration timestamp.
// The WHERE clause ensures a revoked, expired, or non-remembered session is never extended.
func ExtendUserSessionExpiry(db *gorm.DB, tokenHash string, userID uint, bToken string, now, newExpiresAt time.Time) error {
	if db == nil || tokenHash == "" || userID == 0 || bToken == "" {
		return nil
	}
	err := db.Model(&UserSession{}).
		Where("token_hash = ? AND user_id = ? AND b_token = ? AND remember_me = ? AND expires_at > ? AND expires_at < ?",
			tokenHash, userID, bToken, true, now, newExpiresAt).
		Update("expires_at", newExpiresAt).Error
	if IsMissingUserSessionTableError(err) {
		return nil
	}
	return err
}

// PruneExpiredUserSessions permanently removes all sessions whose expiration time has passed.
func PruneExpiredUserSessions(db *gorm.DB, now time.Time) error {
	if db == nil {
		return nil
	}
	err := db.Unscoped().Where("expires_at <= ?", now).Delete(&UserSession{}).Error
	if IsMissingUserSessionTableError(err) {
		return nil
	}
	return err
}
