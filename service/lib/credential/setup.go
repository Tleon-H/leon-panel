package credential

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	SetupDir      = "conf/admin-setup"
	setupPrefix   = "$setup$v=1$"
	SetupLifetime = 30 * time.Minute
)

func setupDigest(code string) string {
	sum := sha256.Sum256([]byte(code))
	return hex.EncodeToString(sum[:])
}

func setupFields(stored string) (int64, string, bool) {
	fields, ok := strings.CutPrefix(stored, setupPrefix)
	if !ok {
		return 0, "", false
	}
	expires, digest, ok := strings.Cut(fields, "$")
	if !ok || len(digest) != sha256.Size*2 {
		return 0, "", false
	}
	if _, err := hex.DecodeString(digest); err != nil {
		return 0, "", false
	}
	until, err := strconv.ParseInt(expires, 10, 64)
	return until, digest, err == nil && until > 0
}

func SetupExpired(stored string, now time.Time) bool {
	expires, _, ok := setupFields(stored)
	return ok && now.Unix() >= expires
}

// VerifySetup authenticates a random enrollment code, never a normal password.
// No session can be issued until the pending value is atomically replaced.
func VerifySetup(stored, code string, now time.Time) bool {
	until, digest, ok := setupFields(stored)
	return ok && now.Unix() < until && len(code) == 43 &&
		subtle.ConstantTimeCompare([]byte(digest), []byte(setupDigest(code))) == 1
}

func setupFilename(digest string) string { return digest[:32] + ".txt" }

// IssueSetup publishes a different protected file for each transaction. Never
// overwrite another process's file, a stale credential or administrator content.
func IssueSetup(username string, now time.Time) (string, error) {
	if err := os.MkdirAll(SetupDir, 0700); err != nil {
		return "", err
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	code := base64.RawURLEncoding.EncodeToString(raw)
	digest := setupDigest(code)
	expires := now.Add(SetupLifetime).UTC()
	path := filepath.Join(SetupDir, setupFilename(digest))
	f, err := createPrivateFile(path)
	if err != nil {
		return "", err
	}
	_, err = fmt.Fprintf(f, "%s\nAccount: %q\nExpires: %s\n", code, username, expires.Format(time.RFC3339))
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(path)
		return "", errors.New("cannot save setup code securely")
	}
	return fmt.Sprintf("%s%d$%s", setupPrefix, expires.Unix(), digest), nil
}

// RemoveSetup cleans up only our generated credential after commit or rollback.
// Database consumption/expiry is authoritative even if another node owns the file.
func RemoveSetup(stored string) error {
	_, digest, ok := setupFields(stored)
	if !ok {
		return nil
	}
	root, err := os.OpenRoot(SetupDir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	name := setupFilename(digest)
	stat, err := root.Lstat(name)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !stat.Mode().IsRegular() {
		return errors.New("unexpected setup file type")
	}
	f, err := root.Open(name)
	if err != nil {
		return err
	}
	code := make([]byte, 43)
	_, err = io.ReadFull(f, code)
	f.Close()
	if err != nil || setupDigest(string(code)) != digest {
		return errors.New("setup file was changed")
	}
	return root.Remove(name)
}
