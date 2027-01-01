package restoreguard

import "golang.org/x/sys/unix"

func local(path string) bool {
	var stat unix.Statfs_t
	if unix.Statfs(path, &stat) != nil || stat.Flags&unix.MNT_LOCAL == 0 {
		return false
	}
	switch unix.ByteSliceToString(stat.Fstypename[:]) {
	case "apfs", "hfs", "tmpfs":
		return true
	}
	return false
}

func sameMount(path, parent string) bool {
	var a, b unix.Statfs_t
	return unix.Statfs(path, &a) == nil && unix.Statfs(parent, &b) == nil && a.Fsid == b.Fsid && a.Mntonname == b.Mntonname
}
