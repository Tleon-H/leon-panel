import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import { createApiMessageThemeController } from '../request/apiMessageTheme.ts'
import { APPEARANCE_PRESETS, APPEARANCE_PRESET_IDS, contrastRatio, isLightColor } from './appearance.ts'
import type { ThemeColorMode } from './appearance.ts'
import { buildNaiveThemeBundle, resolveThemeColorMode, resolveThemeIsDark } from './naiveTheme.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')

test('pre-paint and runtime use the same device-local hours, independent of OS colors', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8')
  const script = new Script(html.match(/<script>([\s\S]*?)<\/script>/)![1])
  function boot(hour: number, minute: number, theme: string, osDark: boolean, expire: number | null = null) {
    const now = new Date(2026, 3, 8, hour, minute).getTime()
    const classes = new Set<string>()
    const style = { colorScheme: '', setProperty() {} }
    script.runInNewContext({
      Date: class extends Date {
        static now() { return now }
      },
      window: {
        localStorage: { getItem: (key: string) => key === 'appSetting' ? JSON.stringify({ data: { theme }, expire }) : null },
        matchMedia: () => ({ matches: osDark }),
      },
      document: {
        documentElement: {
          classList: { toggle: (name: string, active: boolean) => active && classes.add(name) },
          style,
          setAttribute() {},
        },
        querySelector: () => null,
      },
    })
    assert.deepEqual([...classes], [style.colorScheme])
    return style.colorScheme
  }

  for (const [hour, minute, expected] of [
    [0, 0, 'dark'], [5, 59, 'dark'], [6, 0, 'light'],
    [17, 59, 'light'], [18, 0, 'dark'], [23, 59, 'dark'],
  ] as const) {
    for (const os of ['dark', 'light'] as const) {
      assert.equal(boot(hour, minute, 'schedule', os === 'dark'), expected)
      assert.equal(resolveThemeColorMode('schedule', os, hour), expected)
      assert.equal(resolveThemeIsDark('schedule', os, hour), expected === 'dark')
    }
    assert.equal(resolveThemeColorMode('schedule', null, hour), expected)
  }
  assert.equal(boot(12, 0, 'auto', true), 'dark')
  assert.equal(boot(2, 0, 'auto', false), 'light')
  assert.equal(boot(12, 0, 'dark', false), 'dark')
  assert.equal(boot(2, 0, 'light', true), 'light')
  assert.equal(boot(2, 0, 'schedule', false, 1), 'light')
})

test('resolveThemeIsDark and resolveThemeColorMode resolve dark, light, and auto modes cleanly', () => {
  assert.equal(resolveThemeIsDark('dark', 'light'), true)
  assert.equal(resolveThemeIsDark('dark', 'dark'), true)
  assert.equal(resolveThemeIsDark('dark', null), true)
  assert.equal(resolveThemeColorMode('dark', 'light'), 'dark')

  assert.equal(resolveThemeIsDark('light', 'dark'), false)
  assert.equal(resolveThemeIsDark('light', 'light'), false)
  assert.equal(resolveThemeIsDark('light', null), false)
  assert.equal(resolveThemeColorMode('light', 'dark'), 'light')

  assert.equal(resolveThemeIsDark('auto', 'dark'), true)
  assert.equal(resolveThemeIsDark('auto', 'light'), false)
  assert.equal(resolveThemeIsDark('auto', null), false)
  assert.equal(resolveThemeColorMode('auto', 'dark'), 'dark')
  assert.equal(resolveThemeColorMode('auto', 'light'), 'light')
  assert.equal(resolveThemeColorMode('auto', null), 'light')
})

