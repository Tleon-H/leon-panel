//go:build darwin || linux

package restoreguard

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"golang.org/x/sys/unix"
)

// Lock stable parent directories, never a SQLite file descriptor (closing a
// duplicate handle could release SQLite's POSIX locks). Shared lifetime leases
// let ordinary servers and local administrative commands run concurrently.
var owners struct {
	sync.Mutex
	// A nil descriptor records a declared directory that did not yet exist.
	// Once bound, never silently replace that directory's identity.
	dirs        map[string]*os.File
	unsupported bool
}

// Lock the stable ancestors as well as the intended parent. Instances
// starting before and after the first upload must have common lock targets.
// Do not walk outside the installation when an external path is configured.
func directoryChain(paths []string) ([]string, error) {
	wd, err := os.Getwd()
	if err != nil {
		return nil, ErrStorage
	}
	base, err := filepath.EvalSymlinks(wd)
	if err != nil {
		return nil, ErrStorage
	}
	var result []string
	seen := map[string]bool{}
	add := func(path string) {
		if !seen[path] {
			result = append(result, path)
			seen[path] = true
		}
	}
	for _, path := range paths {
		if !filepath.IsAbs(path) {
			path = filepath.Join(base, path)
		}
		path = filepath.Clean(path)
		rel, err := filepath.Rel(base, path)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			add(path)
			continue
		}
		add(base)
		current := base
		for _, part := range strings.Split(rel, string(filepath.Separator)) {
			current = filepath.Join(current, part)
			add(current)
		}
	}
	return result, nil
}

func sameDir(f *os.File, expected os.FileInfo) bool {
	actual, err := f.Stat()
	return err == nil && os.SameFile(actual, expected)
}

// Called under owners.Mutex. New directories are admitted only for declared
// missing components underneath the original, still-locked local ancestor.
func bind(path string, info os.FileInfo) (*os.File, error) {
	if !info.IsDir() || !local(path) {
		return nil, ErrStorage
	}
	if held, known := owners.dirs[path]; known {
		if held != nil {
			if !sameDir(held, info) {
				return nil, ErrStorage
			}
			return held, nil
		}
		parent := filepath.Dir(path)
		anchor := owners.dirs[parent]
		actual, err := os.Lstat(parent)
		if anchor == nil || err != nil || !sameDir(anchor, actual) || !sameMount(path, parent) {
			return nil, ErrStorage
		}
	}
	for _, held := range owners.dirs {
		if held != nil && sameDir(held, info) {
			owners.dirs[path] = held
			return held, nil
		}
	}
	fd, err := unix.Open(path, unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC|unix.O_RDONLY, 0)
	if err != nil {
		return nil, ErrStorage
	}
	f := os.NewFile(uintptr(fd), path)
	if !sameDir(f, info) {
		f.Close()
		return nil, ErrStorage
	}
	if err := unix.Flock(fd, unix.LOCK_SH|unix.LOCK_NB); err != nil {
		f.Close()
		if errors.Is(err, unix.EWOULDBLOCK) {
			return nil, ErrBusy
		}
		return nil, ErrStorage
	}
	owners.dirs[path] = f
	return f, nil
}

// Register is called before initialization/reset writes. Unsupported storage
// must not break ordinary startup, but it may not perform a live restore.
func Register(paths ...string) error {
	owners.Lock()
	defer owners.Unlock()
	if owners.dirs == nil {
		owners.dirs = make(map[string]*os.File)
	}
	chain, err := directoryChain(paths)
	if err != nil {
		owners.unsupported = true
		return nil
	}
	for _, path := range chain {
		info, err := os.Lstat(path)
		if os.IsNotExist(err) {
			if _, known := owners.dirs[path]; !known {
				owners.dirs[path] = nil
			}
			continue
		}
		if err == nil {
			_, err = bind(path, info)
		}
		if errors.Is(err, ErrBusy) {
			return err
		}
		if err != nil {
			owners.unsupported = true
		}
	}
	return nil
}

