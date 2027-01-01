package sessionguard

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"leon-panel/lib/cache"
	"leon-panel/models"
	"log"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"
)

const (
	// LegacyBTokenRotationV1Key records in system_setting that pre-PR-1A persistent bTokens
	// have been rotated and the current instance's session caches have been cleanly flushed.
	LegacyBTokenRotationV1Key = "auth_btoken_rotation_v1"

	// ConfigDisableStartupSessionRotation allows operators to disable automatic startup rotation
	// while keeping DTO field filtering, bookmark ownership checks, and log redaction active.
	ConfigDisableStartupSessionRotation = "disable_startup_session_rotation"

	// RememberTokenPrefix identifies DB-persisted "Remember Login" cTokens whose authorization
	// is always verified against the authoritative user_session table.
	RememberTokenPrefix = "rm_"

	// EphemeralTokenPrefix identifies non-remembered cTokens bound to a process boot ID.
	// Peers using shared Redis rely on that boot's registered identity and heartbeat.
	EphemeralTokenPrefix = "ep_"

	// BootLivenessKeyPrefix is the Redis key prefix for boot identities and heartbeats.
	BootLivenessKeyPrefix = "session_boot_lease:"

	rememberTokenHexLen  = 64
	ephemeralBootIDLen   = 16
	ephemeralSecretLen   = 48
	legacyIssuedTokenLen = 69 // "<uuid-36>-<md5-32>"

	// DefaultBootLivenessTTL and DefaultBootLivenessRefresh govern shared Redis peer liveness.
	DefaultBootLivenessTTL     = 30 * time.Second
	DefaultBootLivenessRefresh = 10 * time.Second

	// Let the issuer restore its heartbeat after an interruption without retaining abandoned IDs.
	bootIdentityTTL = 5 * time.Minute

	// SessionDefaultTTL is the lifetime of a non-remembered login session.
	SessionDefaultTTL = 12 * time.Hour
	// Keep retirement evidence beyond the last issued session's rounded expiry.
	bootRetirementTTL = SessionDefaultTTL + time.Minute

	// RememberSessionTTL is the persisted lifetime of a "Remember Login" session.
	RememberSessionTTL = 30 * 24 * time.Hour

	// SessionCacheMaxTTL bounds how long a persisted session stays cached in in-process CUserToken.
	SessionCacheMaxTTL = 24 * time.Hour

	// RememberSessionRenewWindow triggers atomic CAS sliding expiry extension once remaining lifetime
	// drops below this threshold (i.e. at least 24h has elapsed since login or last renewal).
	RememberSessionRenewWindow = 29 * 24 * time.Hour

	revokedTokenFenceTTL   = 10 * time.Minute
	cTokenRevokedFenceTTL  = SessionDefaultTTL + time.Minute
	maxRevokedFenceSize    = 10000
	revokedTombstoneStatus = -1
)

// TokenResolveStatus distinguishes an active session, an explicitly invalid/revoked credential,
// and a transient dependency error (which must never poison or revoke the credential).
type TokenResolveStatus int

const (
	TokenResolveActive TokenResolveStatus = iota
	TokenResolveInvalid
	TokenResolveTransientError
)

// ClientTokenKind identifies the validated structural category of an issued client cToken.
type ClientTokenKind int

const (
	ClientTokenInvalid ClientTokenKind = iota
	ClientTokenRemember
	ClientTokenEphemeral
	ClientTokenLegacy
)

// TokenGuard encapsulates per-process backfill fencing state and process boot identity while
// coordinating cross-process revocation via authoritative DB checks and shared-cache cleanup.
type TokenGuard struct {
	mu                  sync.Mutex
	bootID              string
	bootRegistered      bool // Writes hold both mu and bootLivenessMu.
	bootLivenessMu      sync.Mutex
	bootLeaseStore      cache.BootLeaseStore
	bootLivenessTTL     time.Duration
	bootLivenessStop    chan struct{}
	globalEpoch         uint64
	tokenEpoch          map[string]uint64
	revokedAt           map[string]time.Time
	cTokenEpoch         map[string]uint64
	cTokenRevokedAt     map[string]time.Time
	nowFunc             func() time.Time
	afterDBLookup       func(bToken string)
	afterSessionLookup  func(cToken string)
	beforeSessionRenew  func(cToken string)
	beforeExpiredDelete func(cToken string)
}

