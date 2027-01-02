package panelApiStructs

import (
	"leon-panel/api/api_v1/common/apiData/commonApiStructs"
	"leon-panel/lib/hdicons"
	"leon-panel/lib/siteFavicon"
	"leon-panel/models"
)

type ItemIconEditRequest struct {
	models.ItemIcon
	IconJson string
}

type ItemIconSaveSortRequest struct {
	SortItems       []commonApiStructs.SortRequestItem `json:"sortItems"`
	ItemIconGroupId uint                               `json:"itemIconGroupId"`
}

type ItemIconGetSiteFaviconReq struct {
	Url string `json:"url"`
}

type ItemIconGetSiteFaviconResp struct {
	IconUrl string `json:"iconUrl"`
}

type HdCatalogSearchReq struct {
	Query  string `json:"q"`
	URL    string `json:"url"`
	Source string `json:"source"`
	Limit  int    `json:"limit"`
}

type HdCatalogSearchResp struct {
	Items    []hdicons.SearchItem `json:"items"`
	Total    int                  `json:"total"`
	Warnings []string             `json:"warnings,omitempty"`
	Degraded bool                 `json:"degraded"`
	Hints    []string             `json:"hints,omitempty"`
}

type SaveHdIconReq struct {
	Source  string `json:"source"`
	Slug    string `json:"slug"`
	Format  string `json:"format"`
	Variant string `json:"variant"`
}

type SaveIconResp struct {
	IconUrl  string `json:"iconUrl"`
	Format   string `json:"format"`
	Width    int    `json:"width,omitempty"`
	Height   int    `json:"height,omitempty"`
	IsVector bool   `json:"isVector"`
	Quality  string `json:"quality"`
}

type DiscoverSiteIconsReq struct {
	Url               string `json:"url"`
	Title             string `json:"title"`
	AllowInsecureTls  bool   `json:"allowInsecureTls"`
	UsePublicFallback bool   `json:"usePublicFallback"`
	Limit             int    `json:"limit"`
}

type DiscoverSiteIconsResp struct {
	PageTitle             string                                `json:"pageTitle,omitempty"`
	Host                  string                                `json:"host"`
	Candidates            []siteFavicon.DiscoveredIconCandidate `json:"candidates"`
	Warnings              []string                              `json:"warnings,omitempty"`
	PublicFallbackSkipped bool                                  `json:"publicFallbackSkipped,omitempty"`
	TlsVerificationFailed bool                                  `json:"tlsVerificationFailed,omitempty"`
}

type SaveDiscoveredIconReq struct {
	CandidateId string `json:"candidateId"`
}
