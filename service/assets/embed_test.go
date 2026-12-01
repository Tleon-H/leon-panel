package assets

import (
	"bytes"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestEmbeddedAssetsMatchDiskFiles(t *testing.T) {
	cases := []struct {
		assetPath string
		diskPath  string
	}{
		{assetPath: "assets/version", diskPath: "version"},
		{assetPath: "version", diskPath: "version"},
		{assetPath: "assets/conf.example.ini", diskPath: "conf.example.ini"},
		{assetPath: "conf.example.ini", diskPath: "conf.example.ini"},
		{assetPath: "assets/lang/zh-cn.ini", diskPath: filepath.Join("lang", "zh-cn.ini")},
		{assetPath: "lang/zh-cn.ini", diskPath: filepath.Join("lang", "zh-cn.ini")},
		{assetPath: "assets/lang/en-us.ini", diskPath: filepath.Join("lang", "en-us.ini")},
		{assetPath: "lang/en-us.ini", diskPath: filepath.Join("lang", "en-us.ini")},
	}

	for _, tc := range cases {
		t.Run(tc.assetPath, func(t *testing.T) {
			got, err := Asset(tc.assetPath)
			if err != nil {
				t.Fatalf("Asset(%q) returned unexpected error: %v", tc.assetPath, err)
			}
			want, err := os.ReadFile(tc.diskPath)
			if err != nil {
				t.Fatalf("os.ReadFile(%q) failed: %v", tc.diskPath, err)
			}
			if !bytes.Equal(got, want) {
				t.Fatalf("Asset(%q) content mismatch: got %d bytes, want %d bytes", tc.assetPath, len(got), len(want))
			}
		})
	}
}

func TestAssetVersionMetadata(t *testing.T) {
	raw, err := Asset("assets/version")
	if err != nil {
		t.Fatalf("Asset(assets/version) failed: %v", err)
	}
	diskRaw, err := os.ReadFile("version")
	if err != nil {
		t.Fatalf("os.ReadFile(version) failed: %v", err)
	}
	if !bytes.Equal(raw, diskRaw) {
		t.Fatalf("embedded version = %q, want disk version %q", string(raw), string(diskRaw))
	}
	code, displayVersion := parseVersionMetadata(t, raw)
	if code != 1 {
		t.Fatalf("embedded version code = %d, want 1", code)
	}
	if pkgVersion := readPackageVersion(t); displayVersion != pkgVersion {
		t.Fatalf("embedded display version = %q, want package.json version %q", displayVersion, pkgVersion)
	}
}

func TestAssetMissingAndInvalidPaths(t *testing.T) {
	missingCases := []string{
		"",
		".",
		"assets",
		"assets/",
		"assets/does-not-exist.ini",
		"does-not-exist.ini",
		"assets/../embed.go",
		"../go.mod",
		"/assets/version",
		"assets/embed.go",
		"assets/version_identity_test.go",
		"assets/readme.md",
	}

	for _, name := range missingCases {
		t.Run(name, func(t *testing.T) {
			data, err := Asset(name)
			if err == nil {
				t.Fatalf("Asset(%q) expected error, got %d bytes", name, len(data))
			}
			if !errors.Is(err, fs.ErrNotExist) {
				t.Fatalf("Asset(%q) error = %v, want fs.ErrNotExist", name, err)
			}
		})
	}

	t.Run("directory rejected by Asset", func(t *testing.T) {
		for _, dirName := range []string{"assets/lang", "lang"} {
			data, err := Asset(dirName)
			if err == nil {
				t.Fatalf("Asset(%q) expected error for directory, got %d bytes", dirName, len(data))
			}
			if !errors.Is(err, fs.ErrInvalid) {
				t.Fatalf("Asset(%q) error = %v, want fs.ErrInvalid", dirName, err)
			}
		}
	})
}

func TestAssetDirAndNames(t *testing.T) {
	wantRoot := []string{"conf.example.ini", "lang", "version"}
	for _, root := range []string{"", ".", "assets", "assets/"} {
		got, err := AssetDir(root)
		if err != nil {
			t.Fatalf("AssetDir(%q) failed: %v", root, err)
		}
		if !reflect.DeepEqual(got, wantRoot) {
			t.Fatalf("AssetDir(%q) = %v, want %v", root, got, wantRoot)
		}
	}

	wantLang := []string{"en-us.ini", "zh-cn.ini"}
	for _, dir := range []string{"assets/lang", "assets/lang/", "lang"} {
		got, err := AssetDir(dir)
		if err != nil {
			t.Fatalf("AssetDir(%q) failed: %v", dir, err)
		}
		if !reflect.DeepEqual(got, wantLang) {
			t.Fatalf("AssetDir(%q) = %v, want %v", dir, got, wantLang)
		}
	}

	if _, err := AssetDir("assets/nonexistent"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("AssetDir(missing) error = %v, want fs.ErrNotExist", err)
	}
	if _, err := AssetDir("assets/../lang"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("AssetDir(traversal) error = %v, want fs.ErrNotExist", err)
	}

	wantNames := []string{
		"assets/conf.example.ini",
		"assets/lang/en-us.ini",
		"assets/lang/zh-cn.ini",
		"assets/version",
	}
	if got := AssetNames(); !reflect.DeepEqual(got, wantNames) {
		t.Fatalf("AssetNames() = %v, want %v", got, wantNames)
	}
}
