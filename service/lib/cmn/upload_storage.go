package cmn

import (
	"io"
	"os"
	"path/filepath"
	"strings"
)

// ProtectedUploadPath also covers custom roots overlapping conf, including
// a symlink to the setup directory and children not yet created.
func ProtectedUploadPath(name string) bool {
	p, err := filepath.Abs(name)
	if err != nil || name == "" {
		return true
	}
	protected := func(p string) bool {
		p = strings.ToLower(filepath.ToSlash(p))
		return strings.Contains(p+"/", "/conf/admin-setup/") || strings.HasSuffix(p, ".ini")
	}
	if protected(p) {
		return true
	}
	suffix := ""
	for {
		resolved, err := filepath.EvalSymlinks(p)
		if err == nil {
			return protected(filepath.Join(resolved, suffix))
		}
		if !os.IsNotExist(err) || filepath.Dir(p) == p {
			return true
		}
		suffix = filepath.Join(filepath.Base(p), suffix)
		p = filepath.Dir(p)
	}
}

// SaveNewImage only sets permissions on new files and directories. Never
// truncate an existing upload or follow a link at the destination.
func SaveNewImage(name string, src io.Reader) error {
	if ProtectedUploadPath(name) {
		return os.ErrPermission
	}
	if err := os.MkdirAll(filepath.Dir(name), 0o700); err != nil {
		return err
	}
	dst, err := os.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(dst, src)
	if closeErr := dst.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(name)
	}
	return err
}
