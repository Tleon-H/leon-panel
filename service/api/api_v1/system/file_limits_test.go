package system

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"leon-panel/models"
)

func TestImageUploadProductionLimitsAndPrivateModes(t *testing.T) {
	db := openFileDB(t)
	root := filepath.Join(t.TempDir(), "uploads")
	t.Cleanup(useConfig(t, "[base]\nsource_path="+root+"\n"))
	api := FileApi{}
	// Exercise the actual UI limits; other tests use intentionally tiny limits.
	payload := make([]byte, (20<<20)+1)
	copy(payload, tinyPNG(t))
	if result := uploadSingleRaw(t, &api, "boundary.png", payload[:20<<20], "wallpaper", 42); result["code"] != float64(0) {
		t.Fatal("exactly 20 MiB should fit")
	}
	var record models.File
	if err := db.First(&record).Error; err != nil {
		t.Fatal(err)
	}
	stat, err := os.Stat(record.Src)
	if err != nil || stat.Size() != 20<<20 || stat.Mode().Perm()&0o077 != 0 || record.IsPublic || record.UserId != 42 {
		t.Fatal("wrong size, permissions, owner or visibility")
	}
	if result := uploadSingleRaw(t, &api, "larger.png", payload, "icon", 42); result["code"] != float64(1300) || countNamed(t, db, "larger.png") != 0 {
		t.Fatal("20 MiB + 1 must not be stored")
	}
	images := map[string][]byte{}
	for i := range 50 {
		images[fmt.Sprintf("photo-%d.png", i)] = tinyPNG(t)
	}
	result := uploadBatch(t, &api, 42, "icon", nil, images)
	if result["code"] != float64(0) || len(result["data"].(map[string]any)["saved"].([]any)) != 50 {
		t.Fatal("50 small images should fit")
	}
	images["extra.png"] = tinyPNG(t)
	if result := uploadBatch(t, &api, 42, "icon", nil, images); result["code"] != float64(1300) {
		t.Fatal("51 images should be rejected")
	}
	var count int64
	if err := db.Model(&models.File{}).Count(&count).Error; err != nil || count != 51 {
		t.Fatal("rejected request changed file count")
	}
}
