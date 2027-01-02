package hdicons

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	defaultCacheTTL        = 24 * time.Hour
	defaultDegradedTTL     = 5 * time.Minute
	defaultHTTPTimeout     = 8 * time.Second
	defaultFetchTimeout    = 10 * time.Second
	maxIndexResponseBytes  = 16 << 20
	maxIconDownloadBytes   = 2 << 20
	defaultSearchLimit     = 40
	maxSearchLimit         = 80
)

var slugPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,99}$`)

type Config struct {
	SelfhstIndexPrimary   string
	SelfhstIndexFallback  string
	SelfhstAssetPrimary   string
	SelfhstAssetFallback  string

	DashboardIndexPrimary  string
	DashboardIndexFallback string
	DashboardAssetPrimary  string
	DashboardAssetFallback string

	CacheTTL      time.Duration
	DegradedTTL   time.Duration
	HTTPTimeout   time.Duration
	FetchTimeout  time.Duration
	MaxIconBytes  int64
	DiskCachePath string
	HTTPClient    *http.Client
	Now           func() time.Time
}

func DefaultConfig() Config {
	return Config{
		SelfhstIndexPrimary:    DefaultSelfhstIndexPrimary,
		SelfhstIndexFallback:   DefaultSelfhstIndexFallback,
		SelfhstAssetPrimary:    DefaultSelfhstAssetPrimary,
		SelfhstAssetFallback:   DefaultSelfhstAssetFallback,
		DashboardIndexPrimary:  DefaultDashboardIndexPrimary,
		DashboardIndexFallback: DefaultDashboardIndexFallback,
		DashboardAssetPrimary:  DefaultDashboardAssetPrimary,
		DashboardAssetFallback: DefaultDashboardAssetFallback,
		CacheTTL:               defaultCacheTTL,
		DegradedTTL:            defaultDegradedTTL,
		HTTPTimeout:            defaultHTTPTimeout,
		FetchTimeout:           defaultFetchTimeout,
		MaxIconBytes:           maxIconDownloadBytes,
		DiskCachePath:          filepath.Join(os.TempDir(), "leon-panel-hd-catalog", "index-v1.json"),
	}
}

type CatalogService struct {
	cfg    Config
	client *http.Client
	now    func() time.Time

	mu          sync.Mutex
	loaded      bool
	entries     []CatalogEntry
	byKey       map[string]CatalogEntry
	expiresAt   time.Time
	warnings    []string
	degraded    bool
	refreshing  bool
	refreshDone chan struct{}
}

var (
	defaultOnce sync.Once
	defaultSvc  *CatalogService
)

func DefaultService() *CatalogService {
	defaultOnce.Do(func() {
		defaultSvc = NewCatalogService(DefaultConfig())
	})
	return defaultSvc
}

func NewCatalogService(cfg Config) *CatalogService {
	def := DefaultConfig()
	if cfg.SelfhstIndexPrimary == "" {
		cfg.SelfhstIndexPrimary = def.SelfhstIndexPrimary
	}
	if cfg.SelfhstIndexFallback == "" {
		cfg.SelfhstIndexFallback = def.SelfhstIndexFallback
	}
	if cfg.SelfhstAssetPrimary == "" {
		cfg.SelfhstAssetPrimary = def.SelfhstAssetPrimary
	}
	if cfg.SelfhstAssetFallback == "" {
		cfg.SelfhstAssetFallback = def.SelfhstAssetFallback
	}
	if cfg.DashboardIndexPrimary == "" {
		cfg.DashboardIndexPrimary = def.DashboardIndexPrimary
	}
	if cfg.DashboardIndexFallback == "" {
		cfg.DashboardIndexFallback = def.DashboardIndexFallback
	}
	if cfg.DashboardAssetPrimary == "" {
		cfg.DashboardAssetPrimary = def.DashboardAssetPrimary
	}
	if cfg.DashboardAssetFallback == "" {
		cfg.DashboardAssetFallback = def.DashboardAssetFallback
	}
	if cfg.CacheTTL <= 0 {
		cfg.CacheTTL = def.CacheTTL
	}
	if cfg.DegradedTTL <= 0 {
		cfg.DegradedTTL = def.DegradedTTL
	}
	if cfg.HTTPTimeout <= 0 {
		cfg.HTTPTimeout = def.HTTPTimeout
	}
	if cfg.FetchTimeout <= 0 {
		cfg.FetchTimeout = def.FetchTimeout
	}
	if cfg.MaxIconBytes <= 0 {
		cfg.MaxIconBytes = def.MaxIconBytes
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{
			Timeout: cfg.HTTPTimeout,
		}
	}
	return &CatalogService{
		cfg:    cfg,
		client: client,
		now:    cfg.Now,
		byKey:  make(map[string]CatalogEntry),
	}
}

func entryKey(source, slug string) string {
	return source + ":" + slug
}

func (s *CatalogService) getSnapshot(ctx context.Context) ([]CatalogEntry, []string, bool) {
	if ctx == nil {
		ctx = context.Background()
	}

	for {
		s.mu.Lock()
		now := s.now()
		if !s.loaded && s.cfg.DiskCachePath != "" {
			if cached, updatedAt, ok := s.loadDiskCache(); ok {
				s.entries = cached.Entries
				s.byKey = buildEntryMap(cached.Entries)
				s.warnings = append([]string(nil), cached.Warnings...)
				s.degraded = cached.Degraded
				s.loaded = true
				ttl := s.cfg.CacheTTL
				if cached.Degraded {
					ttl = s.cfg.DegradedTTL
				}
				s.expiresAt = updatedAt.Add(ttl)
			}
		}

		if s.loaded && now.Before(s.expiresAt) {
			entries := s.entries
			warnings := append([]string(nil), s.warnings...)
			degraded := s.degraded
			s.mu.Unlock()
			return entries, warnings, degraded
		}

		if s.refreshing {
			done := s.refreshDone
			s.mu.Unlock()
			select {
			case <-done:
				continue
			case <-ctx.Done():
				s.mu.Lock()
				entries := s.entries
				warnings := append([]string(nil), s.warnings...)
				s.mu.Unlock()
				if len(entries) > 0 {
					return entries, append(warnings, "索引刷新超时，当前返回缓存结果。"), true
				}
				return nil, []string{"图标库索引请求超时，请稍后重试。"}, true
			}
		}

		done := make(chan struct{})
		s.refreshing = true
		s.refreshDone = done
		staleEntries := s.entries
		s.mu.Unlock()

		// Perform upstream fetches outside the mutex with single-flight coalescing.
		refreshCtx, cancel := context.WithTimeout(context.Background(), s.cfg.HTTPTimeout*2+2*time.Second)
		fresh, warnings, degraded, bothFailed := s.fetchAllSources(refreshCtx)
		cancel()

		s.mu.Lock()
		nowAfter := s.now()
		if bothFailed && len(staleEntries) > 0 {
			s.warnings = append(warnings, "远程图标库暂时不可用，当前展示本地缓存索引。")
			s.degraded = true
			s.expiresAt = nowAfter.Add(s.cfg.DegradedTTL)
		} else if bothFailed {
			s.entries = nil
			s.byKey = make(map[string]CatalogEntry)
			s.warnings = warnings
			s.degraded = true
			s.loaded = true
			s.expiresAt = nowAfter.Add(s.cfg.DegradedTTL)
		} else {
			s.entries = fresh
			s.byKey = buildEntryMap(fresh)
			s.warnings = warnings
			s.degraded = degraded
			s.loaded = true
			ttl := s.cfg.CacheTTL
			if degraded {
				ttl = s.cfg.DegradedTTL
			}
			s.expiresAt = nowAfter.Add(ttl)
			if s.cfg.DiskCachePath != "" {
				s.saveDiskCache(diskCachePayload{
					UpdatedAt: nowAfter.UTC().Format(time.RFC3339),
					Entries:   fresh,
					Warnings:  warnings,
					Degraded:  degraded,
				})
			}
		}
		entriesOut := s.entries
		warningsOut := append([]string(nil), s.warnings...)
		degradedOut := s.degraded
		s.refreshing = false
		close(done)
		s.mu.Unlock()

		return entriesOut, warningsOut, degradedOut
	}
}

func (s *CatalogService) fetchAllSources(ctx context.Context) ([]CatalogEntry, []string, bool, bool) {
	type fetchRes struct {
		source  string
		entries []CatalogEntry
		err     error
	}

	ch := make(chan fetchRes, 2)
	go func() {
		entries, err := s.fetchSelfhstIndex(ctx)
		ch <- fetchRes{source: SourceSelfhst, entries: entries, err: err}
	}()
	go func() {
		entries, err := s.fetchDashboardIndex(ctx)
		ch <- fetchRes{source: SourceDashboardIcons, entries: entries, err: err}
	}()

	var selfhstEntries, dashboardEntries []CatalogEntry
	var selfhstErr, dashboardErr error
	for i := 0; i < 2; i++ {
		res := <-ch
		if res.source == SourceSelfhst {
			selfhstEntries = res.entries
			selfhstErr = res.err
		} else {
			dashboardEntries = res.entries
			dashboardErr = res.err
		}
	}

	var warnings []string
	if selfhstErr != nil {
		warnings = append(warnings, "selfh.st 图标索引暂时不可用，已降级展示可用源。")
	}
	if dashboardErr != nil {
		warnings = append(warnings, "Dashboard Icons 索引暂时不可用，已降级展示可用源。")
	}

	combined := make([]CatalogEntry, 0, len(selfhstEntries)+len(dashboardEntries))
	combined = append(combined, selfhstEntries...)
	combined = append(combined, dashboardEntries...)
	degraded := selfhstErr != nil || dashboardErr != nil
	bothFailed := selfhstErr != nil && dashboardErr != nil
	return combined, warnings, degraded, bothFailed
}

func (s *CatalogService) fetchSelfhstIndex(ctx context.Context) ([]CatalogEntry, error) {
	raw, err := s.fetchJSONWithFallback(ctx, s.cfg.SelfhstIndexPrimary, s.cfg.SelfhstIndexFallback)
	if err != nil {
		return nil, err
	}
	var items []selfhstRawItem
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, err
	}
	entries := make([]CatalogEntry, 0, len(items))
	for _, item := range items {
		slug := strings.ToLower(strings.TrimSpace(item.Reference))
		if !slugPattern.MatchString(slug) {
			continue
		}
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = slug
		}
		hasSVG := bool(item.SVG)
		hasWebP := bool(item.WebP)
		hasPNG := bool(item.PNG)
		formats := buildAvailableFormats(hasSVG, hasWebP, hasPNG)
		if len(formats) == 0 {
			continue
		}
		entries = append(entries, CatalogEntry{
			Source:           SourceSelfhst,
			Slug:             slug,
			Name:             name,
			Tags:             []string(item.Tags),
			HasSVG:           hasSVG,
			HasWebP:          hasWebP,
			HasPNG:           hasPNG,
			HasLight:         bool(item.Light),
			HasDark:          bool(item.Dark),
			AvailableFormats: formats,
			PreferredFormat:  formats[0],
		})
	}
	if len(entries) == 0 {
		return nil, errors.New("empty selfhst index")
	}
	return entries, nil
}

func (s *CatalogService) fetchDashboardIndex(ctx context.Context) ([]CatalogEntry, error) {
	raw, err := s.fetchJSONWithFallback(ctx, s.cfg.DashboardIndexPrimary, s.cfg.DashboardIndexFallback)
	if err != nil {
		return nil, err
	}
	var rawMap map[string]dashboardRawItem
	if err := json.Unmarshal(raw, &rawMap); err != nil {
		return nil, err
	}
	keys := make([]string, 0, len(rawMap))
	for k := range rawMap {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	entries := make([]CatalogEntry, 0, len(keys))
	for _, key := range keys {
		slug := strings.ToLower(strings.TrimSpace(key))
		if !slugPattern.MatchString(slug) {
			continue
		}
		meta := rawMap[key]
		base := strings.ToLower(strings.TrimSpace(meta.Base))
		hasSVG, hasWebP, hasPNG := dashboardFormatsForBase(base)
		formats := buildAvailableFormats(hasSVG, hasWebP, hasPNG)
		if len(formats) == 0 {
			continue
		}
		var hasLight, hasDark bool
		var lightSlug, darkSlug string
		if meta.Colors != nil {
			if ls := strings.ToLower(strings.TrimSpace(meta.Colors.Light)); slugPattern.MatchString(ls) {
				hasLight = true
				lightSlug = ls
			}
			if ds := strings.ToLower(strings.TrimSpace(meta.Colors.Dark)); slugPattern.MatchString(ds) {
				hasDark = true
				darkSlug = ds
			}
		}
		entries = append(entries, CatalogEntry{
			Source:           SourceDashboardIcons,
			Slug:             slug,
			Name:             humanizeSlug(slug),
			Aliases:          cleanStringList(meta.Aliases),
			Tags:             cleanStringList(meta.Categories),
			HasSVG:           hasSVG,
			HasWebP:          hasWebP,
			HasPNG:           hasPNG,
			HasLight:         hasLight,
			HasDark:          hasDark,
			LightSlug:        lightSlug,
			DarkSlug:         darkSlug,
			AvailableFormats: formats,
			PreferredFormat:  formats[0],
		})
	}
	if len(entries) == 0 {
		return nil, errors.New("empty dashboard-icons index")
	}
	return entries, nil
}

func (s *CatalogService) fetchJSONWithFallback(ctx context.Context, primary, fallback string) ([]byte, error) {
	data, err := s.doGET(ctx, primary, maxIndexResponseBytes)
	if err == nil {
		return data, nil
	}
	if fallback != "" && fallback != primary {
		return s.doGET(ctx, fallback, maxIndexResponseBytes)
	}
	return nil, err
}

func (s *CatalogService) doGET(ctx context.Context, targetURL string, maxBytes int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "leon-panel-hd-catalog/1.0")
	req.Header.Set("Accept", "application/json,*/*;q=0.5")

	resp, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	if resp.ContentLength > maxBytes {
		return nil, errors.New("index exceeds maximum allowed size")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, errors.New("index exceeds maximum allowed size")
	}
	return data, nil
}

func (s *CatalogService) loadDiskCache() (diskCachePayload, time.Time, bool) {
	raw, err := os.ReadFile(s.cfg.DiskCachePath)
	if err != nil || len(raw) == 0 {
		return diskCachePayload{}, time.Time{}, false
	}
	var payload diskCachePayload
	if err := json.Unmarshal(raw, &payload); err != nil || len(payload.Entries) == 0 {
		return diskCachePayload{}, time.Time{}, false
	}
	// Re-validate slugs loaded from disk cache to keep cache poisoning harmless.
	valid := make([]CatalogEntry, 0, len(payload.Entries))
	for _, e := range payload.Entries {
		if (e.Source != SourceSelfhst && e.Source != SourceDashboardIcons) || !slugPattern.MatchString(e.Slug) {
			continue
		}
		if e.LightSlug != "" && !slugPattern.MatchString(e.LightSlug) {
			e.LightSlug = ""
			e.HasLight = false
		}
		if e.DarkSlug != "" && !slugPattern.MatchString(e.DarkSlug) {
			e.DarkSlug = ""
			e.HasDark = false
		}
		valid = append(valid, e)
	}
	if len(valid) == 0 {
		return diskCachePayload{}, time.Time{}, false
	}
	payload.Entries = valid
	updatedAt, err := time.Parse(time.RFC3339, payload.UpdatedAt)
	if err != nil {
		updatedAt = time.Time{}
	}
	return payload, updatedAt, true
}

func (s *CatalogService) saveDiskCache(payload diskCachePayload) {
	dir := filepath.Dir(s.cfg.DiskCachePath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	tmp, err := os.CreateTemp(dir, "catalog-*.tmp")
	if err != nil {
		return
	}
	tmpName := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return
	}
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return
	}
	if err := os.Rename(tmpName, s.cfg.DiskCachePath); err != nil {
		_ = os.Remove(tmpName)
	}
}

func (s *CatalogService) lookupEntry(source, slug string) (CatalogEntry, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.byKey[entryKey(source, slug)]
	return e, ok
}

func buildEntryMap(entries []CatalogEntry) map[string]CatalogEntry {
	m := make(map[string]CatalogEntry, len(entries))
	for _, e := range entries {
		m[entryKey(e.Source, e.Slug)] = e
	}
	return m
}

func dashboardFormatsForBase(base string) (hasSVG, hasWebP, hasPNG bool) {
	switch base {
	case "png":
		return false, false, true
	case "webp":
		return false, true, true
	default:
		return true, true, true
	}
}

func buildAvailableFormats(hasSVG, hasWebP, hasPNG bool) []string {
	out := make([]string, 0, 3)
	if hasSVG {
		out = append(out, FormatSVG)
	}
	if hasWebP {
		out = append(out, FormatWebP)
	}
	if hasPNG {
		out = append(out, FormatPNG)
	}
	return out
}

func cleanStringList(items []string) []string {
	if len(items) == 0 {
		return nil
	}
	out := make([]string, 0, len(items))
	for _, item := range items {
		if t := strings.TrimSpace(item); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func humanizeSlug(slug string) string {
	parts := strings.Split(slug, "-")
	for i, p := range parts {
		if len(p) == 0 {
			continue
		}
		parts[i] = strings.ToUpper(p[:1]) + p[1:]
	}
	return strings.Join(parts, " ")
}