// ObserveUpload pins a previously absent parent as soon as an upload
// creates it, before the request leaves admission. Do not adopt a later
// replacement at restore time or invalidate a completed upload.
func ObserveUpload() {
	owners.Lock()
	var pending []string
	for path, f := range owners.dirs {
		if f == nil {
			pending = append(pending, path)
		}
	}
	owners.Unlock()
	if len(pending) > 0 {
		if err := Register(pending...); err != nil {
			owners.Lock()
			owners.unsupported = true
			owners.Unlock()
		}
	}
}

// CheckStorage verifies each replacement and its parent, including local
// bind mounts where comparing device IDs alone would give a false positive.
func CheckStorage(database string, targets ...string) error {
	var db unix.Stat_t
	// A single-file mount or alternate hard link can separate the database
	// from the WAL / journal sidecars and the shared directory lease.
	if !local(database) || !sameMount(database, filepath.Dir(database)) || unix.Stat(database, &db) != nil || db.Nlink != 1 {
		return ErrStorage
	}
	for _, target := range targets {
		parent := filepath.Dir(target)
		for {
			if _, err := os.Stat(parent); !os.IsNotExist(err) {
				break
			}
			next := filepath.Dir(parent)
			if parent == next {
				return ErrStorage
			}
			parent = next
		}
		if !local(parent) {
			return ErrStorage
		}
		if _, err := os.Lstat(target); os.IsNotExist(err) {
			continue
		} else if err != nil || !local(target) || !sameMount(target, parent) {
			return ErrStorage
		}
	}
	return nil
}

// Never rename a tree containing another volume into the cleanup directory.
// A bind mount can have the same device ID as its parent.
func CheckTree(ctx context.Context, root string) error { return checkTree(ctx, root, sameMount) }
func checkTree(ctx context.Context, root string, same func(string, string) bool) error {
	if _, err := os.Lstat(root); os.IsNotExist(err) {
		return nil
	}
	return filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return ErrStorage
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		// Symlinks are moved as links and removed without following them.
		if d.Type()&os.ModeSymlink == 0 && !same(path, filepath.Dir(path)) {
			return ErrStorage
		}
		return nil
	})
}

// Exclusive is called only after admission has drained. Use nonblocking
// upgrades: another running instance or a CLI reset must abort the restore.
func Exclusive(paths ...string) (func(), error) {
	owners.Lock()
	defer owners.Unlock()
	if owners.unsupported {
		return nil, ErrStorage
	}
	var undo []func()
	release := func() {
		for i := len(undo) - 1; i >= 0; i-- {
			undo[i]()
		}
	}
	registered := owners.dirs != nil
	if registered {
		chain, err := directoryChain(paths)
		if err != nil {
			return nil, err
		}
		paths = chain
	}
	seen := []os.FileInfo{}
	for _, path := range paths {
		info, err := os.Lstat(path)
		if err != nil || !info.IsDir() || !local(path) {
			release()
			return nil, ErrStorage
		}
		var f *os.File
		if registered {
			if _, known := owners.dirs[path]; !known {
				release()
				return nil, ErrStorage
			}
			f, err = bind(path, info)
			if err != nil {
				release()
				return nil, err
			}
		}
		duplicate := false
		for _, other := range seen {
			if os.SameFile(info, other) {
				duplicate = true
				break
			}
		}
		if duplicate {
			continue
		}
		seen = append(seen, info)
		if !registered {
			f, err = os.Open(path)
			if err != nil {
				release()
				return nil, ErrStorage
			}
			undo = append(undo, func() { _ = f.Close() })
		} else {
			// flock conversion can drop the shared lock even if it fails.
			undo = append(undo, func() {
				if unix.Flock(int(f.Fd()), unix.LOCK_SH|unix.LOCK_NB) != nil {
					Quarantine()
				}
			})
		}
		if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
			release()
			if errors.Is(err, unix.EWOULDBLOCK) {
				return nil, ErrBusy
			}
			return nil, ErrStorage
		}
	}
	return sync.OnceFunc(release), nil
}
