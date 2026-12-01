package assets

import (
	"embed"
	"fmt"
	"io/fs"
	"sort"
	"strings"
)

// FS holds the embedded runtime assets (configuration template, language packs, and version metadata).
//
//go:embed conf.example.ini version lang
var FS embed.FS

func normalizeAssetPath(name string) (string, error) {
	rel := strings.TrimPrefix(name, "assets/")
	if rel == "" || rel == "." || !fs.ValidPath(rel) {
		return "", fmt.Errorf("asset %q: %w", name, fs.ErrNotExist)
	}
	return rel, nil
}

func normalizeDirPath(name string) (string, error) {
	switch name {
	case "", ".", "assets", "assets/":
		return ".", nil
	}
	rel := strings.TrimPrefix(name, "assets/")
	rel = strings.TrimSuffix(rel, "/")
	if rel == "" {
		return ".", nil
	}
	if !fs.ValidPath(rel) {
		return "", fmt.Errorf("asset dir %q: %w", name, fs.ErrNotExist)
	}
	return rel, nil
}

// Asset loads and returns the contents of an embedded asset file.
// Both "assets/<path>" (legacy go-bindata style) and "<path>" are accepted.
func Asset(name string) ([]byte, error) {
	rel, err := normalizeAssetPath(name)
	if err != nil {
		return nil, err
	}
	info, err := fs.Stat(FS, rel)
	if err != nil {
		return nil, fmt.Errorf("asset %q: %w", name, err)
	}
	if info.IsDir() {
		return nil, fmt.Errorf("asset %q is a directory: %w", name, fs.ErrInvalid)
	}
	return FS.ReadFile(rel)
}

// AssetDir returns the entry names contained in the embedded directory.
// It accepts "", ".", "assets", "assets/", "assets/<dir>", or "<dir>".
func AssetDir(name string) ([]string, error) {
	rel, err := normalizeDirPath(name)
	if err != nil {
		return nil, err
	}
	entries, err := FS.ReadDir(rel)
	if err != nil {
		return nil, fmt.Errorf("asset dir %q: %w", name, err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	sort.Strings(names)
	return names, nil
}

// AssetNames returns all embedded asset file paths prefixed with "assets/" in sorted order.
func AssetNames() []string {
	var names []string
	_ = fs.WalkDir(FS, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		names = append(names, "assets/"+p)
		return nil
	})
	sort.Strings(names)
	return names
}
