export const AUTH_STORAGE_KEY = 'AUTH_TOKEN'
export const AUTH_TAB_LOGGED_OUT_KEY = 'AUTH_TAB_LOGGED_OUT'

export type AuthStorageClearScope = 'session' | 'local' | 'all'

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

export interface LogoutTokenResult {
  revoked: boolean
  message?: string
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
    // If this tab explicitly signed out of a temporary session, keep this tab logged out
    // across refreshes instead of auto-rehydrating another tab's shared localStorage session.
    if (storages.session.getItem(AUTH_TAB_LOGGED_OUT_KEY) === '1')
      return null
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

// Remembered sessions persist in localStorage and clear this tab's sessionStorage override.
// Temporary (remember=false) sessions stay strictly isolated in this tab's sessionStorage so
// another open tab's remembered localStorage login is never destroyed.
export function writeStoredAuthState<TUser = unknown>(
  state: StoredAuthState<TUser>,
  storages: AuthStoragePair = browserStorages(),
) {
  const remember = state.remember !== false
  const hasActiveToken = typeof state.token === 'string' && state.token !== ''
  // While this tab is explicitly logged out and has no active token (e.g. public visitMode update),
  // do not clear the tab-logged-out marker or overwrite shared localStorage.
  if (!hasActiveToken && storages.session?.getItem(AUTH_TAB_LOGGED_OUT_KEY) === '1')
    return

  if (hasActiveToken)
    storages.session?.removeItem(AUTH_TAB_LOGGED_OUT_KEY)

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
  }
}

// Clearing a temporary session (scope='session') removes only this tab's sessionStorage and
// marks this tab as logged out so refreshing this tab stays logged out while preserving shared
// localStorage used by other tabs.
export function removeStoredAuthState(
  storages: AuthStoragePair = browserStorages(),
  scope: AuthStorageClearScope = 'all',
) {
  if (scope === 'session') {
    storages.session?.removeItem(AUTH_STORAGE_KEY)
    storages.session?.setItem(AUTH_TAB_LOGGED_OUT_KEY, '1')
    return
  }
  if (scope === 'all') {
    storages.session?.removeItem(AUTH_STORAGE_KEY)
    storages.session?.removeItem(AUTH_TAB_LOGGED_OUT_KEY)
  }
  if (scope === 'local' || scope === 'all')
    storages.local?.removeItem(AUTH_STORAGE_KEY)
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

// Treat HTTP 2xx with code 0 (revoked), 1001 (already expired/revoked), or 1000 (missing/invalid)
// as safely revoked on the server. Network failures, HTTP errors, and backend DB/cache errors (e.g. 1200)
// return false so callers never silently drop a saved account while its server session may still be active.
export function classifyLogoutTokenResponse(input: {
  ok: boolean
  code?: unknown
  msg?: unknown
}): LogoutTokenResult {
  const message = (typeof input.msg === 'string' && input.msg.trim() !== '') ? input.msg.trim() : undefined
  if (!input.ok)
    return { revoked: false, message }
  if (input.code === 0 || input.code === 1001 || input.code === 1000)
    return { revoked: true, message }
  return { revoked: false, message }
}
