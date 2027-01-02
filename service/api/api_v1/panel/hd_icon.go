package panel

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"leon-panel/api/api_v1/common/apiData/panelApiStructs"
	"leon-panel/api/api_v1/common/apiReturn"
	"leon-panel/api/api_v1/common/base"
	"leon-panel/global"
	"leon-panel/lib/cmn"
	"leon-panel/lib/hdicons"
	"leon-panel/lib/siteFavicon"
	"leon-panel/models"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
)

var (
	hdCatalogService         = hdicons.DefaultService()
	discoveredCandidateStore = siteFavicon.DefaultCandidateStore
	discoverSiteIconsFn      = siteFavicon.DiscoverSiteIcons
)

func configuredUploadRoot() string {
	if global.Config != nil {
		if configured := strings.TrimSpace(global.Config.GetValueString("base", "source_path")); configured != "" {
			return configured
		}
	}
	return "./uploads"
}

func saveIconBytesToUploads(userID uint, displayName, ext string, data []byte) (string, error) {
	if userID == 0 || len(data) == 0 {
		return "", errors.New("invalid icon save request")
	}
	switch ext {
	case ".svg", ".png", ".webp", ".jpg", ".gif", ".ico":
	default:
		return "", errors.New("unsupported icon extension")
	}
	configUpload := configuredUploadRoot()
	now := time.Now()
	saveDir := fmt.Sprintf("%s/%d/%d/%d", strings.TrimRight(configUpload, "/"), now.Year(), now.Month(), now.Day())
	randName, err := cmn.BuildCryptoRandToken(24)
	if err != nil {
		randName = cmn.Md5(fmt.Sprintf("%s%d%d", displayName, userID, now.UnixNano()))
	}
	filePath := saveDir + "/" + randName + ext
	if err := cmn.SaveNewImage(filePath, bytes.NewReader(data)); err != nil {
		return "", err
	}

	safeDisplay := strings.TrimSpace(displayName)
	if safeDisplay == "" {
		safeDisplay = "icon"
	}
	mFile := models.File{}
	if _, err := mFile.AddFile(userID, safeDisplay, ext, filePath, models.FileCategoryIcon); err != nil {
		_ = os.Remove(filePath)
		return "", err
	}
	return cmn.UploadPublicURLWithSource(configUpload, filePath), nil
}

func (a *ItemIcon) HdCatalogSearch(c *gin.Context) {
	userInfo, ok := base.GetCurrentUserInfo(c)
	if !ok || userInfo.ID == 0 {
		apiReturn.ErrorByCode(c, 1000)
		return
	}

	var req panelApiStructs.HdCatalogSearchReq
	if c.Request.Method == http.MethodGet {
		req.Query = c.Query("q")
		req.URL = c.Query("url")
		req.Source = c.Query("source")
		if rawLimit := strings.TrimSpace(c.Query("limit")); rawLimit != "" {
			if n, err := strconv.Atoi(rawLimit); err == nil {
				req.Limit = n
			}
		}
	} else if c.Request.ContentLength != 0 {
		if err := c.ShouldBindBodyWith(&req, binding.JSON); err != nil {
			apiReturn.ErrorByCode(c, 1400)
			return
		}
	}

	res := hdCatalogService.Search(c.Request.Context(), hdicons.SearchParams{
		Query:  req.Query,
		URL:    req.URL,
		Source: req.Source,
		Limit:  req.Limit,
	})
	apiReturn.SuccessData(c, panelApiStructs.HdCatalogSearchResp{
		Items:    res.Items,
		Total:    res.Total,
		Warnings: res.Warnings,
		Degraded: res.Degraded,
		Hints:    res.Hints,
	})
}

func (a *ItemIcon) SaveHdIcon(c *gin.Context) {
	userInfo, ok := base.GetCurrentUserInfo(c)
	if !ok || userInfo.ID == 0 {
		apiReturn.ErrorByCode(c, 1000)
		return
	}

	var req panelApiStructs.SaveHdIconReq
	if err := c.ShouldBindBodyWith(&req, binding.JSON); err != nil {
		apiReturn.ErrorByCode(c, 1400)
		return
	}

	params := hdicons.SaveIconParams{
		Source:  req.Source,
		Slug:    req.Slug,
		Format:  req.Format,
		Variant: req.Variant,
	}
	if _, err := hdicons.ValidateSaveParams(params); err != nil {
		apiReturn.ErrorCode(c, 1400, err.Error(), nil)
		return
	}

	fetched, err := hdCatalogService.FetchIcon(c.Request.Context(), params)
	if err != nil {
		apiReturn.Error(c, err.Error())
		return
	}

	displayName := fetched.Slug
	if fetched.Variant != "" && fetched.Variant != hdicons.VariantDefault {
		displayName = fetched.Slug + "-" + fetched.Variant
	}
	iconURL, err := saveIconBytesToUploads(userInfo.ID, displayName, fetched.Ext, fetched.Data)
	if err != nil {
		apiReturn.ErrorDatabase(c, err.Error())
		return
	}
	apiReturn.SuccessData(c, panelApiStructs.SaveIconResp{
		IconUrl:  iconURL,
		Format:   fetched.Format,
		Width:    fetched.Width,
		Height:   fetched.Height,
		IsVector: fetched.IsVector,
		Quality:  fetched.Quality,
	})
}

