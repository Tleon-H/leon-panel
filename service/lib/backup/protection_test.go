package backup

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSetupFilesStayOutsideSnapshotsAndRestore(t *testing.T) {
	base, db := restoreFixture(t)
	setup := filepath.Join(base, "conf", "admin-setup")
	if err := os.MkdirAll(filepath.Join(setup, "nested"), 0700); err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(setup, "nested", "fixture.txt")
	if err := os.WriteFile(secret, []byte("private-enrollment-fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(base, "alias")
	if err := os.Symlink(setup, alias); err != nil {
		t.Fatal(err)
	}
	opt := optionsFor(base, db, t.TempDir())
	out, err := Build(t.Context(), opt)
	if err != nil {
		t.Fatal(err)
	}
	for name, b := range unzip(t, out.ZipPath) {
		if strings.Contains(name, "admin-setup") || bytes.Contains(b, []byte("private-enrollment-fixture")) {
			t.Fatal("setup included")
		}
	}
	for _, path := range []string{out.Dir, out.ZipPath, filepath.Join(out.Dir, "database.sqlite")} {
		if st, err := os.Stat(path); err != nil || st.Mode().Perm()&0077 != 0 {
			t.Fatal("nonprivate backup temporary data")
		}
	}
	raw, err := os.ReadFile(out.ZipPath)
	if err != nil {
		t.Fatal(err)
	}
	linked := filepath.Join(base, "uploads", "linked.txt")
	if err := os.Link(secret, linked); err != nil {
		t.Fatal(err)
	}
	if _, err := Build(t.Context(), opt); !errors.Is(err, ErrSetupOverlap) {
		t.Fatalf("setup hard link: %v", err)
	}
	if err := os.Remove(linked); err != nil {
		t.Fatal(err)
	}
	mutateLive(t, base, db)
	for _, path := range []string{"conf", "conf/admin-setup", "conf/admin-setup/nested", "CONF/ADMIN-SETUP", alias, filepath.Join(alias, "nested")} {
		opt.UploadsPath = path
		if _, err := Build(t.Context(), opt); !errors.Is(err, ErrSetupOverlap) {
			t.Fatalf("export setup overlap: %v", err)
		}
		restore := restoreOpt(base, db, "")
		restore.UploadsPath = path
		if err := Restore(t.Context(), restore, bytes.NewReader(raw)); !errors.Is(err, ErrSetupOverlap) && !errors.Is(err, ErrOutside) {
			t.Fatalf("restore setup overlap: %v", err)
		}
	}
	opt = optionsFor(base, db, t.TempDir())
	opt.CustomDir = setup
	if _, err := Build(t.Context(), opt); !errors.Is(err, ErrSetupOverlap) {
		t.Fatal("accepted overlapping custom path")
	}
	opt = optionsFor(base, db, t.TempDir())
	opt.ConfFile = secret
	if _, err := Build(t.Context(), opt); !errors.Is(err, ErrSetupOverlap) {
		t.Fatal("accepted setup file as config")
	}
	extra := rewriteZip(t, raw, func(files map[string][]byte) { files["conf/admin-setup/nested/fixture.txt"] = []byte("other") })
	if err := Restore(t.Context(), restoreOpt(base, db, ""), bytes.NewReader(extra)); !errors.Is(err, ErrPackage) {
		t.Fatalf("extra setup path: %v", err)
	}
	assertLive(t, base, db, true)
	if err := Restore(t.Context(), restoreOpt(base, db, ""), bytes.NewReader(raw)); err != nil {
		t.Fatal(err)
	}
	assertLive(t, base, db, false)
	if b, err := os.ReadFile(secret); err != nil || string(b) != "private-enrollment-fixture" {
		t.Fatal("setup was changed")
	}
	if st, err := os.Stat(filepath.Join(base, "conf", "conf.ini")); err != nil || st.Mode().Perm()&0077 != 0 {
		t.Fatal("restored configuration is not private")
	}
}

func TestPreflightCoversDirectoryCountAndDeclaredSize(t *testing.T) {
	for _, raw := range [][]byte{
		writeZip(t, map[string][]byte{"uploads/a": bytes.Repeat([]byte("a"), 20)}, nil),
		writeZip(t, nil, func(zw *zip.Writer) {
			for _, name := range []string{"a", "b", "c", "d", "e", "f", "g", "h"} {
				if _, err := zw.Create("uploads/" + name + "/"); err != nil {
					t.Fatal(err)
				}
			}
		}),
	} {
		path := filepath.Join(t.TempDir(), "input.zip")
		dest := filepath.Join(t.TempDir(), "unpack")
		if err := os.WriteFile(path, raw, 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := extractVerified(path, dest, 1, 10); !errors.Is(err, ErrLimit) {
			t.Fatalf("limit: %v", err)
		}
		if _, err := os.Stat(dest); !os.IsNotExist(err) {
			t.Fatal("extraction started before preflight")
		}
	}
}

func TestReplacementRollsBackFailedInstallAndRetainsOldCopy(t *testing.T) {
	for _, dir := range []bool{true, false} {
		base, _ := restoreFixture(t)
		live := filepath.Join(base, "conf", "conf.ini")
		if dir {
			live = filepath.Join(base, "web", "custom")
		}
		s := replacement{live: live, src: live, dir: dir}
		if err := s.prepare(); err != nil {
			t.Fatal(err)
		}
		if st, err := os.Stat(s.work); err != nil || st.Mode().Perm()&0077 != 0 {
			t.Fatal("staged files exposed")
		}
		if err := os.RemoveAll(filepath.Join(s.work, "new")); err != nil {
			t.Fatal(err)
		}
		if err := s.install(); err == nil || !s.hadLive {
			t.Fatal("expected failed second rename")
		}
		if err := s.rollback(); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(live); err != nil {
			t.Fatal("old data was not put back")
		}
	}
}

func TestRollbackEvenIfRequestIsCanceled(t *testing.T) {
	base, db := restoreFixture(t)
	raw := buildPackage(t, base, db, "0.1.0")
	mutateLive(t, base, db)
	opt := restoreOpt(base, db, t.TempDir())
	opt.FaultAfter = "database"
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	opt.afterApply = cancel
	if err := Restore(ctx, opt, bytes.NewReader(raw)); !errors.Is(err, ErrApply) {
		t.Fatalf("rollback: %v", err)
	}
	assertLive(t, base, db, true)
	if leftovers(t, base) != 0 {
		t.Fatal("unexpected restore files")
	}
}

func TestIncompleteRollbackKeepsPrivateDatabase(t *testing.T) {
	base, db := restoreFixture(t)
	raw := buildPackage(t, base, db, "0.1.0")
	mutateLive(t, base, db)
	opt := restoreOpt(base, db, t.TempDir())
	opt.FaultAfter = "database"
	opt.Window = &Window{}
	defer opt.Window.Close()
	opt.afterApply = func() { discard(opt.Window.conn) }
	if err := Restore(t.Context(), opt, bytes.NewReader(raw)); !errors.Is(err, ErrRollback) {
		t.Fatalf("incomplete rollback: %v", err)
	}
	files, err := filepath.Glob(filepath.Join(opt.TempParent, "*", "rollback.sqlite"))
	if err != nil || len(files) != 1 {
		t.Fatal("recovery copy was lost")
	}
	if st, err := os.Stat(files[0]); err != nil || st.Mode().Perm()&0077 != 0 {
		t.Fatal("rollback snapshot exposed")
	}
	assertSnapshot(t, files[0], true, false)
	if b, err := os.ReadFile(filepath.Join(base, "uploads", "keep.txt")); err != nil || string(b) != "CHANGED" {
		t.Fatal("database failure prevented file rollback")
	}
}

func TestAuthorizationChangesBeforeRestoreCommit(t *testing.T) {
	base, db := restoreFixture(t)
	raw := buildPackage(t, base, db, "0.1.0")
	mutateLive(t, base, db)
	opt := restoreOpt(base, db, t.TempDir())
	opt.BeforeApply = func() bool { return false }
	if err := Restore(t.Context(), opt, bytes.NewReader(raw)); !errors.Is(err, ErrAuthorization) {
		t.Fatalf("authorization: %v", err)
	}
	assertLive(t, base, db, true)
	if leftovers(t, base) != 0 {
		t.Fatal("authorization failure retained staging files")
	}
}

func TestTemporaryAliasInsideUploadsRejected(t *testing.T) {
	base, db := restoreFixture(t)
	alias := filepath.Join(t.TempDir(), "temp")
	if err := os.Symlink(filepath.Join(base, "uploads"), alias); err != nil {
		t.Fatal(err)
	}
	if _, err := Build(t.Context(), optionsFor(base, db, alias)); !errors.Is(err, ErrOutside) {
		t.Fatalf("alias: %v", err)
	}
}
