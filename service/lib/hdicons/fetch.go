package hdicons

import (
	"context"
	"errors"
	"fmt"
	"io"
	"leon-panel/lib/siteFavicon"
	"net/http"
	"net/url"
	"strings"
)

var (
	ErrInvalidSource  = errors.New("不支持的图标来源")
	ErrInvalidSlug    = errors.New("图标标识格式不合法")
	ErrInvalidFormat  = errors.New("不支持的图标格式")
	ErrInvalidVariant = errors.New("不支持的图标配色变体")
	ErrIconTooLarge   = errors.New("图标文件超过 2 MB 上限")
	ErrIconFetchFail  = errors.New("从高清图标库拉取失败")
)

// ValidateSaveParams strictly validates source, slug, format, and variant against
// explicit allowlists so callers can never inject arbitrary URLs or path traversal segments.
func ValidateSaveParams(params SaveIconParams) (NormalizedSaveParams, error) {
	source := strings.ToLower(strings.TrimSpace(params.Source))
	if source != SourceSelfhst && source != SourceDashboardIcons {
		return NormalizedSaveParams{}, ErrInvalidSource
	}

	slug := strings.TrimSpace(params.Slug)
	if !slugPattern.MatchString(slug) {
		return NormalizedSaveParams{}, ErrInvalidSlug
	}

	format := strings.ToLower(strings.TrimSpace(params.Format))
	if format == "" {
		format = FormatSVG
	}
	if format != FormatSVG && format != FormatWebP && format != FormatPNG {
		return NormalizedSaveParams{}, ErrInvalidFormat
	}

	variant := strings.ToLower(strings.TrimSpace(params.Variant))
	if variant == "" || variant == VariantDefault {
		variant = VariantDefault
	} else if variant != VariantLight && variant != VariantDark {
		return NormalizedSaveParams{}, ErrInvalidVariant
	}

	return NormalizedSaveParams{
		Source:  source,
		Slug:    slug,
		Format:  format,
		Variant: variant,
	}, nil
}

// FetchIcon downloads a single allowlisted catalog icon (primary jsDelivr CDN, GitHub raw fallback),
// enforces the 2 MB size cap, rejects redirects outside allowed base hosts, and validates image/SVG safety.
func (s *CatalogService) FetchIcon(ctx context.Context, params SaveIconParams) (*FetchedIcon, error) {
	norm, err := ValidateSaveParams(params)
	if err != nil {
		return nil, err
	}
	if ctx == nil {
		ctx = context.Background()
	}

	entry, ok := s.lookupEntry(norm.Source, norm.Slug)
	if !ok {
		entry = CatalogEntry{
			Source: norm.Source,
			Slug:   norm.Slug,
		}
	}

	primaryURL := s.buildAssetURL(entry, norm.Format, norm.Variant, true)
	fallbackURL := s.buildAssetURL(entry, norm.Format, norm.Variant, false)
	if primaryURL == "" {
		return nil, ErrInvalidSlug
	}

	allowedHosts := s.allowedAssetHosts(norm.Source)
	client := s.newAssetClient(allowedHosts)

	var lastErr error
	for _, targetURL := range []string{primaryURL, fallbackURL} {
		if targetURL == "" {
			continue
		}
		data, ct, dlErr := s.downloadAsset(ctx, client, targetURL)
		if dlErr != nil {
			lastErr = dlErr
			if errors.Is(dlErr, ErrIconTooLarge) {
				return nil, dlErr
			}
			continue
		}
		inspected, inspErr := siteFavicon.InspectAndSanitizeIcon(data, ct, targetURL)
		if inspErr != nil {
			return nil, inspErr
		}
		if inspected.Format != norm.Format {
			return nil, fmt.Errorf("图标格式不匹配（期望 %s，实际 %s）", norm.Format, inspected.Format)
		}
		return &FetchedIcon{
			Source:   norm.Source,
			Slug:     norm.Slug,
			Format:   inspected.Format,
			Variant:  norm.Variant,
			Ext:      inspected.Ext,
			Data:     inspected.Data,
			Width:    inspected.Width,
			Height:   inspected.Height,
			IsVector: inspected.IsVector,
			Quality:  inspected.Quality,
			SHA256:   inspected.SHA256,
		}, nil
	}

	if lastErr != nil {
		return nil, fmt.Errorf("%w: %v", ErrIconFetchFail, lastErr)
	}
	return nil, ErrIconFetchFail
}

