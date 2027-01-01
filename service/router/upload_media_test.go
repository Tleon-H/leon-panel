package router

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"leon-panel/global"
	"leon-panel/lib/cmn"
	"leon-panel/lib/cmn/systemSetting"
	"leon-panel/lib/iniConfig"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"
)

func mediaAccount(t *testing.T, env *pr1aTestEnv, name string, role int) (models.User, string) {
	t.Helper()
	bToken, err := cmn.BuildCryptoRandToken(32)
	if err != nil {
		t.Fatal(err)
	}
	user := models.User{Username: name, Role: role, Status: 1, Token: bToken}
	if err := env.db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	return user, mediaSession(t, env, user)
}

func mediaSession(t *testing.T, env *pr1aTestEnv, user models.User) string {
	t.Helper()
	token, err := sessionguard.BuildRememberToken()
	if err != nil {
		t.Fatal(err)
	}
	if err := models.CreateUserSession(env.db, &models.UserSession{
		TokenHash: models.HashSessionToken(token), UserID: user.ID, BToken: user.Token,
		RememberMe: true, ExpiresAt: time.Now().Add(time.Hour),
	}); err != nil {
		t.Fatal(err)
	}
	return token
}

func mediaRecord(t *testing.T, env *pr1aTestEnv, userID uint, src string, shared bool) models.File {
	t.Helper()
	record := models.File{UserId: userID, Src: src, FileName: filepath.Base(src), IsPublic: shared}
	if err := env.db.Create(&record).Error; err != nil {
		t.Fatal(err)
	}
	return record
}

func assertMedia(t *testing.T, env *pr1aTestEnv, src, token string, status int) {
	t.Helper()
	for _, method := range []string{http.MethodGet, http.MethodHead, http.MethodPost} {
		req := httptest.NewRequest(method, src, nil)
		if method == http.MethodPost {
			req = httptest.NewRequest(method, "/api/file/media", strings.NewReader(src))
		}
		if token != "" {
			req.Header.Set("token", token)
		}
		w := httptest.NewRecorder()
		env.engine.ServeHTTP(w, req)
		if w.Code != status || (w.Body.Len() == 0) != (status != http.StatusOK || method == http.MethodHead) {
			t.Fatalf("%s %s = %d (%d bytes), want %d", method, src, w.Code, w.Body.Len(), status)
		}
		if w.Header().Get("Cache-Control") != "private, no-store" ||
			w.Header().Get("Content-Security-Policy") != UploadContentSecurityPolicy ||
			w.Header().Get("X-Content-Type-Options") != "nosniff" ||
			w.Header().Get("Cross-Origin-Resource-Policy") != "same-origin" ||
			w.Header().Get("Last-Modified") != "" || w.Header().Get("ETag") != "" {
			t.Errorf("wrong media headers for %s", src)
		}
		if status == http.StatusOK && w.Header().Get("Content-Type") != uploadTypes[filepath.Ext(src)] {
			t.Errorf("wrong media type for %s", src)
		}
	}
}

func TestMediaHistoricalStorageFormsAndExplicitOrigin(t *testing.T) {
	env := setupPR1AEnv(t)
	user, token := mediaAccount(t, env, "historical", 2)
	mediaRecord(t, env, user.ID, "./uploads//pic.png", false)
	assertMedia(t, env, "/ploads//pic.png", token, 200)
	if err := global.SystemSetting.Set(systemSetting.PANEL_PUBLIC_USER_ID, user.ID); err != nil {
		t.Fatal(err)
	}
	panel, _ := json.Marshal(map[string]string{
		"backgroundImageSrc": "https://example.com/uploads/pic.png",
		"footerHtml":         strings.Repeat("A", 16384) + "<img src=\"/uploads/pic.png\">",
	})
	if err := env.db.Create(&models.UserConfig{UserId: user.ID, PanelJson: string(panel)}).Error; err != nil {
		t.Fatal(err)
	}
	assertMedia(t, env, "/uploads/pic.png", "", 404)
	if err := global.SystemSetting.Set(systemSetting.SYSTEM_APPLICATION, systemSetting.ApplicationSetting{WebSiteUrl: "https://example.com"}); err != nil {
		t.Fatal(err)
	}
	assertMedia(t, env, "/uploads/pic.png", "", 200)
}

