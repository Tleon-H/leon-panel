package router

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"leon-panel/global"
	"leon-panel/lib/backup"
	"leon-panel/lib/cache"
	"leon-panel/lib/iniConfig"
	"leon-panel/models"
)

type pausedBody struct {
	io.ReadCloser
	once            sync.Once
	started, resume chan struct{}
}

func (p *pausedBody) Read(data []byte) (int, error) {
	p.once.Do(func() { close(p.started); <-p.resume })
	return p.ReadCloser.Read(data)
}

type pausedCleanup struct {
	cache.Cacher[string]
	started, resume chan struct{}
}

func (p *pausedCleanup) Flush() error {
	close(p.started)
	<-p.resume
	return p.Cacher.Flush()
}

func restoreFixtureHTTP(t *testing.T) (*pr1aTestEnv, string, string, string) {
	t.Helper()
	env := setupPR1AEnv(t)
	var dbFile string
	if err := env.db.Raw("SELECT file FROM pragma_database_list WHERE name='main'").Scan(&dbFile).Error; err != nil {
		t.Fatal(err)
	}
	t.Chdir(filepath.Dir(dbFile))
	for _, dir := range []string{"uploads", "conf", "web/custom"} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	writeFile(t, "conf/conf.ini", fmt.Sprintf("[base]\ndatabase_drive=sqlite\nsource_path=./uploads\n[sqlite]\nfile_path=./%s\n", filepath.Base(dbFile)))
	old := global.Config
	global.Config = iniConfig.NewIniConfig("conf/conf.ini")
	t.Cleanup(func() { global.Config = old })
	env.engine = NewEngine("web", "./uploads")
	pass := rand.Text()
	createLoginFixture(t, env, "restore-owner", pass, 1)
	createLoginFixture(t, env, "restore-member", pass, 2)
	return env, loginFixtureRequest(t, env, "restore-owner", pass, "", true, 0), loginFixtureRequest(t, env, "restore-member", pass, "", true, 0), pass
}

func restoreRequest(endpoint, token, field, filename string, data []byte) *http.Request {
	buf := new(bytes.Buffer)
	w := multipart.NewWriter(buf)
	if field == "file" {
		_ = w.WriteField("confirm", backup.ConfirmOverwrite)
	} else {
		_ = w.WriteField("category", "wallpaper")
	}
	part, _ := w.CreateFormFile(field, filename)
	_, _ = part.Write(data)
	_ = w.Close()
	req := httptest.NewRequest(http.MethodPost, endpoint, buf)
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.Header.Set("token", token)
	return req
}

func dispatchRestoreTest(env *pr1aTestEnv, req *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	env.engine.ServeHTTP(w, req)
	return w
}

func asyncRestoreTest(env *pr1aTestEnv, req *http.Request) <-chan *httptest.ResponseRecorder {
	result := make(chan *httptest.ResponseRecorder, 1)
	go func() { result <- dispatchRestoreTest(env, req) }()
	return result
}

func restoreResult[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case r := <-ch:
		return r
	case <-time.After(10 * time.Second):
		t.Fatal("request did not finish")
	}
	var zero T
	return zero
}

