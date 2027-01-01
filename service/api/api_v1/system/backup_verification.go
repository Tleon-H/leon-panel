package system

import (
	"net/http"

	"leon-panel/api/api_v1/common/apiReturn"
	"leon-panel/api/api_v1/common/base"
	"leon-panel/global"
	"leon-panel/lib/credential"
	"leon-panel/lib/loginguard"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"

	"github.com/gin-gonic/gin"
)

// Verification checks only the current authenticated session. An empty request
// queries freshness; a password explicitly verifies this same administrator.
// This endpoint never issues a session, changes credentials or starts a backup.
func (a *BackupApi) Verification(c *gin.Context) {
	actor, ok := base.GetCurrentUserInfo(c)
	if !ok || actor.ID == 0 || c.GetHeader("token") == "" {
		apiReturn.ErrorByCode(c, 1000)
		return
	}
	if actor.Role != 1 || actor.Status != 1 {
		apiReturn.ErrorByCode(c, 1005)
		return
	}
	var input struct {
		Password *string `json:"password"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16<<10)
	if c.ContentType() != "application/json" || c.ShouldBindJSON(&input) != nil {
		apiReturn.Error(c, "无法读取验证信息。")
		return
	}
	if input.Password != nil {
		attempt, ok := loginguard.Begin(c, actor.Username)
		if !ok {
			return
		}
		defer attempt.Close()
		valid, err := credential.VerifyCurrentPassword(global.Db, actor, *input.Password)
		if err != nil {
			apiReturn.Error(c, "暂时无法核验身份，请稍后再试。")
			return
		}
		if !valid {
			attempt.Fail()
			apiReturn.Error(c, "身份验证未通过，请确认当前密码。")
			return
		}
		attempt.Success(actor.ID, c.GetHeader("token"))
	}
	recent, err := loginguard.Recent(c.Request.Context(), actor.ID, c.GetHeader("token"))
	if err != nil || (input.Password != nil && !recent) {
		apiReturn.Error(c, "近期身份确认服务暂不可用，请检查缓存连接和权限。")
		return
	}
	apiReturn.SuccessData(c, gin.H{"recent": recent})
}

func requireRecent(c *gin.Context, actor models.User) bool {
	recent, err := loginguard.Recent(c.Request.Context(), actor.ID, c.GetHeader("token"))
	if err != nil {
		apiReturn.Error(c, "近期身份确认服务暂不可用，请检查缓存连接和权限。")
		return false
	}
	if !recent {
		apiReturn.ErrorCode(c, -1, "请先确认当前管理员密码，再重新选择要执行的操作。", gin.H{"verificationRequired": true})
		return false
	}
	return true
}

// A slow transfer can outlive the session, a password reset, or a demotion.
// Re-authorize against both the session store and the current database row
// immediately before sending bytes or applying the validated snapshot.
func backupAccessCurrent(c *gin.Context, actor models.User) bool {
	if global.Db == nil || global.CUserToken == nil || global.UserToken == nil || actor.Token == "" {
		return false
	}
	token := c.GetHeader("token")
	recent, err := loginguard.Recent(c.Request.Context(), actor.ID, token)
	if err != nil || !recent {
		return false
	}
	current, status, err := sessionguard.ResolveSession(global.Db, global.UserToken, global.CUserToken, token, (&models.User{}).GetUserInfoByToken)
	if err != nil || status != sessionguard.TokenResolveActive || current.ID != actor.ID || current.Token != actor.Token || current.Role != 1 {
		return false
	}
	var live models.User
	err = global.Db.WithContext(c.Request.Context()).Select("id", "status", "role", "token").First(&live, actor.ID).Error
	return err == nil && live.Status == 1 && live.Role == 1 && live.Token == actor.Token
}
