package cmn

import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

var semverVersionPattern = regexp.MustCompile(`^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*)?$`)

func TestSysVersionInfoTrimsTheVersionFileNewline(t *testing.T) {
	diskRaw, err := os.ReadFile(filepath.Join("..", "..", "assets", "version"))
	if err != nil {
		t.Fatalf("read service/assets/version failed: %v", err)
	}
	parts := strings.Split(strings.TrimSpace(string(diskRaw)), "|")
	if len(parts) != 2 {
		t.Fatalf("unexpected service/assets/version format: %q", string(diskRaw))
	}
	wantCode, err := strconv.Atoi(parts[0])
	if err != nil {
		t.Fatalf("parse version code failed: %v", err)
	}
	wantVersion := parts[1]

	info := GetSysVersionInfo()
	if wantCode != 1 || info.Version_code != wantCode {
		t.Fatalf("version code = %d, want %d (must stay 1)", info.Version_code, wantCode)
	}
	if !semverVersionPattern.MatchString(info.Version) {
		t.Fatalf("version %q is not valid SemVer", info.Version)
	}
	if info.Version != wantVersion {
		t.Fatalf("version = %q, want %q", info.Version, wantVersion)
	}
	if strings.ContainsAny(info.Version, "\r\n \t") {
		t.Fatalf("version %q still contains untrimmed whitespace", info.Version)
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
