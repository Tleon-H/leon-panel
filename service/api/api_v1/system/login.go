package system

import (
	"errors"
	"leon-panel/api/api_v1/common/apiData/systemApiStructs"
	"leon-panel/api/api_v1/common/apiReturn"
	"leon-panel/api/api_v1/common/base"
	"leon-panel/global"
	"leon-panel/lib/cache"
	"leon-panel/lib/cmn"
	"leon-panel/lib/cmn/systemSetting"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const maxLoginTokenAttempts = 16

var (
	errLoginTokenGenerationFailed    = errors.New("Failed to generate session credential")
	errLoginTokenGenerationExhausted = errors.New("Failed to allocate unique session credential")

	// Optional test hooks for deterministic race reproduction around revoked-token replacement.
	loginBeforeTokenCheckHook  func(info models.User)
	loginBeforeTokenUpdateHook func(info models.User)
)

func ensureLoginPersistentToken(
	db *gorm.DB,
	userTokenCache cache.Cacher[models.User],
	info models.User,
	username string,
	encryptedPassword string,
) (models.User, int, error) {
	if db == nil {
		return models.User{}, 0, errors.New("database is not initialized")
	}

	if loginBeforeTokenCheckHook != nil {
		loginBeforeTokenCheckHook(info)
	}

	if info.Token != "" && !sessionguard.IsTokenRevoked(userTokenCache, info.Token) {
		return info, 0, nil
	}

	for attempt := 0; attempt < maxLoginTokenAttempts; attempt++ {
		// Revalidate credentials and active state before replacing an empty or revoked token.
		var current models.User
		if err := db.Where("id = ? AND username = ? AND password = ?", info.ID, username, encryptedPassword).First(&current).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return models.User{}, 1003, nil
			}
			return models.User{}, 0, err
		}
		if !sessionguard.IsActiveUser(current) {
			return models.User{}, 1004, nil
		}
		if current.Token != "" && !sessionguard.IsTokenRevoked(userTokenCache, current.Token) {
			return current, 0, nil
		}

		candidate, randErr := cmn.BuildCryptoRandToken(32)
		if randErr != nil {
			return models.User{}, 0, errLoginTokenGenerationFailed
		}

		var existing models.User
		lookupErr := db.Where("token = ?", candidate).First(&existing).Error
		if lookupErr == nil {
			continue
		}
		if !errors.Is(lookupErr, gorm.ErrRecordNotFound) {
			return models.User{}, 0, lookupErr
		}

		if attempt == 0 && loginBeforeTokenUpdateHook != nil {
			loginBeforeTokenUpdateHook(current)
		}

		res := db.Model(&models.User{}).
			Where("id = ? AND username = ? AND password = ? AND status = ? AND token = ?",
				info.ID, username, encryptedPassword, 1, current.Token).
			Update("token", candidate)
		if res.Error != nil {
			return models.User{}, 0, res.Error
		}
		if res.RowsAffected == 1 {
			current.Token = candidate
			return current, 0, nil
		}
		// Another writer updated the user row between revalidation and conditional update;
		// loop around to re-check credentials, status, and whether a valid token was installed.
	}

	return models.User{}, 0, errLoginTokenGenerationExhausted
}

type LoginApi struct {
}

// 登录输入验证
type LoginLoginVerify struct {
	Username string `json:"username" validate:"required"`
	Password string `json:"password" validate:"required,max=50"`
	VCode    string `json:"vcode" validate:"max=6"`
	Email    string `json:"email"`
	Remember bool   `json:"remember"`
}

