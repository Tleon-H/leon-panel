package siteFavicon

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/PuerkitoBio/goquery"
)

const (
	defaultDiscoverLimit     = 8
	maxDiscoverLimit         = 12
	maxDiscoverProbeCount    = 16
	maxManifestBytes         = 512 * 1024
	defaultMaxIconBytes      = 2 * 1024 * 1024
	maxDiscoverConcurrency   = 4
	maxCatalogSuggestions    = 3
	defaultPublicFallbackURL = "https://www.google.com/s2/favicons?domain=%s&sz=256"
)

const (
	SourceTypeCatalog        = "catalog"
	SourceTypeManifest       = "manifest"
	SourceTypeSite           = "site"
	SourceTypeRoot           = "root"
	SourceTypePublicFallback = "public_fallback"
)

type CatalogSuggestion struct {
	Source           string   `json:"source"`
	Slug             string   `json:"slug"`
	Name             string   `json:"name"`
	Format           string   `json:"format"`
	AvailableFormats []string `json:"availableFormats"`
	HasLight         bool     `json:"hasLight"`
	HasDark          bool     `json:"hasDark"`
	PreviewURL       string   `json:"previewUrl"`
	Score            int      `json:"score"`
}

type DiscoverSiteIconsOptions struct {
	RawURL                    string
	TitleHint                 string
	AllowInsecureTLS          bool
	UsePublicFallback         bool
	Limit                     int
	MaxBytes                  int64
	UserID                    uint
	Store                     *CandidateStore
	SuggestCatalog            func(ctx context.Context, rawURL string, extraHints []string, limit int) ([]CatalogSuggestion, []string)
	PublicFallbackURLTemplate string

	clientOpts           *httpClientOptions
	publicFallbackClient *http.Client
}

type DiscoveredIconCandidate struct {
	Kind             string   `json:"kind"` // "discovered" | "catalog"
	CandidateID      string   `json:"candidateId,omitempty"`
	PreviewDataURI   string   `json:"previewDataUri,omitempty"`
	PreviewURL       string   `json:"previewUrl,omitempty"`
	Format           string   `json:"format"`
	Width            int      `json:"width,omitempty"`
	Height           int      `json:"height,omitempty"`
	IsVector         bool     `json:"isVector"`
	Quality          string   `json:"quality"` // vector | hd | standard | low
	SourceType       string   `json:"sourceType"`
	SourceLabel      string   `json:"sourceLabel"`
	CatalogSource    string   `json:"catalogSource,omitempty"`
	CatalogSlug      string   `json:"catalogSlug,omitempty"`
	CatalogName      string   `json:"catalogName,omitempty"`
	AvailableFormats []string `json:"availableFormats,omitempty"`
	HasLight         bool     `json:"hasLight,omitempty"`
	HasDark          bool     `json:"hasDark,omitempty"`
}

type DiscoverSiteIconsResult struct {
	PageTitle             string                    `json:"pageTitle,omitempty"`
	Host                  string                    `json:"host"`
	Candidates            []DiscoveredIconCandidate `json:"candidates"`
	Warnings              []string                  `json:"warnings,omitempty"`
	PublicFallbackSkipped bool                      `json:"publicFallbackSkipped,omitempty"`
	TLSVerificationFailed bool                      `json:"tlsVerificationFailed,omitempty"`
}

type discoveredRef struct {
	url        string
	score      int
	sourceType string
}

type discoveryPageMeta struct {
	refs              []discoveredRef
	pageURL           *url.URL
	parsedURL         *url.URL
	pageTitle         string
	manifestName      string
	manifestShortName string
	fetchErr          error
	tlsFailed         bool
}

type probedSiteIcon struct {
	ref  discoveredRef
	icon *InspectedIcon
}

type webManifest struct {
	Name      string `json:"name"`
	ShortName string `json:"short_name"`
	Icons     []struct {
		Src   string `json:"src"`
		Sizes string `json:"sizes"`
		Type  string `json:"type"`
	} `json:"icons"`
}

