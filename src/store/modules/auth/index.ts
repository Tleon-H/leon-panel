import { defineStore } from 'pinia'
import { getStorage, removeToken as hRemoveToken, setStorage } from './helper'
import { VisitMode } from '@/enums/auth'
import { homeSessionCurrent } from '@/utils/auth/homeSession'

// interface SessionResponse {
//   auth: boolean
// }

export interface AuthState {
  token: string | null
  userInfo: User.Info | null
  // session: SessionResponse | null
  visitMode: VisitMode
  remember: boolean
}

function createDefaultState(): AuthState {
  return {
    token: null,
    userInfo: null,
    visitMode: VisitMode.VISIT_MODE_LOGIN,
    remember: true,
  }
}

export const useAuthStore = defineStore('auth-store', {
  state: () => ({ ...(getStorage() || createDefaultState()), sessionLocked: false }),

  actions: {
    // Invalidate this document only. removeToken() would erase the other tab's login.
    lockSession() {
      this.$patch({ ...createDefaultState(), sessionLocked: true })
    },

    setToken(token: string, remember?: boolean, profile?: User.Info) {
      if (!homeSessionCurrent())
        return
      this.token = token
      if (profile)
        this.userInfo = profile
      if (remember !== undefined)
        this.remember = remember
      setStorage(this.$state)
    },

    setRemember(remember: boolean) {
      if (!homeSessionCurrent())
        return
      this.remember = remember
      setStorage(this.$state)
    },

    setUserInfo(userInfo: User.Info) {
      if (!homeSessionCurrent())
        return
      this.userInfo = userInfo
      setStorage(this.$state)
    },

    setVisitMode(visitMode: VisitMode) {
      if (!homeSessionCurrent())
        return
      this.visitMode = visitMode
      setStorage(this.$state)
    },

    removeToken() {
      if (!homeSessionCurrent())
        return
      const wasRemembered = this.remember
      this.$patch(createDefaultState())
      hRemoveToken(wasRemembered)
    },
  },

})
