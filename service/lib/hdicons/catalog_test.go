package hdicons

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func makeSamplePNG(t *testing.T, sz int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, sz, sz))
	img.SetNRGBA(0, 0, color.NRGBA{R: 14, G: 165, B: 233, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestCatalogService_FallbackDegradationAndDiskCache(t *testing.T) {
	var primarySelfhstHits atomic.Int32
	selfhstJSON := `[
		{"Name":"Proxmox VE","Reference":"proxmox","SVG":"Yes","PNG":"Yes","WebP":"No","Light":"Yes","Dark":"Yes","Tags":"virtualization,hypervisor"},
		{"Name":"Bad Slug","Reference":"../evil","SVG":"Yes","PNG":"No","WebP":"No","Light":"No","Dark":"No","Tags":"bad"}
	]`
	dashboardJSON := `{
		"github": {"base":"svg","aliases":["gh"],"categories":["dev"],"colors":{"light":"github-light","dark":"github-dark"}},
		"proxmox-helper": {"base":"png","aliases":["pve-scripts"],"categories":["homelab"]}
	}`

	primary := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/selfhst/index.json" {
			primarySelfhstHits.Add(1)
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		if r.URL.Path == "/dashboard/metadata.json" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(dashboardJSON))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer primary.Close()

	fallback := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/selfhst/index.json" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(selfhstJSON))
			return
		}
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer fallback.Close()

	cachePath := filepath.Join(t.TempDir(), "catalog.json")
	svc := NewCatalogService(Config{
		SelfhstIndexPrimary:    primary.URL + "/selfhst/index.json",
		SelfhstIndexFallback:   fallback.URL + "/selfhst/index.json",
		DashboardIndexPrimary:  primary.URL + "/dashboard/metadata.json",
		DashboardIndexFallback: fallback.URL + "/dashboard/metadata.json",
		DiskCachePath:          cachePath,
		CacheTTL:               24 * time.Hour,
		HTTPTimeout:            2 * time.Second,
	})

	res := svc.Search(context.Background(), SearchParams{Query: "proxmox", Source: SourceAll, Limit: 10})
	if res.Degraded {
		t.Fatalf("expected non-degraded when fallback succeeds, warnings=%v", res.Warnings)
	}
	if primarySelfhstHits.Load() != 1 {
		t.Fatalf("expected primary selfhst attempt once, got %d", primarySelfhstHits.Load())
	}
	if len(res.Items) != 2 {
		t.Fatalf("expected 2 valid proxmox matches (invalid ../evil skipped), got %+v", res.Items)
	}
	// Exact SVG match (proxmox) must rank ahead of prefix PNG match (proxmox-helper).
	if res.Items[0].Slug != "proxmox" || res.Items[0].PreferredFormat != FormatSVG {
		t.Fatalf("expected exact SVG proxmox first, got %+v", res.Items[0])
	}

	// Second instance with dead upstreams loads from disk cache.
	dead := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer dead.Close()

	svcCached := NewCatalogService(Config{
		SelfhstIndexPrimary:    dead.URL + "/s.json",
		SelfhstIndexFallback:   dead.URL + "/s2.json",
		DashboardIndexPrimary:  dead.URL + "/d.json",
		DashboardIndexFallback: dead.URL + "/d2.json",
		DiskCachePath:          cachePath,
		CacheTTL:               24 * time.Hour,
		HTTPTimeout:            time.Second,
	})
	cachedRes := svcCached.Search(context.Background(), SearchParams{Query: "gh", Limit: 5})
	if len(cachedRes.Items) != 1 || cachedRes.Items[0].Slug != "github" {
		t.Fatalf("expected alias lookup 'gh' -> github from disk cache, got %+v", cachedRes)
	}

	// Partial outage: selfhst fails on both primary & fallback, dashboard succeeds -> degraded partial result.
	partialSvc := NewCatalogService(Config{
		SelfhstIndexPrimary:    dead.URL + "/s.json",
		SelfhstIndexFallback:   dead.URL + "/s2.json",
		DashboardIndexPrimary:  primary.URL + "/dashboard/metadata.json",
		DashboardIndexFallback: dead.URL + "/d2.json",
		DiskCachePath:          filepath.Join(t.TempDir(), "partial.json"),
		HTTPTimeout:            time.Second,
	})
	pRes := partialSvc.Search(context.Background(), SearchParams{Query: "github", Limit: 5})
	if !pRes.Degraded || len(pRes.Warnings) == 0 || len(pRes.Items) != 1 {
		t.Fatalf("expected degraded partial result with warning and github item, got %+v", pRes)
	}
}

