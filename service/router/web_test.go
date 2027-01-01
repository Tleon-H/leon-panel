package router

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestMain(m *testing.M) {
	gin.SetMode(gin.TestMode)
	os.Exit(m.Run())
}

func TestFrontendEntriesStayOnTheRealHashRoutes(t *testing.T) {
	webPath, uploadPath := siteFixture(t)
	engine := NewEngine(webPath, uploadPath)
	shell := "LEON_PANEL_SHELL"

	root := get(engine, "/")
	if root.Code != http.StatusOK || !strings.Contains(root.Body.String(), shell) {
		t.Fatalf("GET / = %d %q", root.Code, root.Body.String())
	}

	for _, route := range hashFrontendRoutes {
		t.Run(route, func(t *testing.T) {
			response := get(engine, route)
			if response.Code != http.StatusFound {
				t.Fatalf("status = %d", response.Code)
			}
			if response.Header().Get("Location") != "/#"+route {
				t.Fatalf("location = %q", response.Header().Get("Location"))
			}
			if strings.Contains(response.Body.String(), shell) {
				t.Fatal("frontend entry returned the SPA document instead of the hash route")
			}
			head := request(engine, http.MethodHead, route)
			if head.Code != http.StatusFound || head.Header().Get("Location") != "/#"+route {
				t.Fatalf("HEAD %s = %d %q", route, head.Code, head.Header().Get("Location"))
			}
			if strings.Contains(head.Body.String(), shell) {
				t.Fatal("HEAD returned the SPA document")
			}
		})
	}

	withQuery := get(engine, "/login?next=%2Fhome")
	if withQuery.Header().Get("Location") != "/#/login?next=%2Fhome" {
		t.Fatalf("location = %q", withQuery.Header().Get("Location"))
	}

	head := request(engine, http.MethodHead, "/login")
	if head.Code != http.StatusFound || head.Header().Get("Location") != "/#/login" {
		t.Fatalf("HEAD /login = %d %q", head.Code, head.Header().Get("Location"))
	}
	if strings.Contains(head.Body.String(), shell) {
		t.Fatal("HEAD returned the SPA document")
	}

	broken := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/login", nil)
	req.URL.RawQuery = "next=bad\r\nSet-Cookie:x"
	engine.ServeHTTP(broken, req)
	if broken.Code != http.StatusBadRequest || strings.Contains(broken.Body.String(), shell) {
		t.Fatalf("newline query = %d %q", broken.Code, broken.Body.String())
	}
}

func TestStaticUploadsAndUnknownPathsAreNotReplacedByThePage(t *testing.T) {
	webPath, uploadPath := siteFixture(t)
	engine := NewEngine(webPath, uploadPath)
	shell := "LEON_PANEL_SHELL"

	asset := get(engine, "/assets/app.js")
	if asset.Code != http.StatusOK || asset.Body.String() != "asset-js" {
		t.Fatalf("asset = %d %q", asset.Code, asset.Body.String())
	}
	custom := get(engine, "/custom/theme.css")
	if custom.Code != http.StatusOK || custom.Body.String() != "theme-css" {
		t.Fatalf("custom = %d %q", custom.Code, custom.Body.String())
	}
	for _, item := range []struct {
		path string
		want string
	}{
		{"/favicon.ico", "icon"},
		{"/favicon.svg", "svg"},
		{"/favicon-black.svg", "svg-black"},
		{"/apple-touch-icon.png", "apple-touch-png"},
		{"/pwa-192x192.png", "pwa-192-png"},
		{"/pwa-512x512.png", "pwa-512-png"},
	} {
		resp := get(engine, item.path)
		if resp.Code != http.StatusOK || resp.Body.String() != item.want {
			t.Fatalf("%s = %d %q", item.path, resp.Code, resp.Body.String())
		}
	}
	upload := get(engine, "/uploads/pic.png")
	if upload.Code != http.StatusNotFound || upload.Body.Len() != 0 {
		t.Fatalf("upload = %d %q", upload.Code, upload.Body.String())
	}

	missing := []string{
		"/assets/missing.js",
		"/custom/missing.css",
		"/uploads/missing.png",
		"/uploads/../index.html",
		"/does-not-exist",
		"/login/extra",
		"/Login",
		"/index.html",
		"/logo.png",
		"/api/does-not-exist",
		"/api/login",
	}
	for _, path := range missing {
		t.Run("GET "+path, func(t *testing.T) {
			response := get(engine, path)
			if response.Code != http.StatusNotFound {
				t.Fatalf("status = %d body = %q", response.Code, response.Body.String())
			}
			assertNoFileBody(t, response, shell)
		})
	}

	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodPatch, http.MethodOptions} {
		t.Run(method+" /login", func(t *testing.T) {
			response := request(engine, method, "/login")
			if response.Code != http.StatusMethodNotAllowed {
				t.Fatalf("status = %d", response.Code)
			}
			if response.Header().Get("Allow") != "GET, HEAD" {
				t.Fatalf("allow = %q", response.Header().Get("Allow"))
			}
			assertNoFileBody(t, response, shell)
		})
	}

	for _, item := range []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/does-not-exist"},
		{http.MethodPut, "/api/login"},
		{http.MethodPost, "/"},
		{http.MethodPost, "/assets/app.js"},
		{http.MethodDelete, "/uploads/pic.png"},
		{http.MethodPost, "/does-not-exist"},
	} {
		t.Run(item.method+" "+item.path, func(t *testing.T) {
			response := request(engine, item.method, item.path)
			if response.Code == http.StatusOK || response.Code == http.StatusFound {
				t.Fatalf("status = %d body = %q", response.Code, response.Body.String())
			}
			assertNoFileBody(t, response, shell)
		})
	}
}

