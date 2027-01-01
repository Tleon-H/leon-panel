package loginguard

import (
	"context"
	"crypto/rand"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"leon-panel/global"
	"leon-panel/lib/iniConfig"

	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"
)

func TestDelayAndExpiry(t *testing.T) {
	now := time.Unix(123456, 0)
	m := newMemory(func() time.Time { return now })
	ctx := t.Context()
	who := identify(" User ", "192.0.2.1:123")
	if who != identify("user", "[::ffff:192.0.2.1]:456") {
		t.Fatal("peer or name normalization differs")
	}
	for n, want := range []time.Duration{0, 0, 0, 2, 4, 8, 16, 32, 60, 60, 60} {
		id := strconv.Itoa(n)
		if wait, err := m.acquire(ctx, who, id); err != nil || wait != 0 {
			t.Fatalf("attempt %d: %v %v", n, wait, err)
		}
		if err := m.finish(ctx, who, id, true, ""); err != nil {
			t.Fatal(err)
		}
		for range 5 {
			wait, err := m.acquire(ctx, who, "next")
			if err != nil || wait != want*time.Second {
				t.Fatalf("after %d: %v %v", n+1, wait, err)
			}
			if wait == 0 {
				_ = m.finish(ctx, who, "next", false, "")
			}
		}
		now = now.Add(want * time.Second)
	}
	now = now.Add(resetAfter)
	_, _ = m.acquire(ctx, who, "after")
	_ = m.finish(ctx, who, "after", true, "")
	if count, _ := m.counts(who, now); count.count != 1 {
		t.Fatal("expired failure retained")
	}
}

func TestAccountAcrossPeersAndBoundedHistory(t *testing.T) {
	now := time.Unix(100, 0)
	m := newMemory(func() time.Time { return now })
	ctx := t.Context()
	for n := range accountThreshold {
		who := identify("one", "192.0.2."+strconv.Itoa(n+1)+":80")
		if delay, _ := m.acquire(ctx, who, "id"); delay != 0 {
			t.Fatal("denied early")
		}
		_ = m.finish(ctx, who, "id", true, "")
	}
	if delay, _ := m.acquire(ctx, identify("ONE", "192.0.2.90:80"), "id"); delay != 2*time.Second {
		t.Fatal("account total lost")
	}
	for n := range maxEntries + 10 {
		who := identify(strconv.Itoa(n), "192.0.2.1:443")
		if delay, _ := m.acquire(ctx, who, "id"); delay != 0 {
			t.Fatal("shared proxy blocked unrelated account")
		}
		_ = m.finish(ctx, who, "id", true, "")
		m.confirmations.put(entry{key: who.pair, at: now})
	}
	if len(m.active) != 0 || len(m.failures.byKey) != maxEntries || len(m.confirmations.byKey) != maxEntries {
		t.Fatal("state outside bounds")
	}
}

func testClock(t *testing.T) *time.Time {
	t.Helper()
	old, cfg := local, global.Config
	t.Cleanup(func() { local, global.Config = old, cfg })
	now := time.Unix(100, 0)
	local = newMemory(func() time.Time { return now })
	global.Config = nil
	return &now
}

func request(t *testing.T, username, forwarded string) (*Attempt, *httptest.ResponseRecorder) {
	t.Helper()
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("POST", "/api/login", nil)
	c.Request.Header.Set("X-Forwarded-For", forwarded)
	c.Request.Header.Set("X-Real-IP", forwarded)
	a, ok := Begin(c, username)
	if ok != (a != nil) {
		t.Fatal("inconsistent admission")
	}
	return a, w
}

func TestBusinessOutcomesAndSessionBoundConfirmation(t *testing.T) {
	now := testClock(t)
	ctx := t.Context()
	for range 10 {
		a, _ := request(t, "example", "")
		a.Close() // Storage errors must not be counted as password failures.
	}
	for n := range peerThreshold {
		a, _ := request(t, "example", "192.0.2."+strconv.Itoa(n))
		a.Fail()
		a.Close()
	}
	if a, w := request(t, "Example", "203.0.113.1"); a != nil || w.Code != 200 ||
		!strings.Contains(w.Body.String(), `"code":-1`) || strings.Contains(w.Body.String(), "Example") || w.Header().Get("Retry-After") != "2" {
		t.Fatal("expected uniform business denial")
	}
	*now = now.Add(2 * time.Second)
	token := rand.Text()
	a, _ := request(t, "example", "")
	*now = now.Add(time.Second)
	a.Success(1, token)
	a.Close()
	if len(local.failures.byKey) != 0 || len(local.active) != 0 {
		t.Fatal("successful sign-in failed to clear state")
	}
	for _, test := range []struct {
		uid   uint
		token string
		ok    bool
	}{{1, token, true}, {2, token, false}, {1, rand.Text(), false}, {1, "", false}, {0, token, false}} {
		if ok, err := Recent(ctx, test.uid, test.token); err != nil || ok != test.ok {
			t.Fatal("confirmation bound to wrong session")
		}
	}
	*now = now.Add(recentWindow - time.Second)
	if ok, _ := Recent(ctx, 1, token); ok {
		t.Fatal("confirmation extended by read or late completion")
	}
}

