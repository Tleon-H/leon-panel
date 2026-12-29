import type { GlobalThemeOverrides } from 'naive-ui'
import { computed, watch } from 'vue'
import { darkTheme, useOsTheme } from 'naive-ui'
import { useThemeClock } from './useThemeClock'
import { useAppStore, usePanelState } from '@/store'
import type { ThemeColorMode } from '@/utils/panel/appearance'
import { isFlatGeometricSurface, isLiquidGlassSurface, isPrecisionSurface } from '@/utils/panel/appearance'
import { buildNaiveThemeBundle, resolveThemeColorMode, resolveThemeIsDark } from '@/utils/panel/naiveTheme'
import { syncApiMessageTheme } from '@/utils/request/apiMessage'

export function useThemeMode() {
  const appStore = useAppStore()
  const osTheme = useOsTheme()
  const localHour = useThemeClock(appStore)

  const isDark = computed(() => resolveThemeIsDark(appStore.theme, osTheme.value, localHour.value))
  const colorMode = computed<ThemeColorMode>(() => resolveThemeColorMode(appStore.theme, osTheme.value, localHour.value))

  return { isDark, colorMode }
}

export function useTheme() {
  const panelState = usePanelState()
  const { isDark, colorMode } = useThemeMode()

  const theme = computed(() => {
    return isDark.value ? darkTheme : undefined
  })

  const themeBundle = computed(() => buildNaiveThemeBundle(panelState.activePanelConfig, isDark.value))

  const app = useAppStore()
  const themeOverrides = computed<GlobalThemeOverrides>(() => {
    const { overrides } = themeBundle.value
    if (app.textSize === 'standard')
      return overrides
    const step = app.textSize === 'larger' ? 2 : 4
    const font = (px: number) => `${px + step}px`
    const height = (px: number) => `${px + step * 2}px`
    return {
      ...overrides,
      common: {
        ...overrides.common,
        fontSize: font(14),
        fontSizeTiny: font(12),
        fontSizeSmall: font(13),
        fontSizeMedium: font(14),
        fontSizeLarge: font(15),
        fontSizeHuge: font(16),
        heightTiny: height(22),
        heightSmall: height(28),
        heightMedium: height(34),
        heightLarge: height(40),
        heightHuge: height(46),
      },
    }
  })

  watch(
    () => isDark.value,
    (dark) => {
      if (dark) {
        document.documentElement.classList.add('dark')
        document.documentElement.classList.remove('light')
      }
      else {
        document.documentElement.classList.remove('dark')
        document.documentElement.classList.add('light')
      }
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
    },
    { immediate: true },
  )

  watch(
    () => [panelState.activePanelConfig.cardSurface, panelState.activePanelConfig.cardBlur] as const,
    ([cardSurface, cardBlur]) => {
      const root = document.documentElement
      const surface = cardSurface ?? 'default'
      const kind = isFlatGeometricSurface(surface)
        ? 'flat-geometric'
        : isLiquidGlassSurface(surface, cardBlur)
          ? 'liquid-glass'
          : isPrecisionSurface(surface)
            ? 'precision'
            : 'default'
      root.setAttribute('data-leon-surface', surface)
      root.setAttribute('data-leon-surface-kind', kind)
    },
    { immediate: true },
  )

  watch(
    () => themeBundle.value.cssVars,
    (vars) => {
      const root = document.documentElement
      for (const [key, value] of Object.entries(vars))
        root.style.setProperty(key, value)
      const themeColorMeta = document.querySelector('meta[name="theme-color"]')
      if (themeColorMeta)
        themeColorMeta.setAttribute('content', vars['--leon-ui-canvas'])
    },
    { immediate: true, deep: true },
  )

  watch(
    [() => colorMode.value, () => themeOverrides.value],
    ([mode, overrides]) => {
      syncApiMessageTheme(mode, overrides)
    },
    { immediate: true, flush: 'sync' },
  )

  return { theme, themeOverrides, isDark, colorMode }
}
