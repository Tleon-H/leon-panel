package siteFavicon

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func makePNG(t *testing.T, w, h int, shade uint8) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: shade, G: uint8((x + int(shade)) % 255), B: uint8((y + 40) % 255), A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeGIF(t *testing.T, w, h int) []byte {
	t.Helper()
	pal := color.Palette{color.RGBA{0, 0, 0, 255}, color.RGBA{255, 255, 255, 255}}
	img := image.NewPaletted(image.Rect(0, 0, w, h), pal)
	var buf bytes.Buffer
	if err := gif.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeWebPVP8X(w, h int) []byte {
	buf := make([]byte, 30)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], uint32(len(buf)-8))
	copy(buf[8:12], "WEBP")
	copy(buf[12:16], "VP8X")
	binary.LittleEndian.PutUint32(buf[16:20], 10)
	wm := uint32(w - 1)
	hm := uint32(h - 1)
	buf[24] = byte(wm)
	buf[25] = byte(wm >> 8)
	buf[26] = byte(wm >> 16)
	buf[27] = byte(hm)
	buf[28] = byte(hm >> 8)
	buf[29] = byte(hm >> 16)
	return buf
}

func makeWebPVP8L(w, h int) []byte {
	buf := make([]byte, 25)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], uint32(len(buf)-8))
	copy(buf[8:12], "WEBP")
	copy(buf[12:16], "VP8L")
	binary.LittleEndian.PutUint32(buf[16:20], 5)
	buf[20] = 0x2f
	bits := uint32(w-1) | (uint32(h-1) << 14)
	binary.LittleEndian.PutUint32(buf[21:25], bits)
	return buf
}

func makeWebPVP8(w, h int) []byte {
	buf := make([]byte, 30)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], uint32(len(buf)-8))
	copy(buf[8:12], "WEBP")
	copy(buf[12:16], "VP8 ")
	binary.LittleEndian.PutUint32(buf[16:20], 10)
	buf[23] = 0x9d
	buf[24] = 0x01
	buf[25] = 0x2a
	binary.LittleEndian.PutUint16(buf[26:28], uint16(w))
	binary.LittleEndian.PutUint16(buf[28:30], uint16(h))
	return buf
}

func makeMultiFrameICO(png512 []byte) []byte {
	headerLen := 6 + 3*16
	out := make([]byte, headerLen)
	binary.LittleEndian.PutUint16(out[2:4], 1)
	binary.LittleEndian.PutUint16(out[4:6], 3)

	// Entry 0: 16x16
	off0 := 6
	out[off0] = 16
	out[off0+1] = 16

	// Entry 1: 256x256 (0, 0)
	off1 := 6 + 16
	out[off1] = 0
	out[off1+1] = 0

	// Entry 2: embedded 512x512 PNG
	off2 := 6 + 32
	out[off2] = 0
	out[off2+1] = 0
	binary.LittleEndian.PutUint32(out[off2+8:off2+12], uint32(len(png512)))
	binary.LittleEndian.PutUint32(out[off2+12:off2+16], uint32(headerLen))

	return append(out, png512...)
}

