package hdicons

import (
	"context"
	"net"
	"net/url"
	"sort"
	"strings"
)

var (
	commonSubdomainNoise = map[string]struct{}{
		"www": {}, "app": {}, "my": {}, "web": {}, "admin": {}, "panel": {},
		"console": {}, "portal": {}, "hub": {}, "cloud": {}, "api": {}, "m": {},
		"dev": {}, "prod": {}, "stage": {}, "staging": {}, "test": {}, "srv": {},
		"server": {}, "host": {}, "node": {}, "nas": {}, "home": {}, "lan": {},
	}

	ignoredTLDs = map[string]struct{}{
		"com": {}, "net": {}, "org": {}, "io": {}, "cn": {}, "co": {}, "uk": {},
		"de": {}, "jp": {}, "fr": {}, "me": {}, "tv": {}, "cc": {}, "app": {},
		"dev": {}, "ai": {}, "cloud": {}, "site": {}, "top": {}, "xyz": {}, "info": {},
		"local": {}, "lan": {}, "internal": {}, "home": {}, "arpa": {}, "localdomain": {},
		"intranet": {}, "corp": {}, "private": {}, "localnet": {}, "gov": {}, "edu": {},
	}

	serviceAliasHints = map[string]string{
		"pve":          "proxmox",
		"proxmox-ve":   "proxmox",
		"dsm":          "synology",
		"hass":         "home-assistant",
		"ha":           "home-assistant",
		"qb":           "qbittorrent",
		"tr":           "transmission",
		"npm":          "nginx-proxy-manager",
		"adguard":      "adguard-home",
		"pihole":       "pi-hole",
		"kuma":         "uptime-kuma",
		"vw":           "vaultwarden",
		"bw":           "bitwarden",
		"gh":           "github",
		"gl":           "gitlab",
		"gpt":          "chatgpt",
		"openai":       "chatgpt",
		"openwebui":    "open-webui",
		"hf":           "huggingface",
		"immich-app":   "immich",
		"nextcloud-io": "nextcloud",
	}

	featuredSlugs = map[string]int{
		"github": 100, "docker": 99, "proxmox": 98, "synology": 97, "jellyfin": 96,
		"home-assistant": 95, "grafana": 94, "portainer": 93, "adguard-home": 92,
		"nginx-proxy-manager": 91, "cloudflare": 90, "tailscale": 89, "vaultwarden": 88,
		"immich": 87, "qbittorrent": 86, "nextcloud": 85, "openwrt": 84, "uptime-kuma": 83,
		"chatgpt": 82, "claude": 81, "ollama": 80, "n8n": 79, "memos": 78, "gitea": 77,
		"gitlab": 76, "notion": 75, "youtube": 74, "bilibili": 73, "plex": 72, "emby": 71,
		"truenas": 70, "unraid": 69, "traefik": 68, "caddy": 67, "pi-hole": 66, "prometheus": 65,
	}
)

// ExtractHintsFromURL extracts normalized search tokens from a site URL and optional extra hints
// (such as HTML <title>, manifest name, or card title).
func ExtractHintsFromURL(rawURL string, extraHints ...string) []string {
	seen := make(map[string]struct{}, 12)
	out := make([]string, 0, 12)
	add := func(raw string) {
		norm := normalizeToken(raw)
		if len(norm) < 2 {
			return
		}
		if _, exists := seen[norm]; !exists {
			seen[norm] = struct{}{}
			out = append(out, norm)
		}
		if alias, ok := serviceAliasHints[norm]; ok {
			if _, exists := seen[alias]; !exists {
				seen[alias] = struct{}{}
				out = append(out, alias)
			}
		}
	}

	trimmedURL := strings.TrimSpace(rawURL)
	if trimmedURL != "" {
		parseTarget := trimmedURL
		if !strings.Contains(parseTarget, "://") {
			parseTarget = "https://" + strings.TrimPrefix(parseTarget, "//")
		}
		if u, err := url.Parse(parseTarget); err == nil {
			host := strings.ToLower(strings.TrimRight(u.Hostname(), "."))
			if host != "" && net.ParseIP(host) == nil {
				labels := strings.Split(host, ".")
				meaningful := make([]string, 0, len(labels))
				for i, label := range labels {
					if label == "" {
						continue
					}
					if i == len(labels)-1 {
						if _, isTLD := ignoredTLDs[label]; isTLD {
							continue
						}
					}
					if i == len(labels)-2 && len(labels) >= 3 {
						if _, isCo := ignoredTLDs[label]; isCo && len(label) <= 3 {
							continue
						}
					}
					if _, isNoise := commonSubdomainNoise[label]; isNoise && len(labels) > 1 {
						continue
					}
					meaningful = append(meaningful, label)
				}
				// Add hostname labels (subdomain & primary domain label)
				for _, m := range meaningful {
					add(m)
					if strings.Contains(m, "-") || strings.Contains(m, "_") {
						for _, part := range strings.FieldsFunc(m, func(r rune) bool { return r == '-' || r == '_' }) {
							if len(part) >= 3 {
								add(part)
							}
						}
					}
				}
			}
		}
	}

	for _, hint := range extraHints {
		cleaned := strings.TrimSpace(hint)
		if cleaned == "" {
			continue
		}
		add(cleaned)
		for _, part := range strings.FieldsFunc(cleaned, func(r rune) bool {
			return r == ' ' || r == '|' || r == '-' || r == '_' || r == '/' || r == ':' || r == '·' || r == '—'
		}) {
			normPart := normalizeToken(part)
			if len(normPart) >= 2 {
				add(normPart)
			}
		}
	}

	return out
}