func randomHexBytes(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func newBootID() string {
	id, err := randomHexBytes(8)
	if err != nil {
		return fmt.Sprintf("%016x", time.Now().UnixNano())
	}
	return id
}

// NewTokenGuard constructs an isolated TokenGuard instance (useful for modeling independent processes in tests).
func NewTokenGuard() *TokenGuard {
	return &TokenGuard{
		bootID:          newBootID(),
		tokenEpoch:      make(map[string]uint64),
		revokedAt:       make(map[string]time.Time),
		cTokenEpoch:     make(map[string]uint64),
		cTokenRevokedAt: make(map[string]time.Time),
	}
}

var defaultGuard = NewTokenGuard()

// BuildRememberToken generates a cryptographically random persistent cToken with RememberTokenPrefix.
func BuildRememberToken() (string, error) {
	raw, err := randomHexBytes(32)
	if err != nil {
		return "", err
	}
	return RememberTokenPrefix + raw, nil
}

// BuildEphemeralToken generates a cryptographically random non-remembered cToken bound to this guard's bootID.
func (g *TokenGuard) BuildEphemeralToken() (string, error) {
	raw, err := randomHexBytes(24)
	if err != nil {
		return "", err
	}
	g.mu.Lock()
	boot := g.bootID
	g.mu.Unlock()
	return EphemeralTokenPrefix + boot + "_" + raw, nil
}

// BuildEphemeralToken generates an ephemeral cToken bound to the default process guard's bootID.
func BuildEphemeralToken() (string, error) {
	return defaultGuard.BuildEphemeralToken()
}

func isLowerHex(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// IsValidRememberToken validates the exact issued format of a Remember Login cToken: "rm_<64 lower hex>".
func IsValidRememberToken(cToken string) bool {
	if len(cToken) != len(RememberTokenPrefix)+rememberTokenHexLen {
		return false
	}
	if !strings.HasPrefix(cToken, RememberTokenPrefix) {
		return false
	}
	return isLowerHex(cToken[len(RememberTokenPrefix):])
}

// ExtractEphemeralBootID validates an ephemeral cToken ("ep_<16 lower hex bootID>_<48 lower hex>")
// and returns its boot ID. Malformed or crafted strings are strictly rejected.
func ExtractEphemeralBootID(cToken string) (string, bool) {
	expectedLen := len(EphemeralTokenPrefix) + ephemeralBootIDLen + 1 + ephemeralSecretLen
	if len(cToken) != expectedLen || !strings.HasPrefix(cToken, EphemeralTokenPrefix) {
		return "", false
	}
	sepIdx := len(EphemeralTokenPrefix) + ephemeralBootIDLen
	if cToken[sepIdx] != '_' {
		return "", false
	}
	bootID := cToken[len(EphemeralTokenPrefix):sepIdx]
	secret := cToken[sepIdx+1:]
	if !isLowerHex(bootID) || !isLowerHex(secret) {
		return "", false
	}
	return bootID, true
}

// IsValidEphemeralToken validates the exact issued format of a non-remembered cToken.
func IsValidEphemeralToken(cToken string) bool {
	_, ok := ExtractEphemeralBootID(cToken)
	return ok
}

// IsValidLegacyToken validates the exact pre-PR #13 issued cToken format:
// "<uuid-v4-36-chars>-<md5-32-lower-hex>" (total 69 chars).
func IsValidLegacyToken(cToken string) bool {
	if len(cToken) != legacyIssuedTokenLen {
		return false
	}
	if cToken[8] != '-' || cToken[13] != '-' || cToken[18] != '-' || cToken[23] != '-' || cToken[36] != '-' {
		return false
	}
	return isLowerHex(cToken[0:8]) &&
		isLowerHex(cToken[9:13]) &&
		isLowerHex(cToken[14:18]) &&
		isLowerHex(cToken[19:23]) &&
		isLowerHex(cToken[24:36]) &&
		isLowerHex(cToken[37:69])
}

// ClassifyClientToken strictly validates cToken against the set of legitimate issued client token formats.
// Any malformed, arbitrary, or internal key string returns ClientTokenInvalid before touching cache or DB.
func ClassifyClientToken(cToken string) ClientTokenKind {
	if IsValidRememberToken(cToken) {
		return ClientTokenRemember
	}
	if IsValidEphemeralToken(cToken) {
		return ClientTokenEphemeral
	}
	if IsValidLegacyToken(cToken) {
		return ClientTokenLegacy
	}
	return ClientTokenInvalid
}

// IsValidClientToken reports whether cToken matches a legitimate issued client token format.
func IsValidClientToken(cToken string) bool {
	return ClassifyClientToken(cToken) != ClientTokenInvalid
}

// BootLivenessKey returns the unprefixed Redis key used for retirement and by earlier preview leases.
func BootLivenessKey(bootID string) string {
	return BootLivenessKeyPrefix + bootID
}

// CurrentBootID returns this guard's active process boot ID.
func (g *TokenGuard) CurrentBootID() string {
	g.mu.Lock()
	boot := g.bootID
	g.mu.Unlock()
	return boot
}

func (g *TokenGuard) isRegisteredBoot(bootID string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.bootID == bootID && g.bootRegistered
}

// CanIssueSharedEphemeralToken checks the Redis identity before returning a temporary session.
func CanIssueSharedEphemeralToken(clientCache cache.Cacher[string], cToken string) bool {
	store, ok := clientCache.(cache.BootLeaseStore)
	boot, valid := ExtractEphemeralBootID(cToken)
	if !ok || !valid {
		return false
	}
	state, err := store.GetBootLease(boot)
	return err == nil && (state == cache.BootLeaseActive || state == cache.BootLeaseIdle) &&
		defaultGuard.isRegisteredBoot(boot)
}

// StartBootLiveness registers this guard's boot ID and starts its Redis heartbeat. The returned
// stop function (or StopBootLiveness) stops renewals and attempts to retire that identity.
func (g *TokenGuard) StartBootLiveness(
	cUserTokenCache cache.Cacher[string],
	ttl time.Duration,
	refreshInterval time.Duration,
) func() {
	if cUserTokenCache == nil || !cUserTokenCache.IsShared() {
		return func() {}
	}
	leaseStore, ok := cUserTokenCache.(cache.BootLeaseStore)
	if !ok {
		return func() {}
	}
	if ttl <= 0 {
		ttl = DefaultBootLivenessTTL
	}
	if refreshInterval <= 0 || refreshInterval >= ttl {
		refreshInterval = ttl / 3
		if refreshInterval <= 0 {
			refreshInterval = 10 * time.Millisecond
		}
	}
	if maxInterval := bootIdentityTTL / 3; refreshInterval > maxInterval {
		refreshInterval = maxInterval
	}

	stopCh := make(chan struct{})

	g.bootLivenessMu.Lock()
	if g.bootLivenessStop != nil {
		g.retireBootLivenessLocked()
	}
	g.bootLeaseStore = leaseStore
	g.bootLivenessTTL = ttl
	g.bootLivenessStop = stopCh
	g.refreshBootLeaseLocked()
	g.bootLivenessMu.Unlock()

	go func() {
		ticker := time.NewTicker(refreshInterval)
		defer ticker.Stop()
		for {
			select {
			case <-stopCh:
				return
			case <-ticker.C:
				g.bootLivenessMu.Lock()
				if g.bootLivenessStop != stopCh {
					g.bootLivenessMu.Unlock()
					return
				}
				g.refreshBootLeaseLocked()
				g.bootLivenessMu.Unlock()
			}
		}
	}()

	return func() {
		g.stopBootLivenessMatching(stopCh)
	}
}

func (g *TokenGuard) refreshBootLeaseLocked() {
	boot := g.CurrentBootID()
	if g.bootRegistered {
		refreshed, err := g.bootLeaseStore.RefreshBootIdentity(boot, bootIdentityTTL)
		if err != nil {
			return // A connection failure gives no evidence that the identity was lost.
		}
		if !refreshed {
			g.replaceBootID()
			boot = g.CurrentBootID()
		}
	}
	if !g.bootRegistered {
		if err := g.bootLeaseStore.RegisterBoot(boot, bootIdentityTTL); err != nil {
			// An unacknowledged write may still complete. Never issue or retry this ID.
			g.replaceBootID()
			return
		}
		g.mu.Lock()
		g.bootRegistered = true
		g.mu.Unlock()
	}
	_ = g.bootLeaseStore.SetBootLease(boot, g.bootLivenessTTL)
}

func (g *TokenGuard) stopBootLivenessMatching(expectedStop chan struct{}) {
	g.bootLivenessMu.Lock()
	defer g.bootLivenessMu.Unlock()
	if g.bootLivenessStop != nil && (expectedStop == nil || g.bootLivenessStop == expectedStop) {
		g.retireBootLivenessLocked()
	}
}

func (g *TokenGuard) retireBootLivenessLocked() {
	close(g.bootLivenessStop)
	registered := g.bootRegistered
	oldBoot := g.replaceBootID()
	if registered {
		g.recordBootRetirementLocked(oldBoot)
	}
	g.bootLivenessStop = nil
	g.bootLeaseStore = nil
	g.bootLivenessTTL = 0
}

func (g *TokenGuard) recordBootRetirementLocked(bootID string) {
	if err := g.bootLeaseStore.RetireBootLease(bootID, bootRetirementTTL); err != nil {
		log.Printf("WARNING: Redis boot retirement could not be confirmed. "+
			"Peers may authorize valid temporary sessions until the last lease expires (up to %s), "+
			"then return retryable errors while those sessions remain unexpired. "+
			"Check Redis connectivity and SET permissions.", g.bootLivenessTTL)
	}
}

// StopBootLiveness stops the active Redis keepalive and attempts to retire its boot ID.
func (g *TokenGuard) StopBootLiveness() {
	g.stopBootLivenessMatching(nil)
}

// StartBootLiveness starts shared Redis boot liveness on the default process guard.
func StartBootLiveness(cUserTokenCache cache.Cacher[string], ttl, refreshInterval time.Duration) func() {
	return defaultGuard.StartBootLiveness(cUserTokenCache, ttl, refreshInterval)
}

// StopBootLiveness stops shared Redis boot liveness on the default process guard.
func StopBootLiveness() {
	defaultGuard.StopBootLiveness()
}

// RotateBootID assigns a fresh process boot ID, advances globalEpoch and attempts to retire the previous shared lease.
func (g *TokenGuard) RotateBootID() {
	g.bootLivenessMu.Lock()
	defer g.bootLivenessMu.Unlock()
	registered := g.bootRegistered
	oldBoot := g.replaceBootID()
	if g.bootLeaseStore != nil {
		if registered {
			g.recordBootRetirementLocked(oldBoot)
		}
		g.refreshBootLeaseLocked()
	}
}

func (g *TokenGuard) replaceBootID() string {
	nextBoot := newBootID()
	g.mu.Lock()
	defer g.mu.Unlock()
	for nextBoot == g.bootID {
		nextBoot = newBootID()
	}
	oldBoot := g.bootID
	g.bootID = nextBoot
	g.bootRegistered = false
	g.globalEpoch++
	return oldBoot
}

// RotateBootID rotates the default process guard's boot ID (used on flush/restore and restart simulation tests).
func RotateBootID() {
	defaultGuard.RotateBootID()
}

func (g *TokenGuard) now() time.Time {
	g.mu.Lock()
	fn := g.nowFunc
	g.mu.Unlock()
	if fn != nil {
		return fn()
	}
	return time.Now()
}

// SetNowFuncForTest overrides the clock used by this guard for deterministic expiry-boundary testing.
func (g *TokenGuard) SetNowFuncForTest(fn func() time.Time) func() {
	g.mu.Lock()
	prev := g.nowFunc
	g.nowFunc = fn
	g.mu.Unlock()
	return func() {
		g.mu.Lock()
		g.nowFunc = prev
		g.mu.Unlock()
	}
}

func revokedTombstoneUser() models.User {
	return models.User{Status: revokedTombstoneStatus}
}

// IsRevokedTombstone reports whether a cached User record is an explicit cross-process revocation tombstone.
func IsRevokedTombstone(u models.User) bool {
	return u.ID == 0 && u.Status == revokedTombstoneStatus
}

// IsActiveUser verifies that a cached or database-loaded user record is valid and enabled.
func IsActiveUser(u models.User) bool {
	return u.ID != 0 && u.Status == 1
}

// IsActiveTokenUser verifies that a token-authenticated user record has a non-empty token and Status == 1.
func IsActiveTokenUser(u models.User) bool {
	return u.ID != 0 && u.Token != "" && u.Status == 1
}

// SetAfterDBLookupHookForTest registers a synchronization hook on this guard invoked right after
// a DB token lookup completes and before fenced cache backfill. Returns a restore func.
func (g *TokenGuard) SetAfterDBLookupHookForTest(hook func(bToken string)) func() {
	g.mu.Lock()
	prev := g.afterDBLookup
	g.afterDBLookup = hook
	g.mu.Unlock()
	return func() {
		g.mu.Lock()
		g.afterDBLookup = prev
		g.mu.Unlock()
	}
}

// SetAfterDBLookupHookForTest registers the test synchronization hook on the default process guard.
func SetAfterDBLookupHookForTest(hook func(bToken string)) func() {
	return defaultGuard.SetAfterDBLookupHookForTest(hook)
}

// SetAfterSessionLookupHookForTest registers a hook invoked right after loading a persisted user_session row.
func (g *TokenGuard) SetAfterSessionLookupHookForTest(hook func(cToken string)) func() {
	g.mu.Lock()
	prev := g.afterSessionLookup
	g.afterSessionLookup = hook
	g.mu.Unlock()
	return func() {
		g.mu.Lock()
		g.afterSessionLookup = prev
		g.mu.Unlock()
	}
}

// SetBeforeSessionRenewHookForTest registers a hook invoked immediately before the CAS sliding renewal update.
func (g *TokenGuard) SetBeforeSessionRenewHookForTest(hook func(cToken string)) func() {
	g.mu.Lock()
	prev := g.beforeSessionRenew
	g.beforeSessionRenew = hook
	g.mu.Unlock()
	return func() {
		g.mu.Lock()
		g.beforeSessionRenew = prev
		g.mu.Unlock()
	}
}

// SetBeforeExpiredDeleteHookForTest registers a hook invoked immediately before conditional expired-row deletion.
func (g *TokenGuard) SetBeforeExpiredDeleteHookForTest(hook func(cToken string)) func() {
	g.mu.Lock()
	prev := g.beforeExpiredDelete
	g.beforeExpiredDelete = hook
	g.mu.Unlock()
	return func() {
		g.mu.Lock()
		g.beforeExpiredDelete = prev
		g.mu.Unlock()
	}
}

func (g *TokenGuard) pruneLocked(now time.Time) {
	if len(g.revokedAt) > 0 {
		for tok, ts := range g.revokedAt {
			if now.Sub(ts) > revokedTokenFenceTTL {
				delete(g.revokedAt, tok)
				delete(g.tokenEpoch, tok)
			}
		}
		if len(g.revokedAt) > maxRevokedFenceSize {
			g.globalEpoch++
			g.revokedAt = make(map[string]time.Time)
			g.tokenEpoch = make(map[string]uint64)
		}
	}
	if len(g.cTokenRevokedAt) > 0 {
		for tok, ts := range g.cTokenRevokedAt {
			if now.Sub(ts) > cTokenRevokedFenceTTL {
				delete(g.cTokenRevokedAt, tok)
				delete(g.cTokenEpoch, tok)
			}
		}
		if len(g.cTokenRevokedAt) > maxRevokedFenceSize {
			g.globalEpoch++
			g.cTokenRevokedAt = make(map[string]time.Time)
			g.cTokenEpoch = make(map[string]uint64)
		}
	}
}

func (g *TokenGuard) isRevokedLocked(bToken string, now time.Time) bool {
	ts, ok := g.revokedAt[bToken]
	if !ok {
		return false
	}
	if now.Sub(ts) > revokedTokenFenceTTL {
		delete(g.revokedAt, bToken)
		delete(g.tokenEpoch, bToken)
		return false
	}
	return true
}

func (g *TokenGuard) markRevokedLocalLocked(bToken string, now time.Time) {
	if bToken == "" {
		return
	}
	g.pruneLocked(now)
	g.tokenEpoch[bToken]++
	g.revokedAt[bToken] = now
}

func (g *TokenGuard) isCTokenRevokedLocked(cToken string, now time.Time) bool {
	ts, ok := g.cTokenRevokedAt[cToken]
	if !ok {
		return false
	}
	if now.Sub(ts) > cTokenRevokedFenceTTL {
		delete(g.cTokenRevokedAt, cToken)
		delete(g.cTokenEpoch, cToken)
		return false
	}
	return true
}

func (g *TokenGuard) markCTokenRevokedLocalLocked(cToken string, now time.Time) {
	if cToken == "" {
		return
	}
	g.pruneLocked(now)
	g.cTokenEpoch[cToken]++
	g.cTokenRevokedAt[cToken] = now
}

// IsTokenRevoked reports whether bToken is marked revoked in the local guard (and for in-process cache, its tombstone).
func (g *TokenGuard) IsTokenRevoked(userTokenCache cache.Cacher[models.User], bToken string) bool {
	if bToken == "" {
		return false
	}
	g.mu.Lock()
	localRevoked := g.isRevokedLocked(bToken, time.Now())
	g.mu.Unlock()
	if localRevoked {
		return true
	}
	if userTokenCache != nil && !userTokenCache.IsShared() {
		if cached, hit := userTokenCache.Get(bToken); hit && IsRevokedTombstone(cached) {
			return true
		}
	}
	return false
}

// IsTokenRevoked checks revocation status using the default process guard.
func IsTokenRevoked(userTokenCache cache.Cacher[models.User], bToken string) bool {
	return defaultGuard.IsTokenRevoked(userTokenCache, bToken)
}

// RevokeToken fences a revoked persistent bToken locally.
//   - For in-process caches (GoCache), writes an in-memory revocation tombstone under lock.
//   - For shared caches (Redis), performs best-effort Delete cleanup; cross-process correctness
//     is guaranteed by authoritative DB verification on shared-cache resolution rather than Redis write success.
func (g *TokenGuard) RevokeToken(userTokenCache cache.Cacher[models.User], bToken string) {
	if bToken == "" {
		return
	}
	now := time.Now()
	g.mu.Lock()
	g.markRevokedLocalLocked(bToken, now)
	if userTokenCache != nil {
		if userTokenCache.IsShared() {
			userTokenCache.Delete(bToken)
		} else {
			userTokenCache.Set(bToken, revokedTombstoneUser(), revokedTokenFenceTTL)
		}
	}
	g.mu.Unlock()
}

// RevokeToken revokes bToken on the default process guard.
func RevokeToken(userTokenCache cache.Cacher[models.User], bToken string) {
	defaultGuard.RevokeToken(userTokenCache, bToken)
}

// InvalidateTokenCache clears a cached user profile (e.g. nickname/avatar change) without writing
// a revocation record, preventing concurrent stale writes while keeping the session active.
func (g *TokenGuard) InvalidateTokenCache(userTokenCache cache.Cacher[models.User], bToken string) {
	if bToken == "" {
		return
	}
	g.mu.Lock()
	g.tokenEpoch[bToken]++
	if userTokenCache != nil {
		userTokenCache.Delete(bToken)
	}
	g.mu.Unlock()
}

// InvalidateTokenCache invalidates a cached profile on the default process guard without revoking the session.
func InvalidateTokenCache(userTokenCache cache.Cacher[models.User], bToken string) {
	defaultGuard.InvalidateTokenCache(userTokenCache, bToken)
}

// EvictUserToken revokes a single persistent bToken.
func EvictUserToken(userTokenCache cache.Cacher[models.User], bToken string) {
	defaultGuard.RevokeToken(userTokenCache, bToken)
}

// RevokeClientSession fences a single validated client cToken locally and deletes it from CUserToken cache,
// propagating any underlying cache deletion error (e.g. Redis HDEL failure) to the caller.
// Malformed or internal-key strings are strictly ignored before touching cache.
func (g *TokenGuard) RevokeClientSession(cUserTokenCache cache.Cacher[string], cToken string) error {
	if !IsValidClientToken(cToken) {
		return nil
	}
	now := time.Now()
	if cUserTokenCache == nil {
		g.mu.Lock()
		g.markCTokenRevokedLocalLocked(cToken, now)
		g.mu.Unlock()
		return nil
	}
	if cUserTokenCache.IsShared() {
		g.mu.Lock()
		g.markCTokenRevokedLocalLocked(cToken, now)
		g.mu.Unlock()
		return cUserTokenCache.DeleteErr(cToken)
	}
	g.mu.Lock()
	g.markCTokenRevokedLocalLocked(cToken, now)
	err := cUserTokenCache.DeleteErr(cToken)
	g.mu.Unlock()
	return err
}

// RevokeClientSession fences and deletes cToken on the default process guard.
func RevokeClientSession(cUserTokenCache cache.Cacher[string], cToken string) error {
	return defaultGuard.RevokeClientSession(cUserTokenCache, cToken)
}

// EvictSessionMapping records revocation for bToken and deletes the cToken mapping.
// Must ONLY be called when credential invalidity/revocation is confirmed — never on transient errors.
func (g *TokenGuard) EvictSessionMapping(
	userTokenCache cache.Cacher[models.User],
	cUserTokenCache cache.Cacher[string],
	cToken string,
	bToken string,
) {
	now := time.Now()
	g.mu.Lock()
	if bToken != "" {
		g.markRevokedLocalLocked(bToken, now)
		if userTokenCache != nil {
			if userTokenCache.IsShared() {
				userTokenCache.Delete(bToken)
			} else {
				userTokenCache.Set(bToken, revokedTombstoneUser(), revokedTokenFenceTTL)
			}
		}
	}
	if cToken != "" {
		g.markCTokenRevokedLocalLocked(cToken, now)
		if cUserTokenCache != nil {
			cUserTokenCache.Delete(cToken)
		}
	}
	g.mu.Unlock()
}

// EvictSessionMapping revokes bToken and removes cToken on the default process guard.
func EvictSessionMapping(
	userTokenCache cache.Cacher[models.User],
	cUserTokenCache cache.Cacher[string],
	cToken string,
	bToken string,
) {
	defaultGuard.EvictSessionMapping(userTokenCache, cUserTokenCache, cToken, bToken)
}

// ResolveTokenUser resolves bToken into an active models.User.
//   - When userTokenCache is a shared multi-process cache (Redis), authorization ALWAYS reads the
//     authoritative persistent database and NEVER trusts or backfills UserToken cache entries, so
//     Redis write failures, stale hot entries, late backfills, or concurrent expiration cleanups
//     cannot resurrect a revoked session across processes.
//   - When userTokenCache is an in-process cache (GoCache), fenced atomic backfill (SetIfAbsent +
//     in-memory tombstone under mutex) prevents concurrent late backfill after revocation, and
//     ReplaceKeepExpiration guarantees an in-flight read never recreates a deleted cToken key.
//   - Transient DB errors always return TokenResolveTransientError without revoking or deleting cToken.
func (g *TokenGuard) ResolveTokenUser(
	userTokenCache cache.Cacher[models.User],
	cUserTokenCache cache.Cacher[string],
	cToken string,
	bToken string,
	loadFromDB func(string) (models.User, error),
) (models.User, TokenResolveStatus, error) {
	if bToken == "" || userTokenCache == nil || cUserTokenCache == nil || loadFromDB == nil {
		return models.User{}, TokenResolveInvalid, nil
	}

	// Shared cross-process cache path (Redis): strictly authoritative DB verification.
	// Never trust cached UserToken entries and never backfill UserToken in shared Redis.
	if userTokenCache.IsShared() {
		info, err := loadFromDB(bToken)

		g.mu.Lock()
		hook := g.afterDBLookup
		g.mu.Unlock()
		if hook != nil {
			hook(bToken)
		}

		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				g.EvictSessionMapping(userTokenCache, cUserTokenCache, cToken, bToken)
				return models.User{}, TokenResolveInvalid, nil
			}
			return models.User{}, TokenResolveTransientError, err
		}
		if !IsActiveTokenUser(info) {
			g.EvictSessionMapping(userTokenCache, cUserTokenCache, cToken, bToken)
			return models.User{}, TokenResolveInvalid, nil
		}

		// Guard against same-process revocation that occurred while loadFromDB was in flight.
		now := time.Now()
		g.mu.Lock()
		revokedLocally := g.isRevokedLocked(bToken, now) || (cToken != "" && g.isCTokenRevokedLocked(cToken, now))
		g.mu.Unlock()
		if revokedLocally {
			if cToken != "" {
				cUserTokenCache.Delete(cToken)
			}
			return models.User{}, TokenResolveInvalid, nil
		}
		return info, TokenResolveActive, nil
	}

	now := time.Now()
	g.mu.Lock()
	if g.isRevokedLocked(bToken, now) || (cToken != "" && g.isCTokenRevokedLocked(cToken, now)) {
		if cToken != "" {
			cUserTokenCache.Delete(cToken)
		}
		g.mu.Unlock()
		return models.User{}, TokenResolveInvalid, nil
	}
	startGlobal := g.globalEpoch
	startToken := g.tokenEpoch[bToken]
	startCToken := uint64(0)
	if cToken != "" {
		startCToken = g.cTokenEpoch[cToken]
	}
	g.mu.Unlock()

	if cached, hit := userTokenCache.Get(bToken); hit {
		if IsRevokedTombstone(cached) || !IsActiveTokenUser(cached) {
			g.EvictSessionMapping(userTokenCache, cUserTokenCache, cToken, bToken)
			return models.User{}, TokenResolveInvalid, nil
		}
		// A CLI reset or another process can clear the account token without
		// touching this process's cache. Verify hot entries before authorizing.
		current, err := loadFromDB(bToken)
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return models.User{}, TokenResolveTransientError, err
		}
		if err != nil || !IsActiveTokenUser(current) || current.ID != cached.ID || current.Token != bToken {
			g.EvictSessionMapping(userTokenCache, cUserTokenCache, cToken, bToken)
			return models.User{}, TokenResolveInvalid, nil
		}
		checkNow := time.Now()
		g.mu.Lock()
		localRevoked := g.isRevokedLocked(bToken, checkNow) || (cToken != "" && g.isCTokenRevokedLocked(cToken, checkNow))
		g.mu.Unlock()
		if localRevoked {
			if cToken != "" {
				cUserTokenCache.Delete(cToken)
			}
			return models.User{}, TokenResolveInvalid, nil
		}
		return current, TokenResolveActive, nil
	}

	info, err := loadFromDB(bToken)

	g.mu.Lock()
	hook := g.afterDBLookup
	g.mu.Unlock()
	if hook != nil {
		hook(bToken)
	}

	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			g.EvictSessionMapping(userTokenCache, cUserTokenCache, cToken, bToken)
			return models.User{}, TokenResolveInvalid, nil
		}
		// Transient dependency error (e.g. DB timeout/disconnect): fail closed for this request
		// WITHOUT recording revocation or deleting cToken so the session recovers once DB is healthy.
		return models.User{}, TokenResolveTransientError, err
	}
	if !IsActiveTokenUser(info) {
		g.EvictSessionMapping(userTokenCache, cUserTokenCache, cToken, bToken)
		return models.User{}, TokenResolveInvalid, nil
	}

	// Attempt fenced atomic cache backfill for in-process cache.
	checkNow := time.Now()
	g.mu.Lock()
	revokedNow := g.isRevokedLocked(bToken, checkNow)
	cRevokedNow := cToken != "" && g.isCTokenRevokedLocked(cToken, checkNow)
	staleEpoch := g.globalEpoch != startGlobal || g.tokenEpoch[bToken] != startToken
	cStaleEpoch := cToken != "" && (g.globalEpoch != startGlobal || g.cTokenEpoch[cToken] != startCToken)
	if revokedNow || cRevokedNow {
		if cToken != "" {
			cUserTokenCache.Delete(cToken)
		}
		g.mu.Unlock()
		return models.User{}, TokenResolveInvalid, nil
	}
	if !staleEpoch {
		inserted, setErr := userTokenCache.SetIfAbsent(info.Token, info, 0)
		if setErr != nil {
			g.mu.Unlock()
			return models.User{}, TokenResolveTransientError, setErr
		}
		if inserted {
			if cToken != "" {
				if cStaleEpoch || !cUserTokenCache.ReplaceKeepExpiration(cToken, bToken) {
					cUserTokenCache.Delete(cToken)
					g.mu.Unlock()
					return models.User{}, TokenResolveInvalid, nil
				}
			}
			g.mu.Unlock()
			return info, TokenResolveActive, nil
		}
		existing, hit := userTokenCache.Get(bToken)
		if hit {
			if IsRevokedTombstone(existing) || !IsActiveTokenUser(existing) {
				g.markRevokedLocalLocked(bToken, time.Now())
				if cToken != "" {
					cUserTokenCache.Delete(cToken)
				}
				g.mu.Unlock()
				return models.User{}, TokenResolveInvalid, nil
			}
			if cToken != "" {
				if cStaleEpoch || !cUserTokenCache.ReplaceKeepExpiration(cToken, bToken) {
					cUserTokenCache.Delete(cToken)
					g.mu.Unlock()
					return models.User{}, TokenResolveInvalid, nil
				}
			}
			g.mu.Unlock()
			return existing, TokenResolveActive, nil
		}
	}
	g.mu.Unlock()

	fresh, freshErr := loadFromDB(bToken)
	if freshErr != nil {
		if errors.Is(freshErr, gorm.ErrRecordNotFound) {
			g.EvictSessionMapping(userTokenCache, cUserTokenCache, cToken, bToken)
			return models.User{}, TokenResolveInvalid, nil
		}
		return models.User{}, TokenResolveTransientError, freshErr
	}
	if !IsActiveTokenUser(fresh) {
		g.EvictSessionMapping(userTokenCache, cUserTokenCache, cToken, bToken)
		return models.User{}, TokenResolveInvalid, nil
	}
	checkNow = time.Now()
	g.mu.Lock()
	cRevoked := cToken != "" && g.isCTokenRevokedLocked(cToken, checkNow)
	g.mu.Unlock()
	if cRevoked || g.IsTokenRevoked(userTokenCache, bToken) {
		if cToken != "" {
			cUserTokenCache.Delete(cToken)
		}
		return models.User{}, TokenResolveInvalid, nil
	}
	if cToken != "" {
		_, stillPresent, readErr := cUserTokenCache.GetErr(cToken)
		if readErr != nil {
			return models.User{}, TokenResolveTransientError, readErr
		}
		if !stillPresent {
			return models.User{}, TokenResolveInvalid, nil
		}
	}
	return fresh, TokenResolveActive, nil
}

