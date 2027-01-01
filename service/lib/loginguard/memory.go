package loginguard

import (
	"container/list"
	"context"
	"sync"
	"time"
)

type entry struct {
	key   string
	at    time.Time
	count int
}

// Keep failures and successful confirmations in separate bounded queues.
// Denials never refresh either the expiry or eviction order.
type history struct {
	byKey map[string]*list.Element
	order list.List
}

func (h *history) remove(key string) {
	if e := h.byKey[key]; e != nil {
		h.order.Remove(e)
		delete(h.byKey, key)
	}
}

func (h *history) put(item entry) {
	if h.byKey == nil {
		h.byKey = make(map[string]*list.Element)
	}
	h.remove(item.key)
	if h.order.Len() >= maxEntries {
		h.remove(h.order.Front().Value.(entry).key)
	}
	h.byKey[item.key] = h.order.PushBack(item)
}

func (h *history) get(key string, now time.Time, ttl time.Duration) entry {
	if e := h.byKey[key]; e != nil {
		item := e.Value.(entry)
		if age := now.Sub(item.at); age >= 0 && age < ttl {
			return item
		}
		h.remove(key)
	}
	return entry{key: key}
}

type memory struct {
	mu                      sync.Mutex
	now                     func() time.Time
	active                  map[string]map[string]time.Time
	failures, confirmations history
}

func newMemory(now func() time.Time) *memory {
	return &memory{now: now, active: make(map[string]map[string]time.Time)}
}

func (m *memory) counts(who subject, now time.Time) (entry, entry) {
	account := m.failures.get(who.account, now, resetAfter)
	pair := m.failures.get(who.pair, now, resetAfter)
	// Success on a different peer also resets the effective per-peer count.
	pair.count = min(account.count, pair.count)
	return account, pair
}

func cooldown(item entry, threshold int, now time.Time) time.Duration {
	if item.count < threshold {
		return 0
	}
	delay := min(maxDelay, time.Second<<min(item.count-threshold+1, 6))
	return max(0, item.at.Add(delay).Sub(now))
}

func (m *memory) acquire(_ context.Context, who subject, id string) (time.Duration, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	account, pair := m.counts(who, now)
	if delay := max(cooldown(account, accountThreshold, now), cooldown(pair, peerThreshold, now)); delay > 0 {
		return delay, nil
	}
	if len(m.active[who.account]) >= perAccount {
		return time.Second, nil
	}
	if m.active[who.account] == nil {
		m.active[who.account] = make(map[string]time.Time)
	}
	m.active[who.account][id] = now
	return 0, nil
}

func (m *memory) finish(_ context.Context, who subject, id string, failed bool, recent string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	active := m.active[who.account]
	started, ok := active[id]
	if !ok {
		return nil
	}
	delete(active, id)
	if len(active) == 0 {
		delete(m.active, who.account)
	}
	if failed {
		now := m.now()
		account, pair := m.counts(who, now)
		for _, item := range []entry{account, pair} {
			item.at = now
			item.count = min(item.count+1, accountThreshold+6)
			m.failures.put(item)
		}
	} else if recent != "" {
		m.failures.remove(who.account)
		m.failures.remove(who.pair)
		m.confirmations.put(entry{key: recent, at: started})
	}
	return nil
}

func (m *memory) recent(_ context.Context, key string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return !m.confirmations.get(key, m.now(), recentWindow).at.IsZero(), nil
}
