package loginguard

import (
	"context"
	_ "embed"
	"time"

	"github.com/redis/go-redis/v9"
)

type shared struct {
	client *redis.Client
	prefix string
}

//go:embed guard.lua
var script string

// Only a 16-hex boot ID (optionally followed by :active) can name
// an actual session lease. Use a disjoint subdirectory of the same ACL.
const sharedNamespace = "session_boot_lease:login_guard:v1:"

func bucket(key string) string {
	if key == "" {
		return "00"
	}
	return key[:2]
}

func (s shared) keys(who subject, key string) []string {
	return []string{s.prefix + "active:" + who.account, s.prefix + "accounts:" + bucket(who.account),
		s.prefix + "peers:" + bucket(who.pair), s.prefix + "recent:" + bucket(key)}
}

func (s shared) run(ctx context.Context, op string, who subject, id, key string) (int64, error) {
	keys := s.keys(who, key)
	return s.client.Eval(ctx, script, keys, op, who.account, who.pair, id, key,
		resetAfter.Milliseconds(), recentWindow.Milliseconds(), maxEntries/256, perAccount,
		accountThreshold, peerThreshold, maxDelay.Milliseconds(), time.Now().UnixMilli()).Int64()
}

func (s shared) acquire(ctx context.Context, who subject, id string) (time.Duration, error) {
	ms, err := s.run(ctx, "begin", who, id, "")
	return time.Duration(ms) * time.Millisecond, err
}

func (s shared) finish(ctx context.Context, who subject, id string, failed bool, recent string) error {
	op := "close"
	if failed {
		op = "fail"
	} else if recent != "" {
		op = "success"
	}
	_, err := s.run(ctx, op, who, id, recent)
	return err
}

func (s shared) recent(ctx context.Context, key string) (bool, error) {
	ok, err := s.run(ctx, "recent", subject{}, "", key)
	return ok == 1, err
}