func TestMediaSharedStaticRootKeepsBuiltinAssets(t *testing.T) {
	env := setupPR1AEnv(t)
	user, token := mediaAccount(t, env, "shared-root", 2)
	writeFile(t, "web/assets/member.png", "private test image")
	writeFile(t, "web/assets/2025/2/1/untracked.png", "untracked")
	writeFile(t, "web/assets/wallpapers/night.webp", "builtin")
	mediaRecord(t, env, user.ID, "./web/assets/member.png", false)
	env.engine = NewEngine("web", "./web/assets")
	assertMedia(t, env, "/web/assets/member.png", token, 200)
	for _, alias := range []string{"/assets/member.png", "/assets/2025/2/1/untracked.png"} {
		if rec := get(env.engine, alias); rec.Code != 404 {
			t.Errorf("unexpected status %d for %s", rec.Code, alias)
		}
	}
	for _, builtin := range []string{"/assets/app.js", "/assets/wallpapers/night.webp"} {
		if get(env.engine, builtin).Code != 200 {
			t.Errorf("missing %s", builtin)
		}
	}
}

func TestMediaNestedRootsCannotBeReadAsStaticAssets(t *testing.T) {
	env := setupPR1AEnv(t)
	owner, token := mediaAccount(t, env, "uploader", 2)
	for _, dir := range []string{"assets", "custom"} {
		root := "web/" + dir + "/media"
		writeFile(t, root+"/icon.svg", "<svg/>")
		mediaRecord(t, env, owner.ID, "./"+root+"/icon.svg", false)
		env.engine = NewEngine("web", root)
		assertMedia(t, env, "/"+root+"/icon.svg", token, 200)
		if got := get(env.engine, "/"+dir+"/media/icon.svg"); got.Code != 404 || got.Header().Get("Cache-Control") != "private, no-store" {
			t.Errorf("static alias returned %d for %s", got.Code, dir)
		}
	}
}

func TestMediaPersistedOwnerUpgradeAndMultiSession(t *testing.T) {
	env := setupPR1AEnv(t)
	owner, first := mediaAccount(t, env, "old-owner", 2)
	_, admin := mediaAccount(t, env, "other-admin", 1)
	secret, err := cmn.BuildCryptoRandToken(10)
	if err != nil {
		t.Fatal(err)
	}
	if err := env.db.Model(&owner).Update("password", cmn.PasswordEncryption(secret)).Error; err != nil {
		t.Fatal(err)
	}
	second := mediaSession(t, env, owner)
	file := mediaRecord(t, env, owner.ID, "uploads/pic.png", false)
	simulateColdProcessRestart(t, env)
	assertMedia(t, env, "/ploads/pic.png", first, 200)
	assertMedia(t, env, "/uploads/pic.png", second, 200)
	assertMedia(t, env, "/uploads/pic.png", admin, 404)
	assertMedia(t, env, "/ploads/pic.png", "", 404)
	// First successful sign-in of a pre-upgrade owner must not invalidate
	// existing device sessions, even if it upgrades the legacy digest.
	_, login := env.postJSON(t, "/api/login", "", fmt.Sprintf("{\"username\":%q,\"password\":%q,\"remember\":false}", owner.Username, secret))
	if login["code"] != float64(0) {
		t.Fatal("old account login failed")
	}
	temporary := login["data"].(map[string]any)["token"].(string)
	for _, token := range []string{first, second, temporary} {
		assertMedia(t, env, "/uploads/pic.png", token, 200)
	}
	_, logout := env.postJSON(t, "/api/logout", first, "{}")
	if logout["code"] != float64(0) {
		t.Fatal("logout failed")
	}
	assertMedia(t, env, "/uploads/pic.png", first, 404)
	assertMedia(t, env, "/ploads/pic.png", second, 200)
	ranged := requestWithHeaders(env.engine, "GET", "/uploads/pic.png", map[string]string{"token": second, "Range": "bytes=0-2"})
	if ranged.Code != 206 || ranged.Body.String() != "png" || ranged.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatal("authorized range read failed")
	}
	if err := env.db.Delete(&file).Error; err != nil {
		t.Fatal(err)
	}
	assertMedia(t, env, "/uploads/pic.png", second, 404)
}

