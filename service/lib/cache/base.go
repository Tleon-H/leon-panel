package cache

import (
	"time"
)

const (
	CACHE_DRIVE_REDIS  = "redis"
	CACHE_DRIVE_MEMORY = "memory"
)

// 缓存接口-支持Redis和内存使用
type Cacher[T any] interface {
	// 设置
	Set(k string, v T, d time.Duration)

	// 取值
	Get(k string) (T, bool)

	// 取值并区分键不存在与底层读取/反序列化错误（仅当底层确认不存在时返回 false, nil）
	GetErr(k string) (T, bool, error)

	// 设置-过期时间采用默认值
	SetDefault(k string, v T)

	// 删除
	Delete(k string)

	// 删除并返回底层错误（用于 Redis 等外部缓存的显式错误处理）
	DeleteErr(k string) error

	// 只有在给定Key项尚未存在，或者现有项已过期时，才能将项添加到缓存中。否则返回错误。
	// Add(k string, v T, d time.Duration)
	// IncrementInt(k string, n int) (num int, err error)

	// 仅在键存在且未过期时更新值并保持原过期时间（不会重建已删除键）
	SetKeepExpiration(k string, v T)

	// 仅在键存在且未过期时原子更新值并保持原过期时间，返回是否成功更新
	ReplaceKeepExpiration(k string, v T) bool

	// 项目总数
	ItemCount() (int64, error)

	// 仅当键不存在时原子写入，返回是否成功写入
	SetIfAbsent(k string, v T, d time.Duration) (bool, error)

	// 标识是否为跨进程共享缓存（如 Redis）
	IsShared() bool

	// 清空
	Flush() error
}

type BootLeaseState int

const (
	BootLeaseMissing BootLeaseState = iota
	BootLeaseIdle                   // Registered identity with no current heartbeat.
	BootLeaseActive
	BootLeaseRetired
)

// BootLeaseStore manages the Redis identity record and heartbeat for each boot.
type BootLeaseStore interface {
	// RegisterBoot creates an expiring identity record. Each fresh ID gets a single attempt.
	RegisterBoot(bootID string, ttl time.Duration) error

	// RefreshBootIdentity extends a registered identity. It returns false for missing or retired IDs.
	RefreshBootIdentity(bootID string, ttl time.Duration) (bool, error)

	// SetBootLease writes only the heartbeat using native Redis TTL.
	SetBootLease(bootID string, ttl time.Duration) error

	// GetBootLease requires a registered identity and live heartbeat for BootLeaseActive.
	GetBootLease(bootID string) (BootLeaseState, error)

	// RetireBootLease confirms retirement by replacing the identity record.
	RetireBootLease(bootID string, ttl time.Duration) error
}
