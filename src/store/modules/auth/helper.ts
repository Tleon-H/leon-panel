import type { AuthState } from './index'
import { readStoredAuthState, removeStoredAuthState, writeStoredAuthState } from '@/utils/auth/sessionStorage'

export function setStorage(state: AuthState) {
  return writeStoredAuthState(state)
}

export function getStorage(): AuthState | null {
  return readStoredAuthState<User.Info>() as AuthState | null
}

export function removeToken() {
  return removeStoredAuthState()
}