// DiscoverSiteIcons inspects the target site's HTML (<link>, <link rel="manifest">, msapplication-TileImage)
// and standard root paths, validates and inspects real image dimensions, deduplicates by SHA-256,
// ranks by quality, optionally probes a strict-public favicon fallback, and prepends matching HD catalog suggestions.
func DiscoverSiteIcons(ctx context.Context, opts DiscoverSiteIconsOptions) (*DiscoverSiteIconsResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	parsed, err := NormalizeSiteURL(opts.RawURL)
	if err != nil {
		return nil, err
	}

	limit := opts.Limit
	if limit <= 0 {
		limit = defaultDiscoverLimit
	}
	if limit > maxDiscoverLimit {
		limit = maxDiscoverLimit
	}
	maxBytes := opts.MaxBytes
	if maxBytes <= 0 {
		maxBytes = defaultMaxIconBytes
	}

	clientOpts := httpClientOptions{
		timeout:          defaultTimeout,
		allowInsecureTLS: opts.AllowInsecureTLS,
	}
	if opts.clientOpts != nil {
		clientOpts = *opts.clientOpts
		clientOpts.allowInsecureTLS = opts.AllowInsecureTLS
		if clientOpts.timeout <= 0 {
			clientOpts.timeout = defaultTimeout
		}
	}
	client := newScopedHTTPClient(clientOpts)

	meta := discoverSiteMetadata(ctx, client, opts.RawURL, parsed, maxBytes)
	result := &DiscoverSiteIconsResult{
		PageTitle:             meta.pageTitle,
		Host:                  meta.pageURL.Host,
		Candidates:            make([]DiscoveredIconCandidate, 0, limit),
		TLSVerificationFailed: meta.tlsFailed,
	}

	if meta.tlsFailed {
		result.Warnings = append(result.Warnings, "目标站点 TLS 证书校验失败；若为内网自签名服务，可开启「允许内网自签名证书」后重试。")
	}

	// Probe site icon candidates (never stop early on small 16x16/32x32 icons).
	toProbe := meta.refs
	if len(toProbe) > maxDiscoverProbeCount {
		toProbe = toProbe[:maxDiscoverProbeCount]
	}

	referer := meta.pageURL.Scheme + "://" + meta.pageURL.Host + "/"
	probed := probeCandidateRefs(ctx, client, toProbe, referer, maxBytes)

	// Optional public HD favicon fallback: STRICTLY isolated from private/LAN/single-label hosts.
	if opts.UsePublicFallback {
		finalHost := meta.pageURL.Hostname()
		origHost := meta.parsedURL.Hostname()
		if IsStrictlyPublicDomain(finalHost) && IsStrictlyPublicDomain(origHost) {
			tmpl := strings.TrimSpace(opts.PublicFallbackURLTemplate)
			if tmpl == "" {
				tmpl = defaultPublicFallbackURL
			}
			fbURL := fmt.Sprintf(tmpl, url.QueryEscape(normalizeHost(finalHost)))
			fbClient := opts.publicFallbackClient
			if fbClient == nil {
				// Always enforce strict TLS when contacting external public fallback.
				fbClient = newScopedHTTPClient(httpClientOptions{timeout: 6 * time.Second, allowInsecureTLS: false})
			}
			if data, ct, fbErr := fetchCandidateImageWithClient(ctx, fbClient, fbURL, "", maxBytes); fbErr == nil {
				if icon, inspErr := InspectAndSanitizeIcon(data, ct, fbURL); inspErr == nil {
					// Filter out low-res 16x16 default globe icons from public fallback.
					if icon.IsVector || maxInt(icon.Width, icon.Height) >= 32 {
						probed = append(probed, probedSiteIcon{
							ref: discoveredRef{
								url:        fbURL,
								score:      10,
								sourceType: SourceTypePublicFallback,
							},
							icon: icon,
						})
					}
				}
			}
		} else {
			result.PublicFallbackSkipped = true
			result.Warnings = append(result.Warnings, "当前为内网/本地或 IP 地址，已跳过公网高清源兜底以保护隐私。")
		}
	}

	// Deduplicate by SHA-256 (keep higher source priority or score) and sort by sharpness.
	deduped := deduplicateAndRankProbed(probed)

	// Gather catalog suggestions using URL + page title + manifest name + user title hint.
	var catalogItems []CatalogSuggestion
	if opts.SuggestCatalog != nil {
		hints := make([]string, 0, 4)
		for _, h := range []string{meta.pageTitle, meta.manifestName, meta.manifestShortName, opts.TitleHint} {
			if t := strings.TrimSpace(h); t != "" {
				hints = append(hints, t)
			}
		}
		suggestions, warnings := opts.SuggestCatalog(ctx, opts.RawURL, hints, maxCatalogSuggestions)
		catalogItems = suggestions
		if len(warnings) > 0 {
			result.Warnings = append(result.Warnings, warnings...)
		}
	}

	// Reserve fair slots so catalog suggestions sit at the front while site candidates remain visible.
	maxCat := len(catalogItems)
	if maxCat > maxCatalogSuggestions {
		maxCat = maxCatalogSuggestions
	}
	if maxCat > 0 && len(deduped) > 0 && maxCat+len(deduped) > limit {
		minSiteSlots := limit / 2
		if minSiteSlots < 2 && limit >= 2 {
			minSiteSlots = 2
		}
		if maxCat > limit-minSiteSlots {
			maxCat = limit - minSiteSlots
		}
		if maxCat < 0 {
			maxCat = 0
		}
	} else if maxCat > limit {
		maxCat = limit
	}

	for i := 0; i < maxCat; i++ {
		s := catalogItems[i]
		result.Candidates = append(result.Candidates, DiscoveredIconCandidate{
			Kind:             "catalog",
			PreviewURL:       s.PreviewURL,
			Format:           s.Format,
			IsVector:         strings.EqualFold(s.Format, "svg"),
			Quality:          catalogQuality(s.Format),
			SourceType:       SourceTypeCatalog,
			SourceLabel:      sourceLabelFor(SourceTypeCatalog),
			CatalogSource:    s.Source,
			CatalogSlug:      s.Slug,
			CatalogName:      s.Name,
			AvailableFormats: s.AvailableFormats,
			HasLight:         s.HasLight,
			HasDark:          s.HasDark,
		})
	}

	remaining := limit - len(result.Candidates)
	if remaining < 0 {
		remaining = 0
	}
	if len(deduped) > remaining {
		deduped = deduped[:remaining]
	}

	for _, item := range deduped {
		candID := ""
		if opts.Store != nil && opts.UserID > 0 {
			storedID, putErr := opts.Store.Put(opts.UserID, StoredCandidate{
				Data:       item.icon.Data,
				Ext:        item.icon.Ext,
				Format:     item.icon.Format,
				Width:      item.icon.Width,
				Height:     item.icon.Height,
				IsVector:   item.icon.IsVector,
				Quality:    item.icon.Quality,
				Host:       meta.pageURL.Host,
				SourceType: item.ref.sourceType,
				SHA256:     item.icon.SHA256,
			})
			if putErr != nil {
				continue
			}
			candID = storedID
		}
		result.Candidates = append(result.Candidates, DiscoveredIconCandidate{
			Kind:           "discovered",
			CandidateID:    candID,
			PreviewDataURI: BuildPreviewDataURI(item.icon),
			Format:         item.icon.Format,
			Width:          item.icon.Width,
			Height:         item.icon.Height,
			IsVector:       item.icon.IsVector,
			Quality:        item.icon.Quality,
			SourceType:     item.ref.sourceType,
			SourceLabel:    sourceLabelFor(item.ref.sourceType),
		})
	}

	return result, nil
}

