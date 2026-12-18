import type { ConfigProviderProps, GlobalThemeOverrides } from 'naive-ui'
import { createDiscreteApi, darkTheme, lightTheme } from 'naive-ui'
import { computed, ref } from 'vue'
import { createApiMessageThemeController } from './apiMessageTheme'
import type { Response } from './index'
import { t } from '@/locales'
import { useAppStore } from '@/store'
import type { ThemeColorMode } from '@/utils/panel/appearance'
import { resolveThemeColorMode } from '@/utils/panel/naiveTheme'

const themeRef = ref<ThemeColorMode>('light')
const themeOverridesRef = ref<GlobalThemeOverrides | undefined>(undefined)
const configProviderPropsRef = computed<ConfigProviderProps>(() => ({
  theme: themeRef.value === 'dark' ? darkTheme : lightTheme,
  themeOverrides: themeOverridesRef.value,
}))
const { message: discreteMessage } = createDiscreteApi(['message'], { configProviderProps: configProviderPropsRef })

function readOsColorScheme(): ThemeColorMode | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function')
    return null
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

const themeController = createApiMessageThemeController({
  readMode: () => {
    try {
      const appStore = useAppStore()
      return resolveThemeColorMode(appStore.theme, appStore.theme === 'auto' ? readOsColorScheme() : null)
    }
    catch {
      return themeRef.value
    }
  },
  applyMode: (mode, overrides?: GlobalThemeOverrides) => {
    themeRef.value = mode
    if (overrides !== undefined)
      themeOverridesRef.value = overrides
  },
  getDiscreteMessage: () => discreteMessage,
})

export function syncApiMessageTheme(mode: ThemeColorMode, overrides?: GlobalThemeOverrides): void {
  themeController.sync(mode, overrides)
}

export function getSyncedApiMessage() {
  return themeController.getSyncedMessage()
}

export const message = themeController.message

export function apiRespErrMsg(res: Response): boolean {
  const syncedMessage = getSyncedApiMessage()
  const apiErrorCodeName = `apiErrorCode.${res.code}`
  const getI18nValue = t(apiErrorCodeName)
  if (apiErrorCodeName === getI18nValue) {
    return false
  }
  else {
    syncedMessage.error(t(`apiErrorCode.${res.code}`))
    return true
  }
}
