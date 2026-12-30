export interface LensTarget {
  id: number
  key: string
}

// A texture belongs to its current group of visible elements. The group
// identity also guards against late image decodes after a resize or unmount.
export function createLensPool<T>(targets: Map<T, LensTarget>, filters: Map<string, string>) {
  const groups = new Map<string, Set<T>>()
  let nextId = 0

  function release(target: T) {
    const entry = targets.get(target)
    if (!entry)
      return
    targets.delete(target)
    const group = groups.get(entry.key)
    group?.delete(target)
    if (!group?.size) {
      groups.delete(entry.key)
      filters.delete(entry.key)
    }
  }

  function assign(target: T, key: string, load: () => Promise<string | undefined>) {
    if (targets.get(target)?.key === key)
      return
    release(target)
    const current = groups.get(key)
    if (!current && groups.size >= 32)
      return
    const group = current ?? new Set<T>()
    group.add(target)
    targets.set(target, { key, id: ++nextId })
    if (!current) {
      groups.set(key, group)
      load().then((url) => {
        if (groups.get(key) !== group)
          return
        if (url)
          filters.set(key, url)
        else
          group.forEach(release)
      })
    }
  }

  function clear() {
    groups.clear()
    targets.clear()
    filters.clear()
  }

  return { assign, release, clear }
}
