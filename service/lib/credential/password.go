// Package credential handles versioned password storage and the transition from legacy accounts.
package credential

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"leon-panel/lib/cmn"
	"leon-panel/models"

	"golang.org/x/crypto/argon2"
	"gorm.io/gorm"
)

const (
	memoryKiB = 19 * 1024
	passes    = 2
	lanes     = 1
	saltSize  = 16
	keySize   = 32
	// Old login accepted 50 Unicode code points. Do not apply new password policy to verification.
	maxInputBytes = 4096
)

var (
	ErrPolicy       = errors.New("choose a unique password of 15–128 characters")
	ErrBusy         = errors.New("password processing is busy")
	ErrActorChanged = errors.New("account or session changed")
	// Accept only known complete PHC profiles. Never pass untrusted cost parameters to IDKey.
	profile  = fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$", argon2.Version, memoryKiB, passes, lanes)
	encoding = base64.RawStdEncoding.Strict()
	// Bound work across logins, password changes and backup confirmations together.
	slots    = make(chan struct{}, 2)
	requests = make(chan struct{}, 8)
)

func derive(password string, salt []byte) ([]byte, error) {
	select {
	case requests <- struct{}{}:
		defer func() { <-requests }()
	default:
		return nil, ErrBusy
	}
	slots <- struct{}{}
	defer func() { <-slots }()
	return argon2.IDKey([]byte(password), salt, passes, memoryKiB, lanes, keySize), nil
}

// NewPassword is the single entry point for user-selected passwords. Never trim,
// change case or truncate the value being hashed.
func NewPassword(username, password string) (string, error) {
	n := utf8.RuneCountInString(password)
	if n < 15 || n > 128 || !utf8.ValidString(password) || strings.ContainsAny(password, "\r\n\x00") {
		return "", ErrPolicy
	}
	normalized := strings.ToLower(strings.TrimSpace(password))
	if normalized == "" || strings.EqualFold(normalized, strings.TrimSpace(username)) {
		return "", ErrPolicy
	}
	// Small offline blocklist of common sequences and repeated default credentials.
	for _, word := range []string{"1234567890", "0123456789", "12345678", "password", "qwerty", "qwertyuiop", "admin", "leonpanel", "leon-panel", "abc123", "abcdefghijklmnopqrstuvwxyz"} {
		if strings.HasPrefix(strings.Repeat(word, 22), normalized) {
			return "", ErrPolicy
		}
	}
	first, _ := utf8.DecodeRuneInString(normalized)
	if strings.Trim(normalized, string(first)) == "" {
		return "", ErrPolicy
	}
	return hash(password)
}

func hash(password string) (string, error) {
	salt := make([]byte, saltSize)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key, err := derive(password, salt)
	if err != nil {
		return "", err
	}
	return profile + encoding.EncodeToString(salt) + "$" + encoding.EncodeToString(key), nil
}

// Verify never upgrades a password or accepts a pending setup code.
func Verify(stored, password string) (bool, error) {
	if len(password) == 0 || len(password) > maxInputBytes {
		return false, nil
	}
	if len(stored) == 32 {
		return subtle.ConstantTimeCompare([]byte(cmn.PasswordEncryption(password)), []byte(stored)) == 1, nil
	}
	if len(stored) != len(profile)+encoding.EncodedLen(saltSize)+1+encoding.EncodedLen(keySize) || !strings.HasPrefix(stored, profile) {
		return false, nil
	}
	left, right, ok := strings.Cut(stored[len(profile):], "$")
	if !ok || len(left) != encoding.EncodedLen(saltSize) {
		return false, nil
	}
	salt, err := encoding.DecodeString(left)
	if err != nil || len(salt) != saltSize {
		return false, nil
	}
	key, err := encoding.DecodeString(right)
	if err != nil || len(key) != keySize {
		return false, nil
	}
	candidate, err := derive(password, salt)
	if err != nil {
		return false, err
	}
	return subtle.ConstantTimeCompare(key, candidate) == 1, nil
}

// VerifyLogin computes a replacement only after successful legacy verification.
// The caller must revalidate and commit it together with session issuance.
func VerifyLogin(stored, password string) (valid bool, replacement string, err error) {
	valid, err = Verify(stored, password)
	if valid && len(stored) == 32 {
		replacement, err = hash(password)
	}
	return
}

func actorRecord(db *gorm.DB, actor models.User) (models.User, error) {
	var current models.User
	if db == nil {
		return current, errors.New("database unavailable")
	}
	if actor.ID == 0 || actor.Token == "" || actor.Status != 1 {
		return current, gorm.ErrRecordNotFound
	}
	if err := db.First(&current, actor.ID).Error; err != nil {
		return current, err
	}
	if current.Status != 1 || current.Token != actor.Token || current.Role != actor.Role {
		return models.User{}, gorm.ErrRecordNotFound
	}
	return current, nil
}

// VerifiedActor returns the snapshot for a subsequent conditional password change.
func VerifiedActor(db *gorm.DB, actor models.User, plaintext string) (models.User, bool, error) {
	u, err := actorRecord(db, actor)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return models.User{}, false, ErrActorChanged
	}
	if err != nil {
		return models.User{}, false, err
	}
	ok, err := Verify(u.Password, plaintext)
	if err != nil || !ok {
		return models.User{}, false, err
	}
	return u, true, nil
}

// ReverifyUpgrade accepts only a transition from an already verified legacy
// record to a supported Argon2id profile under the unchanged session binding.
// The caller must still perform a conditional write against this new snapshot.
func ReverifyUpgrade(db *gorm.DB, before models.User, plaintext string) (models.User, error) {
	if len(before.Password) != 32 {
		return models.User{}, ErrActorChanged
	}
	current, err := actorRecord(db, before)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return models.User{}, ErrActorChanged
	}
	if err != nil {
		return models.User{}, err
	}
	if current.Username != before.Username || !strings.HasPrefix(current.Password, profile) {
		return models.User{}, ErrActorChanged
	}
	valid, err := Verify(current.Password, plaintext)
	if err != nil {
		return models.User{}, err
	}
	if !valid {
		return models.User{}, ErrActorChanged
	}
	return current, nil
}

// VerifyCurrentPassword is read-only, including for legacy accounts. Recheck the
// database after the expensive calculation to catch a concurrent reset or demotion.
func VerifyCurrentPassword(db *gorm.DB, actor models.User, plaintext string) (bool, error) {
	verified, ok, err := VerifiedActor(db, actor, plaintext)
	if errors.Is(err, ErrActorChanged) {
		return false, nil
	}
	if !ok || err != nil {
		return false, err
	}
	current, err := actorRecord(db, actor)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return false, nil
	}
	return err == nil && current.Password == verified.Password, err
}