func TestListenAddressStaysCompatible(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "main.go"))
	if err != nil {
		t.Fatal(err)
	}
	source := string(raw)
	if strings.Contains(source, "127.0.0.1") {
		t.Fatal("loopback bind is a local preview measure and must not be part of the server")
	}
	if !strings.Contains(source, `router.InitRouters(":" + httpPort)`) {
		t.Fatalf("listen address changed: %s", source)
	}
}

func TestUploadsServeSandboxCSPAndNoSniffHeaders(t *testing.T) {
	env := setupPR1AEnv(t)
	engine := env.engine
	user, token := mediaAccount(t, env, "header-test", 2)
	for _, rel := range []string{"icon.svg", "2026/11/nested.svg", "pic.png"} {
		mediaRecord(t, env, user.ID, "./uploads/"+rel, false)
	}

	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/uploads/icon.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>"},
		{http.MethodHead, "/uploads/icon.svg", ""},
		{http.MethodGet, "/uploads/2026/11/nested.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"/>"},
		{http.MethodGet, "/uploads/pic.png", "png-bytes"},
	} {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			resp := requestWithHeaders(engine, tc.method, tc.path, map[string]string{"token": token})
			if resp.Code != http.StatusOK {
				t.Fatalf("status = %d body = %q", resp.Code, resp.Body.String())
			}
			if got := resp.Header().Get("Content-Security-Policy"); got != UploadContentSecurityPolicy {
				t.Fatalf("CSP = %q, want %q", got, UploadContentSecurityPolicy)
			}
			if got := resp.Header().Get("X-Content-Type-Options"); got != UploadContentTypeOptions {
				t.Fatalf("X-Content-Type-Options = %q, want %q", got, UploadContentTypeOptions)
			}
			if tc.method == http.MethodGet && resp.Body.String() != tc.body {
				t.Fatalf("body = %q, want %q", resp.Body.String(), tc.body)
			}
		})
	}

	// Non-upload routes must not receive the upload sandbox CSP header.
	for _, path := range []string{"/", "/assets/app.js", "/custom/theme.css", "/favicon.svg"} {
		resp := get(engine, path)
		if resp.Code != http.StatusOK {
			t.Fatalf("GET %s = %d", path, resp.Code)
		}
		if got := resp.Header().Get("Content-Security-Policy"); got != "" {
			t.Fatalf("unexpected upload CSP on %s: %q", path, got)
		}
	}
}

