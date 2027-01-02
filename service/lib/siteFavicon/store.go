package siteFavicon

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"sync"
	"time"
)

var (
	ErrCandidateNotFound = errors.New("候选图标不存在或已过期，请重新探测")

	DefaultCandidateStore = NewCandidateStore(15*time.Minute, 256, 32, 64<<20, 2<<20)
)

type StoredCandidate struct {
	ID         string
	UserID     uint
	Data       []byte
	Ext        string
	Format     string
	Width      int
	Height     int
	IsVector   bool
	Quality    string
	Host       string
	SourceType string
	SHA256     string
	CreatedAt  time.Time
	ExpiresAt  time.Time
}

type CandidateStore struct {
	mu            sync.Mutex
	ttl           time.Duration
	maxEntries    int
	maxPerUser    int
	maxTotalBytes int64
	maxEntryBytes int64
	totalBytes    int64
	now           func() time.Time
	entries       map[string]StoredCandidate
	order         []string
}

func NewCandidateStore(ttl time.Duration, maxEntries, maxPerUser int, maxTotalBytes, maxEntryBytes int64) *CandidateStore {
	if ttl <= 0 {
		ttl = 15 * time.Minute
	}
	if maxEntries <= 0 {
		maxEntries = 256
	}
	if maxPerUser <= 0 {
		maxPerUser = 32
	}
	if maxTotalBytes <= 0 {
		maxTotalBytes = 64 << 20
	}
	if maxEntryBytes <= 0 {
		maxEntryBytes = 2 << 20
	}
	return &CandidateStore{
		ttl:           ttl,
		maxEntries:    maxEntries,
		maxPerUser:    maxPerUser,
		maxTotalBytes: maxTotalBytes,
		maxEntryBytes: maxEntryBytes,
		now:           time.Now,
		entries:       make(map[string]StoredCandidate, 32),
		order:         make([]string, 0, 32),
	}
}

func (s *CandidateStore) Put(userID uint, item StoredCandidate) (string, error) {
	if s == nil || userID == 0 || len(item.Data) == 0 {
		return "", errors.New("invalid candidate payload")
	}
	if int64(len(item.Data)) > s.maxEntryBytes {
		return "", errors.New("candidate exceeds size limit")
	}
	id, err := generateCandidateID()
	if err != nil {
		return "", err
	}
	dataCopy := make([]byte, len(item.Data))
	copy(dataCopy, item.Data)

	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now()
	s.pruneExpiredLocked(now)

	// Enforce per-user cap before global caps.
	for s.countForUserLocked(userID) >= s.maxPerUser {
		if !s.evictOldestForUserLocked(userID) {
			break
		}
	}
	for len(s.entries) >= s.maxEntries || s.totalBytes+int64(len(dataCopy)) > s.maxTotalBytes {
		if !s.evictOldestLocked() {
			break
		}
	}

	item.ID = id
	item.UserID = userID
	item.Data = dataCopy
	item.CreatedAt = now
	item.ExpiresAt = now.Add(s.ttl)

	s.entries[id] = item
	s.order = append(s.order, id)
	s.totalBytes += int64(len(dataCopy))
	return id, nil
}

func (s *CandidateStore) Get(userID uint, candidateID string) (StoredCandidate, error) {
	if s == nil || userID == 0 || candidateID == "" {
		return StoredCandidate{}, ErrCandidateNotFound
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now()
	s.pruneExpiredLocked(now)

	entry, ok := s.entries[candidateID]
	if !ok || entry.UserID != userID || !now.Before(entry.ExpiresAt) {
		return StoredCandidate{}, ErrCandidateNotFound
	}
	dataCopy := make([]byte, len(entry.Data))
	copy(dataCopy, entry.Data)
	entry.Data = dataCopy
	return entry, nil
}

func (s *CandidateStore) pruneExpiredLocked(now time.Time) {
	if len(s.order) == 0 {
		return
	}
	kept := s.order[:0]
	for _, id := range s.order {
		entry, ok := s.entries[id]
		if !ok {
			continue
		}
		if !now.Before(entry.ExpiresAt) {
			s.totalBytes -= int64(len(entry.Data))
			delete(s.entries, id)
			continue
		}
		kept = append(kept, id)
	}
	s.order = kept
	if s.totalBytes < 0 {
		s.totalBytes = 0
	}
}

func (s *CandidateStore) countForUserLocked(userID uint) int {
	count := 0
	for _, entry := range s.entries {
		if entry.UserID == userID {
			count++
		}
	}
	return count
}

func (s *CandidateStore) evictOldestForUserLocked(userID uint) bool {
	for i, id := range s.order {
		entry, ok := s.entries[id]
		if !ok {
			continue
		}
		if entry.UserID == userID {
			s.removeAtLocked(i, id, entry)
			return true
		}
	}
	return false
}

func (s *CandidateStore) evictOldestLocked() bool {
	for i, id := range s.order {
		entry, ok := s.entries[id]
		if !ok {
			continue
		}
		s.removeAtLocked(i, id, entry)
		return true
	}
	return false
}

func (s *CandidateStore) removeAtLocked(idx int, id string, entry StoredCandidate) {
	s.totalBytes -= int64(len(entry.Data))
	if s.totalBytes < 0 {
		s.totalBytes = 0
	}
	delete(s.entries, id)
	s.order = append(s.order[:idx], s.order[idx+1:]...)
}

func generateCandidateID() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}