func TestMediaPublicReferencesAndWithdrawal(t *testing.T) {
	env := setupPR1AEnv(t)
	home, owner := mediaAccount(t, env, "home", 2)
	other, admin := mediaAccount(t, env, "publisher", 1)
	mediaRecord(t, env, home.ID, "./uploads/pic.png", false)
	shared := mediaRecord(t, env, other.ID, "./uploads/icon.svg", true)
	mediaRecord(t, env, home.ID, "uploads/2026/11/nested.svg", false)
	if err := global.SystemSetting.Set(systemSetting.PANEL_PUBLIC_USER_ID, home.ID); err != nil {
		t.Fatal(err)
	}
	assertMedia(t, env, "/uploads/pic.png", "", 404)
	assertMedia(t, env, "/uploads/icon.svg", "", 404)
	assertMedia(t, env, "/uploads/icon.svg", owner, 200)
	cfg := models.UserConfig{UserId: home.ID}
	panel, err := json.Marshal(map[string]string{
		"backgroundImageSrc": "/ploads/pic.png?v=1",
		"footerHtml":         "<img src=\"/uploads/2026/11/nested.svg\">",
		"logoText":           "/uploads/icon.svg",
	})
	if err != nil {
		t.Fatal(err)
	}
	cfg.PanelJson = string(panel)
	if err := env.db.Create(&cfg).Error; err != nil {
		t.Fatal(err)
	}
	assertMedia(t, env, "/uploads/pic.png", "", 200)
	assertMedia(t, env, "/ploads/2026/11/nested.svg", "", 200)
	assertMedia(t, env, "/uploads/icon.svg", "", 404)
	group := models.ItemIconGroup{UserId: home.ID}
	if err := env.db.Create(&group).Error; err != nil {
		t.Fatal(err)
	}
	icon := models.ItemIcon{UserId: home.ID, ItemIconGroupId: int(group.ID), IconJson: "{\"itemType\":2,\"src\":\"/ploads/icon.svg\"}"}
	if err := env.db.Create(&icon).Error; err != nil {
		t.Fatal(err)
	}
	assertMedia(t, env, "/uploads/icon.svg", "", 200)
	_, resp := env.postJSON(t, "/api/file/setPublic", admin, fmt.Sprintf("{\"id\":%d,\"public\":false}", shared.ID))
	if resp["code"] != float64(0) {
		t.Fatal("withdrawal failed")
	}
	assertMedia(t, env, "/ploads/icon.svg", "", 404)
	assertMedia(t, env, "/uploads/icon.svg", owner, 404)
	assertMedia(t, env, "/uploads/icon.svg", admin, 200)
	if err := env.db.Model(&shared).Update("is_public", true).Error; err != nil {
		t.Fatal(err)
	}
	if err := env.db.Delete(&group).Error; err != nil {
		t.Fatal(err)
	}
	assertMedia(t, env, "/uploads/icon.svg", "", 404)
	if err := env.db.Model(&home).Update("status", 2).Error; err != nil {
		t.Fatal(err)
	}
	assertMedia(t, env, "/uploads/pic.png", "", 404)
	assertMedia(t, env, "/uploads/pic.png", owner, 404)
	if err := env.db.Model(&home).Update("status", 1).Error; err != nil {
		t.Fatal(err)
	}
	if err := global.SystemSetting.Set(systemSetting.PANEL_PUBLIC_USER_ID, nil); err != nil {
		t.Fatal(err)
	}
	assertMedia(t, env, "/uploads/pic.png", "", 404)
	var after models.UserConfig
	if err := env.db.First(&after, "user_id = ?", home.ID).Error; err != nil || after.PanelJson != cfg.PanelJson {
		t.Fatal("stored references were modified")
	}
}