func (s *CatalogService) Search(ctx context.Context, params SearchParams) SearchResult {
	entries, warnings, degraded := s.getSnapshot(ctx)

	sourceFilter := strings.ToLower(strings.TrimSpace(params.Source))
	if sourceFilter == "" {
		sourceFilter = SourceAll
	}
	if sourceFilter != SourceAll && sourceFilter != SourceSelfhst && sourceFilter != SourceDashboardIcons {
		sourceFilter = SourceAll
	}

	limit := params.Limit
	if limit <= 0 {
		limit = defaultSearchLimit
	}
	if limit > maxSearchLimit {
		limit = maxSearchLimit
	}

	query := strings.TrimSpace(params.Query)
	hints := ExtractHintsFromURL(params.URL, params.Hints...)

	var matched []SearchItem
	if query != "" {
		normQ := normalizeToken(query)
		compactQ := compactToken(normQ)
		if aliasTarget, ok := serviceAliasHints[normQ]; ok && aliasTarget != normQ {
			hints = append([]string{aliasTarget}, hints...)
		}
		for _, entry := range entries {
			if sourceFilter != SourceAll && entry.Source != sourceFilter {
				continue
			}
			score, matchedBy := scoreEntryForQuery(entry, normQ, compactQ)
			if score == 0 {
				// Also check alias expansion (e.g. "pve" -> "proxmox").
				if aliasTarget, ok := serviceAliasHints[normQ]; ok {
					aScore, aBy := scoreEntryForQuery(entry, aliasTarget, compactToken(aliasTarget))
					if aScore > 0 {
						score = aScore - 40
						if aBy == "exact" {
							matchedBy = "alias"
						} else {
							matchedBy = aBy
						}
					}
				}
			}
			if score <= 0 {
				continue
			}
			matched = append(matched, s.toSearchItem(entry, score+formatPriorityBonus(entry.PreferredFormat), matchedBy))
		}
	} else if len(hints) > 0 {
		for _, entry := range entries {
			if sourceFilter != SourceAll && entry.Source != sourceFilter {
				continue
			}
			bestScore := 0
			for i, h := range hints {
				hScore, _ := scoreEntryForQuery(entry, h, compactToken(h))
				if hScore >= 550 {
					// Favor earlier hints (domain labels / primary title tokens).
					weighted := hScore - i*8
					if weighted > bestScore {
						bestScore = weighted
					}
				}
			}
			if bestScore <= 0 {
				continue
			}
			matched = append(matched, s.toSearchItem(entry, bestScore+formatPriorityBonus(entry.PreferredFormat), "url"))
		}
	} else {
		for _, entry := range entries {
			if sourceFilter != SourceAll && entry.Source != sourceFilter {
				continue
			}
			score := 100
			if rank, ok := featuredSlugs[entry.Slug]; ok {
				score = 500 + rank
			}
			matched = append(matched, s.toSearchItem(entry, score+formatPriorityBonus(entry.PreferredFormat), "featured"))
		}
	}

	sort.SliceStable(matched, func(i, j int) bool {
		if matched[i].Score != matched[j].Score {
			return matched[i].Score > matched[j].Score
		}
		if len(matched[i].Slug) != len(matched[j].Slug) {
			return len(matched[i].Slug) < len(matched[j].Slug)
		}
		if matched[i].Source != matched[j].Source {
			return matched[i].Source < matched[j].Source
		}
		return matched[i].Slug < matched[j].Slug
	})

	total := len(matched)
	if len(matched) > limit {
		matched = matched[:limit]
	}
	if matched == nil {
		matched = []SearchItem{}
	}
	return SearchResult{
		Items:    matched,
		Total:    total,
		Warnings: warnings,
		Degraded: degraded,
		Hints:    hints,
	}
}