test('Naive UI themeOverrides replaces default green with active panel accent and Bauhaus geometric tokens', () => {
  const bauhausLight = buildNaiveThemeBundle({
    cardSurface: 'bauhaus-grid',
    cardAccentColor: '#ff4f00',
    maxWidthUnit: 'px',
  }, false)
  assert.equal(bauhausLight.overrides.common?.primaryColor, '#ff4f00')
  assert.equal(bauhausLight.overrides.common?.borderRadius, '0px')
  assert.equal(bauhausLight.overrides.common?.borderColor, '#18181b')
  assert.equal(bauhausLight.cssVars['--leon-ui-modal-radius'], '0px')
  assert.equal(bauhausLight.cssVars['--leon-ui-text'], '#0f172a')
  assert.notEqual(bauhausLight.overrides.common?.primaryColor, '#18a058')

  const bauhausDark = buildNaiveThemeBundle({
    cardSurface: 'bauhaus-grid',
    cardAccentColor: '#ff4f00',
    maxWidthUnit: 'px',
  }, true)
  assert.equal(bauhausDark.overrides.common?.borderRadius, '0px')
  assert.equal(bauhausDark.overrides.common?.borderColor, '#3f3f46')
  assert.equal(bauhausDark.cssVars['--leon-ui-canvas'], '#09090b')
  assert.equal(bauhausDark.cssVars['--leon-ui-surface'], '#121215')
  assert.equal(bauhausDark.cssVars['--leon-ui-text'], '#f8fafc')

  const swissLight = buildNaiveThemeBundle({
    cardSurface: 'swiss-paper',
    cardAccentColor: '#2563eb',
    maxWidthUnit: 'px',
  }, false)
  assert.equal(swissLight.overrides.common?.primaryColor, '#2563eb')
  assert.equal(swissLight.overrides.common?.borderRadius, '4px')

  const monoDark = buildNaiveThemeBundle({
    cardSurface: 'mono-ink',
    cardAccentColor: '#ff4f00',
    maxWidthUnit: 'px',
  }, true)
  assert.equal(monoDark.overrides.common?.primaryColor, '#ff4f00')
  assert.equal(monoDark.overrides.common?.bodyColor, '#09090b')
  assert.equal(monoDark.overrides.common?.cardColor, '#121215')

  const legacyDefault = buildNaiveThemeBundle({
    cardSurface: 'default',
    cardAccentColor: '#7dd3fc',
    maxWidthUnit: 'px',
  }, false)
  assert.equal(legacyDefault.overrides.common?.primaryColor, '#ff4f00')

  const tahoeDark = buildNaiveThemeBundle({
    cardSurface: 'tahoe-daylight',
    cardAccentColor: '#0071e3',
    maxWidthUnit: 'px',
  }, true)
  assert.equal(tahoeDark.overrides.common?.borderRadius, '10px')
  assert.equal(tahoeDark.cssVars['--leon-ui-modal-radius'], '20px')
  assert.equal(tahoeDark.cssVars['--leon-ui-surface'], '#1e1e1e')
  assert.equal(tahoeDark.overrides.common?.infoColor, '#0091ff')
  assert.equal(tahoeDark.overrides.common?.successColor, '#30d158')
})

test('Naive UI theme bundle maintains dark/light polarity and contrast across all presets', () => {
  const configs = [
    { id: 'default', cardSurface: 'default' as const, cardAccentColor: '#7dd3fc', maxWidthUnit: 'px' },
    ...APPEARANCE_PRESET_IDS.map(id => ({
      id,
      cardSurface: id,
      cardAccentColor: APPEARANCE_PRESETS[id].cardStyle.cardAccentColor,
      maxWidthUnit: 'px',
    })),
  ]

  for (const cfg of configs) {
    for (const isDark of [false, true]) {
      const bundle = buildNaiveThemeBundle(cfg, isDark)
      assert.equal(
        isLightColor(bundle.cssVars['--leon-ui-canvas']),
        !isDark,
        `${cfg.id} isDark=${isDark} canvas polarity mismatch`,
      )
      assert.equal(
        isLightColor(bundle.cssVars['--leon-ui-surface']),
        !isDark,
        `${cfg.id} isDark=${isDark} surface polarity mismatch`,
      )
      assert.ok(
        contrastRatio(bundle.cssVars['--leon-ui-text'], bundle.cssVars['--leon-ui-surface']) >= 10,
        `${cfg.id} isDark=${isDark} text contrast too low`,
      )
      assert.ok(
        contrastRatio(bundle.cssVars['--leon-ui-primary-fg'], bundle.cssVars['--leon-ui-primary']) >= 4.5,
        `${cfg.id} isDark=${isDark} primary button fg contrast too low`,
      )
    }
  }
})