func (a *ItemIcon) DiscoverSiteIcons(c *gin.Context) {
	userInfo, ok := base.GetCurrentUserInfo(c)
	if !ok || userInfo.ID == 0 {
		apiReturn.ErrorByCode(c, 1000)
		return
	}

	var req panelApiStructs.DiscoverSiteIconsReq
	if err := c.ShouldBindBodyWith(&req, binding.JSON); err != nil {
		apiReturn.ErrorByCode(c, 1400)
		return
	}
	if strings.TrimSpace(req.Url) == "" {
		apiReturn.ErrorByCode(c, 1400)
		return
	}

	res, err := discoverSiteIconsFn(c.Request.Context(), siteFavicon.DiscoverSiteIconsOptions{
		RawURL:            req.Url,
		TitleHint:         req.Title,
		AllowInsecureTLS:  req.AllowInsecureTls,
		UsePublicFallback: req.UsePublicFallback,
		Limit:             req.Limit,
		MaxBytes:          2 * 1024 * 1024,
		UserID:            userInfo.ID,
		Store:             discoveredCandidateStore,
		SuggestCatalog: func(ctx context.Context, rawURL string, extraHints []string, limit int) ([]siteFavicon.CatalogSuggestion, []string) {
			items, warnings := hdCatalogService.SuggestForSite(ctx, rawURL, extraHints, limit)
			out := make([]siteFavicon.CatalogSuggestion, 0, len(items))
			for _, item := range items {
				out = append(out, siteFavicon.CatalogSuggestion{
					Source:           item.Source,
					Slug:             item.Slug,
					Name:             item.Name,
					Format:           item.PreferredFormat,
					AvailableFormats: item.AvailableFormats,
					HasLight:         item.HasLight,
					HasDark:          item.HasDark,
					PreviewURL:       item.PreviewURL,
					Score:            item.Score,
				})
			}
			return out, warnings
		},
	})
	if err != nil {
		apiReturn.Error(c, err.Error())
		return
	}

	apiReturn.SuccessData(c, panelApiStructs.DiscoverSiteIconsResp{
		PageTitle:             res.PageTitle,
		Host:                  res.Host,
		Candidates:            res.Candidates,
		Warnings:              res.Warnings,
		PublicFallbackSkipped: res.PublicFallbackSkipped,
		TlsVerificationFailed: res.TLSVerificationFailed,
	})
}

func (a *ItemIcon) SaveDiscoveredIcon(c *gin.Context) {
	userInfo, ok := base.GetCurrentUserInfo(c)
	if !ok || userInfo.ID == 0 {
		apiReturn.ErrorByCode(c, 1000)
		return
	}

	var req panelApiStructs.SaveDiscoveredIconReq
	if err := c.ShouldBindBodyWith(&req, binding.JSON); err != nil {
		apiReturn.ErrorByCode(c, 1400)
		return
	}
	candidateID := strings.TrimSpace(req.CandidateId)
	if candidateID == "" {
		apiReturn.ErrorByCode(c, 1400)
		return
	}

	stored, err := discoveredCandidateStore.Get(userInfo.ID, candidateID)
	if err != nil {
		apiReturn.Error(c, err.Error())
		return
	}

	displayName := stored.Host
	if displayName == "" {
		displayName = "site-icon"
	}
	iconURL, err := saveIconBytesToUploads(userInfo.ID, displayName, stored.Ext, stored.Data)
	if err != nil {
		apiReturn.ErrorDatabase(c, err.Error())
		return
	}

	apiReturn.SuccessData(c, panelApiStructs.SaveIconResp{
		IconUrl:  iconURL,
		Format:   stored.Format,
		Width:    stored.Width,
		Height:   stored.Height,
		IsVector: stored.IsVector,
		Quality:  stored.Quality,
	})
}