func (s *CatalogService) buildAssetURL(entry CatalogEntry, format, variant string, primary bool) string {
	var base string
	switch entry.Source {
	case SourceSelfhst:
		if primary {
			base = s.cfg.SelfhstAssetPrimary
		} else {
			base = s.cfg.SelfhstAssetFallback
		}
	case SourceDashboardIcons:
		if primary {
			base = s.cfg.DashboardAssetPrimary
		} else {
			base = s.cfg.DashboardAssetFallback
		}
	default:
		return ""
	}
	base = strings.TrimRight(base, "/")

	stem := entry.Slug
	switch variant {
	case VariantLight:
		if entry.Source == SourceDashboardIcons && entry.LightSlug != "" && slugPattern.MatchString(entry.LightSlug) {
			stem = entry.LightSlug
		} else {
			stem = entry.Slug + "-light"
		}
	case VariantDark:
		if entry.Source == SourceDashboardIcons && entry.DarkSlug != "" && slugPattern.MatchString(entry.DarkSlug) {
			stem = entry.DarkSlug
		} else {
			stem = entry.Slug + "-dark"
		}
	}

	if !slugPattern.MatchString(stem) {
		return ""
	}
	if format != FormatSVG && format != FormatWebP && format != FormatPNG {
		return ""
	}
	return fmt.Sprintf("%s/%s/%s.%s", base, format, stem, format)
}

func (s *CatalogService) allowedAssetHosts(source string) map[string]struct{} {
	hosts := make(map[string]struct{}, 2)
	add := func(raw string) {
		if u, err := url.Parse(raw); err == nil && u.Host != "" {
			hosts[strings.ToLower(u.Host)] = struct{}{}
		}
	}
	if source == SourceSelfhst {
		add(s.cfg.SelfhstAssetPrimary)
		add(s.cfg.SelfhstAssetFallback)
	} else {
		add(s.cfg.DashboardAssetPrimary)
		add(s.cfg.DashboardAssetFallback)
	}
	return hosts
}

func (s *CatalogService) newAssetClient(allowedHosts map[string]struct{}) *http.Client {
	baseTransport := s.client.Transport
	return &http.Client{
		Timeout:   s.cfg.FetchTimeout,
		Transport: baseTransport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 {
				return errors.New("too many redirects")
			}
			scheme := strings.ToLower(req.URL.Scheme)
			if scheme != "http" && scheme != "https" {
				return errors.New("disallowed redirect scheme")
			}
			if len(via) > 0 && strings.EqualFold(via[0].URL.Scheme, "https") && scheme != "https" {
				return errors.New("disallowed https downgrade redirect")
			}
			if _, ok := allowedHosts[strings.ToLower(req.URL.Host)]; !ok {
				return errors.New("disallowed redirect host")
			}
			return nil
		},
	}
}

func (s *CatalogService) downloadAsset(ctx context.Context, client *http.Client, targetURL string) ([]byte, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("User-Agent", "leon-panel-hd-catalog/1.0")
	req.Header.Set("Accept", "image/svg+xml,image/webp,image/png,*/*;q=0.5")

	resp, err := client.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	if resp.ContentLength > s.cfg.MaxIconBytes {
		return nil, "", ErrIconTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, s.cfg.MaxIconBytes+1))
	if err != nil {
		return nil, "", err
	}
	if int64(len(data)) > s.cfg.MaxIconBytes {
		return nil, "", ErrIconTooLarge
	}
	if len(data) == 0 {
		return nil, "", errors.New("empty icon body")
	}
	return data, resp.Header.Get("Content-Type"), nil
}