// ResolveTokenUser resolves bToken using the default process guard.
func ResolveTokenUser(
	userTokenCache cache.Cacher[models.User],
	cUserTokenCache cache.Cacher[string],
	cToken string,
	bToken string,
	loadFromDB func(string) (models.User, error),
) (models.User, TokenResolveStatus, error) {
	return defaultGuard.ResolveTokenUser(userTokenCache, cUserTokenCache, cToken, bToken, loadFromDB)
}

// ResolveSession resolves a client cToken into an active models.User:
//   - Persistent Remember Login tokens (RememberTokenPrefix "rm_") ALWAYS verify the authoritative
//     user_session row in db (even on hot cache hits), preventing logout resurrection across processes,
//     Redis Delete failures, or in-flight read races while preserving separate devices for the same user.
//   - Ephemeral non-remembered tokens (EphemeralTokenPrefix "ep_") belong to this boot or a
//     peer with a live Redis lease. Confirmed retirement invalidates them across restarts.
//   - Unprefixed legacy/test tokens check CUserToken first and fall back to user_session on miss.
func (g *TokenGuard) ResolveSession(
	db *gorm.DB,
	userTokenCache cache.Cacher[models.User],
	cUserTokenCache cache.Cacher[string],
	cToken string,
	loadFromDB func(string) (models.User, error),
) (models.User, TokenResolveStatus, error) {
	if userTokenCache == nil || cUserTokenCache == nil || loadFromDB == nil {
		return models.User{}, TokenResolveInvalid, nil
	}

	// Strictly validate issued client token format BEFORE touching any cache, lease store, or DB.
	tokenKind := ClassifyClientToken(cToken)
	if tokenKind == ClientTokenInvalid {
		return models.User{}, TokenResolveInvalid, nil
	}

	// Persistent Remember Login tokens: strictly authoritative DB user_session verification.
	if tokenKind == ClientTokenRemember {
		return g.resolvePersistedSession(db, userTokenCache, cUserTokenCache, cToken, loadFromDB)
	}

	if tokenKind == ClientTokenEphemeral {
		tokenBootID, _ := ExtractEphemeralBootID(cToken)
		peerBoot := tokenBootID != g.CurrentBootID()
		if peerBoot && !cUserTokenCache.IsShared() {
			cUserTokenCache.Delete(cToken)
			return models.User{}, TokenResolveInvalid, nil
		}
		checkNow := g.now()
		g.mu.Lock()
		cRevoked := g.isCTokenRevokedLocked(cToken, checkNow)
		g.mu.Unlock()
		if cRevoked {
			cUserTokenCache.Delete(cToken)
			return models.User{}, TokenResolveInvalid, nil
		}
		bToken, ok, readErr := cUserTokenCache.GetErr(cToken)
		if readErr != nil {
			// Transient Redis read/parse error: fail closed for this request WITHOUT deleting cToken.
			return models.User{}, TokenResolveTransientError, readErr
		}
		if !ok || bToken == "" {
			return models.User{}, TokenResolveInvalid, nil
		}
		if cUserTokenCache.IsShared() {
			leaseStore, ok := cUserTokenCache.(cache.BootLeaseStore)
			if !ok {
				return models.User{}, TokenResolveTransientError, errors.New("shared session cache does not support isolated boot leases")
			}
			state, leaseErr := leaseStore.GetBootLease(tokenBootID)
			if leaseErr != nil {
				return models.User{}, TokenResolveTransientError, leaseErr
			}
			if state == cache.BootLeaseRetired {
				cUserTokenCache.Delete(cToken)
				return models.User{}, TokenResolveInvalid, nil
			}
			canUseLease := state == cache.BootLeaseActive
			if !peerBoot {
				canUseLease = (canUseLease || state == cache.BootLeaseIdle) && g.isRegisteredBoot(tokenBootID)
			}
			if !canUseLease {
				// Preserve the mapping until its own TTL when the identity or heartbeat is missing.
				return models.User{}, TokenResolveTransientError, errors.New("Issuing instance identity or lease is unavailable")
			}
		}
		return g.ResolveTokenUser(userTokenCache, cUserTokenCache, cToken, bToken, loadFromDB)
	}

	// Legitimate pre-PR #13 legacy tokens: hot cache fast path with DB user_session fallback on miss.
	bToken, ok, readErr := cUserTokenCache.GetErr(cToken)
	if readErr != nil {
		return models.User{}, TokenResolveTransientError, readErr
	}
	if ok && bToken != "" {
		if !cUserTokenCache.IsShared() {
			g.mu.Lock()
			cRevoked := g.isCTokenRevokedLocked(cToken, time.Now())
			g.mu.Unlock()
			if cRevoked {
				cUserTokenCache.Delete(cToken)
				return models.User{}, TokenResolveInvalid, nil
			}
		}
		return g.ResolveTokenUser(userTokenCache, cUserTokenCache, cToken, bToken, loadFromDB)
	}

	return g.resolvePersistedSession(db, userTokenCache, cUserTokenCache, cToken, loadFromDB)
}

