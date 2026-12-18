package komari

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestTrustedOrigin(t *testing.T) {
	for _, v := range []string{"", "http://example.test", "https://", "https://name@example.test", "https://example.test/a", "https://example.test/?key", "https://example.test#x", "https://example.test/%2f"} {
		if New(v) != nil {
			t.Error("accepted invalid origin")
		}
	}
	if c := New("https://example.test:443/"); c == nil || c.origin != "https://example.test:443" {
		t.Fatal("valid origin rejected")
	}
}

func mockClient(t *testing.T, h http.HandlerFunc) *Client {
	t.Helper()
	server := httptest.NewTLSServer(h)
	t.Cleanup(server.Close)
	c := New(server.URL)
	c.http.Transport = server.Client().Transport
	return c
}

func TestRPCAndCoalescing(t *testing.T) {
	var inventory, status atomic.Int32
	var failed atomic.Bool
	c := mockClient(t, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Method string
			Params map[string]any
		}
		if r.Method != "POST" || r.URL.RequestURI() != "/api/rpc2" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" || r.Header.Get("token") != "" || json.NewDecoder(r.Body).Decode(&req) != nil || len(req.Params) > 0 {
			t.Error("unexpected request")
			return
		}
		switch req.Method {
		case "common:getNodes":
			inventory.Add(1)
			fmt.Fprint(w, `{"jsonrpc":"2.0","id":1,"result":{"uuid-a":{"uuid":"uuid-a","name":"Sample","remark":"private","token":"sensitive","ipv4":"ip"},"uuid-b":{"uuid":"uuid-b","name":"Secret","hidden":true}}}`)
		case "common:getNodesLatestStatus":
			status.Add(1)
			if failed.Load() {
				fmt.Fprint(w, `{"jsonrpc":"2.0","id":1,"error":{"code":1,"message":"private"}}`)
				return
			}
			fmt.Fprintf(w, `{"jsonrpc":"2.0","id":1,"result":{"uuid-a":{"client":"uuid-a","online":true,"cpu":12.3,"ram":2,"ram_total":8,"disk":4,"disk_total":10,"time":%q}}}`, time.Now().Format(time.RFC3339))
		default:
			t.Error("unexpected RPC")
		}
	})
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() {
			got := c.Overview()
			if got.Unavailable || len(got.Nodes) != 1 || got.Updated == nil {
				t.Error("missing data")
				return
			}
			n := got.Nodes[0]
			if n.Online == nil || !*n.Online || *n.CPU != 12.3 || *n.Memory != 25 || *n.Disk != 40 {
				t.Error("metrics")
			}
			data, _ := json.Marshal(got)
			for _, bad := range []string{"uuid", "private", "sensitive", "Secret", "token", "ipv4", "remark"} {
				if strings.Contains(string(data), bad) {
					t.Error("non-allowlisted field")
				}
			}
		})
	}
	wg.Wait()
	if inventory.Load() != 1 || status.Load() != 1 {
		t.Fatal("cache miss")
	}
	failed.Store(true)
	c.next = time.Time{}
	got := c.Overview()
	if !got.Unavailable || got.Nodes[0].Online != nil || got.Updated == nil || !got.Updated.Equal(*c.Overview().Updated) || inventory.Load() != 2 || status.Load() != 2 {
		t.Error("failure must return unknown with last successful update and coalesce retries")
	}
}

func TestRPCFailure(t *testing.T) {
	var followed atomic.Bool
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { followed.Store(true) }))
	defer target.Close()
	for name, h := range map[string]http.HandlerFunc{
		"redirect": func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, target.URL, 307) },
		"oversize": func(w http.ResponseWriter, r *http.Request) {
			fmt.Fprint(w, `{"jsonrpc":"2.0","id":1,"result":{}}`+strings.Repeat(" ", maxResponse))
		},
		"timeout": func(w http.ResponseWriter, r *http.Request) { time.Sleep(90 * time.Millisecond) },
		"null":    func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, `{"jsonrpc":"2.0","id":1,"result":null}`) },
		"status":  func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) },
	} {
		t.Run(name, func(t *testing.T) {
			c := mockClient(t, h)
			if name == "timeout" {
				c.http.Timeout = 25 * time.Millisecond
			}
			got := c.Overview()
			if !got.Unavailable || got.Updated != nil || len(got.Nodes) != 0 || followed.Load() {
				t.Fatal("failure not contained")
			}
		})
	}
}

