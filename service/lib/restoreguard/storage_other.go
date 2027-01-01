//go:build !darwin && !linux

package restoreguard

import "context"

// Keep normal operation and export available on platforms where reliable
// live directory replacement and locking have not been established.
func Register(...string) error             { return nil }
func CheckStorage(string, ...string) error { return ErrStorage }
func Exclusive(...string) (func(), error)  { return nil, ErrStorage }

func CheckTree(context.Context, string) error { return ErrStorage }

func ObserveUpload() {}