func TestRestoreDrainsBusinessRequestsThroughCleanup(t *testing.T) {
	env, admin, member, pass := restoreFixtureHTTP(t)
	png, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
	if err != nil {
		t.Fatal(err)
	}
	save := func() *http.Request {
		r := httptest.NewRequest("POST", "/api/system/moduleConfig/save", strings.NewReader(`{"name":"module-leonStudioConfig","value":{"layoutMode":"dock","widgets":[]}}`))
		r.Header.Set("token", member)
		r.Header.Set("Content-Type", "application/json")
		return r
	}
	upload := func() *http.Request {
		return restoreRequest("/api/file/uploadImg", member, "imgfile", "marker.png", png)
	}
	export := func() []byte {
		r := httptest.NewRequest("POST", "/api/backup/export", strings.NewReader("{}"))
		r.Header.Set("token", admin)
		w := dispatchRestoreTest(env, r)
		if w.Header().Get("Content-Type") != "application/zip" {
			t.Fatal("could not export")
		}
		return w.Body.Bytes()
	}
	raw := export()
	restore := func() *http.Request { return restoreRequest("/api/backup/restore", admin, "file", "fixture.zip", raw) }
	assertBusy := func() {
		t.Helper()
		for _, r := range []*http.Request{save(), upload(), restore()} {
			w := dispatchRestoreTest(env, r)
			status := http.StatusServiceUnavailable
			if r.URL.Path == "/api/backup/restore" {
				status = http.StatusOK
			}
			if w.Code != status || w.Header().Get("Retry-After") == "" || !strings.Contains(w.Body.String(), `"code":-1`) {
				t.Fatalf("admitted %s during restore", r.URL.Path)
			}
		}
	}
	assertOK := func(w *httptest.ResponseRecorder) {
		t.Helper()
		var res struct{ Code *int }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &res) != nil || res.Code == nil || *res.Code != 0 {
			t.Fatalf("failed operation, HTTP %d", w.Code)
		}
	}
	// Both real handlers pass the session middleware before blocking on the
	// body. Drain must not interrupt either, or install over their saved data.
	for _, r := range []*http.Request{save(), upload()} {
		p := &pausedBody{ReadCloser: r.Body, started: make(chan struct{}), resume: make(chan struct{})}
		release := sync.OnceFunc(func() { close(p.resume) })
		defer release()
		r.Body = p
		writer := asyncRestoreTest(env, r)
		restoreResult(t, p.started)
		done := asyncRestoreTest(env, restore())
		until := time.Now().Add(3 * time.Second)
		for dispatchRestoreTest(env, httptest.NewRequest("GET", "/favicon.ico", nil)).Code != http.StatusServiceUnavailable {
			if time.Now().After(until) {
				t.Fatal("restore did not drain")
			}
			time.Sleep(5 * time.Millisecond)
		}
		assertBusy()
		release()
		assertOK(restoreResult(t, writer))
		if w := restoreResult(t, done); !strings.Contains(w.Body.String(), "准备恢复期间有其他操作") {
			t.Fatal("restore ignored overlapping write")
		}
	}
	var image models.File
	if err := env.db.Where("file_name=?", "marker.png").First(&image).Error; err != nil {
		t.Fatal(err)
	}
	verify := func() {
		t.Helper()
		settings, err := models.ReadStudioModule(env.db, image.UserId, models.StudioConfigName)
		if err != nil || settings["layoutMode"] != "dock" {
			t.Fatal("layout not preserved")
		}
		var count int64
		if err := env.db.Model(&models.File{}).Where("file_name=?", "marker.png").Count(&count).Error; err != nil || count != 1 {
			t.Fatal("upload record missing or duplicated")
		}
		if b, err := os.ReadFile(image.Src); err != nil || !bytes.Equal(b, png) {
			t.Fatal("file content mismatch")
		}
		url := "/" + strings.TrimPrefix(image.Src, "./")
		assertMedia(t, env, url, member, http.StatusOK)
		assertMedia(t, env, url, "", http.StatusNotFound)
	}
	verify()
	raw = export()
	blocked := &pausedCleanup{Cacher: global.CUserToken, started: make(chan struct{}), resume: make(chan struct{})}
	global.CUserToken = blocked
	release := sync.OnceFunc(func() { close(blocked.resume) })
	defer release()
	done := asyncRestoreTest(env, restore())
	restoreResult(t, blocked.started)
	assertBusy()
	release()
	assertOK(restoreResult(t, done))
	global.CUserToken = blocked.Cacher
	for _, token := range []string{admin, member} {
		if _, res := env.postJSON(t, "/api/user/getInfo", token, "{}"); res["code"] != float64(1001) {
			t.Fatal("pre-restore session survived")
		}
	}
	member = loginFixtureRequest(t, env, "restore-member", pass, "", true, 0)
	verify()
	assertOK(dispatchRestoreTest(env, save()))
}

// A second administrator can revoke a privilege while a large multipart
// request is still arriving. Recheck before the first destructive operation.
func TestRestoreRechecksAdministratorAfterUpload(t *testing.T) {
	env, admin, member, _ := restoreFixtureHTTP(t)
	req := httptest.NewRequest("POST", "/api/backup/export", strings.NewReader("{}"))
	req.Header.Set("token", admin)
	data := dispatchRestoreTest(env, req).Body.Bytes()
	restore := restoreRequest("/api/backup/restore", admin, "file", "fixture.zip", data)
	pause := &pausedBody{ReadCloser: restore.Body, started: make(chan struct{}), resume: make(chan struct{})}
	release := sync.OnceFunc(func() { close(pause.resume) })
	defer release()
	restore.Body = pause
	done := asyncRestoreTest(env, restore)
	restoreResult(t, pause.started)
	if err := env.db.Model(&models.User{}).Where("username=?", "restore-owner").Update("role", 2).Error; err != nil {
		t.Fatal(err)
	}
	release()
	w := restoreResult(t, done)
	if !strings.Contains(w.Body.String(), "管理员会话或近期身份确认已失效") {
		t.Fatal("demotion not detected")
	}
	var role int
	if err := env.db.Model(&models.User{}).Select("role").Where("username=?", "restore-owner").Scan(&role).Error; err != nil || role != 2 {
		t.Fatal("demotion overwritten")
	}
	if _, resp := env.postJSON(t, "/api/user/getInfo", member, "{}"); resp["code"] != float64(0) {
		t.Fatal("failed restore left the application blocked")
	}
}
