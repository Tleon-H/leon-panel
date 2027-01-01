package system

import (
	"errors"
	"leon-panel/api/api_v1/common/apiData/systemApiStructs"
	"leon-panel/api/api_v1/common/apiReturn"
	"leon-panel/api/api_v1/common/base"
	"leon-panel/global"
	"leon-panel/lib/cache"
	"leon-panel/lib/cmn"
	"leon-panel/lib/credential"
	"leon-panel/lib/loginguard"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const maxLoginTokenAttempts = 16

var (
	errLoginTokenGenerationFailed    = errors.New("Failed to generate session credential")
	errLoginTokenGenerationExhausted = errors.New("Failed to allocate unique session credential")

	// Optional test hooks for deterministic race reproduction around revoked-token replacement.
	loginBeforeTokenCheckHook  func(info models.User)
	loginBeforeTokenUpdateHook func(info models.User)
)

type LoginApi struct{}

type LoginLoginVerify struct {
	Username    string `json:"username" validate:"required"`
	Password    string `json:"password" validate:"required"`
	NewPassword string `json:"newPassword"`
	VCode       string `json:"vcode" validate:"max=6"`
	Email       string `json:"email"`
	Remember    bool   `json:"remember"`
}

type verifiedLogin struct {
	user        models.User
	replacement string
	setup       bool
}

var (
	errCredentialsChanged = errors.New("credentials changed")
	errAccountDisabled    = errors.New("account disabled")
	errTemporarySession   = errors.New("The sign-in instance is temporarily unavailable. Please retry.")
)

// The old username index was not unique. Check candidates in ID order, the
// same order as the old username + digest lookup, without loading them all.
func verifyLogin(db *gorm.DB, param LoginLoginVerify) (verifiedLogin, int, error) {
	var after uint
	for {
		var u models.User
		err := db.Where("username = ? AND id > ?", param.Username, after).First(&u).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return verifiedLogin{}, 1003, nil
		}
		if err != nil {
			return verifiedLogin{}, 0, err
		}
		after = u.ID
		setup := u.Role == 1 && credential.VerifySetup(u.Password, param.Password, time.Now())
		var replacement string
		if !setup {
			valid, upgrade, verifyErr := credential.VerifyLogin(u.Password, param.Password)
			if verifyErr != nil {
				return verifiedLogin{}, 0, verifyErr
			}
			if !valid {
				continue
			}
			replacement = upgrade
		}
		if !sessionguard.IsActiveUser(u) {
			return verifiedLogin{}, 1004, nil
		}
		if setup {
			if param.NewPassword == "" {
				return verifiedLogin{}, 1008, nil
			}
			if param.NewPassword == param.Password {
				return verifiedLogin{}, 1009, nil
			}
			replacement, err = credential.NewPassword(u.Username, param.NewPassword)
			if err != nil {
				return verifiedLogin{}, 0, err
			}
		} else if param.NewPassword != "" {
			return verifiedLogin{}, 1003, nil
		}
		return verifiedLogin{u, replacement, setup}, 0, nil
	}
}

func allocateLoginToken(tx *gorm.DB) (string, error) {
	for range maxLoginTokenAttempts {
		candidate, err := cmn.BuildCryptoRandToken(32)
		if err != nil {
			return "", errLoginTokenGenerationFailed
		}
		var matches int64
		if err := tx.Model(&models.User{}).Where("token = ?", candidate).Count(&matches).Error; err != nil {
			return "", err
		}
		if matches == 0 {
			return candidate, nil
		}
	}
	return "", errLoginTokenGenerationExhausted
}

