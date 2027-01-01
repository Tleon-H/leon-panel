package system

import (
	"errors"
	"leon-panel/api/api_v1/common/apiData/systemApiStructs"
	"leon-panel/api/api_v1/common/apiReturn"
	"leon-panel/api/api_v1/common/base"
	"leon-panel/global"
	"leon-panel/lib/cmn"
	"leon-panel/lib/credential"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"gorm.io/gorm"
)

type UserApi struct{}

func (a *UserApi) GetInfo(c *gin.Context) {
	userInfo, _ := base.GetCurrentUserInfo(c)
	apiReturn.SuccessData(c, gin.H{
		"userId":    userInfo.ID,
		"id":        userInfo.ID,
		"headImage": userInfo.HeadImage,
		"name":      userInfo.Name,
		"role":      userInfo.Role,
	})
}

func (a *UserApi) GetAuthInfo(c *gin.Context) {
	userInfo, _ := base.GetCurrentUserInfo(c)
	visitMode := base.GetCurrentVisitMode(c)
	apiReturn.SuccessData(c, gin.H{
		"user":      systemApiStructs.ToAuthProfileUserResp(userInfo),
		"visitMode": visitMode,
	})
}

// 修改资料
func (a *UserApi) UpdateInfo(c *gin.Context) {
	userInfo, _ := base.GetCurrentUserInfo(c)
	type UpdateUserInfoStruct struct {
		HeadImage string `json:"headImage"`
		Name      string `json:"name" validate:"max=15,min=3,required"`
	}
	params := UpdateUserInfoStruct{}

	if err := c.ShouldBindBodyWith(&params, binding.JSON); err != nil {
		apiReturn.ErrorParamFomat(c, err.Error())
		return
	}

	if errMsg, err := base.ValidateInputStruct(&params); err != nil {
		apiReturn.ErrorParamFomat(c, errMsg)
		return
	}

	mUser := models.User{}
	err := mUser.UpdateUserInfoByUserId(userInfo.ID, map[string]interface{}{
		"head_image": params.HeadImage,
		"name":       params.Name,
	})
	sessionguard.InvalidateTokenCache(global.UserToken, userInfo.Token)
	if err != nil {
		apiReturn.ErrorDatabase(c, err.Error())
		return
	}
	apiReturn.Success(c)
}

// 修改密码
func (a *UserApi) UpdatePasssword(c *gin.Context) {
	type UpdatePasssStruct struct {
		OldPassword string `json:"oldPassword"`
		NewPassword string `json:"newPassword"`
	}

	params := UpdatePasssStruct{}
	if err := c.ShouldBindJSON(&params); err != nil {
		apiReturn.ErrorByCode(c, 1400)
		return
	}
	userInfo, _ := base.GetCurrentUserInfo(c)
	v, ok, err := credential.VerifiedActor(global.Db, userInfo, params.OldPassword)
	if err != nil {
		apiReturn.PasswordError(c, err)
		return
	}
	if !ok {
		apiReturn.ErrorByCode(c, 1007)
		return
	}
	encoded, err := credential.NewPassword(v.Username, params.NewPassword)
	if err != nil {
		apiReturn.PasswordError(c, err)
		return
	}
	if err := changeVerifiedPassword(global.Db, v, c.GetHeader("token"), params.OldPassword, encoded); err != nil {
		apiReturn.PasswordError(c, err)
		return
	}
	sessionguard.EvictSessionMapping(global.UserToken, global.CUserToken, c.GetHeader("token"), v.Token)
	apiReturn.Success(c)
}

// A concurrent successful login may have replaced just the legacy hash.
// Retry exactly once, outside any lock, after checking the new hash against
// the original secret. Real changes revoke the binding and cannot be retried.
func changeVerifiedPassword(db *gorm.DB, verified models.User, clientToken, oldPassword, encoded string) error {
	for attempt := 0; ; attempt++ {
		current, status, err := sessionguard.ResolveSession(db, global.UserToken, global.CUserToken, clientToken, (&models.User{}).GetUserInfoByToken)
		if err != nil {
			return err
		}
		if status != sessionguard.TokenResolveActive || current.ID != verified.ID || current.Token != verified.Token || current.Role != verified.Role || current.Username != verified.Username {
			return credential.ErrActorChanged
		}
		err = db.Transaction(func(tx *gorm.DB) error {
			return models.ReplacePassword(tx, verified, encoded)
		})
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		if attempt != 0 {
			return credential.ErrActorChanged
		}
		verified, err = credential.ReverifyUpgrade(db, verified, oldPassword)
		if err != nil {
			return err
		}
	}
}

// 获取推荐码
func (a *UserApi) GetReferralCode(c *gin.Context) {
	currentUserInfo, _ := base.GetCurrentUserInfo(c)
	mUser := models.User{}
	userInfo, err := mUser.GetUserInfoByUid(currentUserInfo.ID)
	if err != nil {
		apiReturn.ErrorDatabase(c, err.Error())
		return
	}

	if userInfo.ReferralCode == "" {
		for {
			referralCode, randErr := cmn.BuildCryptoRandToken(8)
			if randErr != nil {
				apiReturn.Error(c, "Failed to generate referral code")
				return
			}

			var existing models.User
			if row := global.Db.Find(&existing, "referral_code = ?", referralCode).RowsAffected; row != 0 {
				continue
			}

			if err := global.Db.Model(&models.User{}).Where("id = ?", userInfo.ID).Update("referral_code", referralCode).Error; err != nil {
				apiReturn.ErrorDatabase(c, err.Error())
				return
			}
			userInfo.ReferralCode = referralCode
			break
		}
	}

	apiReturn.SuccessData(c, systemApiStructs.GetReferralCodeResp{ReferralCode: userInfo.ReferralCode})
}