func (g *TokenGuard) resolvePersistedSession(
	db *gorm.DB,
	userTokenCache cache.Cacher[models.User],
	cUserTokenCache cache.Cacher[string],
	cToken string,
	loadFromDB func(string) (models.User, error),
) (models.User, TokenResolveStatus, error) {
	if db == nil {
		return models.User{}, TokenResolveInvalid, nil
	}

	now := g.now()
	g.mu.Lock()
	if g.isCTokenRevokedLocked(cToken, now) {
		if !cUserTokenCache.IsShared() {
			cUserTokenCache.Delete(cToken)
		}
		g.mu.Unlock()
		if cUserTokenCache.IsShared() {
			cUserTokenCache.Delete(cToken)
		}
		return models.User{}, TokenResolveInvalid, nil
	}
	startGlobal := g.globalEpoch
	startCToken := g.cTokenEpoch[cToken]
	g.mu.Unlock()

	session, err := models.FindUserSessionByToken(db, cToken)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			_ = g.RevokeClientSession(cUserTokenCache, cToken)
			return models.User{}, TokenResolveInvalid, nil
		}
		return models.User{}, TokenResolveTransientError, err
	}

	g.mu.Lock()
	lookupHook := g.afterSessionLookup
	g.mu.Unlock()
	if lookupHook != nil {
		lookupHook(cToken)
	}

	now = g.now()
	if session.BToken == "" || session.UserID == 0 || !now.Before(session.ExpiresAt) {
		g.mu.Lock()
		expHook := g.beforeExpiredDelete
		g.mu.Unlock()
		if expHook != nil {
			expHook(cToken)
		}
		// Conditional delete (WHERE token_hash = ? AND expires_at = observedExpiresAt) ensures an
		// expired reader can never delete a row that another goroutine concurrently renewed.
		deleted, delErr := models.DeleteExpiredUserSessionByToken(db, cToken, session.ExpiresAt)
		if delErr == nil && !deleted {
			// Re-check whether a concurrent goroutine renewed this row before our delete ran.
			if current, reErr := models.FindUserSessionByToken(db, cToken); reErr == nil && g.now().Before(current.ExpiresAt) {
				session = current
				goto verifyActiveUser
			}
		}
		cUserTokenCache.Delete(cToken)
		return models.User{}, TokenResolveInvalid, nil
	}

