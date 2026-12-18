import { deCrypto, enCrypto } from '../crypto/index'

interface StorageData<T = any> {
  data: T
  expire: number | null
}

export function getBrowserLocalStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  }
  catch {
    return null
  }
}

export function createLocalStorage(options?: { expire?: number | null; crypto?: boolean }) {
  const DEFAULT_CACHE_TIME = 60 * 60 * 24 * 7

  const { expire, crypto } = Object.assign(
    {
      expire: DEFAULT_CACHE_TIME,
      crypto: true,
    },
    options,
  )

  function set<T = any>(key: string, data: T) {
    const storage = getBrowserLocalStorage()
    if (!storage)
      return

    const storageData: StorageData<T> = {
      data,
      expire: expire !== null ? new Date().getTime() + expire * 1000 : null,
    }

    try {
      const json = crypto ? enCrypto(storageData) : JSON.stringify(storageData)
      storage.setItem(key, json)
    }
    catch {
      // Ignore disabled or full storage
    }
  }

  // 合并写入时需要区分读取失败和键不存在。读取失败时不提供快照。
  function read(key: string) {
    const storage = getBrowserLocalStorage()
    if (!storage)
      return undefined

    let json: string | null = null
    try {
      json = storage.getItem(key)
    }
    catch {
      return undefined
    }

    if (json) {
      let storageData: StorageData | null = null

      try {
        storageData = crypto ? deCrypto(json) : JSON.parse(json)
      }
      catch {
        // Prevent failure
      }

      if (storageData) {
        const { data, expire } = storageData
        if (expire === null || expire >= Date.now())
          return { value: data }
      }

      remove(key)
      return { value: null }
    }
    return { value: undefined }
  }

  function get(key: string) {
    return read(key)?.value
  }

  function remove(key: string) {
    const storage = getBrowserLocalStorage()
    if (!storage)
      return
    try {
      storage.removeItem(key)
    }
    catch {
      // Ignore disabled storage
    }
  }

  function clear() {
    const storage = getBrowserLocalStorage()
    if (!storage)
      return
    try {
      storage.clear()
    }
    catch {
      // Ignore disabled storage
    }
  }

  return {
    set,
    get,
    read,
    remove,
    clear,
  }
}

export const ls = createLocalStorage()

export const ss = createLocalStorage({ expire: null, crypto: false })
