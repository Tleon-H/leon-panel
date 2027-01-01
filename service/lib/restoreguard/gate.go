// Package restoreguard coordinates live restores with operations on the active
// installation. Admission must precede authentication (even reads can renew
// sessions), and end only after the operation has finished writing files.
package restoreguard

import (
	"context"
	"errors"
	"path/filepath"
	"sync"
	"time"
)

var (
	ErrBusy    = errors.New("restore in progress or conflicting instance. Wait until the restore finishes and check the active processes")
	ErrChanged = errors.New("concurrent write during restore preparation")
	ErrStorage = errors.New("cannot establish local exclusive access for restore")
	active     = newGate()
)

// Parent uses the same lexical cleanup as the backup paths. In particular,
// filepath.Dir on an uncleaned trailing slash would lock the target itself.
func Parent(path string) string { return filepath.Dir(filepath.Clean(path)) }

type ticketKey struct{}
type ticket struct {
	writes   uint64
	left     bool
	mutating bool
}

type gate struct {
	mu       sync.Mutex
	requests int
	writes   uint64
	drained  chan struct{}
	finished chan struct{}
	stop     chan struct{}
	unsafe   bool
}

func newGate() *gate { return &gate{stop: make(chan struct{})} }

func Enter(ctx context.Context, mutating bool) (context.Context, func(), bool) {
	return active.enter(ctx, mutating)
}

func (g *gate) enter(ctx context.Context, mutating bool) (context.Context, func(), bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.finished != nil || g.unsafe || g.stopping() {
		return ctx, nil, false
	}
	g.requests++
	t := &ticket{writes: g.writes, mutating: mutating}
	return context.WithValue(ctx, ticketKey{}, t), func() {
		g.mu.Lock()
		defer g.mu.Unlock()
		if t.left {
			return
		}
		t.left = true
		g.requests--
		if t.mutating {
			g.writes++
		}
		if g.requests == 0 && g.drained != nil {
			close(g.drained)
			g.drained = nil
		}
	}, true
}

func Drain(ctx context.Context) (func(), error) {
	return active.drain(ctx, 5*time.Second)
}

func (g *gate) drain(ctx context.Context, wait time.Duration) (func(), error) {
	g.mu.Lock()
	if g.finished != nil || g.unsafe || g.stopping() {
		g.mu.Unlock()
		return nil, ErrBusy
	}
	start := g.writes
	// Upgrade this request atomically. Never wait for our own middleware.
	if t, ok := ctx.Value(ticketKey{}).(*ticket); ok && !t.left {
		t.left = true
		g.requests--
		start = t.writes
	}
	g.finished = make(chan struct{})
	drained := make(chan struct{})
	if g.requests == 0 {
		close(drained)
	} else {
		g.drained = drained
	}
	g.mu.Unlock()

	release := sync.OnceFunc(func() {
		g.mu.Lock()
		defer g.mu.Unlock()
		close(g.finished)
		g.finished = nil
		g.drained = nil
	})
	timer := time.NewTimer(wait)
	defer timer.Stop()
	var err error
	select {
	case <-drained:
		g.mu.Lock()
		if g.stopping() {
			err = ErrBusy
		} else if start != g.writes {
			// Do not acknowledge a concurrent save and then silently overwrite it.
			err = ErrChanged
		}
		g.mu.Unlock()
	case <-timer.C:
		err = ErrBusy
	case <-g.stop:
		err = ErrBusy
	case <-ctx.Done():
		err = ctx.Err()
	}
	if ctx.Err() != nil {
		err = ctx.Err()
	}
	if err != nil {
		release()
		return nil, err
	}
	return release, nil
}

// Quarantine keeps HTTP work out of an inconsistent installation after a
// failed rollback. An administrator must inspect the private recovery copies.
func Quarantine() {
	active.mu.Lock()
	active.unsafe = true
	active.mu.Unlock()
}

func (g *gate) stopping() bool {
	select {
	case <-g.stop:
		return true
	default:
		return false
	}
}

// Shutdown interrupts a pending drain and waits for an already exclusive
// restore, including its compensation and session cleanup, to finish.
func Shutdown(ctx context.Context) error { return active.shutdown(ctx) }
func (g *gate) shutdown(ctx context.Context) error {
	g.mu.Lock()
	if !g.stopping() {
		close(g.stop)
	}
	done := g.finished
	g.mu.Unlock()
	if done == nil {
		return nil
	}
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