func TestInspectAndSanitizeIcon_DimensionsAndFormats(t *testing.T) {
	png256 := makePNG(t, 256, 256, 10)
	insp, err := InspectAndSanitizeIcon(png256, "image/png", "")
	if err != nil || insp.Format != "png" || insp.Width != 256 || insp.Height != 256 || insp.Quality != QualityHD {
		t.Fatalf("unexpected PNG inspection: insp=%+v err=%v", insp, err)
	}

	jpg80 := makeJPEG(t, 80, 80)
	insp, err = InspectAndSanitizeIcon(jpg80, "image/jpeg", "")
	if err != nil || insp.Format != "jpg" || insp.Width != 80 || insp.Height != 80 || insp.Quality != QualityStandard {
		t.Fatalf("unexpected JPEG inspection: insp=%+v err=%v", insp, err)
	}

	gif32 := makeGIF(t, 32, 32)
	insp, err = InspectAndSanitizeIcon(gif32, "image/gif", "")
	if err != nil || insp.Format != "gif" || insp.Width != 32 || insp.Height != 32 || insp.Quality != QualityLow {
		t.Fatalf("unexpected GIF inspection: insp=%+v err=%v", insp, err)
	}

	for name, blob := range map[string][]byte{
		"vp8x": makeWebPVP8X(192, 192),
		"vp8l": makeWebPVP8L(128, 96),
		"vp8":  makeWebPVP8(64, 64),
	} {
		wInsp, wErr := InspectAndSanitizeIcon(blob, "image/webp", "")
		if wErr != nil || wInsp.Format != "webp" {
			t.Fatalf("%s failed: %+v err=%v", name, wInsp, wErr)
		}
		if name == "vp8x" && (wInsp.Width != 192 || wInsp.Height != 192 || wInsp.Quality != QualityHD) {
			t.Fatalf("vp8x mismatch: %+v", wInsp)
		}
		if name == "vp8l" && (wInsp.Width != 128 || wInsp.Height != 96 || wInsp.Quality != QualityHD) {
			t.Fatalf("vp8l mismatch: %+v", wInsp)
		}
		if name == "vp8" && (wInsp.Width != 64 || wInsp.Height != 64 || wInsp.Quality != QualityStandard) {
			t.Fatalf("vp8 mismatch: %+v", wInsp)
		}
	}

	ico := makeMultiFrameICO(makePNG(t, 512, 512, 42))
	insp, err = InspectAndSanitizeIcon(ico, "image/x-icon", "")
	if err != nil || insp.Format != "ico" || insp.Width != 512 || insp.Height != 512 || insp.Quality != QualityHD {
		t.Fatalf("expected largest embedded ICO frame 512x512, got %+v err=%v", insp, err)
	}

	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="#0ea5e9"/></svg>`)
	insp, err = InspectAndSanitizeIcon(svg, "image/svg+xml", "")
	if err != nil || !insp.IsVector || insp.Quality != QualityVector || insp.Width != 64 || insp.Height != 64 {
		t.Fatalf("unexpected SVG inspection: %+v err=%v", insp, err)
	}
}

func TestValidateAndSanitizeSVG_RejectsDangerousContent(t *testing.T) {
	badSVGs := map[string]string{
		"script":        `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
		"onload":        `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><circle r="4"/></svg>`,
		"onclick":       `<svg xmlns="http://www.w3.org/2000/svg"><rect onclick="evil()" width="4" height="4"/></svg>`,
		"javascript":    `<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><circle r="4"/></a></svg>`,
		"encoded-js":    `<svg xmlns="http://www.w3.org/2000/svg"><a href="&#106;avascript:alert(1)"><circle r="4"/></a></svg>`,
		"foreignObject": `<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>xss</div></foreignObject></svg>`,
		"entity":        `<!DOCTYPE svg [<!ENTITY xxe "boom">]><svg xmlns="http://www.w3.org/2000/svg"><text>&xxe;</text></svg>`,
		"animate-href":  `<svg xmlns="http://www.w3.org/2000/svg"><animate attributeName="href" to="javascript:alert(1)"/></svg>`,
		"style-import":  `<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(https://evil.example/a.css);</style></svg>`,
		"external-href": `<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/track.png"/></svg>`,
	}
	for name, payload := range badSVGs {
		if _, err := InspectAndSanitizeIcon([]byte(payload), "image/svg+xml", ""); err == nil {
			t.Fatalf("expected unsafe SVG %q to be rejected", name)
		}
	}
}

