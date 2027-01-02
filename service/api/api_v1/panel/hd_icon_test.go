package panel

import (
	"bytes"
	"encoding/json"
	"leon-panel/global"
	"leon-panel/lib/hdicons"
	"leon-panel/lib/iniConfig"
	"leon-panel/lib/siteFavicon"
	"leon-panel/models"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func setupHdIconTestEnv(t *testing.T) (*gorm.DB, string) {
	t.Helper()
	dir := t.TempDir()
	db, err := gorm.Open(sqlite.Open(filepath.Join(dir, "hd_icons.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&models.User{}, &models.File{}); err != nil {
		t.Fatal(err)
	}

	uploadRoot := filepath.Join(dir, "uploads")
	confPath := filepath.Join(dir, "conf.ini")
	if err := os.WriteFile(confPath, []byte("[base]\nsource_path="+uploadRoot+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	prevGlobalDB := global.Db
	prevModelsDB := models.Db
	prevConfig := global.Config
	global.Db = db
	models.Db = db
	global.Config = iniConfig.NewIniConfig(confPath)

	t.Cleanup(func() {
		global.Db = prevGlobalDB
		models.Db = prevModelsDB
		global.Config = prevConfig
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	return db, uploadRoot
}

func invokeHandler(t *testing.T, handler func(*gin.Context), method, target, body string, userID uint) map[string]interface{} {
	t.Helper()
	gin.SetMode(gin.TestMode)
	rec := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(rec)
	ctx.Request = httptest.NewRequest(method, target, bytes.NewBufferString(body))
	if method == http.MethodPost {
		ctx.Request.Header.Set("Content-Type", "application/json")
	}
	if userID != 0 {
		ctx.Set("userInfo", models.User{
			BaseModel: models.BaseModel{ID: userID},
			Role:      2,
			Status:    1,
		})
	}
	handler(ctx)

	var parsed map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &parsed); err != nil {
		t.Fatalf("invalid json %q: %v", rec.Body.String(), err)
	}
	return parsed
}

func TestHdCatalogSearchAndSaveHdIcon(t *testing.T) {
	db, uploadRoot := setupHdIconTestEnv(t)

	goodSVG := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#0ea5e9"/></svg>`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/index.json":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`[{"Name":"Docker","Reference":"docker","SVG":"Yes","PNG":"Yes","WebP":"No","Light":"Yes","Dark":"No","Tags":"container"}]`))
		case "/metadata.json":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"github":{"base":"svg","aliases":["gh"],"categories":["dev"]}}`))
		case "/svg/docker.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write([]byte(goodSVG))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	prevSvc := hdCatalogService
	hdCatalogService = hdicons.NewCatalogService(hdicons.Config{
		SelfhstIndexPrimary:    srv.URL + "/index.json",
		SelfhstIndexFallback:   srv.URL + "/index.json",
		SelfhstAssetPrimary:    srv.URL,
		SelfhstAssetFallback:   srv.URL,
		DashboardIndexPrimary:  srv.URL + "/metadata.json",
		DashboardIndexFallback: srv.URL + "/metadata.json",
		DashboardAssetPrimary:  srv.URL,
		DashboardAssetFallback: srv.URL,
		DiskCachePath:          filepath.Join(t.TempDir(), "catalog.json"),
		HTTPTimeout:            2 * time.Second,
	})
	t.Cleanup(func() { hdCatalogService = prevSvc })

	api := &ItemIcon{}

	// Unauthenticated requests return 1000.
	unauth := invokeHandler(t, api.HdCatalogSearch, http.MethodGet, "/api/panel/itemIcon/hdCatalogSearch?q=docker", "", 0)
	if unauth["code"] != float64(1000) {
		t.Fatalf("expected 1000 for unauthenticated search, got %#v", unauth)
	}

	// GET search works.
	getRes := invokeHandler(t, api.HdCatalogSearch, http.MethodGet, "/api/panel/itemIcon/hdCatalogSearch?q=docker&limit=5", "", 9)
	if getRes["code"] != float64(0) {
		t.Fatalf("GET hdCatalogSearch failed: %#v", getRes)
	}

	// POST search works.
	postRes := invokeHandler(t, api.HdCatalogSearch, http.MethodPost, "/api/panel/itemIcon/hdCatalogSearch", `{"q":"gh","source":"dashboard-icons"}`, 9)
	if postRes["code"] != float64(0) {
		t.Fatalf("POST hdCatalogSearch failed: %#v", postRes)
	}
	data, _ := postRes["data"].(map[string]interface{})
	items, _ := data["items"].([]interface{})
	if len(items) != 1 {
		t.Fatalf("expected 1 github item, got %#v", postRes)
	}

	// Invalid save params rejected without writing any files or DB rows.
	badSave := invokeHandler(t, api.SaveHdIcon, http.MethodPost, "/api/panel/itemIcon/saveHdIcon", `{"source":"selfhst","slug":"../etc/passwd","format":"svg"}`, 9)
	if badSave["code"] == float64(0) {
		t.Fatalf("expected invalid slug to be rejected: %#v", badSave)
	}
	var badCount int64
	if err := db.Model(&models.File{}).Count(&badCount).Error; err != nil || badCount != 0 {
		t.Fatalf("expected 0 DB rows after invalid save, got %d err=%v", badCount, err)
	}

	// Valid save writes file under uploads and creates File record owned by user 9 with category icon.
	okSave := invokeHandler(t, api.SaveHdIcon, http.MethodPost, "/api/panel/itemIcon/saveHdIcon", `{"source":"selfhst","slug":"docker","format":"svg","variant":"default"}`, 9)
	if okSave["code"] != float64(0) {
		t.Fatalf("SaveHdIcon failed: %#v", okSave)
	}
	var rows []models.File
	if err := db.Find(&rows).Error; err != nil || len(rows) != 1 {
		t.Fatalf("expected 1 File record, got %d err=%v", len(rows), err)
	}
	if rows[0].UserId != 9 || rows[0].Category != models.FileCategoryIcon || rows[0].Ext != ".svg" {
		t.Fatalf("unexpected File metadata: %+v", rows[0])
	}
	if !strings.HasPrefix(rows[0].Src, uploadRoot) {
		t.Fatalf("expected saved path under uploadRoot %q, got %q", uploadRoot, rows[0].Src)
	}
	diskBytes, err := os.ReadFile(rows[0].Src)
	if err != nil || !strings.Contains(string(diskBytes), "<svg") {
		t.Fatalf("expected valid SVG bytes on disk, err=%v", err)
	}
}

func TestDiscoverAndSaveDiscoveredIcon_UserIsolationAndNoSecondFetch(t *testing.T) {
	db, uploadRoot := setupHdIconTestEnv(t)

	var hits atomic.Int32
	svgLogo := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="#10b981"/></svg>`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch r.URL.Path {
		case "/":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(`<html><head><title>App</title><link rel="icon" type="image/svg+xml" href="/logo.svg"></head></html>`))
		case "/logo.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write([]byte(svgLogo))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	prevStore := discoveredCandidateStore
	discoveredCandidateStore = siteFavicon.NewCandidateStore(5*time.Minute, 32, 8, 8<<20, 2<<20)
	t.Cleanup(func() { discoveredCandidateStore = prevStore })

	prevSvc := hdCatalogService
	hdCatalogService = hdicons.NewCatalogService(hdicons.Config{
		SelfhstIndexPrimary:    srv.URL + "/empty.json",
		SelfhstIndexFallback:   srv.URL + "/empty.json",
		DashboardIndexPrimary:  srv.URL + "/empty2.json",
		DashboardIndexFallback: srv.URL + "/empty2.json",
		DiskCachePath:          filepath.Join(t.TempDir(), "empty.json"),
		HTTPTimeout:            time.Second,
	})
	t.Cleanup(func() { hdCatalogService = prevSvc })

	api := &ItemIcon{}

	discRes := invokeHandler(t, api.DiscoverSiteIcons, http.MethodPost, "/api/panel/itemIcon/discoverSiteIcons", `{"url":"`+srv.URL+`"}`, 21)
	if discRes["code"] != float64(0) {
		t.Fatalf("DiscoverSiteIcons failed: %#v", discRes)
	}
	discData, _ := discRes["data"].(map[string]interface{})
	candidates, _ := discData["candidates"].([]interface{})
	if len(candidates) != 1 {
		t.Fatalf("expected 1 discovered candidate, got %#v", discRes)
	}
	candMap, _ := candidates[0].(map[string]interface{})
	candidateID, _ := candMap["candidateId"].(string)
	if candidateID == "" {
		t.Fatalf("missing candidateId in %#v", candMap)
	}

	hitsAfterDiscover := hits.Load()

	// Another user MUST be rejected when trying to save user 21's candidateId.
	otherUserSave := invokeHandler(t, api.SaveDiscoveredIcon, http.MethodPost, "/api/panel/itemIcon/saveDiscoveredIcon", `{"candidateId":"`+candidateID+`"}`, 22)
	if otherUserSave["code"] == float64(0) {
		t.Fatalf("cross-user SaveDiscoveredIcon unexpectedly succeeded: %#v", otherUserSave)
	}
	var countAfterReject int64
	if err := db.Model(&models.File{}).Count(&countAfterReject).Error; err != nil || countAfterReject != 0 {
		t.Fatalf("expected 0 DB rows after cross-user reject, got %d err=%v", countAfterReject, err)
	}

	// Owner saves candidateId WITHOUT triggering any second HTTP fetch to target server.
	ownerSave := invokeHandler(t, api.SaveDiscoveredIcon, http.MethodPost, "/api/panel/itemIcon/saveDiscoveredIcon", `{"candidateId":"`+candidateID+`"}`, 21)
	if ownerSave["code"] != float64(0) {
		t.Fatalf("owner SaveDiscoveredIcon failed: %#v", ownerSave)
	}
	if hits.Load() != hitsAfterDiscover {
		t.Fatalf("SaveDiscoveredIcon issued unexpected second fetch: before=%d after=%d", hitsAfterDiscover, hits.Load())
	}

	var rows []models.File
	if err := db.Find(&rows).Error; err != nil || len(rows) != 1 {
		t.Fatalf("expected 1 File record after save, got %d err=%v", len(rows), err)
	}
	if rows[0].UserId != 21 || rows[0].Category != models.FileCategoryIcon || !strings.HasPrefix(rows[0].Src, uploadRoot) {
		t.Fatalf("unexpected File row: %+v", rows[0])
	}
}
