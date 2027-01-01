package router

import (
	"net/http"
	"strings"

	"leon-panel/lib/restoreguard"

	"github.com/gin-gonic/gin"
)

// All requests, including private uploads and session renewal, participate in
// draining. Concurrent polling is harmless, but a possible save requires the
// administrator to confirm a fresh attempt. Treat unknown POSTs as writes.
func restoreAdmission(c *gin.Context) {
	writes := c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead && c.Request.Method != http.MethodOptions
	path := c.FullPath()
	if strings.HasPrefix(path, "/api/system/monitor/") || path == "/api/system/komari/overview" || path == "/api/file/media" || strings.HasPrefix(path, "/api/backup/") {
		writes = false
	}
	ctx, leave, ok := restoreguard.Enter(c.Request.Context(), writes)
	if !ok {
		c.Header("Cache-Control", "no-store")
		c.Header("Retry-After", "5")
		status := http.StatusServiceUnavailable
		if path == "/api/backup/restore" {
			// A known refusal must not look like a lost response after commit.
			status = http.StatusOK
		}
		c.AbortWithStatusJSON(status, gin.H{"code": -1, "msg": "正在维护或等待恢复检查，本次请求未执行。请稍后再试。"})
		return
	}
	defer leave()
	if path == "/api/file/uploadImg" || path == "/api/file/uploadFiles" {
		defer restoreguard.ObserveUpload()
	}
	// Keep the original request for standard net/http multipart cleanup on uploads.
	if path == "/api/backup/restore" {
		c.Request = c.Request.WithContext(ctx)
	}
	c.Next()
}
