package hdicons

import (
	"encoding/json"
	"strings"
)

const (
	SourceAll            = "all"
	SourceSelfhst        = "selfhst"
	SourceDashboardIcons = "dashboard-icons"

	FormatSVG  = "svg"
	FormatWebP = "webp"
	FormatPNG  = "png"

	VariantDefault = "default"
	VariantLight   = "light"
	VariantDark    = "dark"

	DefaultSelfhstIndexPrimary  = "https://cdn.jsdelivr.net/gh/selfhst/icons@main/index.json"
	DefaultSelfhstIndexFallback = "https://raw.githubusercontent.com/selfhst/icons/main/index.json"
	DefaultSelfhstAssetPrimary  = "https://cdn.jsdelivr.net/gh/selfhst/icons@main"
	DefaultSelfhstAssetFallback = "https://raw.githubusercontent.com/selfhst/icons/main"

	DefaultDashboardIndexPrimary  = "https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons@main/metadata.json"
	DefaultDashboardIndexFallback = "https://raw.githubusercontent.com/homarr-labs/dashboard-icons/main/metadata.json"
	DefaultDashboardAssetPrimary  = "https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons@main"
	DefaultDashboardAssetFallback = "https://raw.githubusercontent.com/homarr-labs/dashboard-icons/main"
)

type CatalogEntry struct {
	Source           string   `json:"source"`
	Slug             string   `json:"slug"`
	Name             string   `json:"name"`
	Aliases          []string `json:"aliases,omitempty"`
	Tags             []string `json:"tags,omitempty"`
	HasSVG           bool     `json:"hasSvg"`
	HasWebP          bool     `json:"hasWebp"`
	HasPNG           bool     `json:"hasPng"`
	HasLight         bool     `json:"hasLight"`
	HasDark          bool     `json:"hasDark"`
	LightSlug        string   `json:"lightSlug,omitempty"`
	DarkSlug         string   `json:"darkSlug,omitempty"`
	AvailableFormats []string `json:"availableFormats"`
	PreferredFormat  string   `json:"preferredFormat"`
}

type SearchParams struct {
	Query  string
	URL    string
	Source string
	Limit  int
	Hints  []string
}

type SearchItem struct {
	Source           string   `json:"source"`
	Slug             string   `json:"slug"`
	Name             string   `json:"name"`
	Tags             []string `json:"tags,omitempty"`
	Aliases          []string `json:"aliases,omitempty"`
	AvailableFormats []string `json:"availableFormats"`
	PreferredFormat  string   `json:"preferredFormat"`
	HasLight         bool     `json:"hasLight"`
	HasDark          bool     `json:"hasDark"`
	PreviewURL       string   `json:"previewUrl"`
	PreviewLightURL  string   `json:"previewLightUrl,omitempty"`
	PreviewDarkURL   string   `json:"previewDarkUrl,omitempty"`
	MatchedBy        string   `json:"matchedBy"`
	Score            int      `json:"score"`
}

type SearchResult struct {
	Items    []SearchItem `json:"items"`
	Total    int          `json:"total"`
	Warnings []string     `json:"warnings,omitempty"`
	Degraded bool         `json:"degraded"`
	Hints    []string     `json:"hints,omitempty"`
}

type SaveIconParams struct {
	Source  string `json:"source"`
	Slug    string `json:"slug"`
	Format  string `json:"format"`
	Variant string `json:"variant"`
}

type NormalizedSaveParams struct {
	Source  string
	Slug    string
	Format  string
	Variant string
}

type FetchedIcon struct {
	Source   string
	Slug     string
	Format   string
	Variant  string
	Ext      string
	Data     []byte
	Width    int
	Height   int
	IsVector bool
	Quality  string
	SHA256   string
}

type diskCachePayload struct {
	UpdatedAt string         `json:"updatedAt"`
	Entries   []CatalogEntry `json:"entries"`
	Warnings  []string       `json:"warnings,omitempty"`
	Degraded  bool           `json:"degraded"`
}

type selfhstRawItem struct {
	Name      string          `json:"Name"`
	Reference string          `json:"Reference"`
	SVG       flexBool        `json:"SVG"`
	PNG       flexBool        `json:"PNG"`
	WebP      flexBool        `json:"WebP"`
	Light     flexBool        `json:"Light"`
	Dark      flexBool        `json:"Dark"`
	Tags      flexStringSlice `json:"Tags"`
}

type dashboardRawItem struct {
	Base       string   `json:"base"`
	Aliases    []string `json:"aliases"`
	Categories []string `json:"categories"`
	Colors     *struct {
		Light string `json:"light"`
		Dark  string `json:"dark"`
	} `json:"colors"`
}

type flexBool bool

func (b *flexBool) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		*b = false
		return nil
	}
	var boolVal bool
	if err := json.Unmarshal(data, &boolVal); err == nil {
		*b = flexBool(boolVal)
		return nil
	}
	var strVal string
	if err := json.Unmarshal(data, &strVal); err == nil {
		switch strings.ToLower(strings.TrimSpace(strVal)) {
		case "yes", "true", "1", "y":
			*b = true
		default:
			*b = false
		}
		return nil
	}
	*b = false
	return nil
}

type flexStringSlice []string

func (s *flexStringSlice) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		*s = nil
		return nil
	}
	var arr []string
	if err := json.Unmarshal(data, &arr); err == nil {
		out := make([]string, 0, len(arr))
		for _, item := range arr {
			if t := strings.TrimSpace(item); t != "" {
				out = append(out, t)
			}
		}
		*s = out
		return nil
	}
	var raw string
	if err := json.Unmarshal(data, &raw); err == nil {
		parts := strings.Split(raw, ",")
		out := make([]string, 0, len(parts))
		for _, p := range parts {
			if t := strings.TrimSpace(p); t != "" {
				out = append(out, t)
			}
		}
		*s = out
		return nil
	}
	*s = nil
	return nil
}