func TestConcurrentAdmissionAndRelease(t *testing.T) {
	testClock(t)
	var wg sync.WaitGroup
	admitted := make(chan *Attempt, 16)
	for range cap(admitted) {
		wg.Go(func() {
			if a, _ := request(t, "same", ""); a != nil {
				admitted <- a
			}
		})
	}
	wg.Wait()
	if len(admitted) != perAccount {
		t.Fatalf("got %d reservations", len(admitted))
	}
	for i := range maxConcurrent - perAccount {
		a, _ := request(t, strconv.Itoa(i), "")
		if a == nil {
			t.Fatal("other user denied early")
		}
		admitted <- a
	}
	if a, _ := request(t, "overflow", ""); a != nil {
		t.Fatal("exceeded process budget")
	}
	close(admitted)
	for a := range admitted {
		wg.Go(a.Close)
		wg.Go(a.Close)
	}
	wg.Wait()
	if len(slots) != 0 || len(local.active) != 0 {
		t.Fatal("reservation leaked")
	}
}

func TestConfiguredRedisUnavailableDenies(t *testing.T) {
	testClock(t)
	file := filepath.Join(t.TempDir(), "app.ini")
	if err := os.WriteFile(file, []byte("[base]\ncache_drive=redis\n"), 0600); err != nil {
		t.Fatal(err)
	}
	global.Config = iniConfig.NewIniConfig(file)
	if a, _ := request(t, "example", ""); a != nil {
		t.Fatal("silently fell back to local protection")
	}
	if ok, err := Recent(t.Context(), 1, rand.Text()); ok || err == nil {
		t.Fatal("missing store treated as confirmation")
	}
}

func TestSharedRedis(t *testing.T) {
	addr := os.Getenv("LEON_TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("requires isolated Redis")
	}
	prefix := "leon_guard_test:" + rand.Text() + ":" + sharedNamespace
	client := func() shared {
		options := &redis.Options{Addr: addr, Password: os.Getenv("LEON_TEST_REDIS_PASSWORD")}
		if filepath.IsAbs(addr) {
			options.Network = "unix"
		}
		r := redis.NewClient(options)
		t.Cleanup(func() { _ = r.Close() })
		return shared{r, prefix}
	}
	first, second := client(), client()
	ctx := context.Background()
	who := identify("shared", "192.0.2.1:123")
	cleanup := func(keys []string) {
		t.Helper()
		for _, k := range keys {
			if err := first.client.Set(ctx, k, "{}", time.Millisecond).Err(); err != nil {
				t.Error("cleanup failed")
			}
		}
	}
	t.Cleanup(func() { cleanup(first.keys(who, "")) })
	for i := range perAccount {
		if wait, err := first.acquire(ctx, who, strconv.Itoa(i)); err != nil || wait != 0 {
			t.Fatalf("acquire: %v %v", wait, err)
		}
	}
	if wait, err := second.acquire(ctx, who, "busy"); err != nil || wait == 0 {
		t.Fatal("parallel limit not shared")
	}
	for i := range perAccount {
		if err := second.finish(ctx, who, strconv.Itoa(i), true, ""); err != nil {
			t.Fatal(err)
		}
	}
	for i := perAccount; i < peerThreshold; i++ {
		id := strconv.Itoa(i)
		if wait, err := first.acquire(ctx, who, id); err != nil || wait != 0 {
			t.Fatalf("early cooldown: %v %v", wait, err)
		}
		for range 2 {
			if err := second.finish(ctx, who, id, true, ""); err != nil {
				t.Fatal(err)
			}
		}
	}
	if wait, err := first.acquire(ctx, who, "later"); err != nil || wait <= 0 || wait > 2*time.Second {
		t.Fatalf("cooldown: %v %v", wait, err)
	}
	another := identify("shared", "192.0.2.2:123")
	if wait, err := first.acquire(ctx, another, "other"); err != nil || wait != 0 {
		t.Fatalf("different peer: %v %v", wait, err)
	}
	key := marker(1, rand.Text())
	t.Cleanup(func() { cleanup(first.keys(another, key)) })
	if err := first.finish(ctx, another, "other", false, key); err != nil {
		t.Fatal(err)
	}
	if ok, err := second.recent(ctx, key); err != nil || !ok {
		t.Fatalf("confirmation not shared: %v", err)
	}
	if wait, err := second.acquire(ctx, who, "reset"); err != nil || wait != 0 {
		t.Fatal("success did not reset other peer")
	}
}
