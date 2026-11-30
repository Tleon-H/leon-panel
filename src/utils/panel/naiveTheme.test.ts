import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { APPEARANCE_PRESETS, APPEARANCE_PRESET_IDS, contrastRatio, isLightColor } from './appearance.ts'
import { buildNaiveThemeBundle, resolveThemeColorMode, resolveThemeIsDark } from './naiveTheme.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')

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

test('useTheme wires buildNaiveThemeBundle to panelState.activePanelConfig and exposes useThemeMode', () => {
  const hook = readFileSync(join(root, 'src/hooks/useTheme.ts'), 'utf8')
  const apiMessage = readFileSync(join(root, 'src/utils/request/apiMessage.ts'), 'utf8')
  assert.match(hook, /export function useThemeMode\(/)
  assert.match(hook, /resolveThemeIsDark\(/)
  assert.match(hook, /resolveThemeColorMode\(/)
  assert.match(hook, /usePanelState\(/)
  assert.match(hook, /buildNaiveThemeBundle\(/)
  assert.match(hook, /panelState\.activePanelConfig/)
  assert.match(hook, /colorScheme/)
  assert.match(apiMessage, /resolveThemeColorMode\(/)
})