// @Summary 登录账号
// @Accept application/json
// @Produce application/json
// @Param LoginLoginVerify body LoginLoginVerify true "登陆验证信息"
// @Tags user
// @Router /login [post]
func (l LoginApi) Login(c *gin.Context) {
	param := LoginLoginVerify{}
	if err := c.ShouldBindJSON(&param); err != nil {
		apiReturn.ErrorParamFomat(c, err.Error())
		return
	}

	if errMsg, err := base.ValidateInputStruct(param); err != nil {
		apiReturn.ErrorParamFomat(c, errMsg)
		return
	}

	if global.SystemSetting != nil {
		settings := systemSetting.ApplicationSetting{}
		_ = global.SystemSetting.GetValueByInterface("system_application", &settings)
	}

	mUser := models.User{}
	var (
		err  error
		info models.User
	)
	param.Username = strings.TrimSpace(param.Username)
	encryptedPassword := cmn.PasswordEncryption(param.Password)
	if info, err = mUser.GetUserInfoByUsernameAndPassword(param.Username, encryptedPassword); err != nil {
		if err == gorm.ErrRecordNotFound {
			apiReturn.ErrorByCode(c, 1003)
			return
		}
		apiReturn.Error(c, err.Error())
		return
	}

	// 停用或未激活
	if info.Status != 1 {
		apiReturn.ErrorByCode(c, 1004)
		return
	}

	db := models.Db
	if db == nil {
		db = global.Db
	}
	resolvedInfo, errCode, tokenErr := ensureLoginPersistentToken(db, global.UserToken, info, param.Username, encryptedPassword)
	if errCode != 0 {
		apiReturn.ErrorByCode(c, errCode)
		return
	}
	if tokenErr != nil {
		if errors.Is(tokenErr, errLoginTokenGenerationFailed) || errors.Is(tokenErr, errLoginTokenGenerationExhausted) {
			apiReturn.Error(c, tokenErr.Error())
			return
		}
		apiReturn.ErrorDatabase(c, tokenErr.Error())
		return
	}
	info = resolvedInfo
	bToken := info.Token

	var (
		cToken  string
		randErr error
	)
	if param.Remember {
		cToken, randErr = sessionguard.BuildRememberToken()
	} else {
		cToken, randErr = sessionguard.BuildEphemeralToken()
	}
	if randErr != nil {
		apiReturn.Error(c, errLoginTokenGenerationFailed.Error())
		return
	}

	if param.Remember {
		session := &models.UserSession{
			TokenHash:  models.HashSessionToken(cToken),
			UserID:     info.ID,
			BToken:     bToken,
			RememberMe: true,
			ExpiresAt:  models.NormalizeSessionExpiry(time.Now().Add(sessionguard.RememberSessionTTL)),
		}
		if err := models.CreateUserSession(db, session); err != nil {
			apiReturn.ErrorDatabase(c, err.Error())
			return
		}
		// A v0.4.1 peer can authorize any mapping in the shared hash, but
		// cannot revoke a persisted session. Keep remembered tokens out of it.
		if !global.CUserToken.IsShared() {
			global.CUserToken.Set(cToken, bToken, sessionguard.SessionCacheMaxTTL)
		}
	} else {
		global.CUserToken.Set(cToken, bToken, sessionguard.SessionDefaultTTL)
		// Confirm this boot is registered and still current after setting the session's expiry.
		if global.CUserToken.IsShared() && !sessionguard.CanIssueSharedEphemeralToken(global.CUserToken, cToken) {
			apiReturn.Error(c, "The sign-in instance is temporarily unavailable. Please retry.")
			return
		}
	}

	c.Set("userInfo", info)
	apiReturn.SuccessData(c, systemApiStructs.ToLoginSuccessResp(info, cToken))
}

// 安全退出
func (l *LoginApi) Logout(c *gin.Context) {
	cToken := c.GetHeader("token")
	if cToken == "" {
		apiReturn.ErrorByCode(c, 1000)
		return
	}

	// Reject malformed, crafted, or internal-key strings strictly before touching DB or cache.
	tokenKind := sessionguard.ClassifyClientToken(cToken)
	if tokenKind == sessionguard.ClientTokenInvalid {
		apiReturn.ErrorByCode(c, 1001)
		return
	}

	db := models.Db
	if db == nil {
		db = global.Db
	}

	// Revoke persisted sessions first. A failed deletion must remain retryable.
	if tokenKind != sessionguard.ClientTokenEphemeral {
		if db == nil {
			apiReturn.ErrorDatabase(c, "Session database is unavailable")
			return
		}
		if err := models.DeleteUserSessionByToken(db, cToken); err != nil {
			apiReturn.ErrorDatabase(c, err.Error())
			return
		}
	}

	if global.CUserToken == nil {
		apiReturn.Error(c, "Session cache is unavailable")
		return
	}
	// Remove any cached mapping, including those written by earlier builds.
	if cacheErr := sessionguard.RevokeClientSession(global.CUserToken, cToken); cacheErr != nil {
		if global.Logger != nil {
			global.Logger.Warnw("Failed to delete client session from cache during logout", "error", cacheErr)
		}
		apiReturn.Error(c, "Failed to revoke session from cache")
		return
	}
	// Legacy cache-only responses do not confirm revocation in the session database.
	apiReturn.SuccessData(c, gin.H{"revoked": true})
}