// SuggestForSite returns high-confidence catalog icon matches for a site URL and metadata hints,
// deduplicated by normalized slug to avoid returning identical brands from both catalogs.
func (s *CatalogService) SuggestForSite(ctx context.Context, rawURL string, extraHints []string, limit int) ([]SearchItem, []string) {
	if limit <= 0 {
		limit = 3
	}
	hints := ExtractHintsFromURL(rawURL, extraHints...)
	if len(hints) == 0 {
		return nil, nil
	}
	res := s.Search(ctx, SearchParams{
		URL:    rawURL,
		Hints:  extraHints,
		Source: SourceAll,
		Limit:  limit * 4,
	})
	picked := make([]SearchItem, 0, limit)
	seen := make(map[string]struct{}, limit)
	for _, item := range res.Items {
		if item.Score < 560 {
			continue
		}
		key := compactToken(item.Slug)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		picked = append(picked, item)
		if len(picked) >= limit {
			break
		}
	}
	return picked, res.Warnings
}

func scoreEntryForQuery(entry CatalogEntry, normQ, compactQ string) (int, string) {
	if normQ == "" {
		return 0, ""
	}
	normSlug := normalizeToken(entry.Slug)
	compactSlug := compactToken(normSlug)
	normName := normalizeToken(entry.Name)
	compactName := compactToken(normName)

	// Tier 1: exact match on slug or name
	if normSlug == normQ || compactSlug == compactQ || normName == normQ || compactName == compactQ {
		return 1000, "exact"
	}

	// Tier 2: exact match on alias
	for _, alias := range entry.Aliases {
		na := normalizeToken(alias)
		if na == normQ || compactToken(na) == compactQ {
			return 900, "alias"
		}
	}

	// Tier 3: prefix match on slug or name
	if strings.HasPrefix(normSlug, normQ) || strings.HasPrefix(compactSlug, compactQ) ||
		strings.HasPrefix(normName, normQ) || strings.HasPrefix(compactName, compactQ) {
		return 700, "prefix"
	}

	// Tier 4: prefix match on alias or exact/prefix match on tag
	for _, alias := range entry.Aliases {
		na := normalizeToken(alias)
		if strings.HasPrefix(na, normQ) || strings.HasPrefix(compactToken(na), compactQ) {
			return 560, "alias"
		}
	}
	for _, tag := range entry.Tags {
		nt := normalizeToken(tag)
		if nt == normQ || strings.HasPrefix(nt, normQ) {
			return 550, "alias"
		}
	}

	// Tier 5: substring match on slug or name
	if strings.Contains(normSlug, normQ) || strings.Contains(compactSlug, compactQ) ||
		strings.Contains(normName, normQ) || strings.Contains(compactName, compactQ) {
		return 400, "substring"
	}

	// Tier 6: substring match on alias or tag
	for _, alias := range entry.Aliases {
		na := normalizeToken(alias)
		if strings.Contains(na, normQ) || strings.Contains(compactToken(na), compactQ) {
			return 300, "substring"
		}
	}
	for _, tag := range entry.Tags {
		nt := normalizeToken(tag)
		if strings.Contains(nt, normQ) || strings.Contains(compactToken(nt), compactQ) {
			return 300, "substring"
		}
	}

	return 0, ""
}

func formatPriorityBonus(format string) int {
	switch format {
	case FormatSVG:
		return 30
	case FormatWebP:
		return 20
	case FormatPNG:
		return 10
	default:
		return 0
	}
}

func (s *CatalogService) toSearchItem(entry CatalogEntry, score int, matchedBy string) SearchItem {
	previewPrimary := s.buildAssetURL(entry, entry.PreferredFormat, VariantDefault, true)
	var previewLight, previewDark string
	if entry.HasLight {
		previewLight = s.buildAssetURL(entry, entry.PreferredFormat, VariantLight, true)
	}
	if entry.HasDark {
		previewDark = s.buildAssetURL(entry, entry.PreferredFormat, VariantDark, true)
	}
	return SearchItem{
		Source:           entry.Source,
		Slug:             entry.Slug,
		Name:             entry.Name,
		Tags:             entry.Tags,
		Aliases:          entry.Aliases,
		AvailableFormats: entry.AvailableFormats,
		PreferredFormat:  entry.PreferredFormat,
		HasLight:         entry.HasLight,
		HasDark:          entry.HasDark,
		PreviewURL:       previewPrimary,
		PreviewLightURL:  previewLight,
		PreviewDarkURL:   previewDark,
		MatchedBy:        matchedBy,
		Score:            score,
	}
}

func normalizeToken(raw string) string {
	lower := strings.ToLower(strings.TrimSpace(raw))
	if lower == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(lower))
	lastHyphen := false
	for _, r := range lower {
		isAlnum := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9')
		if isAlnum {
			b.WriteRune(r)
			lastHyphen = false
		} else if r >= 0x4e00 && r <= 0x9fff {
			b.WriteRune(r)
			lastHyphen = false
		} else if (r == '-' || r == '_' || r == ' ' || r == '.') && !lastHyphen && b.Len() > 0 {
			b.WriteByte('-')
			lastHyphen = true
		}
	}
	return strings.Trim(b.String(), "-")
}

func compactToken(raw string) string {
	return strings.ReplaceAll(raw, "-", "")
}
