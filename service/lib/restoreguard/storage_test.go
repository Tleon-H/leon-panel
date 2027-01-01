//go:build linux || darwin

package restoreguard

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestCheckTreeRefusesMountBoundaries(t *testing.T) {
	root := t.TempDir()
	nested := filepath.Join(root, "nested")
	if err := os.Mkdir(nested, 0700); err != nil {
		t.Fatal(err)
	}
	data := filepath.Join(nested, "keep")
	if err := os.WriteFile(data, []byte("unchanged"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, blocked := range []string{root, nested, data} {
		if err := checkTree(t.Context(), root, func(path, parent string) bool { return path != blocked }); !errors.Is(err, ErrStorage) {
			t.Fatal("mount point accepted")
		}
	}
	if b, err := os.ReadFile(data); err != nil || string(b) != "unchanged" {
		t.Fatal("preflight modified original")
	}
}

// Child requests use independent process descriptors, just like the local CLI.
func TestDirectoryProcessExclusion(t *testing.T) {
	if mode := os.Getenv("LEON_GUARD_TEST_CHILD"); mode != "" {
		if mode == "early" || mode == "late" {
			// Only the declared upload parent is shared, without relying on
			// config or database ownership to detect the peer.
			target := Parent("./store/photos/uploads/")
			if err := Register(target); err != nil {
				t.Fatal(err)
			}
			if mode == "late" {
				if _, err := Exclusive(target); !errors.Is(err, ErrBusy) {
					t.Fatalf("peer missed older instance: %v", err)
				}
				return
			}
			if _, err := os.Stat("store"); !os.IsNotExist(err) {
				t.Fatal("early registration created parent")
			}
			if err := os.MkdirAll(target, 0700); err != nil {
				t.Fatal(err)
			}
			childLease(t, ".", "late")
			ObserveUpload()
			if err := os.Rename("store", "prior"); err != nil {
				t.Fatal(err)
			}
			if err := os.MkdirAll(target, 0700); err != nil {
				t.Fatal(err)
			}
			if _, err := Exclusive(target); !errors.Is(err, ErrStorage) {
				t.Fatal("replaced first-upload parent accepted")
			}
			if err := os.Rename("store", "alternate"); err != nil {
				t.Fatal(err)
			}
			if err := os.Rename("prior", "store"); err != nil {
				t.Fatal(err)
			}
			release, err := Exclusive(target)
			if err != nil {
				t.Fatal(err)
			}
			childLease(t, ".", "blocked")
			release()
			return
		}
		err := Register(".")
		if mode == "blocked" {
			if !errors.Is(err, ErrBusy) {
				t.Fatalf("expected exclusion, got %v", err)
			}
			return
		}
		if err != nil {
			t.Fatal(err)
		}
		if mode == "peer" {
			if _, err := Exclusive("."); !errors.Is(err, ErrBusy) {
				t.Fatalf("peer restore: %v", err)
			}
			return
		}
		childLease(t, ".", "peer")
		release, err := Exclusive(".")
		if err != nil {
			t.Fatal(err)
		}
		childLease(t, ".", "blocked")
		release()
		childLease(t, ".", "peer")
		return
	}
	childLease(t, t.TempDir(), "owner")
	childLease(t, t.TempDir(), "early")
}

func childLease(t *testing.T, dir, mode string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestDirectoryProcessExclusion$")
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "LEON_GUARD_TEST_CHILD="+mode)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("lease child %s: %v %s", mode, err, output)
	}
}

func TestDatabaseAliasRefusedBeforeReplacement(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "data")
	if err := os.WriteFile(path, []byte("synthetic"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(path, filepath.Join(dir, "alias")); err != nil {
		t.Fatal(err)
	}
	if err := CheckStorage(path); !errors.Is(err, ErrStorage) {
		t.Fatal("alternate database alias allowed")
	}
}
