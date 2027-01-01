package system

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"

	"leon-panel/api/api_v1/common/apiReturn"
	"leon-panel/api/api_v1/common/base"
	"leon-panel/global"
	"leon-panel/lib/backup"
	"leon-panel/lib/cmn"
	"leon-panel/lib/restoreguard"
	"leon-panel/lib/sessionguard"

	"github.com/gin-gonic/gin"
)

type BackupApi struct{}

func (a *BackupApi) Export(c *gin.Context) {
	user, ok := base.GetCurrentUserInfo(c)
	if !ok || user.ID == 0 {
		apiReturn.ErrorByCode(c, 1000)
		return
	}
	if user.Role != 1 {
		apiReturn.ErrorByCode(c, 1005)
		return
	}
	if !backup.TryBegin() {
		apiReturn.Error(c, "已有备份正在导出或恢复，请稍后再试。")
		return
	}
	defer backup.End()

	wd, err := os.Getwd()
	if err != nil {
		apiReturn.Error(c, exportMessage(err))
		return
	}
	info := cmn.GetSysVersionInfo()
	if global.Config != nil && strings.EqualFold(global.Config.GetValueStringOrDefault("base", "database_drive"), "mysql") {
		apiReturn.Error(c, exportMessage(backup.ErrNotSQLite))
		return
	}
	if !requireRecent(c, user) {
		return
	}
	a.writeExport(c, wd, info.Version, info.Version_code, func() bool { return backupAccessCurrent(c, user) })
}

func (a *BackupApi) writeExport(c *gin.Context, baseDir, version string, versionCode int, authorize func() bool) {
	_, _ = io.Copy(io.Discard, io.LimitReader(c.Request.Body, 1<<20))
	if global.Config == nil {
		apiReturn.Error(c, exportMessage(backup.ErrSnapshot))
		return
	}
	drive := global.Config.GetValueStringOrDefault("base", "database_drive")
	if drive == "mysql" {
		apiReturn.Error(c, exportMessage(backup.ErrNotSQLite))
		return
	}
	if global.Db == nil {
		apiReturn.Error(c, exportMessage(backup.ErrSnapshot))
		return
	}
	sqlDB, err := global.Db.DB()
	if err != nil {
		apiReturn.Error(c, exportMessage(backup.ErrSnapshot))
		return
	}
	result, err := backup.Build(c.Request.Context(), backup.Options{
		BaseDir:       baseDir,
		DatabaseDrive: drive,
		UploadsPath:   global.Config.GetValueString("base", "source_path"),
		ConfFile:      "conf/conf.ini",
		CustomDir:     "web/custom",
		SQLitePath:    global.Config.GetValueStringOrDefault("sqlite", "file_path"),
		Version:       version,
		VersionCode:   versionCode,
		DB:            sqlDB,
	})
	if err != nil {
		apiReturn.Error(c, exportMessage(err))
		return
	}
	defer func() {
		if err := os.RemoveAll(result.Dir); err != nil && global.Logger != nil {
			global.Logger.Warn("Private backup directory cleanup failed")
		}
	}()
	if !authorize() {
		apiReturn.Error(c, restoreMessage(backup.ErrAuthorization))
		return
	}

	file, err := os.Open(result.ZipPath)
	if err != nil {
		apiReturn.Error(c, exportMessage(err))
		return
	}
	defer file.Close()
	stat, err := file.Stat()
	if err != nil {
		apiReturn.Error(c, exportMessage(err))
		return
	}
	c.DataFromReader(http.StatusOK, stat.Size(), "application/zip", file, map[string]string{
		"Content-Disposition":    `attachment; filename="leon-panel-backup.zip"`,
		"Cache-Control":          "no-store",
		"X-Content-Type-Options": "nosniff",
	})
}

func (a *BackupApi) Restore(c *gin.Context) {
	user, ok := base.GetCurrentUserInfo(c)
	if !ok || user.ID == 0 {
		apiReturn.ErrorByCode(c, 1000)
		return
	}
	if user.Role != 1 {
		apiReturn.ErrorByCode(c, 1005)
		return
	}
	wd, err := os.Getwd()
	if err != nil {
		apiReturn.Error(c, restoreMessage(err))
		return
	}
	info := cmn.GetSysVersionInfo()
	if !requireRecent(c, user) {
		return
	}
	a.restoreAt(c, wd, info.Version, info.Version_code, func() bool { return backupAccessCurrent(c, user) })
}