func TestMediaAmbiguousOwnershipAndSetupIsolation(t *testing.T) {
	env := setupPR1AEnv(t)
	user, token := mediaAccount(t, env, "media-admin", 1)
	other, _ := mediaAccount(t, env, "other", 2)
	mediaRecord(t, env, user.ID, "./uploads/pic.png", true)
	mediaRecord(t, env, other.ID, "uploads/pic.png", false)
	assertMedia(t, env, "/uploads/pic.png", token, 404)
	mediaRecord(t, env, user.ID, "./uploads/alias.svg", true)
	if err := os.Symlink("icon.svg", "uploads/alias.svg"); err != nil {
		t.Fatal(err)
	}
	assertMedia(t, env, "/uploads/alias.svg", token, 404)
	writeFile(t, "conf/conf.ini", "[base]\nsource_path=conf\n")
	writeFile(t, "conf/admin-setup/example.png", "fixture")
	prev := global.Config
	global.Config = iniConfig.NewIniConfig("conf/conf.ini")
	t.Cleanup(func() { global.Config = prev })
	env.engine = NewEngine("web", "conf")
	for _, src := range []string{"conf/admin-setup/example.png", "conf/conf.ini"} {
		rec := mediaRecord(t, env, user.ID, src, true)
		assertMedia(t, env, "/"+src, token, 404)
		assertMedia(t, env, "/"+src[1:], token, 404)
		for endpoint, body := range map[string]string{
			"setPublic":      fmt.Sprintf("{\"id\":%d,\"public\":false}", rec.ID),
			"updateCategory": fmt.Sprintf("{\"id\":%d,\"category\":\"icon\"}", rec.ID),
			"deletes":        fmt.Sprintf("{\"ids\":[%d],\"confirm\":\"delete-own-files\"}", rec.ID),
		} {
			_, resp := env.postJSON(t, "/api/file/"+endpoint, token, body)
			if resp["code"] == float64(0) {
				t.Errorf("unexpected management success for %s", endpoint)
			}
		}
		if _, err := os.Stat(src); err != nil {
			t.Fatal(err)
		}
	}
	env.engine = NewEngine("web", "conf/admin-setup")
	assertMedia(t, env, "/conf/admin-setup/example.png", token, 404)
	if err := cmn.SaveNewImage("conf/admin-setup/new.png", strings.NewReader("fixture")); err == nil {
		t.Fatal("write into setup directory allowed")
	}
}

func TestPublicFooterOnlyAuthorizesDisplayedImages(t *testing.T) {
	env := setupPR1AEnv(t)
	owner, token := mediaAccount(t, env, "footer", 2)
	mediaRecord(t, env, owner.ID, "./uploads/pic.png", false)
	if err := global.SystemSetting.Set(systemSetting.PANEL_PUBLIC_USER_ID, owner.ID); err != nil {
		t.Fatal(err)
	}
	cfg := models.UserConfig{UserId: owner.ID, PanelJson: "{}"}
	if err := env.db.Create(&cfg).Error; err != nil {
		t.Fatal(err)
	}
	const img = `<img src="/uploads/pic.png">`
	check := func(t *testing.T, raw string, want int) {
		t.Helper()
		data, err := json.Marshal(map[string]string{"footerHtml": raw})
		if err != nil {
			t.Fatal(err)
		}
		if err := env.db.Model(&models.UserConfig{}).Where("user_id=?", owner.ID).UpdateColumn("panel_json", string(data)).Error; err != nil {
			t.Fatal(err)
		}
		assertMedia(t, env, "/uploads/pic.png", "", want)
	}
	for _, tag := range []string{"script", "style", "iframe", "object", "embed", "applet", "noscript", "template", "textarea", "title", "xmp", "svg", "math", "head"} {
		t.Run(tag, func(t *testing.T) {
			check(t, "<"+tag+">"+img+"</"+tag+">", http.StatusNotFound)
		})
	}
	for _, hidden := range []string{`<!-- ` + img + ` -->`, `<a href="/uploads/pic.png">Text</a>`, `<img src="&sol;uploads/pic.png">`, `<img src="/uploads/pic.png?q=one　two">`, strings.Repeat("🍋", 8192) + img} {
		check(t, hidden, http.StatusNotFound)
	}
	assertMedia(t, env, "/uploads/pic.png", token, http.StatusOK)
	check(t, "<template>"+img+"</template><div>"+img+"</div>", http.StatusOK)
	check(t, `<img src="/uploads/pic.png?v=1&amp;q=2">`, http.StatusOK)
}