// No expensive password work under the write lock. Recheck the exact credential
// and active state even if the user already has an apparently usable token.
// A failed session insert or unavailable issuing boot must not consume a setup
// code or migrate a legacy hash.
func commitLogin(db *gorm.DB, userTokenCache cache.Cacher[models.User], verified verifiedLogin, cToken string, remember bool) (models.User, error) {
	info := verified.user
	if loginBeforeTokenCheckHook != nil {
		loginBeforeTokenCheckHook(info)
	}
	if loginBeforeTokenUpdateHook != nil && (info.Token == "" || sessionguard.IsTokenRevoked(userTokenCache, info.Token)) {
		loginBeforeTokenUpdateHook(info)
	}

	var current models.User
	mappingWritten := false
	err := models.UserWriteTransaction(db, func(tx *gorm.DB) error {
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&current, info.ID).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return errCredentialsChanged
		}
		if err != nil {
			return err
		}
		if current.Username != info.Username || current.Password != info.Password {
			return errCredentialsChanged
		}
		if !sessionguard.IsActiveUser(current) {
			return errAccountDisabled
		}
		if verified.setup {
			if current.Role != 1 || current.Token != "" || credential.SetupExpired(current.Password, time.Now()) {
				return errCredentialsChanged
			}
			if err := models.DeleteUserSessionsByUserIDs(tx, info.ID); err != nil {
				return err
			}
		}

		updates := map[string]any{}
		if verified.replacement != "" {
			updates["password"] = verified.replacement
		}
		if current.Token == "" || sessionguard.IsTokenRevoked(userTokenCache, current.Token) {
			token, err := allocateLoginToken(tx)
			if err != nil {
				return err
			}
			current.Token = token
			updates["token"] = token
		}
		if len(updates) > 0 {
			result := tx.Model(&models.User{}).Where("id = ? AND status = 1 AND password = ?", info.ID, info.Password).UpdateColumns(updates)
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != 1 {
				return errCredentialsChanged
			}
		}
		current.Password = ""
		if remember {
			return models.CreateUserSession(tx, &models.UserSession{
				TokenHash: models.HashSessionToken(cToken), UserID: current.ID, BToken: current.Token, RememberMe: true,
				ExpiresAt: models.NormalizeSessionExpiry(time.Now().Add(sessionguard.RememberSessionTTL)),
			})
		}
		global.CUserToken.Set(cToken, current.Token, sessionguard.SessionDefaultTTL)
		mappingWritten = true
		if global.CUserToken.IsShared() {
			binding, ok, err := global.CUserToken.GetErr(cToken)
			if err != nil || !ok || binding != current.Token || !sessionguard.CanIssueSharedEphemeralToken(global.CUserToken, cToken) {
				return errTemporarySession
			}
		}
		return nil
	})
	if err != nil {
		if mappingWritten {
			global.CUserToken.Delete(cToken)
		}
		return models.User{}, err
	}
	if verified.setup {
		if err := credential.RemoveSetup(info.Password); err != nil && global.Logger != nil {
			global.Logger.Warn("Remove consumed setup file from conf/admin-setup")
		}
	}
	return current, nil
}

func (l LoginApi) Login(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var param LoginLoginVerify
	if err := c.ShouldBindJSON(&param); err != nil {
		apiReturn.ErrorByCode(c, 1400)
		return
	}
	param.Username = strings.TrimSpace(param.Username)
	attempt, ok := loginguard.Begin(c, param.Username)
	if !ok {
		return
	}
	defer attempt.Close()
	if _, err := base.ValidateInputStruct(param); err != nil {
		attempt.Fail()
		apiReturn.ErrorByCode(c, 1003)
		return
	}

	db := models.Db
	if db == nil {
		db = global.Db
	}
	if db == nil || global.CUserToken == nil || global.UserToken == nil {
		apiReturn.ErrorByCode(c, 1200)
		return
	}
	verified, code, err := verifyLogin(db, param)
	if err != nil {
		apiReturn.PasswordError(c, err)
		return
	}
	if code != 0 {
		if code == 1003 || code == 1004 {
			attempt.Fail()
		}
		apiReturn.ErrorByCode(c, code)
		return
	}

	var cToken string
	if param.Remember {
		cToken, err = sessionguard.BuildRememberToken()
	} else {
		cToken, err = sessionguard.BuildEphemeralToken()
	}
	if err != nil {
		apiReturn.Error(c, errLoginTokenGenerationFailed.Error())
		return
	}

	info, err := commitLogin(db, global.UserToken, verified, cToken, param.Remember)
	// Another successful legacy login may have upgraded this same row while
	// we hashed. Reverify the plaintext against the new digest outside the lock.
	if errors.Is(err, errCredentialsChanged) && !verified.setup && verified.replacement != "" {
		retry, retryCode, retryErr := verifyLogin(db, param)
		if retryErr != nil {
			apiReturn.PasswordError(c, retryErr)
			return
		}
		if retryCode == 0 && retry.user.ID == verified.user.ID && retry.replacement == "" {
			info, err = commitLogin(db, global.UserToken, retry, cToken, param.Remember)
		}
	}
	if err != nil {
		switch {
		case errors.Is(err, errCredentialsChanged):
			attempt.Fail()
			apiReturn.ErrorByCode(c, 1003)
		case errors.Is(err, errAccountDisabled):
			attempt.Fail()
			apiReturn.ErrorByCode(c, 1004)
		case errors.Is(err, errTemporarySession):
			apiReturn.Error(c, errTemporarySession.Error())
		default:
			apiReturn.ErrorByCode(c, 1200)
		}
		return
	}
	// Keep persistent tokens out of a mixed-version shared cache.
	if param.Remember && !global.CUserToken.IsShared() {
		global.CUserToken.Set(cToken, info.Token, sessionguard.SessionCacheMaxTTL)
	}
	c.Set("userInfo", info)
	attempt.Success(info.ID, cToken)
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