func TestSearchRankingAndURLMatching(t *testing.T) {
	selfhstJSON := `[
		{"Name":"Docker","Reference":"docker","SVG":"Yes","PNG":"Yes","WebP":"No","Tags":"container"},
		{"Name":"Docker Compose","Reference":"docker-compose","SVG":"Yes","PNG":"Yes","WebP":"No","Tags":"container"},
		{"Name":"My Docker","Reference":"my-docker","SVG":"No","PNG":"Yes","WebP":"No","Tags":"tools"},
		{"Name":"Portainer","Reference":"portainer","SVG":"Yes","PNG":"Yes","WebP":"No","Tags":"docker"},
		{"Name":"Proxmox","Reference":"proxmox","SVG":"Yes","PNG":"Yes","WebP":"No","Tags":"vm"}
	]`
	dashboardJSON := `{
		"docker": {"base":"png","aliases":["moby"],"categories":["container"]}
	}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "index.json") {
			_, _ = w.Write([]byte(selfhstJSON))
		} else {
			_, _ = w.Write([]byte(dashboardJSON))
		}
	}))
	defer srv.Close()

	svc := NewCatalogService(Config{
		SelfhstIndexPrimary:    srv.URL + "/index.json",
		SelfhstIndexFallback:   srv.URL + "/index.json",
		DashboardIndexPrimary:  srv.URL + "/metadata.json",
		DashboardIndexFallback: srv.URL + "/metadata.json",
		DiskCachePath:          filepath.Join(t.TempDir(), "rank.json"),
	})

	res := svc.Search(context.Background(), SearchParams{Query: "docker", Limit: 10})
	if len(res.Items) < 4 {
		t.Fatalf("expected at least 4 docker results, got %+v", res.Items)
	}
	// Exact SVG (selfhst docker) > Exact PNG (dashboard docker) > Prefix (docker-compose) > Tag/Alias (portainer) > Substring (my-docker)
	if res.Items[0].Source != SourceSelfhst || res.Items[0].Slug != "docker" {
		t.Fatalf("expected exact SVG selfhst docker first, got %+v", res.Items[0])
	}
	if res.Items[1].Source != SourceDashboardIcons || res.Items[1].Slug != "docker" {
		t.Fatalf("expected exact PNG dashboard docker second, got %+v", res.Items[1])
	}
	if res.Items[2].Slug != "docker-compose" {
		t.Fatalf("expected prefix docker-compose third, got %+v", res.Items[2])
	}
	if res.Items[3].Slug != "portainer" {
		t.Fatalf("expected tag match portainer ahead of substring my-docker, got %+v", res.Items[3])
	}

	urlRes := svc.Search(context.Background(), SearchParams{URL: "https://pve.home.arpa:8006/login", Limit: 5})
	if len(urlRes.Items) == 0 || urlRes.Items[0].Slug != "proxmox" {
		t.Fatalf("expected URL hint pve.home.arpa -> proxmox, got %+v", urlRes)
	}
}

func TestFetchIcon_AllowlistSafetySizeAndSVGValidation(t *testing.T) {
	goodSVG := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="12"/></svg>`
	evilSVG := `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`
	bigPNG := append(makeSamplePNG(t, 64), bytes.Repeat([]byte{0}, (2<<20)+64)...)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/svg/proxmox-light.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write([]byte(goodSVG))
		case "/svg/evil.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write([]byte(evilSVG))
		case "/png/huge.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(bigPNG)
		case "/svg/redir.svg":
			http.Redirect(w, r, "https://evil.example.com/x.svg", http.StatusFound)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	svc := NewCatalogService(Config{
		SelfhstAssetPrimary:    srv.URL,
		SelfhstAssetFallback:   srv.URL,
		DashboardAssetPrimary:  srv.URL,
		DashboardAssetFallback: srv.URL,
		DiskCachePath:          filepath.Join(t.TempDir(), "fetch.json"),
	})

	// Reject disallowed parameters before any network call.
	invalidCases := []SaveIconParams{
		{Source: "custom", Slug: "proxmox", Format: "svg"},
		{Source: SourceSelfhst, Slug: "../secret", Format: "svg"},
		{Source: SourceSelfhst, Slug: "https://evil.com/a.svg", Format: "svg"},
		{Source: SourceSelfhst, Slug: "Proxmox", Format: "svg"},
		{Source: SourceSelfhst, Slug: "proxmox", Format: "ico"},
		{Source: SourceSelfhst, Slug: "proxmox", Format: "svg", Variant: "dark/../../evil"},
	}
	for _, tc := range invalidCases {
		if _, err := svc.FetchIcon(context.Background(), tc); err == nil {
			t.Fatalf("expected invalid params %+v to be rejected", tc)
		}
	}

	// Valid fetch succeeds.
	fetched, err := svc.FetchIcon(context.Background(), SaveIconParams{
		Source:  SourceSelfhst,
		Slug:    "proxmox",
		Format:  FormatSVG,
		Variant: VariantLight,
	})
	if err != nil || !fetched.IsVector || fetched.Ext != ".svg" {
		t.Fatalf("expected valid svg fetch, got %+v err=%v", fetched, err)
	}

	// Dangerous SVG rejected.
	if _, err := svc.FetchIcon(context.Background(), SaveIconParams{
		Source: SourceSelfhst, Slug: "evil", Format: FormatSVG,
	}); err == nil {
		t.Fatal("expected malicious SVG to be rejected")
	}

	// Oversized file > 2 MB rejected.
	if _, err := svc.FetchIcon(context.Background(), SaveIconParams{
		Source: SourceSelfhst, Slug: "huge", Format: FormatPNG,
	}); err == nil {
		t.Fatal("expected >2MB PNG to be rejected")
	}

	// External redirect rejected.
	if _, err := svc.FetchIcon(context.Background(), SaveIconParams{
		Source: SourceSelfhst, Slug: "redir", Format: FormatSVG,
	}); err == nil {
		t.Fatal("expected off-allowlist redirect to be rejected")
	}
}
