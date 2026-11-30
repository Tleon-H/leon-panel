package cmn

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSysVersionInfoTrimsTheVersionFileNewline(t *testing.T) {
	info := GetSysVersionInfo()
	if info.Version_code != 1 || info.Version != "0.4.1" {
		t.Fatalf("version = %d %q", info.Version_code, info.Version)
	}
}

func TestAssetsTakeFileToPath(t *testing.T) {
	dst := filepath.Join(t.TempDir(), "nested", "conf.example.ini")
	if err := AssetsTakeFileToPath("conf.example.ini", dst); err != nil {
		t.Fatalf("AssetsTakeFileToPath(conf.example.ini) failed: %v", err)
	}
	raw, err := os.ReadFile(dst)
	if err != nil {
		t.Fatalf("ReadFile(%q) failed: %v", dst, err)
	}
	if !strings.Contains(string(raw), "[base]") {
		t.Fatalf("extracted conf.example.ini missing [base] section: %q", string(raw))
	}

	missingDst := filepath.Join(t.TempDir(), "missing.ini")
	if err := AssetsTakeFileToPath("does-not-exist.ini", missingDst); err == nil {
		t.Fatalf("AssetsTakeFileToPath(missing) expected error, got nil")
	}
	if _, err := os.Stat(missingDst); !os.IsNotExist(err) {
		t.Fatalf("missing asset should not create output file, stat err = %v", err)
	}
}
