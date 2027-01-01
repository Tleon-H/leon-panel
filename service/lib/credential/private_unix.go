//go:build !windows

package credential

import (
	"errors"
	"os"
)

func createPrivateFile(path string) (*os.File, error) {
	dir, err := os.Lstat(SetupDir)
	if err != nil {
		return nil, err
	}
	if !dir.IsDir() || dir.Mode().Perm()&0077 != 0 {
		return nil, errors.New("conf/admin-setup must be a private directory (0700)")
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil || info.Mode().Perm() != 0600 {
		f.Close()
		os.Remove(path)
		return nil, errors.New("cannot ensure private setup file permissions")
	}
	return f, nil
}
