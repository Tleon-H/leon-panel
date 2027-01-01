package restoreguard

import "golang.org/x/sys/unix"

func local(path string) bool {
	var stat unix.Statfs_t
	if unix.Statfs(path, &stat) != nil {
		return false
	}
	switch uint32(stat.Type) {
	case unix.EXT4_SUPER_MAGIC, unix.XFS_SUPER_MAGIC, unix.BTRFS_SUPER_MAGIC, unix.TMPFS_MAGIC, unix.OVERLAYFS_SUPER_MAGIC, 0x2fc12fc1: // ZFS
		return true
	}
	return false
}

func sameMount(path, parent string) bool {
	var a, b unix.Statx_t
	const mask = unix.STATX_MNT_ID
	return unix.Statx(unix.AT_FDCWD, path, unix.AT_SYMLINK_NOFOLLOW, mask, &a) == nil &&
		unix.Statx(unix.AT_FDCWD, parent, unix.AT_SYMLINK_NOFOLLOW, mask, &b) == nil &&
		a.Mask&mask != 0 && b.Mask&mask != 0 && a.Mnt_id == b.Mnt_id
}
