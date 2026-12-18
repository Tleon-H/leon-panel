package system

import (
	"os"

	"leon-panel/api/api_v1/common/apiReturn"
	"leon-panel/api/api_v1/common/base"
	"leon-panel/api/api_v1/middleware"
	"leon-panel/lib/komari"

	"github.com/gin-gonic/gin"
)

func InitKomariRouter(router *gin.RouterGroup) {
	client := komari.New(os.Getenv("KOMARI_BASE_URL"))
	router.POST("/system/komari/overview", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
	}, middleware.LoginInterceptor, middleware.AdminInterceptor, func(c *gin.Context) {
		if client == nil {
			apiReturn.Success(c)
			return
		}
		if c.GetHeader("X-Komari-Enabled-Only") == "1" {
			user, _ := base.GetCurrentUserInfo(c)
			apiReturn.SuccessData(c, gin.H{"accountId": user.ID})
			return
		}
		overview := client.Overview()
		// An upstream refresh can outlive the login that started it.
		middleware.LoginInterceptor(c)
		if c.IsAborted() {
			return
		}
		middleware.AdminInterceptor(c)
		if c.IsAborted() {
			return
		}
		user, _ := base.GetCurrentUserInfo(c)
		apiReturn.SuccessData(c, gin.H{"accountId": user.ID, "overview": overview})
	})
}
