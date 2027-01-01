package restoreguard

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

func TestDrainAndAdmission(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := newGate()
		ctx, leave, _ := g.enter(t.Context(), false)
		defer leave()
		_, finish, _ := g.enter(t.Context(), true)
		stopped := make(chan error, 1)
		go func() { _, err := g.drain(ctx, time.Second); stopped <- err }()
		synctest.Wait()
		if _, _, ok := g.enter(t.Context(), false); ok {
			t.Fatal("admitted during drain")
		}
		if _, err := g.drain(t.Context(), time.Second); !errors.Is(err, ErrBusy) {
			t.Fatal("second restore entered")
		}
		finish()
		if !errors.Is(<-stopped, ErrChanged) {
			t.Fatal("acknowledged save not protected")
		}
		ctx2, leave2, ok := g.enter(t.Context(), false)
		if !ok {
			t.Fatal("refusal did not reopen gate")
		}
		defer leave2()
		release, err := g.drain(ctx2, time.Second)
		if err != nil {
			t.Fatal(err)
		}
		release()
		release()
	})
}

func TestDrainCancellationAndShutdown(t *testing.T) {
	for _, mode := range []string{"cancel", "timeout", "shutdown"} {
		t.Run(mode, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				g := newGate()
				_, finish, _ := g.enter(t.Context(), false)
				defer finish()
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				done := make(chan error, 1)
				go func() { _, err := g.drain(ctx, 5*time.Second); done <- err }()
				synctest.Wait()
				switch mode {
				case "cancel":
					cancel()
				case "timeout":
					time.Sleep(6 * time.Second)
				case "shutdown":
					if err := g.shutdown(t.Context()); err != nil {
						t.Fatal(err)
					}
				}
				if err := <-done; err == nil {
					t.Fatal("drain unexpectedly succeeded")
				}
				_, leave, ok := g.enter(t.Context(), false)
				if ok != (mode != "shutdown") {
					t.Fatal("wrong admission state")
				}
				if ok {
					leave()
				}
			})
		})
	}
}

func TestShutdownWaitsOnlyForActiveRestore(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := newGate()
		release, err := g.drain(t.Context(), time.Second)
		if err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- g.shutdown(t.Context()) }()
		synctest.Wait()
		select {
		case <-done:
			t.Fatal("shutdown before completion")
		default:
		}
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		defer cancel()
		if err := g.shutdown(ctx); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal("shutdown timeout ignored")
		}
		release()
		if err := <-done; err != nil {
			t.Fatal(err)
		}
		if _, err := g.drain(t.Context(), time.Second); !errors.Is(err, ErrBusy) {
			t.Fatal("new restore during shutdown")
		}
		if err := newGate().shutdown(t.Context()); err != nil {
			t.Fatal(err)
		}
	})
}
