package monitor

import (
	"math"
	"testing"

	"github.com/shirou/gopsutil/v4/mem"
)

func TestGetMemoryInfoUsesGopsutilV4TotalMinusAvailableContract(t *testing.T) {
	// Representative Linux /proc/meminfo snapshot:
	//   MemTotal:     16 GiB
	//   MemFree:       2 GiB
	//   Buffers:       1 GiB
	//   Cached:        5 GiB
	//   MemAvailable: 10 GiB (includes reclaimable page cache + SReclaimable)
	//
	// Legacy gopsutil/v3 computed Used = Total - Free - Buffers - Cached = 8 GiB (50.0%).
	// Modern gopsutil/v4 (matching Linux `free` / `htop`) computes Used = Total - Available = 6 GiB (37.5%).
	const gib = uint64(1024 * 1024 * 1024)
	total := 16 * gib
	free := 2 * gib
	buffers := 1 * gib
	cached := 5 * gib
	available := 10 * gib
	expectedUsed := total - available
	expectedPercent := float64(expectedUsed) / float64(total) * 100.0
	legacyV3Used := total - free - buffers - cached

	sample := &mem.VirtualMemoryStat{
		Total:       total,
		Available:   available,
		Used:        expectedUsed,
		UsedPercent: expectedPercent,
		Free:        free,
		Buffers:     buffers,
		Cached:      cached,
	}

	orig := virtualMemoryFn
	virtualMemoryFn = func() (*mem.VirtualMemoryStat, error) {
		return sample, nil
	}
	t.Cleanup(func() {
		virtualMemoryFn = orig
	})

	got, err := GetMemoryInfo()
	if err != nil {
		t.Fatalf("GetMemoryInfo() returned error: %v", err)
	}
	if got.Total != total {
		t.Fatalf("Total = %d, want %d", got.Total, total)
	}
	if got.Free != free {
		t.Fatalf("Free = %d, want %d", got.Free, free)
	}
	if got.Used != expectedUsed {
		t.Fatalf("Used = %d, want %d (Total - Available); legacy v3 value was %d", got.Used, expectedUsed, legacyV3Used)
	}
	if got.Used == legacyV3Used {
		t.Fatalf("Used unexpectedly matched legacy v3 Total-Free-Buffers-Cached formula (%d)", legacyV3Used)
	}
	if math.Abs(got.UsedPercent-expectedPercent) > 1e-9 {
		t.Fatalf("UsedPercent = %v, want %v", got.UsedPercent, expectedPercent)
	}
}

func TestGetMemoryInfoLiveHostSmoke(t *testing.T) {
	info, err := GetMemoryInfo()
	if err != nil {
		t.Fatalf("GetMemoryInfo() on live host failed: %v", err)
	}
	if info.Total == 0 {
		t.Fatalf("expected non-zero Total memory, got %+v", info)
	}
	if info.UsedPercent < 0 || info.UsedPercent > 100 {
		t.Fatalf("expected UsedPercent in [0, 100], got %+v", info)
	}
}
