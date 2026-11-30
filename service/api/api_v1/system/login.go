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
		global.CUserToken.Set(cToken, bToken, sessionguard.SessionCacheMaxTTL)
	} else {
		global.CUserToken.Set(cToken, bToken, sessionguard.SessionDefaultTTL)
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

	// Persistent Remember Login tokens: delete the authoritative user_session row FIRST.
	// If DB deletion fails, do NOT set local/Redis revocation fences so retries on this
	// same instance can re-attempt authoritative DB deletion without false 1001 responses.
	if tokenKind == sessionguard.ClientTokenRemember {
		if err := models.DeleteUserSessionByToken(db, cToken); err != nil {
			apiReturn.ErrorDatabase(c, err.Error())
			return
		}
		if cacheErr := sessionguard.RevokeClientSession(global.CUserToken, cToken); cacheErr != nil && global.Logger != nil {
			global.Logger.Warnw("Failed to delete remembered client session from cache after DB deletion", "error", cacheErr)
		}
		apiReturn.Success(c)
		return
	}

	// Ephemeral sessions are never DB-persisted: revoke directly from CUserToken cache.
	if tokenKind == sessionguard.ClientTokenEphemeral {
		if cacheErr := sessionguard.RevokeClientSession(global.CUserToken, cToken); cacheErr != nil {
			if global.Logger != nil {
				global.Logger.Warnw("Failed to delete ephemeral client session from cache during logout", "error", cacheErr)
			}
			// For ephemeral sessions on shared Redis, report cache revocation failure explicitly
			// (code -1, never 0/1000/1001) so the caller can retry until Redis confirms deletion.
			if global.CUserToken != nil && global.CUserToken.IsShared() {
				apiReturn.Error(c, "Failed to revoke session from cache")
				return
			}
		}
		apiReturn.Success(c)
		return
	}

	// Legitimate legacy pre-PR #13 tokens: delete any DB row first, then revoke cache.
	if err := models.DeleteUserSessionByToken(db, cToken); err != nil {
		apiReturn.ErrorDatabase(c, err.Error())
		return
	}
	if cacheErr := sessionguard.RevokeClientSession(global.CUserToken, cToken); cacheErr != nil {
		if global.Logger != nil {
			global.Logger.Warnw("Failed to delete legacy client session from cache during logout", "error", cacheErr)
		}
		if global.CUserToken != nil && global.CUserToken.IsShared() {
			apiReturn.Error(c, "Failed to revoke session from cache")
			return
		}
	}
	apiReturn.Success(c)
}