func TestStaticCacheControlAndGzipNegotiation(t *testing.T) {
	webPath, uploadPath := siteFixture(t)
	largeJS := strings.Repeat("console.log('leon-panel');", 64)
	largeCSS := strings.Repeat(".leon-card{display:flex;}", 64)
	writeFile(t, filepath.Join(webPath, "assets", "bundle.js"), largeJS)
	writeFile(t, filepath.Join(webPath, "assets", "bundle.css"), largeCSS)
	writeFile(t, filepath.Join(webPath, "assets", "icon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>")
	writeFile(t, filepath.Join(webPath, "assets", "wallpapers", "obsidian-slate.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>")
	writeFile(t, filepath.Join(webPath, "assets", "logo.png"), "binary-png-payload")
	writeFile(t, filepath.Join(webPath, "assets", "font.woff2"), "binary-woff2-payload")
	writeFile(t, filepath.Join(webPath, "assets", "archive.gz"), "already-gz")
	writeFile(t, filepath.Join(webPath, "custom", "index.js"), "window.__custom=1;")

	engine := NewEngine(webPath, uploadPath)

	t.Run("cache control headers on index, assets, and missing assets", func(t *testing.T) {
		indexResp := get(engine, "/")
		if indexResp.Code != http.StatusOK {
			t.Fatalf("GET / = %d", indexResp.Code)
		}
		if got := indexResp.Header().Get("Cache-Control"); got != IndexCacheControl {
			t.Fatalf("/ Cache-Control = %q, want %q", got, IndexCacheControl)
		}

		assetResp := get(engine, "/assets/bundle.js")
		if assetResp.Code != http.StatusOK {
			t.Fatalf("GET /assets/bundle.js = %d", assetResp.Code)
		}
		if got := assetResp.Header().Get("Cache-Control"); got != AssetCacheControl {
			t.Fatalf("/assets/bundle.js Cache-Control = %q, want %q", got, AssetCacheControl)
		}

		wallpaperResp := get(engine, "/assets/wallpapers/obsidian-slate.svg")
		if wallpaperResp.Code != http.StatusOK {
			t.Fatalf("GET /assets/wallpapers/obsidian-slate.svg = %d", wallpaperResp.Code)
		}
		if got := wallpaperResp.Header().Get("Cache-Control"); got != WallpaperCacheControl {
			t.Fatalf("/assets/wallpapers/obsidian-slate.svg Cache-Control = %q, want %q", got, WallpaperCacheControl)
		}

		missingAsset := get(engine, "/assets/does-not-exist.js")
		if missingAsset.Code != http.StatusNotFound {
			t.Fatalf("GET missing asset = %d", missingAsset.Code)
		}
		if got := missingAsset.Header().Get("Cache-Control"); got != "" {
			t.Fatalf("404 asset unexpectedly got Cache-Control %q", got)
		}
	})

	t.Run("compressible routes negotiate gzip and always set Vary", func(t *testing.T) {
		cases := []struct {
			path string
			want string
		}{
			{"/", "LEON_PANEL_SHELL"},
			{"/assets/bundle.js", largeJS},
			{"/assets/bundle.css", largeCSS},
			{"/assets/icon.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"/>"},
			{"/custom/theme.css", "theme-css"},
			{"/custom/index.js", "window.__custom=1;"},
			{"/favicon.svg", "svg"},
		}
		for _, tc := range cases {
			for _, accept := range []string{"gzip", "br, gzip;q=0.8"} {
				gzResp := requestWithHeaders(engine, http.MethodGet, tc.path, map[string]string{
					"Accept-Encoding": accept,
				})
				if gzResp.Code != http.StatusOK {
					t.Fatalf("GET %s (%s) = %d", tc.path, accept, gzResp.Code)
				}
				if got := gzResp.Header().Get("Content-Encoding"); got != "gzip" {
					t.Fatalf("%s (%s) Content-Encoding = %q, want gzip", tc.path, accept, got)
				}
				if !hasVaryToken(gzResp.Header(), "Accept-Encoding") {
					t.Fatalf("%s (%s) missing Vary: Accept-Encoding: %v", tc.path, accept, gzResp.Header().Values("Vary"))
				}
				if cl := gzResp.Header().Get("Content-Length"); cl != "" {
					t.Fatalf("%s (%s) unexpectedly kept Content-Length=%q with streamed gzip", tc.path, accept, cl)
				}
				plain := gunzipBody(t, gzResp.Body.Bytes())
				if plain != tc.want {
					t.Fatalf("%s gunzipped body mismatch: got %d bytes, want %d bytes", tc.path, len(plain), len(tc.want))
				}
			}

			for _, accept := range []string{"", "gzip;q=0", "br, zstd"} {
				plainResp := requestWithHeaders(engine, http.MethodGet, tc.path, map[string]string{
					"Accept-Encoding": accept,
				})
				if plainResp.Code != http.StatusOK {
					t.Fatalf("GET %s (plain %q) = %d", tc.path, accept, plainResp.Code)
				}
				if got := plainResp.Header().Get("Content-Encoding"); got != "" {
					t.Fatalf("%s (plain %q) Content-Encoding = %q, want empty", tc.path, accept, got)
				}
				if !hasVaryToken(plainResp.Header(), "Accept-Encoding") {
					t.Fatalf("%s (plain %q) missing Vary: Accept-Encoding", tc.path, accept)
				}
				if plainResp.Body.String() != tc.want {
					t.Fatalf("%s plain body mismatch", tc.path)
				}
			}
		}
	})

	t.Run("non-compressible binary assets are never gzipped", func(t *testing.T) {
		for _, tc := range []struct {
			path string
			want string
		}{
			{"/assets/logo.png", "binary-png-payload"},
			{"/assets/font.woff2", "binary-woff2-payload"},
			{"/assets/archive.gz", "already-gz"},
			{"/favicon.ico", "icon"},
			{"/apple-touch-icon.png", "apple-touch-png"},
		} {
			resp := requestWithHeaders(engine, http.MethodGet, tc.path, map[string]string{
				"Accept-Encoding": "gzip, deflate, br",
			})
			if resp.Code != http.StatusOK {
				t.Fatalf("GET %s = %d", tc.path, resp.Code)
			}
			if got := resp.Header().Get("Content-Encoding"); got != "" {
				t.Fatalf("%s Content-Encoding = %q, want empty", tc.path, got)
			}
			if resp.Body.String() != tc.want {
				t.Fatalf("%s body = %q, want %q", tc.path, resp.Body.String(), tc.want)
			}
		}
	})

	t.Run("HEAD, Range, and 304 Not Modified work cleanly", func(t *testing.T) {
		headGz := requestWithHeaders(engine, http.MethodHead, "/assets/bundle.js", map[string]string{
			"Accept-Encoding": "gzip",
		})
		if headGz.Code != http.StatusOK {
			t.Fatalf("HEAD /assets/bundle.js = %d", headGz.Code)
		}
		if headGz.Body.Len() != 0 {
			t.Fatalf("HEAD response had non-empty body (%d bytes)", headGz.Body.Len())
		}
		if headGz.Header().Get("Cache-Control") != AssetCacheControl {
			t.Fatalf("HEAD Cache-Control = %q", headGz.Header().Get("Cache-Control"))
		}
		if headGz.Header().Get("Content-Encoding") != "gzip" {
			t.Fatalf("HEAD Content-Encoding = %q, want gzip", headGz.Header().Get("Content-Encoding"))
		}
		if headGz.Header().Get("Accept-Ranges") != "none" {
			t.Fatalf("HEAD Accept-Ranges = %q, want none", headGz.Header().Get("Accept-Ranges"))
		}
		if !hasVaryToken(headGz.Header(), "Accept-Encoding") {
			t.Fatalf("HEAD missing Vary: Accept-Encoding")
		}
		if headGz.Header().Get("Content-Length") != "" {
			t.Fatalf("HEAD gzip response must not carry uncompressed Content-Length=%q", headGz.Header().Get("Content-Length"))
		}

		headPlain := request(engine, http.MethodHead, "/assets/bundle.js")
		if headPlain.Code != http.StatusOK || headPlain.Body.Len() != 0 {
			t.Fatalf("HEAD plain = %d body=%d", headPlain.Code, headPlain.Body.Len())
		}

		rangeResp := requestWithHeaders(engine, http.MethodGet, "/assets/bundle.js", map[string]string{
			"Accept-Encoding": "gzip",
			"Range":           "bytes=0-6",
		})
		if rangeResp.Code != http.StatusPartialContent {
			t.Fatalf("Range status = %d, want 206", rangeResp.Code)
		}
		if rangeResp.Header().Get("Content-Encoding") != "" {
			t.Fatalf("Range response must not be gzipped, got %q", rangeResp.Header().Get("Content-Encoding"))
		}
		if !hasVaryToken(rangeResp.Header(), "Accept-Encoding") {
			t.Fatalf("206 Partial Content missing Vary: Accept-Encoding")
		}
		if rangeResp.Body.String() != largeJS[:7] {
			t.Fatalf("Range body = %q, want %q", rangeResp.Body.String(), largeJS[:7])
		}
		if rangeResp.Header().Get("Cache-Control") != AssetCacheControl {
			t.Fatalf("Range Cache-Control = %q", rangeResp.Header().Get("Cache-Control"))
		}

		// Range + mismatched If-Range falls back to 200 OK and MUST be gzipped cleanly.
		ifRangeResp := requestWithHeaders(engine, http.MethodGet, "/assets/bundle.js", map[string]string{
			"Accept-Encoding": "gzip",
			"Range":           "bytes=0-6",
			"If-Range":        "Wed, 21 Oct 2015 07:28:00 GMT",
		})
		if ifRangeResp.Code != http.StatusOK {
			t.Fatalf("If-Range fallback status = %d, want 200", ifRangeResp.Code)
		}
		if ifRangeResp.Header().Get("Content-Encoding") != "gzip" {
			t.Fatalf("If-Range fallback Content-Encoding = %q, want gzip", ifRangeResp.Header().Get("Content-Encoding"))
		}
		if ifRangeResp.Header().Get("Accept-Ranges") != "none" {
			t.Fatalf("If-Range fallback Accept-Ranges = %q, want none", ifRangeResp.Header().Get("Accept-Ranges"))
		}
		if !hasVaryToken(ifRangeResp.Header(), "Accept-Encoding") {
			t.Fatalf("If-Range fallback missing Vary: Accept-Encoding")
		}
		if ifRangeResp.Header().Get("Content-Length") != "" {
			t.Fatalf("If-Range fallback must clear Content-Length, got %q", ifRangeResp.Header().Get("Content-Length"))
		}
		if got := gunzipBody(t, ifRangeResp.Body.Bytes()); got != largeJS {
			t.Fatalf("If-Range fallback gunzipped mismatch: got %d bytes", len(got))
		}

		future := time.Now().Add(time.Hour).UTC().Format(http.TimeFormat)
		notMod := requestWithHeaders(engine, http.MethodGet, "/assets/bundle.js", map[string]string{
			"Accept-Encoding":   "gzip",
			"If-Modified-Since": future,
		})
		if notMod.Code != http.StatusNotModified {
			t.Fatalf("304 status = %d", notMod.Code)
		}
		if notMod.Body.Len() != 0 {
			t.Fatalf("304 body len = %d", notMod.Body.Len())
		}
		if notMod.Header().Get("Content-Encoding") != "" {
			t.Fatalf("304 Content-Encoding = %q", notMod.Header().Get("Content-Encoding"))
		}
		if notMod.Header().Get("Cache-Control") != AssetCacheControl {
			t.Fatalf("304 Cache-Control = %q", notMod.Header().Get("Cache-Control"))
		}
		if !hasVaryToken(notMod.Header(), "Accept-Encoding") {
			t.Fatalf("304 missing Vary: Accept-Encoding")
		}
	})

	t.Run("multi-line and wildcard Accept-Encoding precedence", func(t *testing.T) {
		// Multi-line Accept-Encoding: identity;q=0 + gzip -> gzipped
		recMulti := httptest.NewRecorder()
		reqMulti := httptest.NewRequest(http.MethodGet, "/assets/bundle.js", nil)
		reqMulti.Header.Add("Accept-Encoding", "identity;q=0")
		reqMulti.Header.Add("Accept-Encoding", "gzip")
		engine.ServeHTTP(recMulti, reqMulti)
		if recMulti.Code != http.StatusOK || recMulti.Header().Get("Content-Encoding") != "gzip" {
			t.Fatalf("multi-line Accept-Encoding = %d ce=%q", recMulti.Code, recMulti.Header().Get("Content-Encoding"))
		}
		if got := gunzipBody(t, recMulti.Body.Bytes()); got != largeJS {
			t.Fatalf("multi-line gunzipped mismatch")
		}

		// Wildcard: identity;q=0, *;q=1 -> gzipped
		wildAccept := requestWithHeaders(engine, http.MethodGet, "/assets/bundle.js", map[string]string{
			"Accept-Encoding": "identity;q=0, *;q=1",
		})
		if wildAccept.Code != http.StatusOK || wildAccept.Header().Get("Content-Encoding") != "gzip" {
			t.Fatalf("wildcard accept = %d ce=%q", wildAccept.Code, wildAccept.Header().Get("Content-Encoding"))
		}
		if got := gunzipBody(t, wildAccept.Body.Bytes()); got != largeJS {
			t.Fatalf("wildcard gunzipped mismatch")
		}

		// Explicit gzip;q=0 overrides *;q=1 -> identity
		wildReject := requestWithHeaders(engine, http.MethodGet, "/assets/bundle.js", map[string]string{
			"Accept-Encoding": "gzip;q=0, *;q=1",
		})
		if wildReject.Code != http.StatusOK || wildReject.Header().Get("Content-Encoding") != "" {
			t.Fatalf("explicit q=0 over wildcard = %d ce=%q", wildReject.Code, wildReject.Header().Get("Content-Encoding"))
		}
		if wildReject.Body.String() != largeJS {
			t.Fatalf("explicit q=0 body mismatch")
		}
	})

	t.Run("0-byte static js file and concurrent gzip pool safety", func(t *testing.T) {
		writeFile(t, filepath.Join(webPath, "assets", "empty.js"), "")
		getEmpty := requestWithHeaders(engine, http.MethodGet, "/assets/empty.js", map[string]string{
			"Accept-Encoding": "gzip",
		})
		if getEmpty.Code != http.StatusOK || getEmpty.Header().Get("Content-Encoding") != "gzip" {
			t.Fatalf("0-byte GET = %d ce=%q", getEmpty.Code, getEmpty.Header().Get("Content-Encoding"))
		}
		if got := gunzipBody(t, getEmpty.Body.Bytes()); got != "" {
			t.Fatalf("0-byte gunzipped = %q, want empty", got)
		}

		headEmpty := requestWithHeaders(engine, http.MethodHead, "/assets/empty.js", map[string]string{
			"Accept-Encoding": "gzip",
		})
		if headEmpty.Code != http.StatusOK || headEmpty.Body.Len() != 0 {
			t.Fatalf("0-byte HEAD = %d len=%d", headEmpty.Code, headEmpty.Body.Len())
		}

		const workers = 64
		var wg sync.WaitGroup
		errs := make(chan error, workers)
		for i := 0; i < workers; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				resp := requestWithHeaders(engine, http.MethodGet, "/assets/bundle.js", map[string]string{
					"Accept-Encoding": "gzip",
				})
				if resp.Code != http.StatusOK || resp.Header().Get("Content-Encoding") != "gzip" {
					errs <- http.ErrNotSupported
					return
				}
				r, err := gzip.NewReader(bytes.NewReader(resp.Body.Bytes()))
				if err != nil {
					errs <- err
					return
				}
				out, err := io.ReadAll(r)
				_ = r.Close()
				if err != nil || string(out) != largeJS {
					errs <- io.ErrUnexpectedEOF
				}
			}()
		}
		wg.Wait()
		close(errs)
		for err := range errs {
			t.Fatalf("concurrent gzip failed: %v", err)
		}
	})
}

func TestIndexLegacyCustomMetaInjectionAndETagInvalidation(t *testing.T) {
	webPath, uploadPath := siteFixture(t)
	indexFile := filepath.Join(webPath, "index.html")
	writeFile(t, indexFile, "<html><head><!--LEON_LEGACY_CUSTOM_META--></head><body>OK</body></html>")
	_ = os.RemoveAll(filepath.Join(webPath, "custom"))

	engine := NewEngine(webPath, uploadPath)

	assertMeta := func(wantContent string) string {
		t.Helper()
		resp := get(engine, "/")
		if resp.Code != http.StatusOK {
			t.Fatalf("GET / = %d", resp.Code)
		}
		wantTag := `<meta name="leon-legacy-custom" content="` + wantContent + `">`
		if !strings.Contains(resp.Body.String(), wantTag) {
			t.Fatalf("body missing %s: %q", wantTag, resp.Body.String())
		}
		if strings.Contains(resp.Body.String(), legacyCustomMetaPlaceholder) {
			t.Fatalf("placeholder was not replaced")
		}
		etag := resp.Header().Get("ETag")
		if etag == "" {
			t.Fatalf("missing ETag on /")
		}
		return etag
	}

	// 1. Neither custom file exists -> content="none" and matching If-None-Match returns 304
	etagNone := assertMeta("none")
	notMod := requestWithHeaders(engine, http.MethodGet, "/", map[string]string{
		"If-None-Match": etagNone,
	})
	if notMod.Code != http.StatusNotModified {
		t.Fatalf("If-None-Match with unchanged custom state = %d, want 304", notMod.Code)
	}

	// 2. Add /custom/index.css -> ETag changes, If-None-Match invalidates to 200 with content="css"
	writeFile(t, filepath.Join(webPath, "custom", "index.css"), "body{}")
	staleCheck := requestWithHeaders(engine, http.MethodGet, "/", map[string]string{
		"If-None-Match": etagNone,
	})
	if staleCheck.Code != http.StatusOK || !strings.Contains(staleCheck.Body.String(), `content="css"`) {
		t.Fatalf("adding index.css did not invalidate ETag: code=%d body=%q", staleCheck.Code, staleCheck.Body.String())
	}
	etagCSS := assertMeta("css")

	// 3. Add /custom/index.js -> content="css,js"
	writeFile(t, filepath.Join(webPath, "custom", "index.js"), "window.__c=1;")
	etagBoth := assertMeta("css,js")
	if etagBoth == etagCSS {
		t.Fatalf("ETag did not change when index.js was added")
	}

	// 4. Delete /custom/index.css -> content="js" and old ETag invalidates
	if err := os.Remove(filepath.Join(webPath, "custom", "index.css")); err != nil {
		t.Fatal(err)
	}
	afterDelete := requestWithHeaders(engine, http.MethodGet, "/", map[string]string{
		"If-None-Match": etagBoth,
	})
	if afterDelete.Code != http.StatusOK || !strings.Contains(afterDelete.Body.String(), `content="js"`) {
		t.Fatalf("deleting index.css did not invalidate ETag: code=%d body=%q", afterDelete.Code, afterDelete.Body.String())
	}
	if lm := afterDelete.Header().Get("Last-Modified"); lm != "" {
		t.Fatalf("dynamic root must omit Last-Modified, got %q", lm)
	}
	etagJS := afterDelete.Header().Get("ETag")
	if etagJS == "" {
		t.Fatalf("missing ETag on dynamic root")
	}

	// 5. Remove entire web/custom directory -> If-Modified-Since (old or future) must NOT return stale 304,
	//    old ETag must return 200 content="none", and new ETag must return 304 with no-cache + Vary.
	if err := os.RemoveAll(filepath.Join(webPath, "custom")); err != nil {
		t.Fatal(err)
	}
	oldTime := time.Now().Add(-time.Minute).UTC().Format(http.TimeFormat)
	futureTime := time.Now().Add(time.Hour).UTC().Format(http.TimeFormat)
	for _, ims := range []string{oldTime, futureTime} {
		imsResp := requestWithHeaders(engine, http.MethodGet, "/", map[string]string{
			"If-Modified-Since": ims,
		})
		if imsResp.Code != http.StatusOK || !strings.Contains(imsResp.Body.String(), `content="none"`) {
			t.Fatalf("If-Modified-Since (%q) after removing custom dir = %d body=%q", ims, imsResp.Code, imsResp.Body.String())
		}
		if lm := imsResp.Header().Get("Last-Modified"); lm != "" {
			t.Fatalf("dynamic root after custom dir delete still emitted Last-Modified=%q", lm)
		}
	}

	oldETagResp := requestWithHeaders(engine, http.MethodGet, "/", map[string]string{
		"If-None-Match": etagJS,
	})
	if oldETagResp.Code != http.StatusOK || !strings.Contains(oldETagResp.Body.String(), `content="none"`) {
		t.Fatalf("old ETag after removing custom dir = %d body=%q", oldETagResp.Code, oldETagResp.Body.String())
	}
	etagAfterDirDelete := oldETagResp.Header().Get("ETag")
	if etagAfterDirDelete == "" || etagAfterDirDelete == etagJS {
		t.Fatalf("expected updated ETag after removing custom dir, got %q (was %q)", etagAfterDirDelete, etagJS)
	}

	newETag304 := requestWithHeaders(engine, http.MethodGet, "/", map[string]string{
		"If-None-Match": etagAfterDirDelete,
	})
	if newETag304.Code != http.StatusNotModified {
		t.Fatalf("new ETag status = %d, want 304", newETag304.Code)
	}
	if newETag304.Header().Get("Cache-Control") != IndexCacheControl {
		t.Fatalf("304 Cache-Control = %q, want %q", newETag304.Header().Get("Cache-Control"), IndexCacheControl)
	}
	if !hasVaryToken(newETag304.Header(), "Accept-Encoding") {
		t.Fatalf("304 missing Vary: Accept-Encoding")
	}
}

func hasVaryToken(h http.Header, want string) bool {
	for _, v := range h.Values("Vary") {
		for _, part := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(part), want) {
				return true
			}
		}
	}
	return false
}

