package system

import (
	"errors"
	"leon-panel/api/api_v1/common/apiReturn"
	"leon-panel/api/api_v1/common/base"
	"leon-panel/global"
	"leon-panel/models"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"gorm.io/gorm"
)

type ModuleConfigApi struct{}

func (a *ModuleConfigApi) GetByName(c *gin.Context) {
	req := models.ModuleConfig{}

	if err := c.ShouldBindWith(&req, binding.JSON); err != nil {
		apiReturn.ErrorParamFomat(c, err.Error())
		return
	}

	userInfo, ok := base.GetCurrentUserInfo(c)
	if !ok || userInfo.ID == 0 {
		apiReturn.ErrorByCode(c, 1000)
		return
	}

	var cfg map[string]interface{}
	var err error
	if req.Name == models.StudioConfigName || req.Name == customCodeModuleConfigName {
		cfg, err = models.ReadStudioModule(global.Db, userInfo.ID, req.Name)
	} else {
		cfg, err = (&models.ModuleConfig{}).GetConfigByUserIdAndName(global.Db, userInfo.ID, req.Name)
	}
	if err != nil {
		apiReturn.ErrorDatabase(c, err.Error())
		return
	}
	if base.GetCurrentVisitMode(c) == base.VISIT_MODE_PUBLIC && req.Name == searchModuleConfigName {
		cfg = PublicSearchConfig(cfg)
	}
	apiReturn.SuccessData(c, cfg)

}

const customCodeModuleConfigName = "module-leonStudioCustomCode"

func (a *ModuleConfigApi) Save(c *gin.Context) {
	var req struct {
		models.ModuleConfig
		StudioBase       map[string]any        `json:"studioBase"`
		StudioTargets    []models.StudioTarget `json:"studioTargets"`
		DeletedWidgetIDs []string              `json:"deletedWidgetIds"`
	}
	if err := c.ShouldBindWith(&req, binding.JSON); err != nil {
		apiReturn.ErrorParamFomat(c, err.Error())
		return
	}
	userInfo, ok := base.GetCurrentUserInfo(c)
	if !ok || userInfo.ID == 0 {
		apiReturn.ErrorByCode(c, 1000)
		return
	}
	if req.Name == customCodeModuleConfigName && userInfo.Role != 1 {
		apiReturn.ErrorByCode(c, 1005)
		return
	}
	mCfg := models.ModuleConfig{}
	mCfg.UserId = userInfo.ID
	mCfg.Value = req.Value
	mCfg.Name = req.Name

	var err error
	if req.Name == models.StudioConfigName {
		err = global.Db.Transaction(func(tx *gorm.DB) error {
			return models.SaveStudioInTx(tx, &mCfg, req.StudioBase, req.DeletedWidgetIDs, req.StudioTargets...)
		})
	} else {
		err = mCfg.Save(global.Db)
	}
	if errors.Is(err, models.ErrStudioConflict) {
		apiReturn.ErrorCode(c, models.StudioConflictCode, err.Error(), nil)
		return
	}
	if errors.Is(err, models.ErrStudioConfig) {
		apiReturn.ErrorByCode(c, 1400)
		return
	}
	if err != nil {
		apiReturn.ErrorDatabase(c, err.Error())
		return
	}
	if req.Name == models.StudioConfigName {
		apiReturn.SuccessData(c, gin.H{"value": mCfg.Value})
		return
	}
	apiReturn.Success(c)
}