func catalogQuality(format string) string {
	if strings.EqualFold(format, "svg") {
		return QualityVector
	}
	return QualityHD
}

func sourceLabelFor(sourceType string) string {
	switch sourceType {
	case SourceTypeCatalog:
		return "高清库"
	case SourceTypeManifest:
		return "Manifest"
	case SourceTypeSite:
		return "网站原生"
	case SourceTypeRoot:
		return "根目录"
	case SourceTypePublicFallback:
		return "公网兜底"
	default:
		return "网站原生"
	}
}

func discoverSiteMetadata(ctx context.Context, client *http.Client, rawURL string, parsed *url.URL, maxBytes int64) discoveryPageMeta {
	meta := discoveryPageMeta{
		refs:      make([]discoveredRef, 0, 16),
		pageURL:   parsed,
		parsedURL: parsed,
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err == nil {
		setHTMLHeaders(req)
		resp, doErr := client.Do(req)
		if doErr != nil && parsed.Scheme == "https" && !strings.HasPrefix(strings.ToLower(strings.TrimSpace(rawURL)), "https://") {
			// If user omitted scheme and HTTPS failed, retry HTTP fallback (common on LAN/test servers).
			httpFallback := *parsed
			httpFallback.Scheme = "http"
			if req2, reqErr2 := http.NewRequestWithContext(ctx, http.MethodGet, httpFallback.String(), nil); reqErr2 == nil {
				setHTMLHeaders(req2)
				if resp2, doErr2 := client.Do(req2); doErr2 == nil {
					resp = resp2
					doErr = nil
					meta.parsedURL = &httpFallback
					meta.pageURL = &httpFallback
				}
			}
		}

		if doErr != nil {
			meta.fetchErr = doErr
			meta.tlsFailed = isTLSVerifyError(doErr)
		} else {
			defer resp.Body.Close()
			if resp.Request != nil && resp.Request.URL != nil {
				meta.pageURL = resp.Request.URL
			}
			ct := strings.ToLower(resp.Header.Get("Content-Type"))
			if resp.StatusCode == http.StatusOK && strings.HasPrefix(ct, "image/") {
				meta.refs = append(meta.refs, discoveredRef{
					url:        meta.pageURL.String(),
					score:      100,
					sourceType: SourceTypeSite,
				})
			} else if resp.StatusCode == http.StatusOK {
				limited := io.LimitReader(resp.Body, maxHTMLBytes)
				if doc, parseErr := goquery.NewDocumentFromReader(limited); parseErr == nil {
					meta.pageTitle = cleanMetadataText(doc.Find("title").First().Text(), 120)

					var manifestURLs []string
					doc.Find("link").Each(func(_ int, s *goquery.Selection) {
						relRaw, _ := s.Attr("rel")
						hrefRaw, _ := s.Attr("href")
						href := strings.TrimSpace(hrefRaw)
						if href == "" {
							return
						}
						rel := strings.ToLower(strings.TrimSpace(relRaw))
						if rel == "manifest" || hasRelToken(rel, "manifest") {
							if resolved := resolveIconHref(meta.pageURL, href); resolved != "" && !strings.HasPrefix(strings.ToLower(resolved), "data:") {
								manifestURLs = append(manifestURLs, resolved)
							}
							return
						}
						if !strings.Contains(rel, "icon") || strings.Contains(rel, "mask-icon") {
							return
						}
						resolved := resolveIconHref(meta.pageURL, href)
						if resolved == "" {
							return
						}
						typeAttr, _ := s.Attr("type")
						sizesAttr, _ := s.Attr("sizes")
						meta.refs = append(meta.refs, discoveredRef{
							url:        resolved,
							score:      scoreIconLink(rel, strings.ToLower(typeAttr), strings.ToLower(sizesAttr), resolved),
							sourceType: SourceTypeSite,
						})
					})

					// Parse meta[name="msapplication-TileImage"]
					doc.Find("meta").Each(func(_ int, s *goquery.Selection) {
						nameAttr, _ := s.Attr("name")
						if !strings.EqualFold(strings.TrimSpace(nameAttr), "msapplication-TileImage") {
							return
						}
						content, _ := s.Attr("content")
						if resolved := resolveIconHref(meta.pageURL, content); resolved != "" {
							meta.refs = append(meta.refs, discoveredRef{
								url:        resolved,
								score:      68,
								sourceType: SourceTypeSite,
							})
						}
					})

					// Fetch at most 2 web manifests and resolve icons[] relative to the manifest URL.
					if len(manifestURLs) > 2 {
						manifestURLs = manifestURLs[:2]
					}
					for _, mURL := range manifestURLs {
						mRefs, mName, mShort := fetchManifestIcons(ctx, client, mURL, minInt64(maxBytes, maxManifestBytes))
						if meta.manifestName == "" && mName != "" {
							meta.manifestName = mName
						}
						if meta.manifestShortName == "" && mShort != "" {
							meta.manifestShortName = mShort
						}
						meta.refs = append(meta.refs, mRefs...)
					}
				}
			}
		}
	}

	sort.SliceStable(meta.refs, func(i, j int) bool {
		return meta.refs[i].score > meta.refs[j].score
	})

	appendOriginFallbacks := func(u *url.URL) {
		if u == nil || u.Scheme == "" || u.Host == "" {
			return
		}
		origin := u.Scheme + "://" + u.Host
		meta.refs = append(meta.refs,
			discoveredRef{url: origin + "/apple-touch-icon.png", score: 25, sourceType: SourceTypeRoot},
			discoveredRef{url: origin + "/favicon.svg", score: 24, sourceType: SourceTypeRoot},
			discoveredRef{url: origin + "/favicon.png", score: 23, sourceType: SourceTypeRoot},
			discoveredRef{url: origin + "/favicon.ico", score: 20, sourceType: SourceTypeRoot},
		)
	}
	appendOriginFallbacks(meta.pageURL)
	if meta.pageURL.Host != meta.parsedURL.Host || meta.pageURL.Scheme != meta.parsedURL.Scheme {
		appendOriginFallbacks(meta.parsedURL)
	}

	// Deduplicate URLs preserving priority order.
	seen := make(map[string]struct{}, len(meta.refs))
	pageRefs := make([]discoveredRef, 0, len(meta.refs))
	rootRefs := make([]discoveredRef, 0, 8)
	for _, ref := range meta.refs {
		if ref.url == "" {
			continue
		}
		if _, dup := seen[ref.url]; dup {
			continue
		}
		seen[ref.url] = struct{}{}
		if ref.sourceType == SourceTypeRoot {
			rootRefs = append(rootRefs, ref)
		} else {
			pageRefs = append(pageRefs, ref)
		}
	}
	// Reserve slots for standard root fallbacks so pages with many <link> tags never crowd out /favicon.svg or /apple-touch-icon.png.
	maxPageRefs := maxDiscoverProbeCount - minInt(len(rootRefs), 4)
	if len(pageRefs) > maxPageRefs {
		pageRefs = pageRefs[:maxPageRefs]
	}
	meta.refs = append(pageRefs, rootRefs...)
	return meta
}

func fetchManifestIcons(ctx context.Context, client *http.Client, manifestURL string, maxBytes int64) ([]discoveredRef, string, string) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, manifestURL, nil)
	if err != nil {
		return nil, "", ""
	}
	req.Header.Set("User-Agent", defaultUserAgent)
	req.Header.Set("Accept", "application/manifest+json,application/json;q=0.9,*/*;q=0.5")

	resp, err := client.Do(req)
	if err != nil {
		return nil, "", ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, "", ""
	}
	if resp.ContentLength > maxBytes {
		return nil, "", ""
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil || int64(len(body)) > maxBytes {
		return nil, "", ""
	}
	var manifest webManifest
	if err := json.Unmarshal(body, &manifest); err != nil {
		return nil, "", ""
	}

	baseURL, err := url.Parse(manifestURL)
	if err != nil {
		return nil, "", ""
	}
	if resp.Request != nil && resp.Request.URL != nil {
		baseURL = resp.Request.URL
	}

	refs := make([]discoveredRef, 0, len(manifest.Icons))
	for _, icon := range manifest.Icons {
		src := strings.TrimSpace(icon.Src)
		if src == "" {
			continue
		}
		resolved := resolveIconHref(baseURL, src)
		if resolved == "" {
			continue
		}
		refs = append(refs, discoveredRef{
			url:        resolved,
			score:      scoreIconLink("manifest-icon", strings.ToLower(icon.Type), strings.ToLower(icon.Sizes), resolved) + 12,
			sourceType: SourceTypeManifest,
		})
	}
	return refs, cleanMetadataText(manifest.Name, 80), cleanMetadataText(manifest.ShortName, 40)
}

