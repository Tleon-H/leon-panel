// Package loginguard counts credential failures, independently of HTTP status.
// Only a completed password check and successful sign-in can grant freshness.
package loginguard

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"

	"leon-panel/api/api_v1/common/apiReturn"
	"leon-panel/global"

	"github.com/gin-gonic/gin"
)

const (
	peerThreshold    = 4
	accountThreshold = 6
	maxDelay         = time.Minute
	resetAfter       = 15 * time.Minute
	recentWindow     = 5 * time.Minute
	maxEntries       = 8192
	perAccount       = 2
	maxConcurrent    = 4
)

type subject struct{ account, pair string }

func digest(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func identify(username, remoteAddr string) subject {
	// Use the socket peer only. A reverse proxy may serve many unrelated users,
	// so its address is never grounds for denying a different account.
	peer := "unknown"
	if ap, err := netip.ParseAddrPort(remoteAddr); err == nil {
		peer = ap.Addr().Unmap().WithZone("").String()
	}
	account := digest(strings.ToLower(strings.TrimSpace(username)))
	return subject{account, digest(account + ":" + peer)}
}

func marker(uid uint, token string) string {
	if uid == 0 || token == "" {
		return ""
	}
	return digest(strconv.FormatUint(uint64(uid), 10) + ":" + token)
}

type store interface {
	acquire(ctx context.Context, who subject, id string) (time.Duration, error)
	finish(ctx context.Context, who subject, id string, failed bool, recent string) error
	recent(ctx context.Context, key string) (bool, error)
}

var (
	local = newMemory(time.Now)
	slots = make(chan struct{}, maxConcurrent)
)

func currentStore() (store, error) {
	// Match global.NewCache's configured driver. The queue alone may use Redis.
	if global.Config == nil || global.Config.GetValueString("base", "cache_drive") != global.CACHE_DRIVE_REDIS {
		return local, nil
	}
	if global.RedisDb == nil {
		return nil, errors.New("shared sign-in store unavailable")
	}
	return shared{global.RedisDb, global.Config.GetValueString("redis", "prefix") + sharedNamespace}, nil
}

type Attempt struct {
	store store
	who   subject
	id    string
	once  sync.Once
}

// Begin must run before user lookup or expensive password work. Defer Close
// immediately on admission. Fail and Success are terminal and release the slot.
func Begin(c *gin.Context, username string) (*Attempt, bool) {
	select {
	case slots <- struct{}{}:
	default:
		return reject(c, time.Second)
	}
	backend, err := currentStore()
	if err == nil {
		a := &Attempt{store: backend, who: identify(username, c.Request.RemoteAddr), id: rand.Text()}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
		defer cancel()
		delay, acquireErr := backend.acquire(ctx, a.who, a.id)
		if acquireErr == nil {
			if delay == 0 {
				return a, true
			}
			<-slots
			return reject(c, delay)
		}
		err = acquireErr
	}
	<-slots
	warnStore(err)
	c.Header("Cache-Control", "no-store")
	c.Header("Retry-After", "2")
	apiReturn.Error(c, "登录保护服务暂不可用，请联系管理员检查缓存连接和权限。")
	return nil, false
}

func reject(c *gin.Context, retry time.Duration) (*Attempt, bool) {
	seconds := strconv.Itoa(int((retry + time.Second - 1) / time.Second))
	c.Header("Cache-Control", "no-store")
	c.Header("Retry-After", seconds)
	apiReturn.Error(c, "暂时无法验证，请在 "+seconds+" 秒后重试。")
	return nil, false
}

func warnStore(err error) {
	if global.Logger != nil {
		reason := strings.ToUpper(err.Error())
		if strings.Contains(reason, "NOPERM") || strings.Contains(reason, "ACL") {
			global.Logger.Error("Redis ACL denied sign-in protection. Check session_boot_lease:login_guard:v1: key permissions and script commands")
			return
		}
		global.Logger.Error("Sign-in protection store unavailable. Check the configured cache and connectivity")
	}
}

// Close without Fail or Success releases capacity after a non-credential error.
func (a *Attempt) Close()                         { a.finish(false, "") }
func (a *Attempt) Fail()                          { a.finish(true, "") }
func (a *Attempt) Success(uid uint, token string) { a.finish(false, marker(uid, token)) }

func (a *Attempt) finish(failed bool, recent string) {
	a.once.Do(func() {
		defer func() { <-slots }()
		// A caller disconnecting must not suppress an already observed failure.
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if err := a.store.finish(ctx, a.who, a.id, failed, recent); err != nil {
			warnStore(err)
		}
	})
}

// Recent is an additional check only. The caller must authenticate the current
// session and authorize its user first. Reads never extend the window.
func Recent(ctx context.Context, uid uint, token string) (bool, error) {
	key := marker(uid, token)
	if key == "" {
		return false, nil
	}
	backend, err := currentStore()
	if err != nil {
		return false, err
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	ok, err := backend.recent(ctx, key)
	if err != nil {
		warnStore(err)
	}
	return ok, err
}
