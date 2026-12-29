import { defineStore } from 'pinia'
import type { AppState, Language, Theme } from './helper'
import { defaultSetting, getLocalSetting, removeLocalState, updateSetting } from './helper'
import { type TextSize, readTextSize, saveTextSize } from './textSize'
import { store } from '@/store'
import { useTheme } from '@/hooks/useTheme'

export const useAppStore = defineStore('app-store', {
  state: (): AppState & { textSize: TextSize } => ({ ...getLocalSetting(), textSize: readTextSize() }),
  actions: {
    setSiderCollapsed(collapsed: boolean) {
      updateSetting(this, 'siderCollapsed', collapsed)
    },

    setTextSize(size: TextSize) {
      this.textSize = size
      return saveTextSize(size)
    },

    setTheme(theme: Theme) {
      updateSetting(this, 'theme', theme)
    },

    setLanguage(language: Language) {
      if (this.language !== language)
        updateSetting(this, 'language', language)
    },

    getTheme() {
      const { theme } = useTheme()
      return theme

      // const appStore = useAppStore()
      // console.log('主题', appStore.theme)
      // if (appStore.theme === 'auto')
      //   return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? darkTheme : lightTheme

      // else if (appStore.theme === 'light')
      //   return lightTheme

      // else
      //   return darkTheme
    },

    removeToken() {
      this.$state = { ...defaultSetting(), textSize: this.textSize }
      removeLocalState()
    },
  },
})

export function useAppStoreWithOut() {
  return useAppStore(store)
}