func probeCandidateRefs(ctx context.Context, client *http.Client, refs []discoveredRef, referer string, maxBytes int64) []probedSiteIcon {
	if len(refs) == 0 {
		return nil
	}
	results := make([]probedSiteIcon, 0, len(refs))
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, maxDiscoverConcurrency)

	for _, ref := range refs {
		r := ref
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			data, ct, err := fetchCandidateImageWithClient(ctx, client, r.url, referer, maxBytes)
			if err != nil {
				return
			}
			icon, err := InspectAndSanitizeIcon(data, ct, r.url)
			if err != nil {
				return
			}
			mu.Lock()
			results = append(results, probedSiteIcon{ref: r, icon: icon})
			mu.Unlock()
		}()
	}
	wg.Wait()
	return results
}

func deduplicateAndRankProbed(items []probedSiteIcon) []probedSiteIcon {
	if len(items) == 0 {
		return nil
	}
	byHash := make(map[string]probedSiteIcon, len(items))
	for _, item := range items {
		existing, dup := byHash[item.icon.SHA256]
		if !dup {
			byHash[item.icon.SHA256] = item
			continue
		}
		if sourcePriority(item.ref.sourceType) > sourcePriority(existing.ref.sourceType) ||
			(sourcePriority(item.ref.sourceType) == sourcePriority(existing.ref.sourceType) && item.ref.score > existing.ref.score) {
			byHash[item.icon.SHA256] = item
		}
	}

	ranked := make([]probedSiteIcon, 0, len(byHash))
	for _, item := range byHash {
		ranked = append(ranked, item)
	}

	sort.SliceStable(ranked, func(i, j int) bool {
		qi := qualityRank(ranked[i].icon.Quality)
		qj := qualityRank(ranked[j].icon.Quality)
		if qi != qj {
			return qi > qj
		}
		si := computeIconSortScore(ranked[i])
		sj := computeIconSortScore(ranked[j])
		if si != sj {
			return si > sj
		}
		return ranked[i].ref.score > ranked[j].ref.score
	})
	return ranked
}

