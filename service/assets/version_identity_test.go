package assets

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

var semverPattern = regexp.MustCompile(`^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*)?$`)

func readPackageVersion(t *testing.T) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "package.json"))
	if err != nil {
		t.Fatalf("read package.json failed: %v", err)
	}
	var pkg struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(raw, &pkg); err != nil {
		t.Fatalf("parse package.json failed: %v", err)
	}
	if !semverPattern.MatchString(pkg.Version) {
		t.Fatalf("package.json version %q is not valid SemVer", pkg.Version)
	}
	return pkg.Version
}

func parseVersionMetadata(t *testing.T, raw []byte) (int, string) {
	t.Helper()
	parts := strings.Split(strings.TrimSpace(string(raw)), "|")
	if len(parts) != 2 {
		t.Fatalf("version file must stay code|name, got %q", raw)
	}
	code, err := strconv.Atoi(parts[0])
	if err != nil {
		t.Fatalf("parse version code from %q failed: %v", raw, err)
	}
	if code != 1 {
		t.Fatalf("numeric version code = %d, want 1", code)
	}
	if !semverPattern.MatchString(parts[1]) {
		t.Fatalf("display version %q is not valid SemVer", parts[1])
	}
	return code, parts[1]
}

func TestVersionFileFormat(t *testing.T) {
	raw, err := os.ReadFile("version")
	if err != nil {
		t.Fatal(err)
	}
	_, displayVersion := parseVersionMetadata(t, raw)
	pkgVersion := readPackageVersion(t)
	if displayVersion != pkgVersion {
		t.Fatalf("display version = %q, want package.json version %q", displayVersion, pkgVersion)
	}
}
