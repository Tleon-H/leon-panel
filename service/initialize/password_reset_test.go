package initialize_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"flag"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"leon-panel/global"
	"leon-panel/initialize"
	"leon-panel/lib/credential"
	"leon-panel/router"
)

// Both child processes use the real startup and CLI paths. Keep all globals,
// credentials, CLI output and files confined to this test's temporary root.
func TestRunningServerAcceptsLocalPasswordReset(t *testing.T) {
	const key = "LEON_TEST_RESET_ROOT"
	dir := os.Getenv(key)
	if dir == "" {
		root := t.TempDir()
		ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestRunningServerAcceptsLocalPasswordReset$")
		cmd.Dir = root
		cmd.Env = append(os.Environ(), key+"="+root)
		if err := cmd.Run(); err != nil {
			t.Fatalf("running server / reset CLI integration failed: %v", err)
		}
		return
	}
	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	here, err := os.Stat(wd)
	if err != nil {
		t.Fatal(err)
	}
	isolated, err := os.Stat(dir)
	if err != nil || !os.SameFile(here, isolated) {
		t.Fatal("invalid test directory")
	}
	flag.CommandLine = flag.NewFlagSet("leon-panel", flag.ExitOnError)
	os.Args = os.Args[:1]
	global.ISDOCKER = "docker"
	global.RUNCODE = "release"
	if os.Getenv("LEON_TEST_RESET_CLI") == "1" {
		os.Args = append(os.Args, "-password-reset")
		initialize.InitApp()
		t.Fatal("CLI returned without exiting")
	}
	if err := initialize.InitApp(); err != nil {
		t.Fatal("startup failed")
	}
	engine := router.NewEngine("web", "./uploads")
	code := func() string {
		files, err := filepath.Glob(filepath.Join(credential.SetupDir, "*.txt"))
		if err != nil || len(files) != 1 {
			t.Fatal("expected one setup file")
		}
		body, err := os.ReadFile(files[0])
		if err != nil {
			t.Fatal(err)
		}
		first, _, _ := strings.Cut(string(body), "\n")
		return first
	}
	post := func(path, token string, payload map[string]any, want int) string {
		body, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/"+path, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("token", token)
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		var result struct {
			Code int
			Data struct{ Token string }
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || result.Code != want {
			t.Fatalf("%s: code %d, want %d", path, result.Code, want)
		}
		return result.Data.Token
	}
	const name = "admin@leon.local"
	first, secret := code(), rand.Text()
	remember := post("login", "", map[string]any{"username": name, "password": first, "newPassword": secret, "remember": true}, 0)
	temporary := post("login", "", map[string]any{"username": name, "password": secret, "remember": false}, 0)
	post("user/getInfo", temporary, nil, 0)
	post("user/getInfo", remember, nil, 0)

	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	reset := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestRunningServerAcceptsLocalPasswordReset$")
	reset.Env = append(os.Environ(), "LEON_TEST_RESET_CLI=1")
	out, err := reset.CombinedOutput()
	if err != nil {
		t.Fatal("reset CLI failed")
	}
	next := code()
	for _, value := range []string{first, secret, next, temporary, remember} {
		if bytes.Contains(out, []byte(value)) {
			t.Fatal("credential in CLI output")
		}
	}
	post("user/getInfo", temporary, nil, 1001)
	post("user/getInfo", remember, nil, 1001)
	post("login", "", map[string]any{"username": name, "password": next, "newPassword": rand.Text(), "remember": true}, 0)
}
