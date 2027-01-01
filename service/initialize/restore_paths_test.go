//go:build darwin || linux

package initialize

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"leon-panel/global"
	"leon-panel/lib/backup"
	"leon-panel/lib/restoreguard"
)

// Each scenario starts a real initializer in its own process. The registration
// must follow the configured path without creating upload directories at boot.
func TestRestoreConfiguredUploadPaths(t *testing.T) {
	cases := map[string]string{
		"slash":         "./uploads/",
		"clean":         "uploads",
		"delayed":       "./store/uploads",
		"nested":        "./store//images/./uploads/",
		"before-nested": "./missing/images/uploads/",
		"before-slash":  "./uploads/",
		"before-no-web": "./store/uploads/",
		"no-web":        "./uploads/",
	}
	name := os.Getenv("LEON_RESTORE_PATH_CASE")
	if name == "" {
		for label := range cases {
			t.Run(label, func(t *testing.T) {
				ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
				defer cancel()
				cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestRestoreConfiguredUploadPaths$")
				cmd.Env = append(os.Environ(), "LEON_RESTORE_PATH_CASE="+label)
				if b, err := cmd.CombinedOutput(); err != nil {
					t.Fatalf("restore child: %v %s", err, b)
				}
			})
		}
		return
	}
	src, ok := cases[name]
	if !ok {
		t.Fatal("unexpected test case")
	}
	root := t.TempDir()
	t.Chdir(root)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(os.MkdirAll("conf", 0700))
	withoutWeb := strings.HasSuffix(name, "no-web")
	if !withoutWeb {
		check(os.MkdirAll("web/custom", 0700))
		check(os.MkdirAll("web/assets", 0700))
		check(os.WriteFile("web/assets/kept.js", []byte("builtin"), 0600))
		check(os.WriteFile("web/index.html", []byte("index"), 0600))
		check(os.WriteFile("web/custom/example.css", []byte("custom"), 0600))
	}
	conf := []byte("[base]\ndatabase_drive=sqlite\ncache_drive=memory\nsource_path=" + src + "\n[sqlite]\nfile_path=./database/database.db\n")
	check(os.WriteFile("conf/conf.ini", conf, 0600))
	flag.CommandLine = flag.NewFlagSet("restore-test", flag.ExitOnError)
	os.Args = os.Args[:1]
	global.RUNCODE = "release"
	check(InitApp())
	db, err := global.Db.DB()
	check(err)
	defer db.Close()
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Fatal("startup created upload root")
	}
	if withoutWeb {
		if _, err := os.Stat("web"); !os.IsNotExist(err) {
			t.Fatal("registration created web root")
		}
	}
	before := strings.HasPrefix(name, "before")
	file := filepath.Join(src, "item")
	if !before {
		check(os.MkdirAll(src, 0700))
		check(os.WriteFile(file, []byte("stored"), 0600))
	}
	_, err = db.Exec("CREATE TABLE marks(n integer); INSERT INTO marks VALUES(1)")
	check(err)
	archive, err := backup.Build(t.Context(), backup.Options{BaseDir: root, UploadsPath: src, ConfFile: "conf/conf.ini", CustomDir: "web/custom", SQLitePath: "database/database.db", Version: "0.7.9", VersionCode: 1, DB: db, TempParent: t.TempDir()})
	check(err)
	raw, err := os.ReadFile(archive.ZipPath)
	check(err)
	opts := backup.RestoreOptions{BaseDir: root, UploadsPath: src, ConfFile: "conf/conf.ini", CustomDir: "web/custom", SQLitePath: "database/database.db", Version: "0.7.9", VersionCode: 1, DB: db, TempParent: t.TempDir()}
	restore := func() error { return backup.Restore(t.Context(), opts, bytes.NewReader(raw)) }
	if before {
		check(restore())
		check(os.WriteFile(file, []byte("uploaded"), 0600))
	}
	_, err = db.Exec("INSERT INTO marks VALUES(2)")
	check(err)
	check(os.WriteFile(file, []byte("later"), 0600))
	if !withoutWeb {
		check(os.WriteFile("web/custom/example.css", []byte("later"), 0600))
	}
	opts.FaultAfter = "database"
	if err := restore(); !errors.Is(err, backup.ErrReverted) {
		t.Fatalf("rollback: %v", err)
	}
	var count int
	check(db.QueryRow("SELECT count(*) FROM marks").Scan(&count))
	b, err := os.ReadFile(file)
	check(err)
	if count != 2 || string(b) != "later" {
		t.Fatal("rollback lost data")
	}
	if !withoutWeb {
		b, err := os.ReadFile("web/custom/example.css")
		if err != nil || string(b) != "later" {
			t.Fatal("rollback changed custom data")
		}
	}
	opts.FaultAfter = ""
	check(restore())
	check(db.QueryRow("SELECT count(*) FROM marks").Scan(&count))
	if count != 1 {
		t.Fatal("incorrect restored rows")
	}
	b, err = os.ReadFile(file)
	if before {
		if !os.IsNotExist(err) {
			t.Fatal("initially empty upload tree not restored")
		}
	} else if err != nil || string(b) != "stored" {
		t.Fatal("file mismatch")
	}
	check(restore())
	unchanged, err := os.ReadFile("conf/conf.ini")
	check(err)
	if !bytes.Equal(unchanged, conf) {
		t.Fatal("configuration rewritten")
	}
	if !withoutWeb {
		for path, expected := range map[string]string{"web/index.html": "index", "web/assets/kept.js": "builtin", "web/custom/example.css": "custom"} {
			data, err := os.ReadFile(path)
			if err != nil || string(data) != expected {
				t.Fatalf("wrong web asset %s", path)
			}
		}
	}
	if name == "delayed" {
		check(os.Rename("store", "original"))
		check(os.MkdirAll(src, 0700))
		check(os.WriteFile(file, []byte("different"), 0600))
		if err := restore(); !errors.Is(err, restoreguard.ErrStorage) {
			t.Fatalf("changed parent: %v", err)
		}
		b, err := os.ReadFile(file)
		check(err)
		if string(b) != "different" {
			t.Fatal("accepted a replacement directory")
		}
	}
}
