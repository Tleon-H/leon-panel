export const AUTH_STORAGE_KEY = 'AUTH_TOKEN'

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface AuthStoragePair {
  local?: StorageLike | null
  session?: StorageLike | null
}

export interface StoredAuthState<TUser = unknown> {
  token: string | null
  userInfo: TUser | null
  visitMode: number
  remember: boolean
}

interface StorageEnvelope<T> {
  data: T
  expire: number | null
}

function browserStorages(): AuthStoragePair {
  if (typeof window === 'undefined')
    return {}
  return {
    local: safeStorage(() => window.localStorage),
    session: safeStorage(() => window.sessionStorage),
  }
}

function safeStorage(getter: () => StorageLike): StorageLike | null {
  try {
    return getter()
  }
  catch {
    return null
  }
}

function parseEnvelope<TUser>(raw: string | null, defaultRemember: boolean, now: number): StoredAuthState<TUser> | null {
  if (!raw)
    return null
  try {
    const parsed = JSON.parse(raw) as StorageEnvelope<Partial<StoredAuthState<TUser>>> | null
    if (!parsed || typeof parsed !== 'object' || !parsed.data || typeof parsed.data !== 'object')
      return null
    if (parsed.expire !== null && parsed.expire !== undefined && Number(parsed.expire) < now)
      return null
    const data = parsed.data
    const token = (typeof data.token === 'string' && data.token !== '') ? data.token : null
    return {
      token,
      userInfo: (data.userInfo ?? null) as TUser | null,
      visitMode: typeof data.visitMode === 'number' ? data.visitMode : 0,
      remember: defaultRemember ? data.remember !== false : false,
    }
  }
  catch {
    return null
  }
}

export function readStoredAuthState<TUser = unknown>(
  storages: AuthStoragePair = browserStorages(),
  now = Date.now(),
): StoredAuthState<TUser> | null {
  if (storages.session) {
    const sessionRaw = storages.session.getItem(AUTH_STORAGE_KEY)
    if (sessionRaw) {
      const parsed = parseEnvelope<TUser>(sessionRaw, false, now)
      if (parsed)
        return parsed
      storages.session.removeItem(AUTH_STORAGE_KEY)
    }
  }
  if (storages.local) {
    const localRaw = storages.local.getItem(AUTH_STORAGE_KEY)
    if (localRaw) {
      const parsed = parseEnvelope<TUser>(localRaw, true, now)
      if (parsed)
        return parsed
      storages.local.removeItem(AUTH_STORAGE_KEY)
    }
  }
  return null
}

export function writeStoredAuthState<TUser = unknown>(
  state: StoredAuthState<TUser>,
  storages: AuthStoragePair = browserStorages(),
) {
  const remember = state.remember !== false
  const payload: StorageEnvelope<StoredAuthState<TUser>> = {
    data: {
      token: state.token,
      userInfo: state.userInfo,
      visitMode: state.visitMode,
      remember,
    },
    expire: null,
  }
  const encoded = JSON.stringify(payload)
  if (remember) {
    storages.local?.setItem(AUTH_STORAGE_KEY, encoded)
    storages.session?.removeItem(AUTH_STORAGE_KEY)
  }
  else {
    storages.session?.setItem(AUTH_STORAGE_KEY, encoded)
    storages.local?.removeItem(AUTH_STORAGE_KEY)
  }
}

export function removeStoredAuthState(storages: AuthStoragePair = browserStorages()) {
  storages.local?.removeItem(AUTH_STORAGE_KEY)
  storages.session?.removeItem(AUTH_STORAGE_KEY)
}

export interface LoginPayloadInput {
  username: string
  password: string
  vcode?: string
  remember?: boolean
}

export interface LoginPayload {
  username: string
  password: string
  vcode?: string
  remember: boolean
}

export function buildLoginPayload(input: LoginPayloadInput): LoginPayload {
  const payload: LoginPayload = {
    username: input.username,
    password: input.password,
    remember: input.remember !== false,
  }
  if (input.vcode !== undefined)
    payload.vcode = input.vcode
  return payload
}

export function shouldPersistAccountSession(remember: boolean | undefined): boolean {
  return remember !== false
}