func (a *BackupApi) restoreAt(c *gin.Context, baseDir, version string, versionCode int, authorize func() bool) {
	user, ok := base.GetCurrentUserInfo(c)
	if !ok || user.ID == 0 {
		apiReturn.ErrorByCode(c, 1000)
		return
	}
	if user.Role != 1 {
		apiReturn.ErrorByCode(c, 1005)
		return
	}
	if global.Config == nil {
		apiReturn.Error(c, restoreMessage(backup.ErrSnapshot))
		return
	}
	drive := global.Config.GetValueStringOrDefault("base", "database_drive")
	if strings.EqualFold(drive, "mysql") {
		apiReturn.Error(c, restoreMessage(backup.ErrNotSQLite))
		return
	}
	if !backup.TryBegin() {
		apiReturn.Error(c, "已有备份正在导出或恢复，请稍后再试。")
		return
	}
	defer backup.End()
	if global.Db == nil {
		apiReturn.Error(c, restoreMessage(backup.ErrSnapshot))
		return
	}
	// Take the single-operation lock before parsing large multipart bodies.
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, (512<<20)+(1<<20))
	if err := c.Request.ParseMultipartForm(1 << 20); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			apiReturn.Error(c, restoreMessage(backup.ErrLimit))
		} else {
			apiReturn.Error(c, "无法读取备份包，没有改动现有数据。")
		}
		return
	}
	form := c.Request.MultipartForm
	defer func() {
		if err := form.RemoveAll(); err != nil && global.Logger != nil {
			global.Logger.Warn("Private backup upload cleanup failed")
		}
	}()
	if confirm := form.Value["confirm"]; len(confirm) != 1 || strings.TrimSpace(confirm[0]) != backup.ConfirmOverwrite {
		apiReturn.Error(c, "恢复会覆盖现有数据。需要再次确认后才会执行，这次没有修改任何内容。")
		return
	}
	if len(form.File) != 1 || len(form.File["file"]) != 1 {
		apiReturn.Error(c, "请只选择一个备份包，没有改动现有数据。")
		return
	}
	file := form.File["file"][0]
	opened, err := file.Open()
	if err != nil {
		apiReturn.Error(c, restoreMessage(err))
		return
	}
	defer opened.Close()
	sqlDB, err := global.Db.DB()
	if err != nil {
		apiReturn.Error(c, restoreMessage(backup.ErrSnapshot))
		return
	}
	var window backup.Window
	defer window.Close()
	err = backup.Restore(c.Request.Context(), backup.RestoreOptions{
		Window:        &window,
		BeforeInstall: invalidateRestoreSettings,
		BeforeApply:   authorize,
		BaseDir:       baseDir,
		DatabaseDrive: drive,
		UploadsPath:   global.Config.GetValueString("base", "source_path"),
		ConfFile:      "conf/conf.ini",
		CustomDir:     "web/custom",
		SQLitePath:    global.Config.GetValueStringOrDefault("sqlite", "file_path"),
		Version:       version,
		VersionCode:   versionCode,
		DB:            sqlDB,
	}, opened)
	if err != nil && !errors.Is(err, backup.ErrCleanup) {
		if errors.Is(err, backup.ErrRollback) {
			restoreguard.Quarantine()
			// The database state is uncertain. Retire live sessions as well.
			_ = flushRestoredSessions()
			if global.Logger != nil {
				global.Logger.Error("Restore rollback incomplete. Preserve private recovery files and inspect the installation before resuming service")
			}
		}
		apiReturn.Error(c, restoreMessage(err))
		return
	}
	finishRestore(c, errors.Is(err, backup.ErrCleanup))
}

// Public mode and private media authorization must see the same restored
// settings. Reject the restore before any replacement if cache eviction fails.
func invalidateRestoreSettings() error {
	if global.SystemSetting != nil && global.SystemSetting.Cache != nil {
		if err := global.SystemSetting.Cache.Flush(); err != nil {
			return backup.ErrSettings
		}
	}
	return nil
}

// Only retry session invalidation, never the destructive restore operation.
func flushRestoredSessions() bool {
	for range 2 {
		if err := sessionguard.FlushInstanceSessionNamespace(global.UserToken, global.CUserToken); err == nil {
			return true
		}
		if global.Logger != nil {
			global.Logger.Warn("Session invalidation after restore reported a cache error")
		}
	}
	return false
}

func finishRestore(c *gin.Context, filesPending bool) {
	sessionsPending := !flushRestoredSessions()
	settingsPending := invalidateRestoreSettings() != nil
	data := gin.H{"restored": true, "sessionCleanupPending": sessionsPending, "fileCleanupPending": filesPending, "settingsCleanupPending": settingsPending}
	if sessionsPending || filesPending || settingsPending {
		if global.Logger != nil {
			global.Logger.Errorw("Restore completed with cleanup pending", "sessions", sessionsPending, "files", filesPending, "settings", settingsPending)
		}
		apiReturn.ApiReturn(c, 0, "数据已恢复，部分清理尚未完成。请勿再次恢复。请暂停对外访问，检查会话与设置缓存和受限临时目录。", data)
		return
	}
	apiReturn.SuccessData(c, data)
}