func TestPublicFooterHTTPProtocolCase(t *testing.T) {
	env := setupPR1AEnv(t)
	owner, _ := mediaAccount(t, env, "footer-public", 2)
	other, _ := mediaAccount(t, env, "footer-other", 2)
	set := func(key string, value any) {
		t.Helper()
		if err := global.SystemSetting.Set(key, value); err != nil {
			t.Fatal(err)
		}
	}
	set(systemSetting.PANEL_PUBLIC_USER_ID, owner.ID)
	cfg := models.UserConfig{UserId: owner.ID, PanelJson: "{}"}
	if err := env.db.Create(&cfg).Error; err != nil {
		t.Fatal(err)
	}
	const image = "MixedCase.png"
	writeFile(t, "uploads/"+image, "fixture")
	mediaRecord(t, env, owner.ID, "uploads/"+image, false)
	mediaRecord(t, env, other.ID, "uploads/pic.png", false)
	const host = "panel.example.test:3002"
	for _, tc := range []struct {
		name, site, src string
		public          bool
	}{
		{"unconfigured", "", "HTTP://" + host + "/uploads/" + image, false},
		{"http", "http", "HTTP://" + host + "/uploads/" + image, true},
		{"https", "https", "HTTPS://" + host + "/uploads/" + image, true},
		{"mixed", "https", "hTtPs://" + host + "/uploads/" + image, true},
		{"lowercase", "http", "http://" + host + "/uploads/" + image, true},
		{"protocol", "https", "HTTP://" + host + "/uploads/" + image, false},
		{"site", "http", "HTTP://other.example.test:3002/uploads/" + image, false},
		{"port", "http", "HTTP://panel.example.test:3003/uploads/" + image, false},
		{"path", "http", "HTTP://" + host + "/uploads/mixedcase.png", false},
		{"hidden", "http", "HTTP://" + host + "/uploads/" + image, false},
		{"not-http", "http", "ftp://" + host + "/uploads/" + image, false},
		{"not-owner", "http", "HTTP://" + host + "/uploads/pic.png", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.site != "" {
				set(systemSetting.SYSTEM_APPLICATION, systemSetting.ApplicationSetting{WebSiteUrl: tc.site + "://" + host})
			}
			footer := `<img src="` + tc.src + `">`
			if tc.name == "hidden" {
				footer = "<template>" + footer + "</template>"
			}
			panel, err := json.Marshal(map[string]string{"footerHtml": footer})
			if err != nil {
				t.Fatal(err)
			}
			if err := env.db.Model(&models.UserConfig{}).Where("user_id=?", owner.ID).UpdateColumn("panel_json", string(panel)).Error; err != nil {
				t.Fatal(err)
			}
			want := http.StatusNotFound
			if tc.public {
				want = http.StatusOK
			}
			for _, prefix := range []string{"/uploads/", "/ploads/"} {
				assertMedia(t, env, prefix+image, "", want)
				assertMedia(t, env, prefix+"pic.png", "", http.StatusNotFound)
			}
		})
	}
}