func gunzipBody(t *testing.T, compressed []byte) string {
	t.Helper()
	r, err := gzip.NewReader(bytes.NewReader(compressed))
	if err != nil {
		t.Fatalf("gzip.NewReader failed: %v", err)
	}
	defer r.Close()
	out, err := io.ReadAll(r)
	if err != nil {
		t.Fatalf("gzip read failed: %v", err)
	}
	return string(out)
}

func assertNoFileBody(t *testing.T, response *httptest.ResponseRecorder, shell string) {
	t.Helper()
	text := response.Body.String()
	if strings.Contains(text, shell) || strings.Contains(text, "asset-js") || strings.Contains(text, "png-bytes") || strings.Contains(text, "outside-secret") || strings.Contains(text, "logo") {
		t.Fatalf("response returned file contents: %q", text)
	}
}

func siteFixture(t *testing.T) (string, string) {
	t.Helper()
	root := t.TempDir()
	webPath := filepath.Join(root, "web")
	uploadPath := filepath.Join(root, "uploads")
	writeFile(t, filepath.Join(webPath, "index.html"), "LEON_PANEL_SHELL")
	writeFile(t, filepath.Join(webPath, "assets", "app.js"), "asset-js")
	writeFile(t, filepath.Join(webPath, "custom", "theme.css"), "theme-css")
	writeFile(t, filepath.Join(webPath, "favicon.ico"), "icon")
	writeFile(t, filepath.Join(webPath, "favicon.svg"), "svg")
	writeFile(t, filepath.Join(webPath, "favicon-black.svg"), "svg-black")
	writeFile(t, filepath.Join(webPath, "apple-touch-icon.png"), "apple-touch-png")
	writeFile(t, filepath.Join(webPath, "pwa-192x192.png"), "pwa-192-png")
	writeFile(t, filepath.Join(webPath, "pwa-512x512.png"), "pwa-512-png")
	writeFile(t, filepath.Join(webPath, "logo.png"), "logo-bytes")
	writeFile(t, filepath.Join(uploadPath, "pic.png"), "png-bytes")
	writeFile(t, filepath.Join(uploadPath, "icon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>")
	writeFile(t, filepath.Join(uploadPath, "2026", "11", "nested.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>")
	writeFile(t, filepath.Join(root, "outside.txt"), "outside-secret")

	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(root); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.Chdir(wd); err != nil {
			t.Error(err)
		}
	})
	return webPath, "./uploads"
}

func writeFile(t *testing.T, path, contents string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
		t.Fatal(err)
	}
}

func get(engine *gin.Engine, path string) *httptest.ResponseRecorder {
	return request(engine, http.MethodGet, path)
}

func request(engine *gin.Engine, method, path string) *httptest.ResponseRecorder {
	return requestWithHeaders(engine, method, path, nil)
}

func requestWithHeaders(engine *gin.Engine, method, path string, headers map[string]string) *httptest.ResponseRecorder {
	recorder := httptest.NewRecorder()
	req := httptest.NewRequest(method, path, nil)
	for k, v := range headers {
		if v != "" {
			req.Header.Set(k, v)
		}
	}
	engine.ServeHTTP(recorder, req)
	return recorder
}
