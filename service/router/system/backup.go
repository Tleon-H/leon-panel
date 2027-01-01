package system

import (
	"leon-panel/api/api_v1"
	"leon-panel/api/api_v1/middleware"

	"github.com/gin-gonic/gin"
)

func InitBackupRouter(router *gin.RouterGroup) {
	api := api_v1.ApiGroupApp.ApiSystem.BackupApi
	private := router.Group("", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.Header("Pragma", "no-cache")
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("Referrer-Policy", "no-referrer")
	}, middleware.LoginInterceptor, middleware.AdminInterceptor)
	{
		private.POST("/backup/verification", api.Verification)
		private.POST("/backup/export", api.Export)
		private.POST("/backup/restore", api.Restore)
	}
}
