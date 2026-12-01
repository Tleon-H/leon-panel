import { defineStore } from 'pinia'
import { getStorage, removeToken as hRemoveToken, setStorage } from './helper'
import { VisitMode } from '@/enums/auth'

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
  state: (): AuthState => getStorage() || createDefaultState(),

  actions: {
    setToken(token: string, remember?: boolean) {
      this.token = token
      if (remember !== undefined)
        this.remember = remember
      this.saveStorage()
    },

    setRemember(remember: boolean) {
      this.remember = remember
      this.saveStorage()
    },

    setUserInfo(userInfo: User.Info) {
      this.userInfo = userInfo
      this.saveStorage()
    },

    setVisitMode(visitMode: VisitMode) {
      this.visitMode = visitMode
      this.saveStorage()
    },

    saveStorage() {
      setStorage(this.$state)
    },

    removeToken() {
      const wasRemembered = this.remember
      this.$state = createDefaultState()
      hRemoveToken(wasRemembered)
    },
  },

})
