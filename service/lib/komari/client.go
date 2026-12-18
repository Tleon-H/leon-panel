// Package komari reads only the public node inventory and latest reports.
package komari

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	maxResponse     = 2 << 20
	refreshInterval = 20 * time.Second
)

// Client belongs to one router and one deployment. The cache never contains
// Panel credentials, raw RPC responses or caller-specific data.
type Client struct {
	origin  string
	http    *http.Client
	mu      sync.Mutex
	next    time.Time
	updated *time.Time
	nodes   map[string]node
	reports map[string]report
}

// New disables the integration unless the operator supplied a bare HTTPS origin.
func New(raw string) *Client {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
		(u.Path != "" && u.Path != "/") || u.RawPath != "" || strings.ContainsAny(raw, "?#\\") {
		return nil
	}
	return &Client{
		origin: "https://" + u.Host,
		http: &http.Client{
			Transport:     &http.Transport{IdleConnTimeout: time.Minute, MaxResponseHeaderBytes: 64 << 10},
			Timeout:       4 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// Do not propagate upstream bodies, error messages or URLs into Panel errors.
func readRPC[T any](c *Client, method string) map[string]T {
	body := `{"jsonrpc":"2.0","id":1,"method":"` + method + `","params":{}}`
	res, err := c.http.Post(c.origin+"/api/rpc2", "application/json", strings.NewReader(body))
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || res.ContentLength > maxResponse {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxResponse+1))
	if err != nil || len(data) > maxResponse {
		return nil
	}
	var envelope struct {
		Version string           `json:"jsonrpc"`
		ID      int              `json:"id"`
		Error   *json.RawMessage `json:"error"`
		Result  map[string]T     `json:"result"`
	}
	if json.Unmarshal(data, &envelope) != nil || envelope.Version != "2.0" || envelope.ID != 1 || envelope.Error != nil {
		return nil
	}
	return envelope.Result
}

// Overview coalesces callers, including failures. Refresh both together so a
// newly hidden node cannot linger in a longer-lived inventory cache.
func (c *Client) Overview() Overview {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !time.Now().Before(c.next) {
		nodes := make(chan map[string]node, 1)
		go func() { nodes <- readRPC[node](c, "common:getNodes") }()
		c.reports = readRPC[report](c, "common:getNodesLatestStatus")
		c.nodes = <-nodes
		now := time.Now()
		if c.nodes != nil && c.reports != nil {
			c.updated = &now
		}
		c.next = now.Add(refreshInterval)
	}
	return merge(c.origin, c.nodes, c.reports, c.updated, time.Now())
}
