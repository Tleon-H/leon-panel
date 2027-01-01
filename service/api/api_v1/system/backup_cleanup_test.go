package system

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"leon-panel/global"
	"leon-panel/lib/backup"
	"leon-panel/lib/cache"
	"leon-panel/lib/cmn"
	"leon-panel/models"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
)

type backupCleanupCache struct {
	cache.Cacher[string]
	failures int
	calls    int
}

func (c *backupCleanupCache) Flush() error {
	c.calls++
	if c.calls <= c.failures {
		return errors.New("sensitive-internal-cache-detail")
	}
	return c.Cacher.Flush()
}

func TestBackupCleanupStatusAndLogPrivacy(t *testing.T) {
	oldC, oldU, oldLog := global.CUserToken, global.UserToken, global.Logger
	t.Cleanup(func() { global.CUserToken, global.UserToken, global.Logger = oldC, oldU, oldLog })
	var logs bytes.Buffer
	global.Logger = zap.New(zapcore.NewCore(zapcore.NewJSONEncoder(zap.NewProductionEncoderConfig()), zapcore.AddSync(&logs), zap.DebugLevel)).Sugar()
	global.UserToken = cache.NewGoCache[models.User](time.Minute, 0)
	for _, tc := range []struct {
		failures int
		files    bool
	}{{0, false}, {1, false}, {2, false}, {0, true}, {2, true}} {
		w := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(w)
		client := &backupCleanupCache{Cacher: cache.NewGoCache[string](time.Minute, 0), failures: tc.failures}
		global.CUserToken = client
		finishRestore(ctx, tc.files)
		var res struct {
			Code int
			Msg  string
			Data struct{ Restored, SessionCleanupPending, FileCleanupPending bool }
		}
		if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
			t.Fatal(err)
		}
		if client.calls != min(2, 1+tc.failures) || res.Code != 0 || !res.Data.Restored || res.Data.SessionCleanupPending != (tc.failures == 2) || res.Data.FileCleanupPending != tc.files {
			t.Fatal("wrong cleanup result")
		}
		if strings.Contains(res.Msg, "请勿再次恢复") != (tc.files || tc.failures == 2) {
			t.Fatal("ambiguous restore message")
		}
		if strings.Contains(logs.String()+w.Body.String(), "sensitive-internal-cache-detail") {
			t.Fatal("unredacted error")
		}
	}
	if !strings.Contains(restoreMessage(backup.ErrIncompatible), fmt.Sprintf("内部版本 %d ", cmn.GetSysVersionInfo().Version_code)) {
		t.Fatal("stale internal version")
	}
}
