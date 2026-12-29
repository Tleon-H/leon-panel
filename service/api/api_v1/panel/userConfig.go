package panel

import (
	"encoding/json"
	"errors"
	"leon-panel/api/api_v1/common/apiReturn"
	"leon-panel/api/api_v1/common/base"
	"leon-panel/global"
	"leon-panel/models"
	"reflect"
	"slices"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type UserConfig struct {
}

func (a *UserConfig) Get(c *gin.Context) {
	userInfo, _ := base.GetCurrentUserInfo(c)
	cfg := models.UserConfig{}
	if err := global.Db.First(&cfg, "user_id=?", userInfo.ID).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			apiReturn.ErrorByCode(c, apiReturn.ERROR_CODE_DATA_RECORD_NOT_FOUND)
			return
		} else {
			apiReturn.ErrorDatabase(c, err.Error())
			return
		}
	}

	// 处理字段
	if err := json.Unmarshal([]byte(cfg.PanelJson), &cfg.Panel); err != nil {
		apiReturn.ErrorByCode(c, apiReturn.ERROR_CODE_DATA_DATABASE)
		return
	}
	if err := json.Unmarshal([]byte(cfg.SearchEngineJson), &cfg.SearchEngine); err != nil {
		cfg.SearchEngine = nil
	}
	apiReturn.SuccessData(c, cfg)

}

// Keep this list aligned with the appearance reset confirmation. In
// particular a reset cannot touch page geometry, visibility or custom keys.
var panelStyleKeys = []string{
	"backgroundImageSrc", "backgroundBlur", "backgroundMaskNumber", "wallpaperTone",
	"cardSurface", "cardBackgroundColor", "cardBorderColor", "cardBlur", "cardBorderRadius", "cardAccentColor",
	"iconStyle", "iconBadgeStyle", "iconMonochrome", "iconTextColor",
}

type panelUpdate struct {
	models.UserConfig
	PanelBase   map[string]any `json:"panelBase"`
	PanelFields []string       `json:"panelFields"`
	StylesOnly  bool           `json:"stylesOnly"`
	StyleUndo   bool           `json:"styleUndo"`
}

// A normal undo may restore only fields changed by a preset or theme import.
// The two visibility flags and layoutMode never belong to a reset.
func allowedPanelField(field string, undo bool) bool {
	switch field {
	case "iconTextInfoHideDescription", "iconTextIconHideTitle", "layoutMode":
		return true
	case "logoText", "logoImageSrc", "clockShowSecond", "clockColor", "searchBoxShow", "searchBoxSearchIcon",
		"marginTop", "marginBottom", "maxWidth", "maxWidthUnit", "marginX", "footerHtml",
		"systemMonitorShow", "systemMonitorShowTitle", "systemMonitorPublicVisitModeShow", "netModeChangeButtonShow":
		return !undo
	default:
		return slices.Contains(panelStyleKeys, field)
	}
}

type rawPanel = map[string]json.RawMessage

func panelRow(tx *gorm.DB, userID uint) (*models.UserConfig, rawPanel, error) {
	var rows []models.UserConfig
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("user_id = ?", userID).Limit(2).Find(&rows).Error; err != nil {
		return nil, nil, err
	}
	if len(rows) == 0 {
		return nil, rawPanel{}, nil
	}
	var panel rawPanel
	if len(rows) != 1 || json.Unmarshal([]byte(rows[0].PanelJson), &panel) != nil || panel == nil {
		return nil, nil, models.ErrStudioConflict
	}
	return &rows[0], panel, nil
}

