package cache

import (
	"sync"
	"time"

	"github.com/patrickmn/go-cache"
)

// 参考：https://blog.csdn.net/u014459543/article/details/108429469
type GoCacheStruct[T any] struct {
	mu      sync.Mutex
	gocahce *cache.Cache
	Result  T
}

type GoCacheValue[T any] struct {
	Value T
}

// 创建一个goCache结构体
// cache.New(5*time.Minute, 60*time.Second)，清理过期的item间隔 0.不清理
func NewGoCache[T any](defaultExpiration time.Duration, cleanupInterval time.Duration) *GoCacheStruct[T] {
	cacheAdapter := cache.New(defaultExpiration, cleanupInterval)
	return &GoCacheStruct[T]{
		gocahce: cacheAdapter,
	}
}

func (c *GoCacheStruct[T]) Set(k string, x T, d time.Duration) {
	c.mu.Lock()
	c.gocahce.Set(k, GoCacheValue[T]{Value: x}, d)
	c.mu.Unlock()
}

func (c *GoCacheStruct[T]) Get(k string) (T, bool) {
	val, ok, _ := c.GetErr(k)
	return val, ok
}

func (c *GoCacheStruct[T]) GetErr(k string) (T, bool, error) {
	if v, ok := c.gocahce.Get(k); ok {
		if value, okv := v.(GoCacheValue[T]); okv {
			return value.Value, true, nil
		}
	}
	var zero T
	return zero, false, nil
}

// 设置cache 无时间参数
func (c *GoCacheStruct[T]) SetDefault(k string, v T) {
	c.mu.Lock()
	c.gocahce.SetDefault(k, GoCacheValue[T]{Value: v})
	c.mu.Unlock()
}

// 仅在键存在且未过期时更新值并保持原过期时间，绝不重建已删除或已过期的键
func (c *GoCacheStruct[T]) ReplaceKeepExpiration(k string, v T) bool {
	c.mu.Lock()
	defer c.mu.Unlock()

	_, expirationTime, ok := c.gocahce.GetWithExpiration(k)
	if !ok {
		return false
	}
	if expirationTime.IsZero() {
		c.gocahce.Set(k, GoCacheValue[T]{Value: v}, cache.NoExpiration)
		return true
	}
	differ := time.Until(expirationTime)
	if differ <= 0 {
		c.gocahce.Delete(k)
		return false
	}
	c.gocahce.Set(k, GoCacheValue[T]{Value: v}, differ)
	return true
}

// 仅在键存在且未过期时更新值并保持原始过期时间（不会重建已删除键）
func (c *GoCacheStruct[T]) SetKeepExpiration(k string, v T) {
	_ = c.ReplaceKeepExpiration(k, v)
}

// 删除 cache
func (c *GoCacheStruct[T]) Delete(k string) {
	c.mu.Lock()
	c.gocahce.Delete(k)
	c.mu.Unlock()
}

// DeleteErr 删除 cache 并返回错误（内存缓存恒为 nil）
func (c *GoCacheStruct[T]) DeleteErr(k string) error {
	c.Delete(k)
	return nil
}

// Add() 加入缓存
func (c *GoCacheStruct[T]) Add(k string, v T, d time.Duration) {
	c.gocahce.Add(k, GoCacheValue[T]{Value: v}, d)
}

// IncrementInt() 对已存在的key 值自增n
func (c *GoCacheStruct[T]) IncrementInt(k string, n int) (num int, err error) {
	return c.gocahce.IncrementInt(k, n)
}

// ItemCount 获取已存在key的数量
func (c *GoCacheStruct[T]) ItemCount() (int64, error) {
	return int64(c.gocahce.ItemCount()), nil
}

// SetIfAbsent 仅当键不存在或已过期时原子写入，避免覆盖并发写入的吊销墓碑
func (c *GoCacheStruct[T]) SetIfAbsent(k string, v T, d time.Duration) (bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if d <= 0 {
		d = cache.DefaultExpiration
	}
	if err := c.gocahce.Add(k, GoCacheValue[T]{Value: v}, d); err != nil {
		return false, nil
	}
	return true, nil
}

// IsShared 内存缓存仅属于当前单进程
func (c *GoCacheStruct[T]) IsShared() bool {
	return false
}

// Flush 删除当前已存在的所有key
func (c *GoCacheStruct[T]) Flush() error {
	c.mu.Lock()
	c.gocahce.Flush()
	c.mu.Unlock()
	return nil
}

// func (c *GoCacheStruct[T]) encode(value T) ([]byte, error) {
// 	return json.Marshal(value)
// }

// func (c *GoCacheStruct[T]) decode(valueByte []byte, value T) error {
// 	return json.Unmarshal(valueByte, value)
// }