verifyActiveUser:
	// Verify the user's current active persistent bToken via ResolveTokenUser.
	// Pass empty cToken so resolvePersistedSession controls fenced CUserToken updates with exact TTL.
	userInfo, status, resolveErr := g.ResolveTokenUser(userTokenCache, cUserTokenCache, "", session.BToken, loadFromDB)
	if status == TokenResolveTransientError {
		return models.User{}, TokenResolveTransientError, resolveErr
	}
	if status != TokenResolveActive || userInfo.ID != session.UserID || userInfo.Token != session.BToken {
		_, _ = models.DeleteMismatchedUserSessionByToken(db, cToken, session.BToken)
		cUserTokenCache.Delete(cToken)
		return models.User{}, TokenResolveInvalid, nil
	}

	// Atomic CAS sliding renewal for actively used remembered sessions (at most once per 24h).
	// The clock (g.now) is sampled STRICTLY AFTER acquiring the DB write/row lock inside
	// ExtendUserSessionExpiryCAS so a request queued on a lock past expires_at can never extend it.
	expiresAt := session.ExpiresAt
	now = g.now()
	if session.RememberMe && expiresAt.Sub(now) < RememberSessionRenewWindow {
		g.mu.Lock()
		renewHook := g.beforeSessionRenew
		g.mu.Unlock()
		if renewHook != nil {
			renewHook(cToken)
		}
		updated, extended, extErr := models.ExtendUserSessionExpiryCAS(
			db,
			session.TokenHash,
			session.UserID,
			session.BToken,
			session.ExpiresAt,
			g.now,
			RememberSessionTTL,
		)
		if extErr != nil {
			// Transient DB write failure: keep the observed authoritative expiresAt rather than guessing.
			expiresAt = session.ExpiresAt
		} else if updated {
			expiresAt = extended
		} else {
			// CAS affected 0 rows: re-read the authoritative DB row to distinguish concurrent renewal
			// from concurrent logout/revocation/expiry.
			freshSession, reErr := models.FindUserSessionByToken(db, cToken)
			if errors.Is(reErr, gorm.ErrRecordNotFound) {
				_ = g.RevokeClientSession(cUserTokenCache, cToken)
				return models.User{}, TokenResolveInvalid, nil
			}
			if reErr != nil {
				return models.User{}, TokenResolveTransientError, reErr
			}
			freshNow := g.now()
			if freshSession.UserID != session.UserID || freshSession.BToken != session.BToken || !freshNow.Before(freshSession.ExpiresAt) {
				if !freshNow.Before(freshSession.ExpiresAt) {
					_, _ = models.DeleteExpiredUserSessionByToken(db, cToken, freshSession.ExpiresAt)
				}
				_ = g.RevokeClientSession(cUserTokenCache, cToken)
				return models.User{}, TokenResolveInvalid, nil
			}
			expiresAt = freshSession.ExpiresAt
		}
	}

	// Unified final expiry check right before authorizing or updating cache.
	finalNow := g.now()
	if !finalNow.Before(expiresAt) {
		_, _ = models.DeleteExpiredUserSessionByToken(db, cToken, expiresAt)
		cUserTokenCache.Delete(cToken)
		return models.User{}, TokenResolveInvalid, nil
	}

	// Fenced update for in-process CUserToken cache only.
	// Never backfill shared Redis CUserToken so concurrent cross-process logouts are never undone.
	checkNow := g.now()
	g.mu.Lock()
	cRevokedNow := g.isCTokenRevokedLocked(cToken, checkNow)
	bRevokedNow := g.isRevokedLocked(session.BToken, checkNow)
	staleEpoch := g.globalEpoch != startGlobal || g.cTokenEpoch[cToken] != startCToken
	if cRevokedNow || bRevokedNow {
		if !cUserTokenCache.IsShared() {
			cUserTokenCache.Delete(cToken)
		}
		g.mu.Unlock()
		if cUserTokenCache.IsShared() {
			cUserTokenCache.Delete(cToken)
		}
		return models.User{}, TokenResolveInvalid, nil
	}
	if !cUserTokenCache.IsShared() && !staleEpoch {
		remaining := expiresAt.Sub(checkNow)
		if remaining <= 0 {
			g.mu.Unlock()
			_, _ = models.DeleteExpiredUserSessionByToken(db, cToken, expiresAt)
			cUserTokenCache.Delete(cToken)
			return models.User{}, TokenResolveInvalid, nil
		}
		cacheTTL := remaining
		if cacheTTL > SessionCacheMaxTTL {
			cacheTTL = SessionCacheMaxTTL
		}
		cUserTokenCache.Set(cToken, session.BToken, cacheTTL)
	}
	g.mu.Unlock()

	return userInfo, TokenResolveActive, nil
}

