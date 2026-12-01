package cache

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	redis "github.com/redis/go-redis/v9"
)

type RedisCacheStruct[T any] struct {
	Redis             *redis.Client
	Ctx               context.Context
	HashKey           string
	Result            T
	DefaultExpiration time.Duration
	CleanupInterval   time.Duration
}

type RedisValue[T any] struct {
	ExpirationTimeStamp int64
	IsExpiration        bool // 是否有过期时间 false // 不过期
	Value               T
}

// cache.New(5*time.Minute, 60*time.Second)
func NewRedisCache[T any](redisDb *redis.Client, hashKey string, defaultExpiration time.Duration, cleanupInterval time.Duration) *RedisCacheStruct[T] {
	obj := RedisCacheStruct[T]{
		Redis:             redisDb,
		Ctx:               context.Background(),
		HashKey:           hashKey,
		DefaultExpiration: defaultExpiration,
		CleanupInterval:   cleanupInterval,
	}

	// 创建定时器判断是否过期
	if obj.CleanupInterval.Seconds() > 0 {
		go obj.expirationVerification()
	}

	return &obj
}

func (r *RedisCacheStruct[T]) Set(k string, v T, d time.Duration) {
	valueEncode := ""
	value := RedisValue[T]{}

	// 设置过期时间
	if d.Seconds() > 0 {
		value.IsExpiration = true
		value.ExpirationTimeStamp = time.Now().Add(d).Unix()
	} else {
		value.IsExpiration = false // 不过期
	}

	value.Value = v
	if j, e := json.Marshal(value); e == nil {
		valueEncode = string(j)
	}

	r.Redis.HSet(r.Ctx, r.HashKey, k, valueEncode)
	// second := d.Seconds()
	// if second > 0 {
	// 	// 设置过期时间
	// 	err := r.Redis.Do(r.Ctx, "SETEX", r.HashKey+k, second, valueEncode).Err()
	// 	fmt.Println("设置结果", err)
	// } else {
	// 	r.Redis.HSet(r.Ctx, r.HashKey, k, valueEncode)
	// }

}

func (r *RedisCacheStruct[T]) Get(k string) (T, bool) {
	val, ok, err := r.GetErr(k)
	if err != nil {
		var zero T
		return zero, false
	}
	return val, ok
}

// GetErr fetches a cached entry from the Redis hash and distinguishes authoritative misses
// (redis.Nil -> false, nil) from transient Redis read/network or JSON parse errors (false, err).
func (r *RedisCacheStruct[T]) GetErr(k string) (T, bool, error) {
	var zero T
	var valueEncode []byte
	value := RedisValue[T]{}
	cmd := r.Redis.HGet(r.Ctx, r.HashKey, k)
	if err := cmd.Scan(&valueEncode); err != nil {
		if errors.Is(err, redis.Nil) {
			return zero, false, nil
		}
		return zero, false, err
	}

	if err := json.Unmarshal(valueEncode, &value); err != nil {
		return zero, false, err
	}

	// 已过期，清理掉key
	if value.IsExpiration && time.Now().Unix() > value.ExpirationTimeStamp {
		r.Delete(k)
		return zero, false, nil
	}

	return value.Value, true, nil
}

// 设置cache 无时间参数
func (r *RedisCacheStruct[T]) SetDefault(k string, v T) {
	r.Set(k, v, r.DefaultExpiration)
}

// 仅在键存在且未过期时更新值并保持原过期时间，绝不重建已删除或已过期的键
func (r *RedisCacheStruct[T]) ReplaceKeepExpiration(k string, v T) bool {
	var valueEncode []byte
	value := RedisValue[T]{}
	cmd := r.Redis.HGet(r.Ctx, r.HashKey, k)
	if err := cmd.Scan(&valueEncode); err != nil {
		return false
	}

	if err := json.Unmarshal(valueEncode, &value); err != nil {
		return false
	}

	if value.IsExpiration {
		timeDiffer := value.ExpirationTimeStamp - time.Now().Unix()
		if timeDiffer <= 0 {
			r.Delete(k)
			return false
		}
		r.Set(k, v, time.Second*time.Duration(timeDiffer))
		return true
	}

	r.Set(k, v, 0)
	return true
}

// 仅在键存在且未过期时更新值并保持原始过期时间（不会重建已删除键）
func (r *RedisCacheStruct[T]) SetKeepExpiration(k string, v T) {
	_ = r.ReplaceKeepExpiration(k, v)
}

// 删除 cache
func (r *RedisCacheStruct[T]) Delete(k string) {
	_ = r.DeleteErr(k)
}

// DeleteErr 删除 cache 并返回底层 Redis 错误
func (r *RedisCacheStruct[T]) DeleteErr(k string) error {
	return r.Redis.HDel(r.Ctx, r.HashKey, k).Err()
}

// Add() 加入缓存
// func (r *RedisCacheStruct[T]) Add(k string, v T, d time.Duration) {
// 	c.gocahce.Add(k, x, d)
// }

// IncrementInt() 对已存在的key 值自增n
// func (r *RedisCacheStruct[T]) IncrementInt(k string, n int) (num int, err error) {
// 	if err := r.Redis.HIncrBy(r.Ctx, r.HashKey, k, int64(n)).Err(); err != nil {
// 		return num, err
// 	}

// 	if v, ok := r.Get(k); ok {
// 		switch T {
// 		case int:

// 		}
// 		if vint, okint := v.(int); okint {

// 		}
// 	}
// 	return c.gocahce.IncrementInt(k, n)
// }

// ItemCount 获取已存在key的数量
func (r *RedisCacheStruct[T]) ItemCount() (int64, error) {
	if count, err := r.Redis.HLen(r.Ctx, r.HashKey).Result(); err != nil {
		return 0, err
	} else {
		return count, nil
	}
}

// SetIfAbsent 通过 Redis 原子 HSETNX 仅在字段不存在时写入，避免跨进程迟到回填覆盖吊销墓碑
func (r *RedisCacheStruct[T]) SetIfAbsent(k string, v T, d time.Duration) (bool, error) {
	if d <= 0 {
		d = r.DefaultExpiration
	}
	value := RedisValue[T]{Value: v}
	if d.Seconds() > 0 {
		value.IsExpiration = true
		value.ExpirationTimeStamp = time.Now().Add(d).Unix()
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return false, err
	}
	return r.Redis.HSetNX(r.Ctx, r.HashKey, k, string(encoded)).Result()
}

// IsShared Redis 缓存可能被多个进程共享
func (r *RedisCacheStruct[T]) IsShared() bool {
	return true
}

// BootLeaseKey returns a dedicated top-level Redis key completely outside r.HashKey so client
// session operations (HGET/HDEL/DEL on CUserToken) can never read, modify, or delete boot leases.
func (r *RedisCacheStruct[T]) BootLeaseKey(bootID string) string {
	return r.BootRetirementKey(bootID) + ":active"
}

// BootRetirementKey retains the previous key so existing empty retirement markers remain valid.
func (r *RedisCacheStruct[T]) BootRetirementKey(bootID string) string {
	prefix := strings.TrimSuffix(r.HashKey, "CUserToken")
	if prefix == r.HashKey && prefix != "" && !strings.HasSuffix(prefix, ":") {
		prefix += ":"
	}
	return prefix + "session_boot_lease:" + bootID
}

// SetBootLease stores or refreshes an instance boot lease as a top-level Redis string key with native Redis TTL.
func (r *RedisCacheStruct[T]) SetBootLease(bootID string, ttl time.Duration) error {
	return r.writeBootLease(bootID, r.BootLeaseKey(bootID), "1", ttl)
}

// GetBootLease reads the active lease before the retirement marker in the same pipeline.
// A confirmed retirement that precedes the marker read wins over any active value. If the
// marker is absent, the active lease read provides the decision point for an overlapping retirement.
func (r *RedisCacheStruct[T]) GetBootLease(bootID string) (BootLeaseState, error) {
	pipe := r.Redis.Pipeline()
	active := pipe.Get(r.Ctx, r.BootLeaseKey(bootID))
	retired := pipe.Get(r.Ctx, r.BootRetirementKey(bootID))
	_, err := pipe.Exec(r.Ctx)
	if err != nil && !errors.Is(err, redis.Nil) {
		return BootLeaseMissing, err
	}
	marker, err := retired.Result()
	if err == nil {
		switch marker {
		case "":
			return BootLeaseRetired, nil
		case "1":
			// A previous build's active value could have overwritten its own marker.
			return BootLeaseMissing, nil
		default:
			return BootLeaseMissing, errors.New("invalid boot retirement state")
		}
	}
	if !errors.Is(err, redis.Nil) {
		return BootLeaseMissing, err
	}
	if errors.Is(active.Err(), redis.Nil) {
		return BootLeaseMissing, nil
	}
	if active.Val() != "1" {
		return BootLeaseMissing, errors.New("invalid boot lease state")
	}
	return BootLeaseActive, nil
}

// RetireBootLease records explicit retirement for the remaining lifetime of the boot's sessions.
func (r *RedisCacheStruct[T]) RetireBootLease(bootID string, ttl time.Duration) error {
	// An empty value also reads as inactive to builds that only know live leases.
	return r.writeBootLease(bootID, r.BootRetirementKey(bootID), "", ttl)
}

func (r *RedisCacheStruct[T]) writeBootLease(bootID, key, value string, ttl time.Duration) error {
	if bootID == "" || ttl <= 0 {
		return errors.New("invalid boot lease parameters")
	}
	// Shutdown may wait for an in-flight heartbeat and one retirement write.
	// Bound each operation, including connection acquisition and retries.
	ctx, cancel := context.WithTimeout(r.Ctx, 2*time.Second)
	defer cancel()
	return r.Redis.Set(ctx, key, value, ttl).Err()
}

// Flush 删除当前实例命名空间对应的 Hash 键，并返回底层 Redis 错误供调用方检测与重试
func (r *RedisCacheStruct[T]) Flush() error {
	return r.Redis.Del(r.Ctx, r.HashKey).Err()
}

// 定时清理过期验证
func (r *RedisCacheStruct[T]) expirationVerification() {
	ticker := time.NewTicker(r.CleanupInterval)

	for {
		select {
		case <-ticker.C:
			if fields, err := r.Redis.HKeys(r.Ctx, r.HashKey).Result(); err == nil {
				for _, v := range fields {
					// r.Redis.HGet(r.Ctx, r.HashKey, v)
					r.Get(v)
					// fmt.Println("redis定时器", v)
				}
			}
			// case <-j.stop:
			// 	ticker.Stop()
			// 	return
		}
	}
}