func TestFailureAndRecovery(t *testing.T) {
	for _, method := range []string{"common:getNodes", "common:getNodesLatestStatus"} {
		for _, failure := range []string{"timeout", "error"} {
			t.Run(method+"/"+failure, func(t *testing.T) {
				var broken atomic.Bool
				c := mockClient(t, func(w http.ResponseWriter, r *http.Request) {
					var rpc struct{ Method string }
					_ = json.NewDecoder(r.Body).Decode(&rpc)
					if broken.Load() && rpc.Method == method {
						if failure == "timeout" {
							io.Copy(io.Discard, r.Body)
							<-r.Context().Done()
							return
						}
						fmt.Fprint(w, `{"jsonrpc":"2.0","id":1,"error":{"code":1}}`)
						return
					}
					if rpc.Method == "common:getNodes" {
						fmt.Fprint(w, `{"jsonrpc":"2.0","id":1,"result":{"x":{"uuid":"x","name":"Sample"}}}`)
					} else {
						fmt.Fprintf(w, `{"jsonrpc":"2.0","id":1,"result":{"x":{"client":"x","online":true,"time":%q}}}`, time.Now().Format(time.RFC3339))
					}
				})
				c.http.Timeout = 300 * time.Millisecond
				var last *time.Time
				for _, fail := range []bool{true, false, true, false} {
					broken.Store(fail)
					c.next = time.Time{}
					o := c.Overview()
					if fail {
						if !o.Unavailable || o.Updated != last {
							t.Fatal("lost last successful update")
						}
						if method == "common:getNodesLatestStatus" && (len(o.Nodes) != 1 || o.Nodes[0].Online != nil) {
							t.Fatal("missing status must be unknown")
						}
						if method == "common:getNodes" && len(o.Nodes) != 0 {
							t.Fatal("must not serve stale inventory")
						}
					} else {
						if o.Unavailable || o.Updated == nil || len(o.Nodes) != 1 || o.Nodes[0].Online == nil || !*o.Nodes[0].Online {
							t.Fatal("recovery failed")
						}
						last = o.Updated
					}
				}
			})
		}
	}
}

func TestMerge(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, size := range []int{0, 1, 12} {
		nodes := map[string]node{}
		reports := map[string]report{}
		for i := range size {
			id := fmt.Sprint(i)
			nodes[id] = node{UUID: id, Name: id}
			reports[id] = report{Client: id, Time: now.Format(time.RFC3339), Online: json.RawMessage("true")}
		}
		got := merge("", nodes, reports, &now, now)
		if got.Unavailable || len(got.Nodes) != size {
			t.Fatal("inventory size")
		}
		for _, n := range got.Nodes {
			if n.Online == nil || !*n.Online {
				t.Error("expected online")
			}
		}
	}
	nodes := map[string]node{}
	reports := map[string]report{}
	for _, id := range []string{"normal", "offline", "missing", "invalid", "stale", "mismatch", "future", "noTime", "null"} {
		nodes[id] = node{UUID: id, Name: id}
		if id == "missing" {
			continue
		}
		r := report{Client: id, Time: now.Format(time.RFC3339), Online: json.RawMessage("true")}
		switch id {
		case "offline":
			r.Online = json.RawMessage("false")
		case "invalid":
			r.Online = json.RawMessage(`"false"`)
		case "stale":
			r.Time = now.Add(-121 * time.Second).Format(time.RFC3339)
			r.Online = json.RawMessage("false")
		case "mismatch":
			r.Client = "offline"
		case "future":
			r.Time = now.Add(time.Hour).Format(time.RFC3339)
		case "noTime":
			r.Time = ""
		case "null":
			r.Online = json.RawMessage("null")
		}
		reports[id] = r
	}
	got := merge("", nodes, reports, &now, now)
	if len(got.Nodes) != 9 || got.Nodes[0].Name != "offline" || *got.Nodes[0].Online || got.Nodes[8].Name != "normal" {
		t.Fatal("order")
	}
	for _, n := range got.Nodes[1:8] {
		if n.Online != nil || n.Name == "stale" && n.Reported == nil {
			t.Errorf("not unknown: %s", n.Name)
		}
	}
}

func TestExpiry(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		stamp string
		auto  bool
		want  string
	}{
		{"", false, ""}, {"0001-01-01T00:00:00Z", false, ""}, {"bad", false, ""},
		{"2026-01-01T07:59:59+08:00", false, "expired"}, {"2026-01-01T00:00:00Z", true, "expired"},
		{"2026-01-08T08:00:00+08:00", false, "soon"}, {"2026-01-08T08:00:01+08:00", false, ""},
		{"2026-01-07T00:00:00Z", true, ""},
	} {
		n := node{UUID: "x", Expires: tc.stamp, AutoRenew: tc.auto}
		if got := merge("", map[string]node{"x": n}, nil, nil, now).Nodes[0].Expiry; got != tc.want {
			t.Errorf("%s: %s", tc.stamp, got)
		}
	}
}