// ResolveSession resolves a client cToken using the default process guard.
func ResolveSession(
	db *gorm.DB,
	userTokenCache cache.Cacher[models.User],
	cUserTokenCache cache.Cacher[string],
	cToken string,
	loadFromDB func(string) (models.User, error),
) (models.User, TokenResolveStatus, error) {
	return defaultGuard.ResolveSession(db, userTokenCache, cUserTokenCache, cToken, loadFromDB)
}

// FlushInstanceSessionNamespace clears only the current instance's UserToken and CUserToken caches,
// rotates the process ephemeral boot ID, and advances the global backfill fence epoch so in-flight
// lookups cannot repopulate stale sessions.
// Under the Redis driver, Cacher.Flush() deletes solely <redis.prefix>UserToken and <redis.prefix>CUserToken.
func FlushInstanceSessionNamespace(
	userTokenCache cache.Cacher[models.User],
	cUserTokenCache cache.Cacher[string],
) error {
	defaultGuard.RotateBootID()

	var errs []error
	if userTokenCache != nil {
		if err := userTokenCache.Flush(); err != nil {
			errs = append(errs, fmt.Errorf("flush UserToken cache: %w", err))
		}
	}
	if cUserTokenCache != nil {
		if err := cUserTokenCache.Flush(); err != nil {
			errs = append(errs, fmt.Errorf("flush CUserToken cache: %w", err))
		}
	}
	if len(errs) > 0 {
		return errors.Join(errs...)
	}

	defaultGuard.mu.Lock()
	defaultGuard.globalEpoch++
	defaultGuard.mu.Unlock()
	return nil
}