func savePanel(tx *gorm.DB, userID uint, req panelUpdate) (rawPanel, error) {
	// There is no unique key on user_config.user_id. Serialize first writes
	// against the owner in MySQL. SQLite rejects stale read-to-write upgrades.
	if tx.Dialector.Name() == "mysql" {
		var owner models.User
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Select("id").Take(&owner, userID).Error; err != nil {
			return nil, err
		}
	}
	row, live, err := panelRow(tx, userID)
	if err != nil {
		return nil, err
	}
	if row == nil && req.PanelBase != nil {
		// The previously read record disappeared. Never recreate it from a stale snapshot.
		return nil, models.ErrStudioConflict
	}
	fields := req.PanelFields
	if req.StylesOnly {
		fields = panelStyleKeys
	} else if !req.StyleUndo && req.Panel != nil && (row == nil || fields == nil) {
		// Only initialize a full snapshot on a genuinely empty account.
		if row != nil && len(live) > 0 {
			return nil, models.ErrStudioConflict
		}
		fields = nil
		for key := range req.Panel {
			// Preserve the legacy unscoped initialization format.
			if req.PanelFields == nil || allowedPanelField(key, false) {
				fields = append(fields, key)
			}
		}
	}
	for _, key := range fields {
		old, had := req.PanelBase[key]
		next, has := req.Panel[key]
		raw, exists := live[key]
		var now any
		if exists {
			if err := json.Unmarshal(raw, &now); err != nil {
				return nil, err
			}
		}
		if exists == has && reflect.DeepEqual(now, next) {
			continue
		}
		if row != nil && (exists != had || !reflect.DeepEqual(now, old)) {
			return nil, models.ErrStudioConflict
		}
		if !has {
			delete(live, key)
			continue
		}
		live[key], err = json.Marshal(next)
		if err != nil {
			return nil, err
		}
	}
	encoded, err := json.Marshal(live)
	if err != nil {
		return nil, err
	}
	search, err := json.Marshal(req.SearchEngine)
	if err != nil {
		return nil, err
	}
	if row == nil {
		err = tx.Create(&models.UserConfig{UserId: userID, PanelJson: string(encoded), SearchEngineJson: string(search)}).Error
	} else {
		updates := map[string]any{}
		if req.Panel != nil && string(encoded) != row.PanelJson {
			updates["panel_json"] = string(encoded)
		}
		if req.SearchEngine != nil {
			updates["search_engine_json"] = string(search)
		}
		if len(updates) > 0 {
			err = tx.Model(&models.UserConfig{}).Where("user_id = ?", userID).Updates(updates).Error
		}
	}
	if err != nil {
		return nil, err
	}
	saved, actual, err := panelRow(tx, userID)
	if err != nil {
		return nil, err
	}
	if saved == nil || (req.Panel != nil && saved.PanelJson != string(encoded)) || (req.SearchEngine != nil && saved.SearchEngineJson != string(search)) {
		return nil, models.ErrStudioConflict
	}
	return actual, nil
}

func (a *UserConfig) Set(c *gin.Context) {
	user, ok := base.GetCurrentUserInfo(c)
	if !ok || user.ID == 0 {
		apiReturn.ErrorByCode(c, 1000)
		return
	}
	var req panelUpdate
	if err := c.ShouldBindBodyWith(&req, binding.JSON); err != nil {
		apiReturn.ErrorParamFomat(c, err.Error())
		return
	}
	if (req.Panel == nil && (req.SearchEngine == nil || req.StylesOnly || req.PanelFields != nil)) || (req.StylesOnly && req.SearchEngine != nil) {
		apiReturn.ErrorByCode(c, 1400)
		return
	}
	if req.StyleUndo && (req.StylesOnly || len(req.PanelFields) == 0 || req.SearchEngine != nil) {
		apiReturn.ErrorByCode(c, 1400)
		return
	}
	for _, key := range req.PanelFields {
		if !allowedPanelField(key, req.StyleUndo) {
			apiReturn.ErrorByCode(c, 1400)
			return
		}
	}
	var actual rawPanel
	err := global.Db.Transaction(func(tx *gorm.DB) error {
		var err error
		actual, err = savePanel(tx, user.ID, req)
		return err
	})
	if errors.Is(err, models.ErrStudioConflict) {
		apiReturn.ErrorCode(c, models.StudioConflictCode, "Panel settings changed", nil)
		return
	}
	if err != nil {
		apiReturn.ErrorDatabase(c, err.Error())
		return
	}
	apiReturn.SuccessData(c, gin.H{"panel": actual})
}
