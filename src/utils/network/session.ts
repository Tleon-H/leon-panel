import type { AuthStoragePair, StoredAuthState } from '../auth/sessionStorage'
import { readStoredAuthState } from '../auth/sessionStorage'

interface Profile {
  id?: number
  role?: number
}

// Pinia is tab-local. Use the login flow's effective credentials, including
// sessionStorage overrides and explicit tab logout, without adopting a new user.
export function networkSessionMatches(auth: StoredAuthState<Profile>, storages?: AuthStoragePair) {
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