func TestDiscoverSiteIcons_ManifestRelativeURLRankingAndSHA256Dedup(t *testing.T) {
	png16 := makePNG(t, 16, 16, 1)
	png256 := makePNG(t, 256, 256, 99)
	svgLogo := []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="24"/></svg>`)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(`<!doctype html><html><head>
				<title>My NAS Portal</title>
				<link rel="icon" sizes="16x16" href="/small.png">
				<link rel="manifest" href="/static/app/site.webmanifest">
				<meta name="msapplication-TileImage" content="/tile-dup.png">
			</head><body></body></html>`))
		case "/static/app/site.webmanifest":
			w.Header().Set("Content-Type", "application/manifest+json")
			_, _ = w.Write([]byte(`{
				"name": "Synology DSM",
				"short_name": "DSM",
				"icons": [
					{"src": "../icons/logo-256.png", "sizes": "256x256", "type": "image/png"}
				]
			}`))
		case "/small.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(png16)
		case "/static/icons/logo-256.png", "/tile-dup.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(png256)
		case "/favicon.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write(svgLogo)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	store := NewCandidateStore(time.Minute, 16, 8, 8<<20, 2<<20)
	res, err := DiscoverSiteIcons(context.Background(), DiscoverSiteIconsOptions{
		RawURL: srv.URL,
		UserID: 7,
		Store:  store,
		Limit:  8,
	})
	if err != nil {
		t.Fatalf("DiscoverSiteIcons failed: %v", err)
	}
	if res.PageTitle != "My NAS Portal" {
		t.Fatalf("unexpected page title: %q", res.PageTitle)
	}
	// Expect exactly 3 unique site icons (svg, 256px manifest/tile deduplicated, 16px).
	if len(res.Candidates) != 3 {
		t.Fatalf("expected 3 deduplicated candidates, got %d: %+v", len(res.Candidates), res.Candidates)
	}
	if !res.Candidates[0].IsVector || res.Candidates[0].Quality != QualityVector {
		t.Fatalf("expected SVG ranked first, got %+v", res.Candidates[0])
	}
	if res.Candidates[1].Width != 256 || res.Candidates[1].SourceType != SourceTypeManifest {
		t.Fatalf("expected 256px manifest icon ranked second (dedup winner over tile), got %+v", res.Candidates[1])
	}
	if res.Candidates[2].Width != 16 || res.Candidates[2].Quality != QualityLow {
		t.Fatalf("expected 16px icon ranked last, got %+v", res.Candidates[2])
	}

	// Verify CandidateStore user isolation.
	candID := res.Candidates[0].CandidateID
	if candID == "" {
		t.Fatal("expected non-empty candidateId")
	}
	if _, err := store.Get(8, candID); err == nil {
		t.Fatal("expected cross-user candidate access to fail")
	}
	got, err := store.Get(7, candID)
	if err != nil || !bytes.Equal(got.Data, svgLogo) {
		t.Fatalf("expected owner to retrieve exact candidate bytes, err=%v", err)
	}

	// Verify FetchAndSaveBestFavicon also ranks SVG ahead of the 16x16 <link>.
	saved, err := FetchAndSaveBestFavicon(srv.URL, t.TempDir(), 1024*1024)
	if err != nil {
		t.Fatalf("FetchAndSaveBestFavicon failed: %v", err)
	}
	if saved.Ext != ".svg" {
		t.Fatalf("expected best favicon to be .svg, got %q", saved.Ext)
	}
}

func TestScopedTLS_OnlySkipsVerifyForVerifiedPrivateTargets(t *testing.T) {
	png128 := makePNG(t, 128, 128, 55)
	tlsSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/favicon.png" {
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(png128)
			return
		}
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte(`<html><head><link rel="icon" href="/favicon.png"></head></html>`))
	}))
	defer tlsSrv.Close()

	u, err := url.Parse(tlsSrv.URL)
	if err != nil {
		t.Fatal(err)
	}
	port := u.Port()
	dialToTestSrv := func(ctx context.Context, network, _ string) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, network, net.JoinHostPort("127.0.0.1", port))
	}

	// 1. allowInsecureTLS=false rejects self-signed loopback certificate.
	resStrict, err := DiscoverSiteIcons(context.Background(), DiscoverSiteIconsOptions{
		RawURL:           tlsSrv.URL,
		AllowInsecureTLS: false,
		clientOpts:       &httpClientOptions{dialRaw: dialToTestSrv},
	})
	if err != nil || !resStrict.TLSVerificationFailed || len(resStrict.Candidates) != 0 {
		t.Fatalf("expected strict TLS failure on self-signed cert, got res=%+v err=%v", resStrict, err)
	}

	// 2. allowInsecureTLS=true succeeds for loopback & .local resolving to loopback.
	resLocal, err := DiscoverSiteIcons(context.Background(), DiscoverSiteIconsOptions{
		RawURL:           fmt.Sprintf("https://nas.local:%s/", port),
		AllowInsecureTLS: true,
		clientOpts: &httpClientOptions{
			lookupIP: func(_ context.Context, _ string) ([]net.IP, error) {
				return []net.IP{net.ParseIP("127.0.0.1")}, nil
			},
			dialRaw: dialToTestSrv,
		},
	})
	if err != nil || len(resLocal.Candidates) == 0 {
		t.Fatalf("expected .local resolving to loopback to allow insecure TLS, got res=%+v err=%v", resLocal, err)
	}

	// 3. DNS-rebound .local resolving to a PUBLIC IP must NOT skip TLS verification.
	resReboundLocal, err := DiscoverSiteIcons(context.Background(), DiscoverSiteIconsOptions{
		RawURL:           fmt.Sprintf("https://rebound.local:%s/", port),
		AllowInsecureTLS: true,
		clientOpts: &httpClientOptions{
			lookupIP: func(_ context.Context, _ string) ([]net.IP, error) {
				return []net.IP{net.ParseIP("93.184.216.34")}, nil
			},
			dialRaw: dialToTestSrv,
		},
	})
	if err != nil || !resReboundLocal.TLSVerificationFailed || len(resReboundLocal.Candidates) != 0 {
		t.Fatalf("expected .local resolving to public IP to refuse insecure TLS, got res=%+v err=%v", resReboundLocal, err)
	}

	// 4. Public domain even if resolving to loopback must NOT skip TLS verification.
	resPublicDomain, err := DiscoverSiteIcons(context.Background(), DiscoverSiteIconsOptions{
		RawURL:           fmt.Sprintf("https://example.com:%s/", port),
		AllowInsecureTLS: true,
		clientOpts: &httpClientOptions{
			lookupIP: func(_ context.Context, _ string) ([]net.IP, error) {
				return []net.IP{net.ParseIP("127.0.0.1")}, nil
			},
			dialRaw: dialToTestSrv,
		},
	})
	if err != nil || !resPublicDomain.TLSVerificationFailed || len(resPublicDomain.Candidates) != 0 {
		t.Fatalf("expected public domain to refuse insecure TLS, got res=%+v err=%v", resPublicDomain, err)
	}
}

func TestPublicFallback_PrivacyIsolationAndLowResFiltering(t *testing.T) {
	var fallbackHits atomic.Int32
	fallbackSize := atomic.Int32{}
	fallbackSize.Store(256)

	fbSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fallbackHits.Add(1)
		sz := int(fallbackSize.Load())
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(makePNG(t, sz, sz, 77))
	}))
	defer fbSrv.Close()

	privateTargets := []string{
		"http://192.168.1.10:8080/",
		"http://10.0.0.5/",
		"http://127.0.0.1:9000/",
		"http://100.64.0.1/",
		"http://localhost:3000/",
		"http://nas.local/",
		"http://router.lan/",
		"http://app.internal/",
		"http://mynas/",
		"https://8.8.8.8/",
	}
	for _, raw := range privateTargets {
		res, err := DiscoverSiteIcons(context.Background(), DiscoverSiteIconsOptions{
			RawURL:                    raw,
			UsePublicFallback:         true,
			PublicFallbackURLTemplate: fbSrv.URL + "?domain=%s",
			publicFallbackClient:      fbSrv.Client(),
			clientOpts: &httpClientOptions{
				dialRaw: func(_ context.Context, _, _ string) (net.Conn, error) {
					return nil, net.ErrClosed
				},
				lookupIP: func(_ context.Context, _ string) ([]net.IP, error) {
					return []net.IP{net.ParseIP("127.0.0.1")}, nil
				},
			},
		})
		if err != nil {
			t.Fatalf("%s returned error: %v", raw, err)
		}
		if !res.PublicFallbackSkipped {
			t.Fatalf("expected public fallback skipped for %q", raw)
		}
	}
	if fallbackHits.Load() != 0 {
		t.Fatalf("expected 0 requests to public fallback for private hosts, got %d", fallbackHits.Load())
	}

	// Public domain with 16x16 default globe must be filtered out.
	fallbackSize.Store(16)
	resLow, err := DiscoverSiteIcons(context.Background(), DiscoverSiteIconsOptions{
		RawURL:                    "https://example.org/",
		UsePublicFallback:         true,
		PublicFallbackURLTemplate: fbSrv.URL + "?domain=%s",
		publicFallbackClient:      fbSrv.Client(),
		clientOpts: &httpClientOptions{
			lookupIP: func(_ context.Context, _ string) ([]net.IP, error) {
				return []net.IP{net.ParseIP("93.184.216.34")}, nil
			},
			dialRaw: func(_ context.Context, _, _ string) (net.Conn, error) {
				return nil, net.ErrClosed
			},
		},
	})
	if err != nil || len(resLow.Candidates) != 0 {
		t.Fatalf("expected 16x16 fallback globe to be dropped, got %+v err=%v", resLow, err)
	}

	// Public domain with 256x256 PNG succeeds.
	fallbackSize.Store(256)
	resOK, err := DiscoverSiteIcons(context.Background(), DiscoverSiteIconsOptions{
		RawURL:                    "https://example.org/",
		UsePublicFallback:         true,
		PublicFallbackURLTemplate: fbSrv.URL + "?domain=%s",
		publicFallbackClient:      fbSrv.Client(),
		clientOpts: &httpClientOptions{
			lookupIP: func(_ context.Context, _ string) ([]net.IP, error) {
				return []net.IP{net.ParseIP("93.184.216.34")}, nil
			},
			dialRaw: func(_ context.Context, _, _ string) (net.Conn, error) {
				return nil, net.ErrClosed
			},
		},
	})
	if err != nil || len(resOK.Candidates) != 1 || resOK.Candidates[0].SourceType != SourceTypePublicFallback || resOK.Candidates[0].Width != 256 {
		t.Fatalf("expected 256px public fallback candidate, got %+v err=%v", resOK, err)
	}
	if fallbackHits.Load() != 2 {
		t.Fatalf("expected 2 public fallback calls (low + hd), got %d", fallbackHits.Load())
	}
}

func TestCandidateStore_TTLExpiryAndBounds(t *testing.T) {
	now := time.Now()
	store := NewCandidateStore(5*time.Minute, 3, 2, 1024, 512)
	store.now = func() time.Time { return now }

	id1, err := store.Put(1, StoredCandidate{Data: []byte("aaaa"), Ext: ".png"})
	if err != nil {
		t.Fatal(err)
	}
	id2, err := store.Put(1, StoredCandidate{Data: []byte("bbbb"), Ext: ".png"})
	if err != nil {
		t.Fatal(err)
	}
	id3, err := store.Put(1, StoredCandidate{Data: []byte("cccc"), Ext: ".png"})
	if err != nil {
		t.Fatal(err)
	}

	// Per-user limit is 2, so id1 must have been evicted.
	if _, err := store.Get(1, id1); err == nil {
		t.Fatal("expected id1 to be evicted by per-user bound")
	}
	if _, err := store.Get(1, id2); err != nil {
		t.Fatalf("expected id2 to remain: %v", err)
	}
	if _, err := store.Get(1, id3); err != nil {
		t.Fatalf("expected id3 to remain: %v", err)
	}

	now = now.Add(6 * time.Minute)
	if _, err := store.Get(1, id2); err == nil {
		t.Fatal("expected expired entry to be rejected")
	}
}

func TestNormalizeAndPrivacyHelpers(t *testing.T) {
	if !IsPrivateOrLocalHostName("nas.local") || !IsPrivateOrLocalHostName("mynas") || !IsPrivateOrLocalHostName("192.168.1.1") || !IsPrivateOrLocalHostName("100.64.0.10") {
		t.Fatal("expected LAN/private/single-label hostnames to classify as private")
	}
	if IsPrivateOrLocalHostName("example.com") || IsPrivateOrLocalHostName("8.8.8.8") {
		t.Fatal("expected public host/IP not to classify as private")
	}
	for _, host := range []string{"192.168.1.1", "8.8.8.8", "localhost", "a.local", "a.lan", "a.internal", "mynas", "10.0.0.1", "[::1]"} {
		if IsStrictlyPublicDomain(host) {
			t.Fatalf("expected %q NOT to be strictly public domain", host)
		}
	}
	for _, host := range []string{"github.com", "sub.example.org", "xn--nxasmq6b.com"} {
		if !IsStrictlyPublicDomain(host) {
			t.Fatalf("expected %q to be strictly public domain", host)
		}
	}
	if strings.Contains(BuildPreviewDataURI(&InspectedIcon{MIMEType: "image/png", Data: []byte("ok")}), "data:image/png;base64,") != true {
		t.Fatal("unexpected data URI format")
	}
}