test('useTheme wires buildNaiveThemeBundle to panelState.activePanelConfig, exposes useThemeMode, and keeps standalone apiMessage synced', () => {
  const hook = readFileSync(join(root, 'src/hooks/useTheme.ts'), 'utf8')
  const apiMessage = readFileSync(join(root, 'src/utils/request/apiMessage.ts'), 'utf8')
  const requestIndex = readFileSync(join(root, 'src/utils/request/index.ts'), 'utf8')
  assert.match(hook, /export function useThemeMode\(/)
  assert.match(hook, /resolveThemeIsDark\(/)
  assert.match(hook, /resolveThemeColorMode\(/)
  assert.match(hook, /usePanelState\(/)
  assert.match(hook, /buildNaiveThemeBundle\(/)
  assert.match(hook, /panelState\.activePanelConfig/)
  assert.match(hook, /colorScheme/)
  assert.match(hook, /syncApiMessageTheme\(/)
  assert.match(apiMessage, /resolveThemeColorMode\(/)
  assert.match(apiMessage, /createApiMessageThemeController\(/)
  assert.match(apiMessage, /export function syncApiMessageTheme\(/)
  assert.match(apiMessage, /export function getSyncedApiMessage\(/)
  assert.match(apiMessage, /export const message = themeController\.message/)
  // Session-expiry (1001), 1005, and network errors (failHandler) must all go through the synced message instance
  assert.match(requestIndex, /import \{ apiRespErrMsg, message \} from '\.\/apiMessage'/)
  assert.match(requestIndex, /message\.warning\(t\('api\.loginExpires'\)/)
  assert.match(requestIndex, /message\.warning\(res\.data\.msg\)/)
  assert.match(requestIndex, /message\.error\(t\('common\.networkError'\)/)
})

test('standalone apiMessage theme controller syncs reactively on mode switches and before session-expiry or network error toasts', () => {
  let appTheme: 'light' | 'dark' | 'auto' = 'light'
  let osTheme: 'light' | 'dark' | null = 'light'
  let activeDiscreteMode: ThemeColorMode = 'light'
  let activeOverrides: unknown
  const toastLog: Array<{ level: string; text: string; modeAtToast: ThemeColorMode }> = []

  const controller = createApiMessageThemeController({
    readMode: () => resolveThemeColorMode(appTheme, osTheme),
    applyMode: (mode, overrides) => {
      activeDiscreteMode = mode
      if (overrides !== undefined)
        activeOverrides = overrides
    },
    getDiscreteMessage: () => ({
      error: (text: string) => toastLog.push({ level: 'error', text, modeAtToast: activeDiscreteMode }),
      warning: (text: string) => toastLog.push({ level: 'warning', text, modeAtToast: activeDiscreteMode }),
      info: (text: string) => toastLog.push({ level: 'info', text, modeAtToast: activeDiscreteMode }),
      success: (text: string) => toastLog.push({ level: 'success', text, modeAtToast: activeDiscreteMode }),
      loading: (text: string) => toastLog.push({ level: 'loading', text, modeAtToast: activeDiscreteMode }),
      create: (text: string) => toastLog.push({ level: 'create', text, modeAtToast: activeDiscreteMode }),
      destroyAll: () => undefined,
    }),
  })

  // 1. Reactive sync from useTheme watcher updates discrete theme immediately before any API call
  appTheme = 'dark'
  controller.sync('dark', { common: { primaryColor: '#0ea5e9' } })
  assert.equal(activeDiscreteMode, 'dark')
  assert.deepEqual(activeOverrides, { common: { primaryColor: '#0ea5e9' } })

  // 2. Session-expiry (1001) warning immediately after switching appTheme to light (even if watcher hasn't run yet)
  appTheme = 'light'
  controller.getSyncedMessage().warning('login-expired')
  assert.equal(activeDiscreteMode, 'light')
  assert.deepEqual(toastLog[0], { level: 'warning', text: 'login-expired', modeAtToast: 'light' })

  // 3. Network error toast after switching to auto + OS dark mode immediately renders in dark theme
  appTheme = 'auto'
  osTheme = 'dark'
  controller.message.error('network-error')
  assert.equal(activeDiscreteMode, 'dark')
  assert.deepEqual(toastLog[1], { level: 'error', text: 'network-error', modeAtToast: 'dark' })

  // 4. OS flips back to light in auto mode -> reactive sync + subsequent toast stay in light mode
  osTheme = 'light'
  controller.sync(resolveThemeColorMode(appTheme, osTheme))
  assert.equal(activeDiscreteMode, 'light')
  controller.getSyncedMessage().warning('session-expired-again')
  assert.deepEqual(toastLog[2], { level: 'warning', text: 'session-expired-again', modeAtToast: 'light' })
})