func qualityRank(quality string) int {
	switch quality {
	case QualityVector:
		return 4
	case QualityHD:
		return 3
	case QualityStandard:
		return 2
	default:
		return 1
	}
}

func sourcePriority(sourceType string) int {
	switch sourceType {
	case SourceTypeManifest:
		return 4
	case SourceTypeSite:
		return 3
	case SourceTypeRoot:
		return 2
	case SourceTypePublicFallback:
		return 1
	default:
		return 0
	}
}

func formatBonus(format string) int {
	switch format {
	case "svg":
		return 50
	case "webp":
		return 24
	case "png":
		return 22
	case "jpg":
		return 14
	case "ico":
		return 10
	case "gif":
		return 6
	default:
		return 0
	}
}

func computeIconSortScore(item probedSiteIcon) int {
	score := formatBonus(item.icon.Format) + sourcePriority(item.ref.sourceType)*6
	if !item.icon.IsVector {
		w, h := item.icon.Width, item.icon.Height
		maxDim := maxInt(w, h)
		minDim := w
		if h < minDim {
			minDim = h
		}
		capped := maxDim
		if capped > 512 {
			capped = 512
		}
		score += capped
		if minDim > 0 && float64(maxDim)/float64(minDim) > 2.5 {
			score -= 80
		}
	}
	return score
}

func setHTMLHeaders(req *http.Request) {
	req.Header.Set("User-Agent", defaultUserAgent)
	req.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,image/*;q=0.8,*/*;q=0.5")
}

func hasRelToken(rel, token string) bool {
	for _, field := range strings.Fields(rel) {
		if field == token {
			return true
		}
	}
	return false
}

func cleanMetadataText(raw string, maxRunes int) string {
	collapsed := strings.Join(strings.Fields(strings.TrimSpace(raw)), " ")
	if collapsed == "" || maxRunes <= 0 {
		return collapsed
	}
	runes := []rune(collapsed)
	if len(runes) > maxRunes {
		return string(runes[:maxRunes])
	}
	return collapsed
}

func isTLSVerifyError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "x509:") ||
		strings.Contains(msg, "certificate") ||
		strings.Contains(msg, "tls:")
}

func minInt64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}