// EnsureLegacySessionRotation performs an idempotent, retryable one-time rotation of existing persistent bTokens
// and flushes only the current instance's session cache namespace.
// The completion marker is persisted ONLY AFTER both the DB token clear and all cache flushes succeed;
// if cache cleanup fails (including partially), rotation returns (false, err) so the next restart retries.
func EnsureLegacySessionRotation(
	db *gorm.DB,
	userTokenCache cache.Cacher[models.User],
	cUserTokenCache cache.Cacher[string],
	skip bool,
) (rotated bool, err error) {
	if skip || db == nil {
		return false, nil
	}

	var marker models.SystemSetting
	findErr := db.Where("config_name = ?", LegacyBTokenRotationV1Key).First(&marker).Error
	if findErr != nil && !errors.Is(findErr, gorm.ErrRecordNotFound) {
		return false, findErr
	}
	if findErr == nil && marker.ConfigValue == "1" {
		return false, nil
	}

	// Step 1: Clear persistent bTokens and persisted sessions in DB (idempotent across retries).
	if err := db.Model(&models.User{}).
		Where("token <> '' AND token IS NOT NULL").
		Update("token", "").Error; err != nil {
		return false, err
	}
	if err := models.DeleteAllUserSessions(db); err != nil {
		return false, err
	}

	// Step 2: Flush only this instance's session cache namespace and verify zero errors before marking complete.
	if err := FlushInstanceSessionNamespace(userTokenCache, cUserTokenCache); err != nil {
		return false, err
	}

	// Step 3: Persist completion marker ONLY after DB update and ALL cache flushes have succeeded.
	err = db.Transaction(func(tx *gorm.DB) error {
		var current models.SystemSetting
		txFindErr := tx.Where("config_name = ?", LegacyBTokenRotationV1Key).First(&current).Error
		if txFindErr != nil && !errors.Is(txFindErr, gorm.ErrRecordNotFound) {
			return txFindErr
		}
		if errors.Is(txFindErr, gorm.ErrRecordNotFound) {
			return tx.Create(&models.SystemSetting{
				ConfigName:  LegacyBTokenRotationV1Key,
				ConfigValue: "1",
			}).Error
		}
		return tx.Model(&models.SystemSetting{}).
			Where("id = ?", current.ID).
			Update("config_value", "1").Error
	})
	if err != nil {
		return false, err
	}
	return true, nil
}