func exportMessage(err error) string {
	switch {
	case errors.Is(err, backup.ErrSetupOverlap):
		return "备份路径与管理员首次设置目录重叠，操作已停止。请先分离目录，现有数据未改动。"
	case errors.Is(err, backup.ErrNotSQLite):
		return "当前使用的是 MySQL，这项功能不会导出数据库，也不会生成备份包。请自行备份 MySQL。"
	case errors.Is(err, backup.ErrOutside):
		return "配置的目录超出应用目录或包含不允许的路径，已拒绝导出。"
	case errors.Is(err, backup.ErrIncomplete):
		return "缺少导出所需的配置或文件，没有生成备份包。当前服务仍在运行。"
	case errors.Is(err, backup.ErrLimit):
		return "文件数量或总体积超过导出上限，没有生成备份包。当前服务仍在运行。"
	case errors.Is(err, os.ErrPermission):
		return "没有读取导出内容的权限，没有生成备份包。当前服务仍在运行。"
	case errors.Is(err, backup.ErrSnapshot):
		return "数据库快照失败，没有生成备份包。当前服务仍在运行。"
	default:
		return "备份导出失败，没有生成备份包。当前服务仍在运行。"
	}
}

func restoreMessage(err error) string {
	switch {
	case errors.Is(err, backup.ErrSetupOverlap):
		return "备份路径与管理员首次设置目录重叠，操作已停止。请先分离目录，现有数据未改动。"
	case errors.Is(err, backup.ErrNotSQLite):
		return "当前使用的是 MySQL，这项功能不会恢复数据库，也不会覆盖文件。请使用 MySQL 自己的备份。"
	case errors.Is(err, restoreguard.ErrBusy):
		return "无法取得独占访问，未覆盖数据。请等其他请求、进程或本机重置结束，再由单个实例恢复。"
	case errors.Is(err, restoreguard.ErrChanged):
		return "准备恢复期间有其他操作，未覆盖数据。请先保存最新数据并暂停其他设备写入，再重新确认恢复。"
	case errors.Is(err, restoreguard.ErrStorage):
		return "当前存储无法确认独占锁或安全替换目录。未覆盖数据。请先停写并备份，使用独立本地目录在单个实例恢复。"
	case errors.Is(err, backup.ErrPageSize):
		return "当前 WAL 数据库与备份的 SQLite 页大小不同，未覆盖数据。请先停写并备份，在页大小匹配的隔离实例验证恢复。"
	case errors.Is(err, backup.ErrSettings):
		return "设置缓存无法清理，未覆盖数据。请检查缓存连接和权限。"
	case errors.Is(err, backup.ErrAuthorization):
		return "管理员会话或近期身份确认已失效，请重新验证。本次没有修改数据。"
	case errors.Is(err, backup.ErrIncompatible):
		return fmt.Sprintf("仅接受本程序导出、显示版本不超过当前版本、内部版本 %d 的 SQLite 备份包，数据库路径和上传目录须与当前配置一致。没有改动现有数据。", cmn.GetSysVersionInfo().Version_code)
	case errors.Is(err, backup.ErrChecksum):
		return "备份包的文件清单或 SHA-256 校验没有通过，没有改动现有数据。"
	case errors.Is(err, backup.ErrPackage):
		return "备份包缺少清单或内容无法读取，没有改动现有数据。"
	case errors.Is(err, backup.ErrOutside):
		return "备份包里的路径超出应用目录，或包含符号链接和路径穿越，已拒绝恢复，没有改动现有数据。"
	case errors.Is(err, backup.ErrLimit):
		return "备份包超过大小或文件数量上限，没有改动现有数据。当前服务仍在运行。"
	case errors.Is(err, backup.ErrIncomplete):
		return "备份包不完整，没有改动现有数据。当前服务仍在运行。"
	case errors.Is(err, backup.ErrSnapshot):
		return "数据库快照校验失败，没有改动现有数据。当前服务仍在运行。"
	case errors.Is(err, backup.ErrRollback):
		return "恢复失败且回滚未完成。请勿重复恢复，请暂停访问、保留受限的回滚副本，核查数据库和文件后再继续。"
	case errors.Is(err, backup.ErrReverted):
		return "数据库写回后出现异常。已回退数据库和文件，保留覆盖前的数据。"
	case errors.Is(err, backup.ErrApply):
		return "恢复没有完成。数据库未提交，现有文件已保留。没有改动现有数据。"
	case errors.Is(err, backup.ErrMigrate):
		return "备份里的分组样式无法补上，没有改动现有数据。当前服务仍在运行。"
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return "恢复已经取消，没有改动现有数据。当前服务仍在运行。"
	default:
		return "恢复失败，没有关闭正在运行的服务。"
	}
}
