import type { AuthStoragePair, StoredAuthState } from './sessionStorage'
import { AUTH_STORAGE_KEY, AUTH_TAB_LOGGED_OUT_KEY, readStoredAuthState } from './sessionStorage'

interface Profile {
  id?: number
  role?: number
}

// Pinia is tab-local. Use the login flow's effective credentials, including
// sessionStorage overrides and explicit tab logout, without adopting a new user.
export function storedSessionMatches(auth: StoredAuthState<Profile>, storages?: AuthStoragePair) {
  try {
    const stored = readStoredAuthState<Profile>(storages)
    if (!stored)
      return !auth.token
    return stored.token === auth.token
      && stored.remember === auth.remember
      && stored.visitMode === auth.visitMode
      && stored.userInfo?.id === auth.userInfo?.id
      && stored.userInfo?.role === auth.userInfo?.role
  }
  catch {
    return false
  }
}

interface SessionGuard {
  signal: AbortSignal
  current: () => boolean
}

interface HomeSession extends SessionGuard {
  dispose: () => void
}

// One home view per document. Never adopt a replacement login into that view.
let active: SessionGuard | undefined
const denied = () => false

export function getHomeSession() {
  return active
}

export function homeSessionCurrent() {
  return active?.current() ?? true
}

// A suspended tab can receive its first interaction before the storage event.
// Capture above dialogs and teleports as well as the desktop itself.
export function watchHomeSession(session: HomeSession) {
  function checkStorage(event: StorageEvent) {
    if (event.key === null || event.key === AUTH_STORAGE_KEY || event.key === AUTH_TAB_LOGGED_OUT_KEY)
      session.current()
  }

  function guardInteraction(event: Event) {
    if (!session.current()) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }

  const events = ['pointerdown', 'click', 'auxclick', 'contextmenu', 'keydown', 'submit']
  for (const event of events)
    window.addEventListener(event, guardInteraction, true)
  window.addEventListener('storage', checkStorage)
  window.addEventListener('pageshow', session.current, true)
  window.addEventListener('online', session.current, true)
  document.addEventListener('visibilitychange', session.current, true)
  document.addEventListener('resume', session.current, true)
  return () => {
    for (const event of events)
      window.removeEventListener(event, guardInteraction, true)
    window.removeEventListener('storage', checkStorage)
    window.removeEventListener('pageshow', session.current, true)
    window.removeEventListener('online', session.current, true)
    document.removeEventListener('visibilitychange', session.current, true)
    document.removeEventListener('resume', session.current, true)
    session.dispose()
  }
}

export function beginHomeSession(auth: StoredAuthState<Profile>, lock: () => void, storages?: AuthStoragePair): HomeSession {
  const controller = new AbortController()
  const token = auth.token
  let locked = false
  const session = {
    signal: controller.signal,
    current() {
      if (controller.signal.aborted)
        return false
      // A local login/logout owns its navigation. Invalidate old requests without
      // interrupting that transition or letting the old view use its new token.
      if (auth.token !== token) {
        controller.abort()
        return false
      }
      if (storedSessionMatches(auth, storages))
        return true
      locked = true
      controller.abort()
      lock()
      return false
    },
    dispose() {
      controller.abort()
      // Block deferred form saves without retaining the old view or its token.
      if (active === session)
        active = locked ? { signal: controller.signal, current: denied } : undefined
    },
  }
  active = session
  return session
}
