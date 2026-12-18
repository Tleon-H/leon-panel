package system

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"leon-panel/api/api_v1/common/apiReturn"
	"leon-panel/api/api_v1/common/base"
	"leon-panel/global"
	"leon-panel/models"

	"github.com/gin-gonic/gin"
)

// Reserved instance scope. The generic module API always uses a nonzero
// authenticated user ID, even when a client supplies a different userId.
const networkConfigName = "leon-network-v1"
const networkConfigOwner = 0

var networkMarker = regexp.MustCompile(`^[A-Za-z0-9_-]{12,96}$`)

type networkConfig struct {
	TrustedOrigin string `json:"trustedOrigin"`
	Endpoint      string `json:"endpoint"`
	Marker        string `json:"marker"`
}

// Syntax validation only. The panel never resolves or contacts either URL.
func validNetworkURL(raw string, origin bool) bool {
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 512 || u.Hostname() == "" || u.User != nil ||
		strings.ContainsAny(raw, "\\?# \t\r\n") || strings.HasSuffix(u.Host, ":") {
		return false
	}
	if u.Port() != "" {
		port, err := strconv.ParseUint(u.Port(), 10, 16)
		if err != nil || port == 0 {
			return false
		}
	}
	if origin {
		return (u.Scheme == "http" || u.Scheme == "https") && (u.EscapedPath() == "" || u.EscapedPath() == "/")
	}
	return u.Scheme == "https"
}

func (cfg networkConfig) valid() bool {
	if cfg.TrustedOrigin != "" && !validNetworkURL(cfg.TrustedOrigin, true) {
		return false
	}
	if cfg.Endpoint == "" {
		return cfg.Marker == ""
	}
	return validNetworkURL(cfg.Endpoint, false) && networkMarker.MatchString(cfg.Marker)
}

func (a *ModuleConfigApi) GetNetwork(c *gin.Context) {
	user, ok := base.GetCurrentUserInfo(c)
	if !ok || user.ID == 0 || base.GetCurrentVisitMode(c) == base.VISIT_MODE_PUBLIC {
		apiReturn.ErrorByCode(c, 1000)
		return
	}

	var module models.ModuleConfig
	value, err := module.GetConfigByUserIdAndName(global.Db, networkConfigOwner, networkConfigName)
	if err != nil {
		apiReturn.ErrorByCode(c, 1200)
		return
	}
	c.Header("Cache-Control", "no-store")
	if value == nil {
		apiReturn.SuccessData(c, networkConfig{})
		return
	}
	apiReturn.SuccessData(c, value)
}

func (a *ModuleConfigApi) SaveNetwork(c *gin.Context) {
	user, ok := base.GetCurrentUserInfo(c)
	if !ok || user.ID == 0 || user.Role != 1 || base.GetCurrentVisitMode(c) == base.VISIT_MODE_PUBLIC {
		apiReturn.ErrorByCode(c, 1005)
		return
	}
	var cfg networkConfig
	if err := c.ShouldBindJSON(&cfg); err != nil || !cfg.valid() {
		apiReturn.ErrorByCode(c, 1400)
		return
	}
	module := models.ModuleConfig{
		UserId: networkConfigOwner,
		Name:   networkConfigName,
		Value: map[string]interface{}{
			"trustedOrigin": cfg.TrustedOrigin,
			"endpoint":      cfg.Endpoint,
			"marker":        cfg.Marker,
		},
	}
	if err := module.Save(global.Db); err != nil {
		apiReturn.ErrorByCode(c, 1200)
		return
	}
	apiReturn.Success(c)
}
