import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  APPEARANCE_PRESETS,
  APPEARANCE_PRESET_IDS,
  DEFAULT_APPEARANCE_SCOPES,
  LEGACY_DEFAULT_CARD_BG,
  PRESET_COUNTERPART_MAP,
  applyAppearancePreset,
  applyCardSurfaceDefaults,
  applyThemePackJson,
  applyWallpaperSource,
  contrastRatio,
  createPanelCloudController,
  exportThemePackJson,
  findBuiltinWallpaperPresetId,
  inferWallpaperToneFromSrc,
  isLegacyDefaultCardBackground,
  isLightColor,
  isLiquidGlassSurface,
  isPanelStateOwnedByAccount,
  mergePanelAppearanceWithDefaults,
  mergeStoredPanelAppearance,
  normalizePanelAppearance,
  parseCssColor,
  parseThemePackJson,
  presetFields,
  resolveAccessibleTextColor,
  resolveCardAppearance,
  resolveCardIconInk,
  resolveHomepageThemeVars,
  resolveIconBadgeBackgroundColor,
  resolveIconForegroundColor,
  resolveMonitorCardAppearance,
  resolveSmallIconBackgroundColor,
  resolveSmallTitleColor,
  resolveTextBackground,
  serializePanelConfig,
  shouldAutoSavePanelConfig,
} from './appearance.ts'
import { fillLens } from './clearLens.ts'
import type { AppearancePanelConfig, PanelCloudResponse } from './appearance.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')

function source(path: string): string {
  return readFileSync(join(root, path), 'utf8')
}

function legacyConfig(): AppearancePanelConfig {
  return {
    backgroundImageSrc: '/uploads/custom-user-bg.webp',
    backgroundBlur: 4,
    backgroundMaskNumber: 0.2,
    iconStyle: 1,
    iconTextColor: '#ffffff',
    iconTextInfoHideDescription: false,
    iconTextIconHideTitle: false,
    logoText: 'My Lab',
    maxWidth: 1200,
    maxWidthUnit: 'px',
    marginX: 5,
    marginTop: 10,
    marginBottom: 10,
    netModeChangeButtonShow: true,
  }
}

test('legacy panel config without preset fields normalizes safely without altering existing settings', () => {
  const normalized = normalizePanelAppearance(legacyConfig())
  assert.equal(normalized.backgroundImageSrc, '/uploads/custom-user-bg.webp')
  assert.equal(normalized.backgroundBlur, 4)
  assert.equal(normalized.backgroundMaskNumber, 0.2)
  assert.equal(normalized.iconStyle, 1)
  assert.equal(normalized.iconTextColor, '#ffffff')
  assert.equal(normalized.cardSurface, 'default')
  assert.equal(normalized.wallpaperTone, undefined)
  assert.equal(resolveHomepageThemeVars(normalized).isLightCanvas, false)
  assert.equal(normalized.iconBadgeStyle, 'default')
  assert.equal(normalized.cardBackgroundColor, LEGACY_DEFAULT_CARD_BG)
  assert.equal(normalized.cardBlur, 0)
  assert.equal(normalized.cardBorderRadius, 16)
})

test('selective preset application only modifies checked scopes and preserves custom wallpaper and untouched settings', () => {
  const base = normalizePanelAppearance(legacyConfig())

  // Wallpaper only
  const wallpaperOnly = applyAppearancePreset(base, 'mist-paper', {
    wallpaper: true,
    cardStyle: false,
    iconStyle: false,
  })
  assert.equal(wallpaperOnly.backgroundImageSrc, '/assets/wallpapers/mist-paper.svg')
  assert.equal(wallpaperOnly.wallpaperTone, 'light')
  assert.equal(wallpaperOnly.backgroundMaskNumber, 0)
  assert.equal(wallpaperOnly.cardSurface, 'default')
  assert.equal(wallpaperOnly.iconStyle, 1)
  assert.equal(wallpaperOnly.iconTextColor, '#ffffff')
  // Original object must remain untouched (preview / cancel safety)
  assert.equal(base.backgroundImageSrc, '/uploads/custom-user-bg.webp')
  assert.equal(base.wallpaperTone, undefined)

  // Card style only: keeps custom wallpaper and icon style
  const cardOnly = applyAppearancePreset(base, 'ocean-glass', {
    wallpaper: false,
    cardStyle: true,
    iconStyle: false,
  })
  assert.equal(cardOnly.backgroundImageSrc, '/uploads/custom-user-bg.webp')
  assert.equal(cardOnly.backgroundBlur, 4)
  assert.equal(cardOnly.cardSurface, 'ocean-glass')
  assert.equal(cardOnly.cardBlur, 14)
  assert.equal(cardOnly.cardAccentColor, '#38bdf8')
  assert.equal(cardOnly.iconStyle, 1)
  assert.equal(cardOnly.iconBadgeStyle, 'default')

  // Icon style only: keeps custom wallpaper and card surface
  const iconOnly = applyAppearancePreset(base, 'midnight-graphite', {
    wallpaper: false,
    cardStyle: false,
    iconStyle: true,
  })
  assert.equal(iconOnly.backgroundImageSrc, '/uploads/custom-user-bg.webp')
  assert.equal(iconOnly.cardSurface, 'default')
  assert.equal(iconOnly.iconStyle, 0)
  assert.equal(iconOnly.iconBadgeStyle, 'outline')
  assert.equal(iconOnly.iconTextColor, '#f1f5f9')

  // None selected: strict no-op
  const noop = applyAppearancePreset(base, 'mist-paper', {
    wallpaper: false,
    cardStyle: false,
    iconStyle: false,
  })
  assert.deepEqual(noop, base)
})

test('individual adjustments work cleanly after applying a preset', () => {
  const applied = applyAppearancePreset(legacyConfig(), 'midnight-graphite', {
    wallpaper: true,
    cardStyle: true,
    iconStyle: true,
  })

  const tuned = normalizePanelAppearance({
    ...applied,
    backgroundBlur: 8,
    cardBorderRadius: 20,
    cardAccentColor: '#38bdf8',
    iconTextColor: '#e2e8f0',
  })
  assert.equal(tuned.backgroundImageSrc, '/assets/wallpapers/midnight-graphite.svg')
  assert.equal(tuned.backgroundBlur, 8)
  assert.equal(tuned.cardSurface, 'midnight-graphite')
  assert.equal(tuned.cardBorderRadius, 20)
  assert.equal(tuned.cardAccentColor, '#38bdf8')
  assert.equal(tuned.iconTextColor, '#e2e8f0')

  const switchedSurface = applyCardSurfaceDefaults(tuned, 'ocean-glass')
  assert.equal(switchedSurface.cardSurface, 'ocean-glass')
  assert.equal(switchedSurface.backgroundImageSrc, '/assets/wallpapers/midnight-graphite.svg')
})

test('default card background adopts preset surface while custom per-card colors are preserved', () => {
  assert.equal(isLegacyDefaultCardBackground(undefined), true)
  assert.equal(isLegacyDefaultCardBackground(''), true)
  assert.equal(isLegacyDefaultCardBackground('#2a2a2a6b'), true)
  assert.equal(isLegacyDefaultCardBackground('#2A2A2A6B'), true)
  assert.equal(isLegacyDefaultCardBackground('#18A058'), false)

  const mistPaper = applyAppearancePreset(legacyConfig(), 'mist-paper')
  const defaultCard = resolveCardAppearance(mistPaper, { backgroundColor: '#2a2a2a6b' })
  assert.equal(defaultCard.hasCustomBackground, false)
  assert.equal(defaultCard.backgroundColor, APPEARANCE_PRESETS['mist-paper'].cardStyle.cardBackgroundColor)
  assert.equal(defaultCard.isLightSurface, true)
  assert.equal(defaultCard.textColor, '#1e293b')
  assert.equal(defaultCard.useTextShadow, false)

  const customCard = resolveCardAppearance(mistPaper, { backgroundColor: '#18A058' })
  assert.equal(customCard.hasCustomBackground, true)
  assert.equal(customCard.backgroundColor, '#18A058')
  assert.ok(contrastRatio(customCard.textColor, '#18A058') >= 4.5)
})

test('all three presets meet WCAG readability contrast on canvas and card surfaces', () => {
  for (const id of APPEARANCE_PRESET_IDS) {
    const config = applyAppearancePreset(legacyConfig(), id)
    const theme = resolveHomepageThemeVars(config)
    const card = resolveCardAppearance(config, { backgroundColor: LEGACY_DEFAULT_CARD_BG })

    // Header text against canvas fallback
    const headerContrast = contrastRatio(theme.cssVars['--leon-chrome-text'], theme.canvasFallback)
    assert.ok(headerContrast >= 7, `${id} header contrast too low: ${headerContrast}`)

    // Card title against card surface
    const cardTitleContrast = contrastRatio(card.textColor, card.backgroundColor, theme.canvasFallback)
    assert.ok(cardTitleContrast >= 7, `${id} card title contrast too low: ${cardTitleContrast}`)

    // Card secondary description against card surface
    const cardDescContrast = contrastRatio(card.secondaryTextColor, card.backgroundColor, theme.canvasFallback)
    assert.ok(cardDescContrast >= 4.5, `${id} card description contrast too low: ${cardDescContrast}`)

    // Search text against search background
    const searchContrast = contrastRatio(theme.searchTextColor, theme.searchBackground, theme.canvasFallback)
    assert.ok(searchContrast >= 7, `${id} search contrast too low: ${searchContrast}`)

    // Small icon title readability against canvas
    const smallTitle = resolveSmallTitleColor(config)
    const smallContrast = contrastRatio(smallTitle, theme.canvasFallback)
    assert.ok(smallContrast >= 7, `${id} small title contrast too low: ${smallContrast}`)
  }

  // Light wallpaper with legacy white text still auto-protects small icon title readability
  const mistWallpaperOnly = applyAppearancePreset(legacyConfig(), 'mist-paper', {
    wallpaper: true,
    cardStyle: false,
    iconStyle: false,
  })
  const protectedLightTitle = resolveSmallTitleColor(mistWallpaperOnly)
  assert.ok(contrastRatio(protectedLightTitle, '#eef2f5') >= 7)

  // Regression: Dark wallpaper with Mist Paper iconStyle only (dark #1e293b text) must auto-protect
  // small icon titles in the dark direction too (avoiding ~1.21:1 dark-on-dark contrast)
  const darkWithMistIconOnly = applyAppearancePreset(legacyConfig(), 'mist-paper', {
    wallpaper: false,
    cardStyle: false,
    iconStyle: true,
  })
  const darkTheme = resolveHomepageThemeVars(darkWithMistIconOnly)
  const protectedDarkTitle = resolveSmallTitleColor(darkWithMistIconOnly)
  assert.ok(
    contrastRatio(protectedDarkTitle, darkTheme.canvasFallback) >= 4.5,
    `dark canvas with mist iconStyle small title contrast too low: ${contrastRatio(protectedDarkTitle, darkTheme.canvasFallback)}`,
  )

  // Exhaustive matrix: every combination of (wallpaper x cardStyle x iconStyle) across default + all presets
  const choices: Array<'default' | (typeof APPEARANCE_PRESET_IDS)[number]> = [
    'default',
    ...APPEARANCE_PRESET_IDS,
  ]
  for (const w of choices) {
    for (const c of choices) {
      for (const i of choices) {
        let cfg = normalizePanelAppearance(legacyConfig())
        if (w !== 'default')
          cfg = applyAppearancePreset(cfg, w, { wallpaper: true, cardStyle: false, iconStyle: false })
        if (c !== 'default')
          cfg = applyAppearancePreset(cfg, c, { wallpaper: false, cardStyle: true, iconStyle: false })
        if (i !== 'default')
          cfg = applyAppearancePreset(cfg, i, { wallpaper: false, cardStyle: false, iconStyle: true })

        const theme = resolveHomepageThemeVars(cfg)
        const card = resolveCardAppearance(cfg, { backgroundColor: LEGACY_DEFAULT_CARD_BG })
        const smallTitle = resolveSmallTitleColor(cfg)
        const label = `w=${w},c=${c},i=${i}`

        assert.ok(
          contrastRatio(smallTitle, theme.canvasFallback) >= 4.5,
          `${label} small title contrast too low`,
        )
        assert.ok(
          contrastRatio(card.textColor, card.backgroundColor, theme.canvasFallback) >= 4.5,
          `${label} card title contrast too low`,
        )
        assert.ok(
          contrastRatio(card.secondaryTextColor, card.backgroundColor, theme.canvasFallback) >= 4.5,
          `${label} card desc contrast too low`,
        )
        assert.ok(
          contrastRatio(theme.cssVars['--leon-chrome-text'], theme.canvasFallback) >= 4.5,
          `${label} chrome text contrast too low`,
        )
        assert.ok(
          contrastRatio(theme.searchTextColor, theme.searchBackground, theme.canvasFallback) >= 4.5,
          `${label} search text contrast too low`,
        )
      }
    }
  }

  // Bauhaus Grid flat geometric invariants: 0px sharp corners, 0px blur, 1.5px border, bauhaus badge, optional monochrome icons
  const bauhaus = applyAppearancePreset(legacyConfig(), 'bauhaus-grid', { iconStyle: true })
  assert.equal(bauhaus.cardBorderRadius, 0)
  assert.equal(bauhaus.cardBlur, 0)
  assert.equal(bauhaus.iconBadgeStyle, 'bauhaus')
  const bauhausTheme = resolveHomepageThemeVars({ ...bauhaus, iconMonochrome: true })
  assert.equal(bauhausTheme.card.isFlatGeometric, true)
  assert.equal(bauhausTheme.cssVars['--leon-card-radius'], '0px')
  assert.equal(bauhausTheme.cssVars['--leon-card-border-width'], '1.5px')
})

test('dirty-tracking suppresses duplicate auto-saves after apply, reset, or passive cloud sync', () => {
  const initial = normalizePanelAppearance(legacyConfig())
  const synced = serializePanelConfig(initial)
  assert.equal(shouldAutoSavePanelConfig(initial, synced), false)

  // After applyAppearancePreset + markPanelConfigSynced, async watcher must see no dirty diff
  const applied = applyAppearancePreset(initial, 'ocean-glass', {
    wallpaper: false,
    cardStyle: true,
    iconStyle: false,
  })
  const appliedSynced = serializePanelConfig(applied)
  assert.equal(shouldAutoSavePanelConfig(applied, appliedSynced), false)

  // After a genuine user adjustment, watcher must detect dirty diff and trigger save
  const edited = { ...applied, cardBorderRadius: 22 }
  assert.equal(shouldAutoSavePanelConfig(edited, appliedSynced), true)
})

test('text, Iconify, and fallback avatar icons pick high-contrast foreground for actual icon surface', () => {
  // Mist Paper warm white card / small tile -> dark foreground
  const mist = applyAppearancePreset(legacyConfig(), 'mist-paper')
  const mistTheme = resolveHomepageThemeVars(mist)
  const mistDefaultCard = resolveCardAppearance(mist, { backgroundColor: LEGACY_DEFAULT_CARD_BG })
  const mistFg = resolveIconForegroundColor(mistDefaultCard.backgroundColor, mistTheme.canvasFallback)
  assert.equal(mistFg, '#1e293b')
  assert.ok(contrastRatio(mistFg, mistDefaultCard.backgroundColor, mistTheme.canvasFallback) >= 10)

  // Custom dark per-card color inside Mist Paper keeps light icon foreground
  const mistCustomDark = resolveCardAppearance(mist, { backgroundColor: '#1d4ed8' })
  const customDarkFg = resolveIconForegroundColor(mistCustomDark.backgroundColor, mistTheme.canvasFallback)
  assert.equal(customDarkFg, '#f8fafc')
  assert.ok(contrastRatio(customDarkFg, '#1d4ed8') >= 4.5)

  // Mid-tone custom green (#18A058) picks whichever foreground yields higher WCAG contrast (>= 4.5:1)
  const customGreenFg = resolveIconForegroundColor('#18A058', mistTheme.canvasFallback)
  assert.ok(contrastRatio(customGreenFg, '#18A058') >= 4.5)

  // Custom light per-card color gets dark icon foreground
  assert.equal(resolveIconForegroundColor('#ffffff', '#111827'), '#1e293b')

  // Ocean Glass, Midnight Graphite, and legacy dark default keep light foreground
  for (const id of ['ocean-glass', 'midnight-graphite'] as const) {
    const cfg = applyAppearancePreset(legacyConfig(), id)
    const theme = resolveHomepageThemeVars(cfg)
    const card = resolveCardAppearance(cfg, { backgroundColor: LEGACY_DEFAULT_CARD_BG })
    const fg = resolveIconForegroundColor(card.backgroundColor, theme.canvasFallback)
    assert.equal(fg, '#f8fafc')
    assert.ok(contrastRatio(fg, card.backgroundColor, theme.canvasFallback) >= 7)
  }
  assert.equal(resolveIconForegroundColor(LEGACY_DEFAULT_CARD_BG, '#363636'), '#f8fafc')

  // Wiring check in ItemIcon and AppIcon
  const itemIcon = source('src/components/common/ItemIcon/index.vue')
  const appIcon = source('src/views/home/components/AppIcon/index.vue')
  assert.match(itemIcon, /resolveIconForegroundColor\(/)
  assert.match(itemIcon, /foregroundColor\?: string/)
  assert.match(itemIcon, /:style="avatarStyle"/)
  assert.match(appIcon, /resolveCardIconInk\(/)
  assert.match(appIcon, /:foreground-color="infoIconInk\.color"/)
  assert.match(appIcon, /:foreground-background="infoIconInk\.background"/)
})

test('panel storage ownership check isolates styles across accounts and guest mode', () => {
  assert.equal(isPanelStateOwnedByAccount(1, 1), true)
  assert.equal(isPanelStateOwnedByAccount(null, null), true)
  assert.equal(isPanelStateOwnedByAccount(1, 2), false)
  assert.equal(isPanelStateOwnedByAccount(1, null), false)
  assert.equal(isPanelStateOwnedByAccount(null, 2), false)
})

test('preset wallpapers are local distributable assets with no external image links', () => {
  for (const id of APPEARANCE_PRESET_IDS) {
    const src = APPEARANCE_PRESETS[id].wallpaper.backgroundImageSrc
    if (id === 'clear-glass' || id === 'clear-glass-dark') {
      assert.match(src, /^\/assets\/wallpapers\/clear-(dark|light)\.webp$/)
      for (const variant of ['', '-phone', '-long']) {
        const data = readFileSync(join(root, 'public', src.replace('.webp', `${variant}.webp`)))
        assert.equal(data.toString('ascii', 8, 12), 'WEBP')
      }
      continue
    }
    assert.match(src, /^\/assets\/wallpapers\/[a-z-]+\.svg$/)
    const filePath = join(root, 'public', src)
    assert.equal(existsSync(filePath), true, `missing wallpaper asset ${filePath}`)
    const svg = readFileSync(filePath, 'utf8')
    assert.match(svg, /<svg\b/)
    assert.doesNotMatch(svg, /https?:\/\/(?!www\.w3\.org\/2000\/svg)/i)
  }
})

test('preview isolation, persistence, and account switch wiring stay intact', () => {
  const helper = source('src/store/modules/panel/helper.ts')
  const store = source('src/store/modules/panel/index.ts')
  const home = source('src/views/home/index.vue')
  const login = source('src/views/login/index.vue')
  const style = source('src/components/apps/Style/index.vue')
  const less = source('src/styles/leon-panel.less')

  assert.match(helper, /previewPresetId: _previewPresetId/)
  assert.match(helper, /lastSyncedPanelJson: _lastSyncedPanelJson/)
  assert.match(helper, /isPanelStateOwnedByAccount\(/)
  assert.match(store, /activePanelConfig\(/)
  assert.match(store, /createPanelCloudController</)
  assert.match(store, /savePanelConfigToCloud\(/)
  assert.match(store, /startAppearancePreview\(/)
  assert.match(store, /cancelAppearancePreview\(/)
  assert.match(store, /applyAppearancePreset\(/)
  assert.match(home, /appearance-preview-bar/)
  assert.match(home, /leon-preview-btn-secondary/)
  assert.match(home, /position:\s*relative;\s*overflow:\s*hidden;/)
  assert.match(home, /panelState\.cancelAppearancePreview\(\)/)
  assert.match(home, /panelState\.updatePanelConfigByCloud\(\)/)
  assert.match(home, /panelState\.saveAppearancePreview\(/)
  assert.match(login, /panelState\.removeState\(\)/)
  const panelSave = source('src/hooks/usePanelSave.ts')
  assert.match(style, /usePanelSave\(\)/)
  assert.equal(style.match(/usePanelSave\(\)/g)?.length, 1)
  assert.doesNotMatch(source('src/components/apps/LeonStudio/index.vue'), /usePanelSave|panelConfig/)
  assert.doesNotMatch(source('src/components/apps/Style/PageLayout.vue'), /usePanelSave/)
  assert.match(source('src/components/apps/Style/PageLayout.vue'), /panel\.panelConfig\.maxWidth/)
  assert.match(panelSave, /shouldAutoSavePanelConfig\(/)
  assert.match(panelSave, /panel\.savePanelConfigToCloud\(\)/)
  assert.match(style, /appearance-presets-card/)
  assert.match(style, /preset-scope-wallpaper/)
  assert.match(style, /preset-scope-cardStyle/)
  assert.match(style, /preset-scope-iconStyle/)
  assert.match(less, /\.leon-preview-btn-ghost/)
  assert.match(less, /\.leon-preview-btn-secondary/)
})

test('legacy custom text color without explicit wallpaperTone is preserved through normalizePanelAppearance and activePanelConfig while preset configurations remain protected', () => {
  const legacyCustomDarkText: AppearancePanelConfig = {
    ...legacyConfig(),
    backgroundImageSrc: '/uploads/my-light-photo.jpg',
    iconTextColor: '#000000',
  }
  // Even after normalizePanelAppearance (which is what activePanelConfig and AppIcon run),
  // wallpaperTone must remain undefined so legacy custom dark text (#000000) is preserved
  const normalizedLegacy = normalizePanelAppearance(legacyCustomDarkText)
  assert.equal(normalizedLegacy.wallpaperTone, undefined)
  assert.equal(resolveSmallTitleColor(normalizedLegacy), '#000000')
  assert.equal(resolveCardAppearance(normalizedLegacy, { backgroundColor: LEGACY_DEFAULT_CARD_BG }).textColor, '#000000')

  const legacyCustomBrandText: AppearancePanelConfig = normalizePanelAppearance({
    ...legacyConfig(),
    iconTextColor: '#334155',
  })
  assert.equal(resolveSmallTitleColor(legacyCustomBrandText), '#334155')
  assert.equal(resolveCardAppearance(legacyCustomBrandText, { backgroundColor: LEGACY_DEFAULT_CARD_BG }).textColor, '#334155')

  // Once user explicitly chooses a wallpaperTone or applies a preset, WCAG protection activates
  const explicitDarkTone: AppearancePanelConfig = normalizePanelAppearance({
    ...legacyCustomDarkText,
    wallpaperTone: 'dark',
  })
  assert.equal(explicitDarkTone.wallpaperTone, 'dark')
  assert.equal(resolveSmallTitleColor(explicitDarkTone), '#f8fafc')
  assert.equal(resolveCardAppearance(explicitDarkTone, { backgroundColor: LEGACY_DEFAULT_CARD_BG }).textColor, '#f8fafc')

  const explicitLightTone: AppearancePanelConfig = normalizePanelAppearance({
    ...legacyCustomDarkText,
    wallpaperTone: 'light',
  })
  assert.equal(resolveSmallTitleColor(explicitLightTone), '#000000')
})

test('changing wallpaper source centralized helper updates wallpaperTone appropriately and allows subsequent manual override', () => {
  assert.equal(inferWallpaperToneFromSrc('/assets/wallpapers/mist-paper.svg'), 'light')
  assert.equal(inferWallpaperToneFromSrc('/assets/wallpapers/ocean-glass.svg'), 'dark')
  assert.equal(inferWallpaperToneFromSrc('/assets/wallpapers/midnight-graphite.svg'), 'dark')
  assert.equal(inferWallpaperToneFromSrc('/uploads/custom-night.jpg'), 'dark')
  assert.equal(inferWallpaperToneFromSrc('https://example.com/bg.png'), 'dark')

  // Apply Mist Paper preset (wallpaperTone becomes 'light')
  const mistApplied = applyAppearancePreset(legacyConfig(), 'mist-paper', {
    wallpaper: true,
    cardStyle: false,
    iconStyle: false,
  })
  assert.equal(mistApplied.wallpaperTone, 'light')

  // Uploaded, gallery and URL images have no tone until the user explicitly sets one.
  const afterCustomWallpaper = applyWallpaperSource(mistApplied, '/uploads/my-dark-wallpaper.webp')
  assert.equal(afterCustomWallpaper.backgroundImageSrc, '/uploads/my-dark-wallpaper.webp')
  assert.equal(afterCustomWallpaper.wallpaperTone, undefined)
  const darkTheme = resolveHomepageThemeVars(afterCustomWallpaper)
  assert.equal(darkTheme.isLightCanvas, false)
  assert.equal(darkTheme.cssVars['--leon-chrome-text'], '#ffffff')

  // Switching to Mist Paper preset SVG sets tone to 'light'
  const afterMistSvg = applyWallpaperSource(afterCustomWallpaper, '/assets/wallpapers/mist-paper.svg')
  assert.equal(afterMistSvg.wallpaperTone, 'light')

  // User can still manually override wallpaperTone after setting a custom wallpaper
  const manualLightOverride: AppearancePanelConfig = {
    ...afterCustomWallpaper,
    wallpaperTone: 'light',
  }
  assert.equal(resolveHomepageThemeVars(manualLightOverride).isLightCanvas, true)
  assert.notEqual(serializePanelConfig(afterCustomWallpaper), serializePanelConfig(manualLightOverride))
})

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((_resolve, _reject) => {
    resolve = _resolve
    reject = _reject
  })
  return { promise, resolve, reject }
}

function createDefaultTestConfig(): AppearancePanelConfig {
  const cfg = normalizePanelAppearance({
    backgroundImageSrc: '/assets/defaultBackground.webp',
    backgroundBlur: 0,
    backgroundMaskNumber: 0,
    cardSurface: 'default',
    iconStyle: 1,
    iconBadgeStyle: 'default',
    iconTextColor: '#ffffff',
    iconTextInfoHideDescription: false,
    iconTextIconHideTitle: false,
    logoText: 'Leon Panel',
    searchBoxShow: false,
    searchBoxSearchIcon: false,
    maxWidth: 1200,
    maxWidthUnit: 'px',
    marginX: 5,
    marginTop: 10,
    marginBottom: 10,
    netModeChangeButtonShow: true,
  })
  delete cfg.wallpaperTone
  return cfg
}

test('ordinary undo restores only the changed keys of every preset and checkbox combination', async () => {
  for (const id of APPEARANCE_PRESET_IDS) {
    for (let mask = 1; mask < 8; mask++) {
      const scopes = { wallpaper: !!(mask & 1), cardStyle: !!(mask & 2), iconStyle: !!(mask & 4) }
      const initial = {
        ...legacyConfig(),
        iconTextInfoHideDescription: true,
        iconTextIconHideTitle: true,
        iconMonochrome: true,
        custom: [0, null, false],
      }
      const record: Record<string, unknown> = structuredClone(initial)
      const writes: string[][] = []
      const controller = createPanelCloudController<AppearancePanelConfig>({
        getToken: () => 'demo',
        getUserId: () => 1,
        createDefaultConfig: createDefaultTestConfig,
        fetchCloudConfig: async () => ({ code: 0, data: { panel: structuredClone(initial) } }),
        pushCloudConfig: async (panel, _current, change) => {
          writes.push(change.panelFields)
          for (const key of change.panelFields) {
            if (key in panel)
              record[key] = panel[key as keyof AppearancePanelConfig]
            else
              delete record[key]
          }
          return { code: 0, data: { panel: { ...record } } }
        },
      })
      await controller.loadFromCloud()
      const before = structuredClone(controller.state.panelConfig)
      controller.applyPreset(id, scopes)
      const undo = controller.captureStyleUndo(before, presetFields(id, scopes))
      assert.equal((await controller.saveToCloud()).ok, true)
      const expected = Object.keys(record).filter(key => record[key] !== (initial as Record<string, unknown>)[key] && key !== 'custom')
      assert.deepEqual([...undo.fields].sort(), expected.sort(), `${id}/${mask}`)
      assert.ok(undo.fields.every(key => writes[0].includes(key)))
      record.logoText = 'new on another tab'
      controller.state.panelConfig.marginTop = 41
      if (undo.fields.length) {
        assert.equal(controller.restoreStyles(before, undo), true)
        assert.equal((await controller.saveToCloud()).ok, true)
        assert.deepEqual(writes[1], undo.fields)
      }
      assert.deepEqual(record, { ...initial, logoText: 'new on another tab' })
      assert.equal(controller.state.panelConfig.marginTop, 41)
      assert.equal(controller.state.panelConfig.iconTextInfoHideDescription, true)
      assert.equal(controller.state.panelConfig.iconTextIconHideTitle, true)
    }
  }
})

test('undo checks both switches, preserves an unrelated slider and retries the same sparse patch', async () => {
  const initial = { iconTextInfoHideDescription: true, iconTextIconHideTitle: true, iconStyle: 0 }
  const writes: unknown[] = []
  const controller = createPanelCloudController<AppearancePanelConfig>({
    getToken: () => 'demo',
    getUserId: () => 1,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: async () => ({ code: 0, data: { panel: initial } }),
    pushCloudConfig: async (panel, _current, change) => {
      writes.push({ panel, change })
      if (writes.length === 2)
        return { code: 0, data: { panel: { ...panel, iconTextIconHideTitle: false } } }
      return { code: 0, data: { panel } }
    },
  })
  await controller.loadFromCloud()
  const before = structuredClone(controller.state.panelConfig)
  const scopes = { wallpaper: false, cardStyle: false, iconStyle: true }
  controller.applyPreset('midnight-prism', scopes)
  const undo = controller.captureStyleUndo(before, presetFields('midnight-prism', scopes))
  assert.equal((await controller.saveToCloud()).ok, true)
  controller.state.panelConfig.cardBlur = 19
  assert.equal(controller.restoreStyles(before, undo), true)
  assert.equal((await controller.saveToCloud()).ok, false)
  assert.equal(controller.state.panelSaveState, 'failed')
  assert.equal((await controller.saveToCloud()).ok, true)
  assert.deepEqual(writes[2], writes[1])
  assert.equal(controller.state.panelConfig.cardBlur, 19)
  assert.equal(controller.state.panelConfig.iconMonochrome, undefined)
})

test('style reset changes only listed appearance fields and preserves sparse legacy settings on the wire', async () => {
  const keep = {
    maxWidth: '090',
    maxWidthUnit: '%',
    marginX: 0,
    marginTop: null,
    marginBottom: 14,
    layoutMode: 'dock',
    logoText: '',
    logoImageSrc: '/logo.svg',
    footerHtml: '<div>footer</div>',
    clockShowSecond: true,
    clockColor: null,
    systemMonitorShow: true,
    systemMonitorShowTitle: false,
    systemMonitorPublicVisitModeShow: true,
    searchBoxShow: true,
    searchBoxSearchIcon: false,
    netModeChangeButtonShow: false,
    networkMode: 0,
    iconTextInfoHideDescription: true,
    iconTextIconHideTitle: true,
    extra: { fields: [false, null, 0, ''] },
  }
  for (const preserved of [keep, { maxWidth: null, marginX: 0 }, { maxWidth: '', marginBottom: null }, { maxWidth: 0, maxWidthUnit: 'px' }]) {
    const raw = { ...preserved, backgroundImageSrc: '/other.svg', iconMonochrome: true, cardBlur: 13 }
    let written: AppearancePanelConfig | undefined
    const controller = createPanelCloudController({
      getToken: () => 'demo',
      getUserId: () => 1,
      createDefaultConfig: createDefaultTestConfig,
      fetchCloudConfig: async () => ({ code: 0, data: { panel: raw } }),
      pushCloudConfig: async (panel) => {
        written = JSON.parse(JSON.stringify(panel))
        return { code: 0 }
      },
    })
    await controller.loadFromCloud()
    const before = structuredClone(controller.state.panelConfig)
    assert.equal(controller.resetToDefaults(), true)
    assert.equal((await controller.saveToCloud()).ok, true)
    assert.ok(written)
    const allowed = new Set([
      'backgroundImageSrc', 'backgroundBlur', 'backgroundMaskNumber', 'wallpaperTone',
      'cardSurface', 'cardBackgroundColor', 'cardBorderColor', 'cardBlur', 'cardBorderRadius', 'cardAccentColor',
      'iconStyle', 'iconBadgeStyle', 'iconMonochrome', 'iconTextColor',
    ])
    const other = (obj: object) => Object.fromEntries(Object.entries(obj).filter(([key]) => !allowed.has(key)))
    assert.deepEqual(other(controller.state.panelConfig), other(before))
    assert.deepEqual(other(written), preserved)
    for (const field of allowed) {
      assert.equal(controller.state.panelConfig[field], createDefaultTestConfig()[field], field)
      assert.equal(written[field], createDefaultTestConfig()[field], field)
    }
  }
})

test('style reset and its retry keep failed layout drafts out of both the server and local cache', async () => {
  const writes: AppearancePanelConfig[] = []
  const cached: AppearancePanelConfig[] = []
  const controller = createPanelCloudController({
    getToken: () => 'demo',
    getUserId: () => 1,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: async () => ({ code: 0, data: { panel: { logoText: 'Loaded', cardBlur: 17 } } }),
    pushCloudConfig: async (panel) => {
      writes.push(panel)
      return { code: [0, -1, 1200, 0, 1200, 0, 0][writes.length - 1] }
    },
    onRecordState: panel => cached.push(panel),
  })
  await controller.loadFromCloud()
  const draft = controller.state.panelConfig
  draft.logoText = 'Confirmed'
  const saving = controller.saveToCloud()
  assert.equal(controller.resetToDefaults(), false)
  assert.equal((await saving).ok, true)

  draft.logoText = 'Draft'
  draft.footerHtml = 'Not saved'
  assert.equal((await controller.saveToCloud()).ok, false)
  assert.equal(controller.resetToDefaults(), true)
  assert.equal((await controller.saveToCloud()).ok, false)
  assert.equal(controller.state.panelSaveState, 'failed')
  assert.equal((await controller.saveToCloud()).ok, true)
  assert.deepEqual(writes[2], writes[3])
  for (const entry of [writes[3], cached.at(-1)]) {
    assert.equal(entry.logoText, 'Confirmed')
    assert.equal(entry.footerHtml, undefined)
    assert.equal(entry.cardBlur, createDefaultTestConfig().cardBlur)
  }
  assert.equal(controller.state.panelConfig.logoText, 'Draft')
  assert.equal(controller.state.panelConfig.footerHtml, 'Not saved')
  assert.equal(shouldAutoSavePanelConfig(controller.state.panelConfig, controller.state.lastSyncedPanelJson), true)

  assert.equal(controller.restoreStyles({ ...draft, logoText: 'Previous draft' }), true)
  assert.equal((await controller.saveToCloud()).ok, false)
  assert.equal((await controller.saveToCloud()).ok, true)
  assert.deepEqual(writes[4], writes[5])
  assert.equal(writes[5].cardBlur, 17)
  assert.equal(writes[5].logoText, 'Confirmed')
  assert.equal(writes[5].footerHtml, undefined)
  assert.equal(controller.state.panelConfig.logoText, 'Draft')
  assert.equal(controller.state.panelConfig.footerHtml, 'Not saved')
  assert.equal(shouldAutoSavePanelConfig(controller.state.panelConfig, controller.state.lastSyncedPanelJson), true)

  assert.equal((await controller.saveToCloud()).ok, true)
  assert.equal(writes[6].logoText, 'Draft')
  assert.equal(writes[6].footerHtml, 'Not saved')
  assert.equal(shouldAutoSavePanelConfig(controller.state.panelConfig, controller.state.lastSyncedPanelJson), false)
})

test('reset confirms the exact style patch, adopts new layout and then edits only the requested field', async () => {
  const original = { cardBlur: 7, logoText: 'old', maxWidth: 1200 }
  const mutations: string[][] = []
  const controller = createPanelCloudController<AppearancePanelConfig>({
    getToken: () => 'demo',
    getUserId: () => 1,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: async () => ({ code: 0, data: { panel: original } }),
    pushCloudConfig: async (panel, _current, change) => {
      mutations.push(change.panelFields)
      if (change.stylesOnly) {
        assert.deepEqual(change.panelBase, original)
        assert.equal(change.panelFields.length, 14)
        assert.ok(!change.panelFields.includes('maxWidth'))
        return { code: 0, data: { panel: { ...panel, logoText: 'new', maxWidth: 1350 } } }
      }
      assert.equal(change.panelBase?.maxWidth, 1350)
      return { code: 0, data: { panel } }
    },
  })
  await controller.loadFromCloud()
  assert.equal(controller.resetToDefaults(), true)
  assert.equal((await controller.saveToCloud()).ok, true)
  assert.equal(controller.state.panelConfig.logoText, 'new')
  controller.state.panelConfig.cardBlur = 11
  assert.equal((await controller.saveToCloud()).ok, true)
  assert.deepEqual(mutations[1], ['cardBlur'])
})

test('a queued revert uses the committed baseline and rejects a mismatched success reply', async () => {
  const first = deferred<{ code: number; data: { panel: AppearancePanelConfig } }>()
  const sent = deferred<boolean>()
  const bases: Array<string | undefined> = []
  const controller = createPanelCloudController<AppearancePanelConfig>({
    getToken: () => 'demo',
    getUserId: () => 1,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: async () => ({ code: 0, data: { panel: { logoText: 'initial' } } }),
    pushCloudConfig: async (panel, _current, change) => {
      bases.push(change.panelBase?.logoText)
      assert.deepEqual(change.panelFields, ['logoText'])
      if (bases.length === 1) {
        sent.resolve(true)
        return first.promise
      }
      return { code: 0, data: { panel: { ...panel, logoText: bases.length === 2 ? 'wrong' : 'initial' } } }
    },
  })
  await controller.loadFromCloud()
  controller.state.panelConfig.logoText = 'intermediate'
  const previous = controller.saveToCloud()
  await sent.promise
  const ack = structuredClone(controller.state.panelConfig)
  controller.state.panelConfig.logoText = 'initial'
  const queued = controller.saveToCloud()
  first.resolve({ code: 0, data: { panel: ack } })
  assert.equal((await previous).stale, true)
  assert.equal((await queued).ok, false)
  assert.equal(controller.state.panelSaveState, 'failed')
  assert.equal((await controller.saveToCloud()).ok, true)
  assert.deepEqual(bases, ['initial', 'intermediate', 'intermediate'])
})

test('an explicitly selected unchanged preset still checks its scope against the remote panel', async () => {
  const scopes = { wallpaper: true, cardStyle: false, iconStyle: false }
  const initial = applyAppearancePreset(createDefaultTestConfig(), 'midnight-prism')
  let count = 0
  const controller = createPanelCloudController<AppearancePanelConfig>({
    getToken: () => 'demo',
    getUserId: () => 1,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: async () => ({ code: 0, data: { panel: initial } }),
    pushCloudConfig: async (panel, _current, change) => {
      assert.deepEqual(change.panelFields.sort(), Object.keys(APPEARANCE_PRESETS['midnight-prism'].wallpaper).sort())
      count++
      return { code: 0, data: { panel: { ...panel, wallpaperTone: 'light' } } }
    },
  })
  await controller.loadFromCloud()
  controller.startPreview('midnight-prism', scopes)
  assert.equal((await controller.savePreview('midnight-prism', scopes)).ok, false)
  controller.cancelPreview()
  controller.applyPreset('midnight-prism', scopes)
  assert.equal((await controller.saveToCloud()).ok, false)
  assert.equal(count, 2)
})

test('the first creation records matching defaults for a queued edit but never adopts an unseen value for undo', async () => {
  const gate = deferred<boolean>()
  const sent = deferred<boolean>()
  const initial = { ...createDefaultTestConfig(), footerHtml: 'start', wallpaperTone: 'dark' as const }
  let writes = 0
  const controller = createPanelCloudController<AppearancePanelConfig>({
    getToken: () => 'demo',
    getUserId: () => 1,
    createDefaultConfig: () => initial,
    fetchCloudConfig: async () => ({ code: 1202 }),
    pushCloudConfig: async (panel, _current, change) => {
      writes++
      if (writes === 1) {
        sent.resolve(true)
        await gate.promise
      }
      else {
        assert.equal(change.panelBase?.footerHtml, 'start')
        assert.deepEqual(change.panelFields, ['footerHtml'])
      }
      return { code: 0, data: { panel: { ...panel, wallpaperTone: 'light' } } }
    },
  })
  await controller.loadFromCloud()
  controller.state.panelConfig.logoText = 'first'
  const first = controller.saveToCloud()
  await sent.promise
  controller.state.panelConfig.footerHtml = 'next'
  const second = controller.saveToCloud()
  gate.resolve(true)
  await first
  assert.equal((await second).ok, true)
  assert.equal(controller.state.panelConfig.wallpaperTone, 'dark')
  assert.equal(writes, 2)
})

test('preview blocks pending autosaves, keeps a prior draft, and commits only after acknowledgement', async () => {
  let writes = 0
  let records = 0
  const controller = createPanelCloudController({
    getToken: () => 'demo',
    getUserId: () => 1,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: async () => ({ code: 1202 }),
    pushCloudConfig: async () => ({ code: ++writes === 1 ? 1200 : 0 }),
    onRecordState: () => { records++ },
  })
  await controller.loadFromCloud()
  const draft = { ...controller.state.panelConfig, logoText: 'Draft' }
  controller.setPanelConfig(draft)
  const before = controller.state.lastSyncedPanelJson
  const queued = controller.saveToCloud()
  controller.startPreview('ocean-glass')
  await queued
  assert.equal((await controller.saveToCloud()).blocked, true)
  controller.updatePreviewScopes({ cardStyle: false })
  controller.cancelPreview()
  assert.equal(writes, 0)
  assert.equal(records, 1)
  assert.deepEqual(controller.state.panelConfig, draft)
  assert.equal(controller.state.lastSyncedPanelJson, before)
  const pending = controller.saveToCloud()
  controller.startPreview('ocean-glass')
  controller.cancelPreview()
  await pending
  assert.equal(writes, 0)
  controller.startPreview('ocean-glass')
  assert.equal((await controller.savePreview('ocean-glass')).ok, false)
  assert.deepEqual(controller.state.panelConfig, draft)
  assert.equal(controller.state.previewPresetId, 'ocean-glass')
  assert.equal(controller.state.lastSyncedPanelJson, before)
  assert.equal(records, 1)
  assert.equal((await controller.savePreview('ocean-glass')).ok, true)
  assert.equal(controller.state.previewPresetId, null)
  assert.equal(controller.state.panelConfig.logoText, 'Draft')
  assert.equal(controller.state.panelConfig.backgroundImageSrc, APPEARANCE_PRESETS['ocean-glass'].wallpaper.backgroundImageSrc)
  assert.equal(records, 2)
})

test('malformed panel loads, wrong owners and general failures do not unlock writes', async () => {
  for (const response of [
    { code: 0 },
    { code: 0, data: { panel: null } },
    { code: 0, data: { panel: [] } },
    { code: 0, data: { userId: 2, panel: {} } },
    { code: -1, msg: 'Server error' },
  ]) {
    const controller = createPanelCloudController({
      getToken: () => 'demo',
      getUserId: () => 1,
      createDefaultConfig: createDefaultTestConfig,
      fetchCloudConfig: async () => response,
      pushCloudConfig: async () => ({ code: 0 }),
    })
    assert.equal((await controller.loadFromCloud()).ok, false)
    assert.equal((await controller.saveToCloud()).blocked, true)
  }
})

test('failed saves remain retryable after leaving settings and never persist unconfirmed drafts', async () => {
  const replies = [new Error('offline'), new Error('timeout'), { code: -1 }, { code: 1200 }, {}, { code: 0 }]
  let records = 0
  const controller = createPanelCloudController({
    getToken: () => 'demo',
    getUserId: () => 1,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: async () => ({ code: 1202 }),
    pushCloudConfig: async () => {
      const reply = replies.shift()
      if (reply instanceof Error)
        throw reply
      return reply
    },
    onRecordState: () => { records++ },
  })
  await controller.loadFromCloud()
  const before = controller.state.lastSyncedPanelJson
  controller.setWallpaper('/draft.svg')
  while (replies.length > 1) {
    assert.equal((await controller.saveToCloud()).ok, false)
    assert.equal(controller.state.panelSaveState, 'failed')
    assert.equal(controller.state.panelConfig.backgroundImageSrc, '/draft.svg')
    assert.equal(controller.state.lastSyncedPanelJson, before)
    assert.equal(records, 1)
  }
  assert.equal((await controller.saveToCloud()).ok, true)
  assert.equal(controller.state.panelSaveState, 'idle')
  assert.equal(records, 2)
})

test('a revoked home session blocks queued writes and late replies even before the local token changes', async () => {
  let active = true
  let writes = 0
  let records = 0
  const pending = deferred<{ code: number }>()
  const controller = createPanelCloudController({
    getToken: () => 'demo',
    getUserId: () => 1,
    getSessionGuard: () => () => active,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: async () => ({ code: 1202 }),
    pushCloudConfig: async () => {
      writes++
      return pending.promise
    },
    onRecordState: () => { records++ },
  })
  await controller.loadFromCloud()
  const before = controller.state.lastSyncedPanelJson
  controller.setWallpaper('/first.svg')
  const sent = controller.saveToCloud()
  await Promise.resolve()
  controller.setWallpaper('/second.svg')
  const queued = controller.saveToCloud()
  active = false
  pending.resolve({ code: 0 })
  assert.equal((await sent).stale, true)
  assert.equal((await queued).stale, true)
  assert.equal((await controller.saveToCloud()).blocked, true)
  assert.equal(controller.state.lastSyncedPanelJson, before)
  assert.equal(writes, 1)
  assert.equal(records, 1)
})

test('late success cannot confirm a newer draft or authorize the next login', async () => {
  let token = 'first'
  const pending = deferred<{ code: number }>()
  const controller = createPanelCloudController({
    getToken: () => token,
    getUserId: () => 1,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: async () => ({ code: 1202 }),
    pushCloudConfig: () => pending.promise,
  })
  await controller.loadFromCloud()
  controller.state.panelConfig.logoText = 'Edited'
  const saving = controller.saveToCloud()
  await Promise.resolve()
  controller.state.panelConfig.logoText = 'Leon Panel'
  pending.resolve({ code: 0 })
  assert.equal((await saving).stale, true)
  assert.equal(shouldAutoSavePanelConfig(controller.state.panelConfig, controller.state.lastSyncedPanelJson), true)
  token = 'second'
  assert.equal((await controller.saveToCloud()).blocked, true)
})

test('loading gate blocks preset apply, wallpaper changes, and saves while initial GET is pending, and guest mode stays read-only', async () => {
  let token = 'token-user-1'
  let userId: number | null = 1
  const pendingGet = deferred<PanelCloudResponse<AppearancePanelConfig>>()
  const pushedPayloads: AppearancePanelConfig[] = []

  const controller = createPanelCloudController<AppearancePanelConfig>({
    getToken: () => token,
    getUserId: () => userId,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: () => pendingGet.promise,
    pushCloudConfig: async (panel) => {
      pushedPayloads.push(panel)
      return { code: 0 }
    },
  })

  // Before load starts ('idle'), editing and saving are blocked
  assert.equal(controller.canEdit(), false)
  assert.equal(controller.applyPreset('mist-paper', { wallpaper: true, cardStyle: false, iconStyle: false }), false)
  const blockedIdleSave = await controller.saveToCloud()
  assert.equal(blockedIdleSave.ok, false)
  assert.equal(blockedIdleSave.blocked, true)
  assert.equal(pushedPayloads.length, 0)

  // Start initial GET ('loading'): all mutations and saves must be rejected
  const loadPromise = controller.loadFromCloud()
  assert.equal(controller.state.cloudConfigState, 'loading')
  assert.equal(controller.canEdit(), false)
  assert.equal(controller.startPreview('ocean-glass'), false)
  assert.equal(controller.applyPreset('mist-paper', { wallpaper: true, cardStyle: false, iconStyle: false }), false)
  assert.equal(controller.setWallpaper('/uploads/early.webp'), false)
  const blockedLoadingSave = await controller.saveToCloud()
  assert.equal(blockedLoadingSave.ok, false)
  assert.equal(blockedLoadingSave.blocked, true)
  assert.equal(pushedPayloads.length, 0)

  // Resolve initial GET with user's rich cloud configuration (default surface + legacy custom #000000 text)
  pendingGet.resolve({
    code: 0,
    data: {
      panel: {
        logoText: 'My Private Cloud',
        searchBoxShow: true,
        cardSurface: 'default',
        cardBlur: 0,
        backgroundImageSrc: '/uploads/original-bg.webp',
        iconTextColor: '#000000',
        maxWidthUnit: 'px',
      },
    },
  })
  const loadRes = await loadPromise
  assert.equal(loadRes.ok, true)
  assert.equal(controller.state.cloudConfigState, 'ready')
  assert.equal(controller.canEdit(), true)
  assert.equal(controller.state.panelConfig.logoText, 'My Private Cloud')
  assert.equal(controller.state.panelConfig.searchBoxShow, true)
  // Legacy config without wallpaperTone keeps undefined through store's activePanelConfig -> AppIcon renders #000000!
  const activeConfig = normalizePanelAppearance(controller.state.panelConfig)
  assert.equal(activeConfig.wallpaperTone, undefined)
  assert.equal(resolveSmallTitleColor(activeConfig), '#000000')
  assert.equal(resolveCardAppearance(activeConfig, { backgroundColor: LEGACY_DEFAULT_CARD_BG }).textColor, '#000000')

  // Applying wallpaper-only preset now preserves all non-wallpaper cloud fields!
  assert.equal(controller.applyPreset('mist-paper', { wallpaper: true, cardStyle: false, iconStyle: false }), true)
  const saveRes = await controller.saveToCloud()
  assert.equal(saveRes.ok, true)
  assert.equal(pushedPayloads.length, 1)
  assert.equal(pushedPayloads[0].backgroundImageSrc, '/assets/wallpapers/mist-paper.svg')
  assert.equal(pushedPayloads[0].wallpaperTone, 'light')
  assert.equal(pushedPayloads[0].logoText, 'My Private Cloud')
  assert.equal(pushedPayloads[0].searchBoxShow, true)
  assert.equal(pushedPayloads[0].cardSurface, 'default')

  // Guest mode (empty token) is strictly read-only even if state was ready
  token = ''
  userId = null
  assert.equal(controller.canEdit(), false)
  assert.equal(controller.applyPreset('ocean-glass'), false)
  assert.equal(controller.setWallpaper('/uploads/guest.webp'), false)
  const guestSave = await controller.saveToCloud()
  assert.equal(guestSave.ok, false)
  assert.equal(guestSave.blocked, true)
  assert.equal(pushedPayloads.length, 1)
})

test('explicit record-not-found unlocks editing with default config, while transient GET errors keep previous config and unlock after retry', async () => {
  const token = 'token-user-2'
  let nextGetResponse: () => Promise<PanelCloudResponse<AppearancePanelConfig>> = async () => ({
    code: 1202,
    msg: 'No data record found',
  })
  const pushedPayloads: AppearancePanelConfig[] = []

  const controller = createPanelCloudController<AppearancePanelConfig>({
    getToken: () => token,
    getUserId: () => 2,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: () => nextGetResponse(),
    pushCloudConfig: async (panel) => {
      pushedPayloads.push(panel)
      return { code: 0 }
    },
  })

  // 1. Explicit no-record response (code 1202) marks ready with defaults
  const firstLoad = await controller.loadFromCloud()
  assert.equal(firstLoad.ok, true)
  assert.equal(controller.state.cloudConfigState, 'ready')
  assert.equal(controller.canEdit(), true)

  // User customizes logoText in this valid session
  controller.setPanelConfig({
    ...controller.state.panelConfig,
    logoText: 'Keep Me On Error',
  })

  // 2. Subsequent cloud refresh fails with database error (code 1200) -> enters 'error', keeps existing valid config, blocks saves
  nextGetResponse = async () => ({
    code: 1200,
    msg: 'Server error[Database error]',
  })
  const failedLoad = await controller.loadFromCloud()
  assert.equal(failedLoad.ok, false)
  assert.equal(controller.state.cloudConfigState, 'error')
  assert.equal(controller.canEdit(), false)
  assert.equal(controller.state.panelConfig.logoText, 'Keep Me On Error')
  assert.equal(controller.applyPreset('ocean-glass'), false)
  const blockedSave = await controller.saveToCloud()
  assert.equal(blockedSave.ok, false)
  assert.equal(blockedSave.blocked, true)

  // 3. Network exception also stays in 'error' and blocks writes
  nextGetResponse = async () => {
    throw new Error('network down')
  }
  const networkFailedLoad = await controller.loadFromCloud()
  assert.equal(networkFailedLoad.ok, false)
  assert.equal(controller.state.cloudConfigState, 'error')
  assert.equal(controller.canEdit(), false)
  assert.equal(controller.state.panelConfig.logoText, 'Keep Me On Error')

  // 4. Retry succeeds -> unlocks editing and saving
  nextGetResponse = async () => ({
    code: 0,
    data: {
      panel: {
        logoText: 'Restored From Server',
        maxWidthUnit: 'px',
      },
    },
  })
  const retriedLoad = await controller.loadFromCloud()
  assert.equal(retriedLoad.ok, true)
  assert.equal(controller.state.cloudConfigState, 'ready')
  assert.equal(controller.canEdit(), true)
  assert.equal(controller.state.panelConfig.logoText, 'Restored From Server')
})

test('failed save retains dirty state for retry and only updates lastSyncedPanelJson on success', async () => {
  let shouldFailSave = true
  const pushedPayloads: AppearancePanelConfig[] = []

  const controller = createPanelCloudController<AppearancePanelConfig>({
    getToken: () => 'token-user-3',
    getUserId: () => 3,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: async () => ({ code: 1202 }),
    pushCloudConfig: async (panel) => {
      pushedPayloads.push(panel)
      if (shouldFailSave)
        return { code: 1200, msg: 'Database error' }
      return { code: 0 }
    },
  })

  await controller.loadFromCloud()
  const initialSynced = controller.state.lastSyncedPanelJson
  assert.equal(shouldAutoSavePanelConfig(controller.state.panelConfig, controller.state.lastSyncedPanelJson), false)

  // Apply preset -> config is now dirty compared to lastSyncedPanelJson
  assert.equal(controller.applyPreset('ocean-glass'), true)
  assert.equal(shouldAutoSavePanelConfig(controller.state.panelConfig, controller.state.lastSyncedPanelJson), true)

  // First save fails -> lastSyncedPanelJson must NOT advance, config remains dirty for retry
  const failedSave = await controller.saveToCloud()
  assert.equal(failedSave.ok, false)
  assert.equal(failedSave.msg, 'Database error')
  assert.equal(controller.state.lastSyncedPanelJson, initialSynced)
  assert.equal(shouldAutoSavePanelConfig(controller.state.panelConfig, controller.state.lastSyncedPanelJson), true)

  // Retry save succeeds -> lastSyncedPanelJson advances and config is no longer dirty
  shouldFailSave = false
  const retrySave = await controller.saveToCloud()
  assert.equal(retrySave.ok, true)
  assert.notEqual(controller.state.lastSyncedPanelJson, initialSynced)
  assert.equal(shouldAutoSavePanelConfig(controller.state.panelConfig, controller.state.lastSyncedPanelJson), false)
  assert.equal(pushedPayloads.length, 2)
})

test('rapid consecutive saves serialize in order, skip superseded writes, and account switch invalidates in-flight GET and SET responses', async () => {
  let token = 'token-account-a'
  let userId: number | null = 10
  const firstSave = deferred<{ code: number; msg?: string }>()
  const secondSave = deferred<{ code: number; msg?: string }>()
  const pushedPayloads: Array<{ token: string; logoText?: string }> = []
  let saveCallCount = 0

  const pendingGetA = deferred<PanelCloudResponse<AppearancePanelConfig>>()
  const pendingGetB = deferred<PanelCloudResponse<AppearancePanelConfig>>()
  let getCallCount = 0

  const controller = createPanelCloudController<AppearancePanelConfig>({
    getToken: () => token,
    getUserId: () => userId,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: () => {
      getCallCount++
      return getCallCount === 1 ? pendingGetA.promise : pendingGetB.promise
    },
    pushCloudConfig: (panel) => {
      saveCallCount++
      pushedPayloads.push({ token, logoText: panel.logoText })
      return saveCallCount === 1 ? firstSave.promise : secondSave.promise
    },
  })

  // Hydrate account A
  const loadA = controller.loadFromCloud()
  pendingGetA.resolve({ code: 0, data: { panel: { logoText: 'Account A Initial', maxWidthUnit: 'px' } } })
  await loadA
  assert.equal(controller.canEdit(), true)

  // Rapid consecutive edits A1 then A2 while A1 save is in-flight
  controller.setPanelConfig({ ...controller.state.panelConfig, logoText: 'Edit 1' })
  const save1Promise = controller.saveToCloud()

  controller.setPanelConfig({ ...controller.state.panelConfig, logoText: 'Edit 2 (Final)' })
  const save2Promise = controller.saveToCloud()

  // Resolve first in-flight HTTP request
  firstSave.resolve({ code: 0 })
  const res1 = await save1Promise
  // save1 was superseded by save2 before it finished
  assert.equal(res1.ok, false)
  assert.equal(res1.stale, true)

  // Resolve second save
  secondSave.resolve({ code: 0 })
  const res2 = await save2Promise
  assert.equal(res2.ok, true)
  assert.equal(pushedPayloads[pushedPayloads.length - 1].logoText, 'Edit 2 (Final)')
  assert.equal(shouldAutoSavePanelConfig(controller.state.panelConfig, controller.state.lastSyncedPanelJson), false)

  // Now test account switch while an old GET or SET is in flight
  const staleGetA = deferred<PanelCloudResponse<AppearancePanelConfig>>()
  let capturedGetSessionCurrent: (() => boolean) | undefined
  let getUserIdCalledAtConstruction = false
  const controllerSwitch = createPanelCloudController<AppearancePanelConfig>({
    getToken: () => token,
    getUserId: () => {
      getUserIdCalledAtConstruction = true
      return userId
    },
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: (sessionCurrent) => {
      capturedGetSessionCurrent = sessionCurrent
      return staleGetA.promise
    },
    pushCloudConfig: async () => ({ code: 0 }),
  })
  // Controller construction must be lazy and never invoke getUserId/Pinia before an action runs
  assert.equal(getUserIdCalledAtConstruction, false)

  const inFlightLoadA = controllerSwitch.loadFromCloud()
  assert.equal(controllerSwitch.state.cloudConfigState, 'loading')
  assert.equal(capturedGetSessionCurrent?.(), true)

  // Switch to Account B immediately
  token = 'token-account-b'
  userId = 20
  controllerSwitch.clearForAccountSwitch()
  assert.equal(controllerSwitch.state.cloudConfigState, 'idle')
  assert.equal(controllerSwitch.canEdit(), false)
  // sessionCurrent callback passed to the request layer must immediately report false so late 1000/1001 will not clear Account B session
  assert.equal(capturedGetSessionCurrent?.(), false)

  // Late response from Account A arrives -> must be ignored as stale and not unlock or overwrite Account B
  staleGetA.resolve({
    code: 0,
    data: { panel: { logoText: 'Leaked From Account A', maxWidthUnit: 'px' } },
  })
  const staleLoadResult = await inFlightLoadA
  assert.equal(staleLoadResult.ok, false)
  assert.equal(staleLoadResult.stale, true)
  assert.equal(controllerSwitch.state.cloudConfigState, 'idle')
  assert.equal(controllerSwitch.state.panelConfig.logoText, 'Leon Panel')
})

test('theme pack JSON export/import preserves non-appearance settings, supports layoutMode, and rejects unsafe inputs', () => {
  const bauhaus = applyAppearancePreset(legacyConfig(), 'bauhaus-grid', { iconStyle: true })
  const withDock = normalizePanelAppearance({ ...bauhaus, layoutMode: 'dock', iconMonochrome: true })
  const exported = exportThemePackJson(withDock, 'My Bauhaus Pack')

  const parsed = parseThemePackJson(exported)
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.equal(parsed.pack.name, 'My Bauhaus Pack')
    assert.equal(parsed.pack.appearance.cardSurface, 'bauhaus-grid')
    assert.equal(parsed.pack.appearance.layoutMode, 'dock')
    assert.equal(parsed.pack.appearance.iconMonochrome, true)
  }

  // Import onto a different user's config preserves their logoText and custom footerHtml
  const targetUser = normalizePanelAppearance({
    ...legacyConfig(),
    logoText: 'Keep My Title',
    footerHtml: '<div>Keep Footer</div>',
  })
  const applied = applyThemePackJson(targetUser, exported)
  assert.equal(applied.ok, true)
  if (applied.ok) {
    assert.equal(applied.config.logoText, 'Keep My Title')
    assert.equal(applied.config.footerHtml, '<div>Keep Footer</div>')
    assert.equal(applied.config.cardSurface, 'bauhaus-grid')
    assert.equal(applied.config.layoutMode, 'dock')
    assert.equal(applied.config.iconMonochrome, true)
  }

  // Reject malformed JSON and wrong schema
  assert.deepEqual(parseThemePackJson('{bad json'), { ok: false, error: 'json' })
  assert.deepEqual(parseThemePackJson(JSON.stringify({ schema: 'other', version: 1 })), { ok: false, error: 'schema' })

  // Unsafe javascript: wallpaper URL inside a valid schema is silently ignored
  const unsafeImport = parseThemePackJson(JSON.stringify({
    schema: 'leon-panel-theme',
    version: 1,
    name: 'Test',
    appearance: {
      backgroundImageSrc: 'javascript:alert(1)',
      cardSurface: 'blueprint-slate',
    },
  }))
  assert.equal(unsafeImport.ok, true)
  if (unsafeImport.ok) {
    assert.equal(unsafeImport.pack.appearance.backgroundImageSrc, undefined)
    assert.equal(unsafeImport.pack.appearance.cardSurface, 'blueprint-slate')
  }
})

test('icon badge background follows card surface tone and preserves WCAG contrast across all combinations', () => {
  // Specific regression: dark wallpaper + light bauhaus-grid card must use a light icon badge with dark foreground
  const darkWallLightBauhaus = normalizePanelAppearance({
    ...applyAppearancePreset(legacyConfig(), 'bauhaus-grid', {
      wallpaper: false,
      cardStyle: true,
      iconStyle: true,
    }),
    wallpaperTone: 'dark',
  })
  const theme = resolveHomepageThemeVars(darkWallLightBauhaus)
  assert.equal(theme.isLightCanvas, false)
  assert.equal(theme.isLightCard, true)
  assert.equal(theme.cssVars['--leon-icon-badge-bg'], '#f4f1ea')
  const badgeBg = resolveIconBadgeBackgroundColor(darkWallLightBauhaus, { backgroundColor: LEGACY_DEFAULT_CARD_BG })
  assert.equal(badgeBg, '#f4f1ea')
  const fg = resolveIconForegroundColor(badgeBg, theme.canvasFallback)
  assert.ok(contrastRatio(fg, badgeBg, theme.canvasFallback) >= 7, `expected high contrast on bauhaus badge, got ${contrastRatio(fg, badgeBg, theme.canvasFallback)}`)

  // Reverse regression: light wallpaper + dark mono-ink card must use a dark icon badge with light foreground
  const lightWallDarkMono = normalizePanelAppearance({
    ...applyAppearancePreset(legacyConfig(), 'mono-ink', {
      wallpaper: false,
      cardStyle: true,
      iconStyle: true,
    }),
    wallpaperTone: 'light',
  })
  const darkCardTheme = resolveHomepageThemeVars(lightWallDarkMono)
  assert.equal(darkCardTheme.isLightCanvas, true)
  assert.equal(darkCardTheme.isLightCard, false)
  assert.equal(darkCardTheme.cssVars['--leon-icon-badge-bg'], '#27272a')
  const darkBadgeBg = resolveIconBadgeBackgroundColor(lightWallDarkMono, { backgroundColor: LEGACY_DEFAULT_CARD_BG })
  const lightFg = resolveIconForegroundColor(darkBadgeBg, darkCardTheme.canvasFallback)
  assert.ok(contrastRatio(lightFg, darkBadgeBg, darkCardTheme.canvasFallback) >= 7)

  // Exhaustive matrix: every (wallpaper x cardStyle x iconStyle) keeps WCAG AA (>= 4.5) on both detail badge and small tile
  const choices: Array<'default' | (typeof APPEARANCE_PRESET_IDS)[number]> = [
    'default',
    ...APPEARANCE_PRESET_IDS,
  ]
  for (const w of choices) {
    for (const c of choices) {
      for (const i of choices) {
        let cfg = normalizePanelAppearance(legacyConfig())
        if (w !== 'default')
          cfg = applyAppearancePreset(cfg, w, { wallpaper: true, cardStyle: false, iconStyle: false })
        if (c !== 'default')
          cfg = applyAppearancePreset(cfg, c, { wallpaper: false, cardStyle: true, iconStyle: false })
        if (i !== 'default')
          cfg = applyAppearancePreset(cfg, i, { wallpaper: false, cardStyle: false, iconStyle: true })

        const resolvedTheme = resolveHomepageThemeVars(cfg)
        const infoBg = resolveIconBadgeBackgroundColor(cfg, { backgroundColor: LEGACY_DEFAULT_CARD_BG })
        const infoFg = resolveIconForegroundColor(infoBg, resolvedTheme.canvasFallback)
        const smallBg = resolveSmallIconBackgroundColor(cfg, { backgroundColor: LEGACY_DEFAULT_CARD_BG })
        const smallFg = resolveIconForegroundColor(smallBg, resolvedTheme.canvasFallback)
        const label = `w=${w},c=${c},i=${i}`

        assert.ok(
          contrastRatio(infoFg, infoBg, resolvedTheme.canvasFallback) >= 4.5,
          `${label} detail icon contrast too low on ${infoBg} with ${infoFg}`,
        )
        assert.ok(
          contrastRatio(smallFg, smallBg, resolvedTheme.canvasFallback) >= 4.5,
          `${label} small icon contrast too low on ${smallBg} with ${smallFg}`,
        )
        assert.ok(
          contrastRatio(resolvedTheme.controlTextColor, resolvedTheme.controlBackground, resolvedTheme.canvasFallback) >= 4.5,
          `${label} floating control contrast too low on ${resolvedTheme.controlBackground} with ${resolvedTheme.controlTextColor}`,
        )
      }
    }
  }
})

test('bauhaus badges, silent card ellipses, home safe area and AppStarter sprite icons stay intact', () => {
  const less = source('src/styles/leon-panel.less')
  assert.match(less, /\.leon-icon-badge-bauhaus\s*\{[^}]*background:\s*var\(--leon-icon-badge-bg/)
  assert.doesNotMatch(less, /\.leon-icon-badge-bauhaus\s*\{[^}]*--leon-canvas-fallback/)
  assert.match(less, /\.leon-icon-badge\.leon-icon-badge-bauhaus\s*\{[^}]*width:\s*50px;[^}]*height:\s*50px;/)
  assert.match(less, /\.app-icon-small-icon\.leon-icon-badge-bauhaus\s*\{[^}]*width:\s*70px;[^}]*height:\s*70px;/)
  assert.match(less, /\.app-icon-small-title[\s\S]*?text-overflow:\s*ellipsis;/)
  assert.match(less, /\.leon-home-content\s*\{[^}]*padding-bottom:\s*calc\(10px \+ env\(safe-area-inset-bottom\)\)/)
  assert.doesNotMatch(less, /data-destination/)

  const appIcon = source('src/views/home/components/AppIcon/index.vue')
  assert.match(appIcon, /resolveCardIconInk\(/)
  assert.match(appIcon, /:foreground-background="smallIconInk\.background"/)
  assert.doesNotMatch(appIcon, /:title=/)
  assert.equal(appIcon.match(/<NEllipsis :tooltip="false"/g)?.length, 2)

  const appStarter = source('src/views/home/components/AppStarter/index.vue')
  const iconMatches = [...appStarter.matchAll(/icon:\s*'([^']+)'/g)]
  assert.ok(iconMatches.length >= 11, `expected at least 11 AppStarter menu icons, found ${iconMatches.length}`)
  for (const [, rawIcon] of iconMatches) {
    const filename = `${rawIcon.replace(/:/g, '-')}.svg`
    assert.ok(
      existsSync(join(root, 'src/assets/svg-icons', filename)),
      `missing local SVG sprite file for AppStarter icon "${rawIcon}": src/assets/svg-icons/${filename}`,
    )
  }
})

test('built-in dark and light colorMode cleanly adapts light and dark presets without losing preset geometry', () => {
  const lightPresetIds = APPEARANCE_PRESET_IDS.filter(id => APPEARANCE_PRESETS[id].wallpaper.wallpaperTone === 'light')
  const darkPresetIds = APPEARANCE_PRESET_IDS.filter(id => APPEARANCE_PRESETS[id].wallpaper.wallpaperTone === 'dark')

  // Switching to Dark Mode while on any light preset must turn canvas, wallpaper, cards, search, and controls dark
  for (const id of lightPresetIds) {
    const cfg = applyAppearancePreset(legacyConfig(), id, { wallpaper: true })
    const darkResolved = resolveHomepageThemeVars(cfg, 'dark')
    const counterpart = APPEARANCE_PRESETS[PRESET_COUNTERPART_MAP[id]]

    assert.equal(darkResolved.isLightCanvas, false, `${id} should have dark canvas in dark mode`)
    assert.equal(darkResolved.isLightCard, false, `${id} should have dark cards in dark mode`)
    assert.equal(darkResolved.wallpaperSrc, counterpart.wallpaper.backgroundImageSrc)
    assert.equal(isLightColor(darkResolved.searchBackground, darkResolved.canvasFallback), false)
    assert.equal(isLightColor(darkResolved.controlBackground, darkResolved.canvasFallback), false)
    // Preset geometry & accent identity preserved
    assert.equal(darkResolved.card.borderRadius, APPEARANCE_PRESETS[id].cardStyle.cardBorderRadius)
    assert.equal(darkResolved.card.blur, APPEARANCE_PRESETS[id].cardStyle.cardBlur)
    assert.equal(darkResolved.card.accentColor, APPEARANCE_PRESETS[id].cardStyle.cardAccentColor)

    const card = resolveCardAppearance(cfg, { backgroundColor: LEGACY_DEFAULT_CARD_BG }, 'dark')
    assert.equal(card.isLightSurface, false)
    assert.ok(contrastRatio(card.textColor, card.backgroundColor, darkResolved.canvasFallback) >= 4.5)
    assert.ok(contrastRatio(card.secondaryTextColor, card.backgroundColor, darkResolved.canvasFallback) >= 4.5)
  }

  // Switching to Light Mode while on any dark preset (including default obsidian-slate) must turn homepage light
  for (const id of darkPresetIds) {
    const cfg = applyAppearancePreset(legacyConfig(), id, { wallpaper: true })
    const lightResolved = resolveHomepageThemeVars(cfg, 'light')
    const counterpart = APPEARANCE_PRESETS[PRESET_COUNTERPART_MAP[id]]

    assert.equal(lightResolved.isLightCanvas, true, `${id} should have light canvas in light mode`)
    assert.equal(lightResolved.isLightCard, true, `${id} should have light cards in light mode`)
    assert.equal(lightResolved.wallpaperSrc, counterpart.wallpaper.backgroundImageSrc)
    assert.equal(isLightColor(lightResolved.searchBackground, lightResolved.canvasFallback), true)
    assert.equal(isLightColor(lightResolved.controlBackground, lightResolved.canvasFallback), true)
    // Preset geometry & accent identity preserved
    assert.equal(lightResolved.card.borderRadius, APPEARANCE_PRESETS[id].cardStyle.cardBorderRadius)
    assert.equal(lightResolved.card.blur, APPEARANCE_PRESETS[id].cardStyle.cardBlur)
    assert.equal(lightResolved.card.accentColor, APPEARANCE_PRESETS[id].cardStyle.cardAccentColor)

    const card = resolveCardAppearance(cfg, { backgroundColor: LEGACY_DEFAULT_CARD_BG }, 'light')
    assert.equal(card.isLightSurface, true)
    assert.ok(contrastRatio(card.textColor, card.backgroundColor, lightResolved.canvasFallback) >= 4.5)
    assert.ok(contrastRatio(card.secondaryTextColor, card.backgroundColor, lightResolved.canvasFallback) >= 4.5)
  }

  // Midnight Graphite default mask (0.15) resets to counterpart Mist Paper mask (0) in light mode,
  // while an explicit user-customized mask (0.5) is preserved.
  const midnightDefault = applyAppearancePreset(legacyConfig(), 'midnight-graphite')
  assert.equal(resolveHomepageThemeVars(midnightDefault, 'light').wallpaperMaskColor, 'rgba(0,0,0,0)')
  const midnightCustomMask = { ...midnightDefault, backgroundMaskNumber: 0.5 }
  assert.equal(resolveHomepageThemeVars(midnightCustomMask, 'light').wallpaperMaskColor, 'rgba(0,0,0,0.5)')
})

test('custom wallpapers, custom card colors, and per-item colors remain intact and readable across Dark and Light modes', () => {
  // Custom bright photo wallpaper in Dark Mode: URL preserved, protective dark scrim added, white chrome text
  const customBrightPhoto = normalizePanelAppearance({
    ...applyAppearancePreset(legacyConfig(), 'alabaster-paper'),
    backgroundImageSrc: '/uploads/bright-beach.webp',
    backgroundMaskNumber: 0,
    wallpaperTone: 'light',
  })
  const brightInDark = resolveHomepageThemeVars(customBrightPhoto, 'dark')
  assert.equal(brightInDark.wallpaperSrc, '/uploads/bright-beach.webp')
  assert.equal(brightInDark.wallpaperMaskColor, 'rgba(9,11,16,0.64)')
  assert.equal(brightInDark.isLightCanvas, false)
  assert.equal(brightInDark.isLightCard, false)
  assert.equal(brightInDark.cssVars['--leon-chrome-text'], '#ffffff')
  // Pure white (#ffffff) worst-case custom wallpaper + dark scrim must meet true WCAG AA (>= 4.5:1)
  assert.ok(
    contrastRatio(brightInDark.cssVars['--leon-chrome-text'], brightInDark.wallpaperMaskColor, '#ffffff') >= 4.5,
    `expected >= 4.5:1 chrome contrast over #ffffff wallpaper, got ${contrastRatio(brightInDark.cssVars['--leon-chrome-text'], brightInDark.wallpaperMaskColor, '#ffffff')}`,
  )
  assert.ok(
    contrastRatio(resolveSmallTitleColor(customBrightPhoto, 'dark'), brightInDark.wallpaperMaskColor, '#ffffff') >= 4.5,
    'expected >= 4.5:1 small title contrast over #ffffff wallpaper',
  )
  assert.ok(
    contrastRatio(brightInDark.cssVars['--leon-chrome-muted'], brightInDark.wallpaperMaskColor, '#ffffff') >= 4.5,
    'expected >= 4.5:1 muted chrome contrast over #ffffff wallpaper',
  )
  assert.ok(contrastRatio(brightInDark.cssVars['--leon-chrome-muted'], 'rgba(148, 163, 184, 0.14)', brightInDark.wallpaperBackdrop) >= 4.5)
  const customLabel = { ...customBrightPhoto, iconTextColor: '#94a3b8' }
  assert.ok(contrastRatio(customLabel.iconTextColor, brightInDark.canvasFallback) >= 4.5)
  assert.ok(contrastRatio(resolveSmallTitleColor(customLabel, 'dark'), brightInDark.wallpaperBackdrop) >= 4.5)

  const translucentCard = { backgroundColor: 'rgba(119, 119, 119, 0.3)' }
  const card = resolveCardAppearance(customLabel, translucentCard, 'dark')
  const monitor = resolveMonitorCardAppearance(customLabel, { ...translucentCard, color: customLabel.iconTextColor }, 'dark')
  for (const text of [card.textColor, card.secondaryTextColor, monitor.textColor])
    assert.ok(contrastRatio(text, translucentCard.backgroundColor, brightInDark.wallpaperBackdrop) >= 4.5)

  const stronglyMaskedLightWallpaper = resolveHomepageThemeVars({ ...customBrightPhoto, backgroundMaskNumber: 0.9 }, 'light')
  for (const style of ['--leon-chrome-text', '--leon-chrome-muted'])
    assert.ok(contrastRatio(stronglyMaskedLightWallpaper.cssVars[style], stronglyMaskedLightWallpaper.wallpaperMaskColor, '#ffffff') >= 4.5)

  // Custom dark photo wallpaper in Light Mode: URL preserved, white chrome text stays readable over dark photo,
  // while cards, search bar, and controls adapt to Light Mode
  const customDarkPhoto = normalizePanelAppearance({
    ...legacyConfig(),
    backgroundImageSrc: '/uploads/night-sky.webp',
    wallpaperTone: 'dark',
  })
  const darkPhotoInLight = resolveHomepageThemeVars(customDarkPhoto, 'light')
  assert.equal(darkPhotoInLight.wallpaperSrc, '/uploads/night-sky.webp')
  assert.equal(darkPhotoInLight.isLightCanvas, false)
  assert.equal(darkPhotoInLight.isLightCard, true)
  assert.equal(darkPhotoInLight.cssVars['--leon-chrome-text'], '#ffffff')
  assert.equal(isLightColor(darkPhotoInLight.searchBackground, darkPhotoInLight.canvasFallback), true)
  assert.equal(isLightColor(darkPhotoInLight.controlBackground, darkPhotoInLight.canvasFallback), true)

  // Custom translucent light card background preserves alpha when adapted to Dark Mode
  const customCardAlpha = normalizePanelAppearance({
    ...applyAppearancePreset(legacyConfig(), 'alabaster-paper'),
    cardBackgroundColor: 'rgba(255, 240, 245, 0.72)',
  })
  const adaptedDark = resolveHomepageThemeVars(customCardAlpha, 'dark')
  assert.equal(adaptedDark.isLightCard, false)
  assert.match(adaptedDark.card.backgroundColor, /rgba\([^,]+,\s*[^,]+,\s*[^,]+,\s*0\.72\)/)

  // Per-item custom brand color stays intact while guaranteeing true WCAG AA (>= 4.5:1) text contrast
  const perItemCard = resolveCardAppearance(customBrightPhoto, { backgroundColor: '#18A058' }, 'dark')
  assert.equal(perItemCard.hasCustomBackground, true)
  assert.equal(perItemCard.backgroundColor, '#18A058')
  assert.ok(
    contrastRatio(perItemCard.textColor, '#18A058') >= 4.5,
    `expected >= 4.5:1 on #18A058, got ${contrastRatio(perItemCard.textColor, '#18A058')}`,
  )
  assert.ok(
    contrastRatio(perItemCard.secondaryTextColor, '#18A058') >= 4.5,
    `expected >= 4.5:1 secondary text on #18A058, got ${contrastRatio(perItemCard.secondaryTextColor, '#18A058')}`,
  )

  // Legacy config with custom bright wallpaper, unknown wallpaperTone, and explicit dark label (#000000)
  // must preserve #000000 small-icon labels in both Light and Dark modes instead of overwriting them
  // against an assumed dark canvasFallback.
  const legacyUnknownToneBrightBg = normalizePanelAppearance({
    ...legacyConfig(),
    backgroundImageSrc: '/uploads/my-bright-photo.jpg',
    iconTextColor: '#000000',
  })
  assert.equal(legacyUnknownToneBrightBg.wallpaperTone, undefined)
  assert.equal(resolveSmallTitleColor(legacyUnknownToneBrightBg, 'light'), '#000000')
  assert.equal(resolveSmallTitleColor(legacyUnknownToneBrightBg, 'dark'), '#000000')
  assert.equal(resolveCardAppearance(legacyUnknownToneBrightBg, { backgroundColor: LEGACY_DEFAULT_CARD_BG }, 'light').textColor, '#000000')
  assert.equal(resolveCardAppearance(legacyUnknownToneBrightBg, { backgroundColor: LEGACY_DEFAULT_CARD_BG }, 'dark').textColor, '#000000')

  // However, if a legacy default card adapts to Light Mode white surface while configured text is pale (#e2e8f0),
  // card text protection still prevents unreadable light-on-light text.
  const legacyPaleText = normalizePanelAppearance({
    ...legacyConfig(),
    backgroundImageSrc: '/uploads/custom-photo.jpg',
    iconTextColor: '#e2e8f0',
  })
  const adaptedLightCard = resolveCardAppearance(legacyPaleText, { backgroundColor: LEGACY_DEFAULT_CARD_BG }, 'light')
  assert.equal(adaptedLightCard.isLightSurface, true)
  assert.ok(contrastRatio(adaptedLightCard.textColor, adaptedLightCard.backgroundColor) >= 4.5)
})

test('external wallpaper URLs with built-in suffixes are never misclassified as built-in presets', () => {
  const externalUrl = 'https://example.com/assets/wallpapers/alabaster-paper.svg'
  assert.equal(findBuiltinWallpaperPresetId(externalUrl), null)
  assert.equal(findBuiltinWallpaperPresetId(externalUrl, 'https://panel.local'), null)
  assert.equal(findBuiltinWallpaperPresetId('//example.com/assets/wallpapers/alabaster-paper.svg', 'https://panel.local'), null)
  assert.equal(findBuiltinWallpaperPresetId('/uploads/assets/wallpapers/alabaster-paper.svg'), null)
  assert.equal(findBuiltinWallpaperPresetId('../assets/wallpapers/alabaster-paper.svg'), null)

  // Genuine built-in repo-relative, leading-slash, and same-origin URLs still match strictly
  assert.equal(findBuiltinWallpaperPresetId('/assets/wallpapers/alabaster-paper.svg'), 'alabaster-paper')
  assert.equal(findBuiltinWallpaperPresetId('assets/wallpapers/alabaster-paper.svg'), 'alabaster-paper')
  assert.equal(findBuiltinWallpaperPresetId('./assets/wallpapers/alabaster-paper.svg'), 'alabaster-paper')
  assert.equal(
    findBuiltinWallpaperPresetId('https://panel.local/assets/wallpapers/alabaster-paper.svg', 'https://panel.local'),
    'alabaster-paper',
  )
  assert.equal(
    findBuiltinWallpaperPresetId('https://panel.local/custom/assets/wallpapers/alabaster-paper.svg', 'https://panel.local'),
    null,
  )

  // Switching to Dark Mode with external URL must preserve the URL (NOT swap to Obsidian)
  const externalCfg = normalizePanelAppearance({
    ...applyAppearancePreset(legacyConfig(), 'alabaster-paper'),
    backgroundImageSrc: externalUrl,
    wallpaperTone: 'light',
  })
  const darkResolved = resolveHomepageThemeVars(externalCfg, 'dark')
  assert.equal(darkResolved.wallpaperSrc, externalUrl)
  assert.notEqual(darkResolved.wallpaperSrc, APPEARANCE_PRESETS['obsidian-slate'].wallpaper.backgroundImageSrc)
  assert.ok(contrastRatio(darkResolved.cssVars['--leon-chrome-text'], darkResolved.wallpaperMaskColor, '#ffffff') >= 4.5)
})

test('Alabaster with custom rgba(255,255,255,0.88) preserves custom alpha across Dark Mode directly, via ModuleConfig/cloud load, and via theme JSON import', () => {
  // 1. Direct config on Alabaster preset
  const alabasterCustomAlpha = normalizePanelAppearance({
    ...applyAppearancePreset(legacyConfig(), 'alabaster-paper'),
    cardBackgroundColor: 'rgba(255,255,255,0.88)',
  })
  const darkDirect = resolveHomepageThemeVars(alabasterCustomAlpha, 'dark')
  assert.equal(darkDirect.isLightCard, false)
  assert.notEqual(darkDirect.card.backgroundColor, '#14171f')
  assert.match(darkDirect.card.backgroundColor, /rgba\([^,]+,\s*[^,]+,\s*[^,]+,\s*0\.88\)/)
  assert.ok(contrastRatio(darkDirect.card.defaultTextColor, darkDirect.card.backgroundColor, darkDirect.canvasFallback) >= 4.5)

  // 2. Via legacy ModuleConfig / cloud load merged over Obsidian defaults
  const obsidianDefaults = applyAppearancePreset(legacyConfig(), 'obsidian-slate')
  const loadedFromCloud = mergeStoredPanelAppearance(obsidianDefaults, {
    cardSurface: 'alabaster-paper',
    cardBackgroundColor: 'rgba(255, 255, 255, 0.88)',
    backgroundImageSrc: '/assets/wallpapers/alabaster-paper.svg',
  })
  assert.equal(loadedFromCloud.cardSurface, 'alabaster-paper')
  assert.equal(loadedFromCloud.cardBackgroundColor, 'rgba(255, 255, 255, 0.88)')
  // Omitted border color adopts Alabaster's default rather than leaking Obsidian's border
  assert.equal(loadedFromCloud.cardBorderColor, APPEARANCE_PRESETS['alabaster-paper'].cardStyle.cardBorderColor)
  const darkAfterCloudLoad = resolveHomepageThemeVars(loadedFromCloud, 'dark')
  assert.equal(darkAfterCloudLoad.isLightCard, false)
  assert.match(darkAfterCloudLoad.card.backgroundColor, /rgba\([^,]+,\s*[^,]+,\s*[^,]+,\s*0\.88\)/)

  // 3. Via Theme JSON import onto an Obsidian user config
  const themeJson = JSON.stringify({
    schema: 'leon-panel-theme',
    version: 1,
    name: 'Translucent Alabaster',
    appearance: {
      cardSurface: 'alabaster-paper',
      cardBackgroundColor: 'rgba(255,255,255,0.88)',
      backgroundImageSrc: '/assets/wallpapers/alabaster-paper.svg',
      wallpaperTone: 'light',
    },
  })
  const imported = applyThemePackJson(obsidianDefaults, themeJson)
  assert.equal(imported.ok, true)
  if (imported.ok) {
    assert.equal(imported.config.cardSurface, 'alabaster-paper')
    assert.equal(imported.config.cardBackgroundColor, 'rgba(255,255,255,0.88)')
    const darkAfterImport = resolveHomepageThemeVars(imported.config, 'dark')
    assert.equal(darkAfterImport.isLightCard, false)
    assert.match(darkAfterImport.card.backgroundColor, /rgba\([^,]+,\s*[^,]+,\s*[^,]+,\s*0\.88\)/)
  }

  // 4. Conversely, genuine unmodified Alabaster (#ffffff) still cleanly switches to opaque Obsidian (#14171f)
  const unmodifiedAlabaster = applyAppearancePreset(legacyConfig(), 'alabaster-paper')
  assert.equal(resolveHomepageThemeVars(unmodifiedAlabaster, 'dark').card.backgroundColor, '#14171f')
  const nearOpaqueAlabaster = { ...unmodifiedAlabaster, cardBackgroundColor: 'rgba(255, 255, 255, 0.996)' }
  assert.equal(parseCssColor(resolveHomepageThemeVars(nearOpaqueAlabaster, 'dark').card.backgroundColor)?.a, 0.996)
})

test('stored legacy appearance keeps its original card and labels when no preset fields were saved', () => {
  const defaults = applyAppearancePreset(legacyConfig(), 'obsidian-slate')
  const loaded = mergeStoredPanelAppearance(defaults, { ...legacyConfig(), iconTextColor: '#000000' })
  assert.equal(loaded.backgroundImageSrc, legacyConfig().backgroundImageSrc)
  assert.equal(loaded.wallpaperTone, undefined)
  assert.equal(loaded.cardSurface, 'default')
  assert.equal(loaded.cardBackgroundColor, LEGACY_DEFAULT_CARD_BG)
  assert.equal(loaded.iconBadgeStyle, 'default')
  assert.equal(resolveSmallTitleColor(loaded, 'dark'), '#000000')
  assert.equal(mergePanelAppearanceWithDefaults(defaults, { iconTextColor: '#000000' }).cardSurface, 'obsidian-slate')
})

test('unmarked uploaded, URL, and imported wallpapers protect default text at either luminance extreme', () => {
  const defaults = { ...applyAppearancePreset(legacyConfig(), 'alabaster-paper'), iconTextColor: '#fff', backgroundMaskNumber: 0 }
  const whiteUrl = 'https://example.com/assets/wallpapers/alabaster-paper.svg'
  const imported = applyThemePackJson(defaults, JSON.stringify({
    schema: 'leon-panel-theme',
    version: 1,
    name: 'Unmarked wallpaper',
    appearance: { backgroundImageSrc: whiteUrl },
  }))
  assert.ok(imported.ok)
  const configs = [
    applyWallpaperSource(defaults, '/uploads/white.png'),
    applyWallpaperSource(defaults, whiteUrl),
    imported.config,
  ]
  for (const config of configs) {
    assert.equal(config.wallpaperTone, undefined)
    for (const mode of ['light', 'dark'] as const) {
      const theme = resolveHomepageThemeVars(config, mode)
      assert.equal(theme.wallpaperSrc, config.backgroundImageSrc)
      assert.ok(theme.wallpaperRange)
      const title = resolveSmallTitleColor(config, mode)
      for (const wallpaper of theme.wallpaperRange) {
        assert.ok(contrastRatio(theme.cssVars['--leon-chrome-text'], theme.cssVars['--leon-chrome-bg'] ?? wallpaper) >= 4.5)
        assert.ok(contrastRatio(theme.cssVars['--leon-chrome-muted'], theme.cssVars['--leon-chrome-bg'] ?? wallpaper) >= 4.5)
        assert.ok(contrastRatio(theme.cssVars['--leon-chrome-muted'], theme.cssVars['--leon-chrome-bg'] ?? 'rgba(148, 163, 184, 0.14)', wallpaper) >= 4.5)
        assert.ok(contrastRatio(title, resolveTextBackground(title, theme.wallpaperRange) ?? wallpaper) >= 4.5)
      }
      const legacy = mergeStoredPanelAppearance(defaults, { ...legacyConfig(), backgroundImageSrc: whiteUrl, iconTextColor: '#334155' })
      const customTitle = resolveSmallTitleColor(legacy, mode)
      assert.equal(customTitle, '#334155')
      assert.ok(contrastRatio(customTitle, resolveTextBackground(customTitle, theme.wallpaperRange) ?? '#000000') >= 4.5)
      const legacyTheme = resolveHomepageThemeVars(legacy, mode)
      for (const wallpaper of theme.wallpaperRange) {
        assert.ok(contrastRatio(legacyTheme.searchTextColor, legacyTheme.searchBackground, wallpaper) >= 4.5)
        assert.ok(contrastRatio(legacyTheme.cssVars['--leon-search-placeholder'], legacyTheme.searchBackground, wallpaper) >= 4.5)
        assert.ok(contrastRatio(legacyTheme.controlTextColor, legacyTheme.controlBackground, wallpaper) >= 4.5)
      }
    }
  }
})

test('translucent ordinary and legacy monitor cards protect text over both sides of mixed wallpaper', () => {
  const translucent = 'rgba(255, 255, 255, 0.3)'
  const config = {
    ...applyAppearancePreset(legacyConfig(), 'alabaster-paper'),
    backgroundImageSrc: 'https://example.com/mixed.png',
    iconTextColor: '#0f172a',
    cardBackgroundColor: translucent,
    iconBadgeStyle: 'default' as const,
  }
  const theme = resolveHomepageThemeVars(config, 'light')
  const darkWallpaper = '#000000'
  assert.ok(contrastRatio(config.iconTextColor, translucent, darkWallpaper) < 4.5)
  assert.ok(theme.wallpaperRange)

  for (const backgroundColor of [LEGACY_DEFAULT_CARD_BG, translucent]) {
    const card = resolveCardAppearance(config, { backgroundColor }, 'light')
    const monitor = resolveMonitorCardAppearance(config, { backgroundColor, color: config.iconTextColor }, 'light')
    assert.equal(card.backgroundColor, translucent)
    assert.equal(monitor.effectiveBackgroundColor, translucent)
    assert.equal(card.textColor, config.iconTextColor)
    assert.equal(monitor.textColor, config.iconTextColor)
    assert.ok(card.textBackground)
    assert.ok(monitor.textBackground)
    for (const wallpaper of theme.wallpaperRange) {
      assert.ok(contrastRatio(card.textColor, card.textBackground, wallpaper) >= 4.5)
      assert.ok(contrastRatio(card.secondaryTextColor, card.textBackground, wallpaper) >= 4.5)
      assert.ok(contrastRatio(monitor.textColor, monitor.textBackground, wallpaper) >= 4.5)
      for (const small of [false, true]) {
        const icon = resolveCardIconInk(theme, card, small)
        assert.ok(contrastRatio(icon.color, icon.background ?? translucent, wallpaper) >= 4.5)
      }
    }
  }

  const gray = resolveCardAppearance(config, { backgroundColor: '#777777' }, 'light')
  assert.equal(gray.backgroundColor, '#777777')
  assert.equal(gray.textColor, '#000000')
  assert.equal(gray.textBackground, undefined)
  assert.equal(resolveMonitorCardAppearance(config, { backgroundColor: '#777777', color: '#000000' }, 'light').textBackground, undefined)
})

test('mid-gray #777777 and every solid card color guarantee true WCAG AA (>= 4.5:1) contrast', () => {
  const obsidian = applyAppearancePreset(legacyConfig(), 'obsidian-slate')
  const alabaster = applyAppearancePreset(legacyConfig(), 'alabaster-paper')
  const legacy = { ...legacyConfig(), iconTextColor: '#e2e8f0' }

  // Per-item custom #777777 card in both dark and light presets
  for (const cfg of [obsidian, alabaster, legacy]) {
    for (const mode of ['dark', 'light'] as const) {
      const card = resolveCardAppearance(cfg, { backgroundColor: '#777777' }, mode)
      assert.equal(card.backgroundColor, '#777777')
      const primaryRatio = contrastRatio(card.textColor, '#777777')
      const secondaryRatio = contrastRatio(card.secondaryTextColor, '#777777')
      assert.ok(primaryRatio >= 4.5, `#777777 primary contrast too low (${primaryRatio.toFixed(2)} with ${card.textColor})`)
      assert.ok(secondaryRatio >= 4.5, `#777777 secondary contrast too low (${secondaryRatio.toFixed(2)} with ${card.secondaryTextColor})`)
    }
  }

  // Panel-wide #777777 card without colorMode override also guarantees >= 4.5:1
  const panelMidGray = normalizePanelAppearance({
    ...alabaster,
    cardBackgroundColor: '#777777',
  })
  const themeMidGray = resolveHomepageThemeVars(panelMidGray)
  assert.ok(contrastRatio(themeMidGray.card.defaultTextColor, '#777777') >= 4.5)
  assert.ok(contrastRatio(themeMidGray.card.secondaryTextColor, '#777777') >= 4.5)

  // Exhaustive grayscale sweep (0..255) through resolveAccessibleTextColor guarantees >= 4.5:1 on every single shade
  for (let v = 0; v <= 255; v++) {
    const hex = `#${v.toString(16).padStart(2, '0').repeat(3)}`
    const fg = resolveAccessibleTextColor(hex)
    const ratio = contrastRatio(fg, hex)
    assert.ok(ratio >= 4.5, `grayscale ${hex} picked ${fg} with insufficient contrast ${ratio.toFixed(3)}`)
  }
})

test('SystemMonitor cards resolve readable WCAG AA (>= 4.5:1) text even for legacy explicit dark ink on darkened cards', () => {
  const alabaster = applyAppearancePreset(legacyConfig(), 'alabaster-paper')

  // Legacy monitor card with explicit #0f172a ink on theme surface (#2a2a2a6b -> #14171f in Dark Mode)
  const legacyMonitorDark = resolveMonitorCardAppearance(
    alabaster,
    {
      backgroundColor: LEGACY_DEFAULT_CARD_BG,
      color: '#0f172a',
      progressColor: '#0f172a',
      progressRailColor: '#CFCFCFA8',
    },
    'dark',
  )
  assert.equal(legacyMonitorDark.usesThemeSurface, true)
  assert.equal(legacyMonitorDark.effectiveBackgroundColor, '#14171f')
  const darkRatio = contrastRatio(legacyMonitorDark.textColor, legacyMonitorDark.effectiveBackgroundColor)
  assert.ok(darkRatio >= 4.5, `legacy monitor text contrast in dark mode too low: ${darkRatio.toFixed(2)} (${legacyMonitorDark.textColor})`)
  assert.ok(contrastRatio(legacyMonitorDark.progressColor, legacyMonitorDark.effectiveBackgroundColor) >= 3)

  // In Light Mode, explicit #0f172a on white #ffffff card is already high contrast -> preserved!
  const legacyMonitorLight = resolveMonitorCardAppearance(
    alabaster,
    {
      backgroundColor: LEGACY_DEFAULT_CARD_BG,
      color: '#0f172a',
    },
    'light',
  )
  assert.equal(legacyMonitorLight.textColor, '#0f172a')
  assert.ok(contrastRatio(legacyMonitorLight.textColor, legacyMonitorLight.effectiveBackgroundColor) >= 4.5)

  // Custom #777777 monitor card with white ink (#ffffff -> 4.48:1 < 4.5) upgrades to >= 4.5:1 (#000000 at 4.69:1)
  const midGrayMonitor = resolveMonitorCardAppearance(
    alabaster,
    {
      backgroundColor: '#777777',
      color: '#ffffff',
    },
    'dark',
  )
  assert.equal(midGrayMonitor.effectiveBackgroundColor, '#777777')
  assert.ok(
    contrastRatio(midGrayMonitor.textColor, '#777777') >= 4.5,
    `monitor #777777 contrast too low: ${contrastRatio(midGrayMonitor.textColor, '#777777').toFixed(2)}`,
  )
})

test('all presets and default surface satisfy WCAG AA readability in both Dark and Light modes', () => {
  const modes = ['dark', 'light'] as const
  const configs: Array<{ label: string; cfg: AppearancePanelConfig }> = [
    { label: 'default', cfg: normalizePanelAppearance(legacyConfig()) },
    ...APPEARANCE_PRESET_IDS.map(id => ({
      label: id,
      cfg: applyAppearancePreset(legacyConfig(), id),
    })),
  ]

  for (const mode of modes) {
    for (const { label, cfg } of configs) {
      const theme = resolveHomepageThemeVars(cfg, mode)
      const card = resolveCardAppearance(cfg, { backgroundColor: LEGACY_DEFAULT_CARD_BG }, mode)
      const smallTitle = resolveSmallTitleColor(cfg, mode)
      const infoBg = resolveIconBadgeBackgroundColor(cfg, { backgroundColor: LEGACY_DEFAULT_CARD_BG }, mode)
      const infoFg = resolveIconForegroundColor(infoBg, theme.canvasFallback)
      const smallBg = resolveSmallIconBackgroundColor(cfg, { backgroundColor: LEGACY_DEFAULT_CARD_BG }, undefined, mode)
      const smallFg = resolveIconForegroundColor(smallBg, theme.canvasFallback)

      assert.ok(
        contrastRatio(theme.cssVars['--leon-chrome-text'], theme.canvasFallback) >= 4.5,
        `${label} (${mode}) chrome contrast too low`,
      )
      assert.ok(
        contrastRatio(card.textColor, card.backgroundColor, theme.canvasFallback) >= 4.5,
        `${label} (${mode}) card title contrast too low`,
      )
      assert.ok(
        contrastRatio(card.secondaryTextColor, card.backgroundColor, theme.canvasFallback) >= 4.5,
        `${label} (${mode}) card desc contrast too low`,
      )
      assert.ok(
        contrastRatio(theme.searchTextColor, theme.searchBackground, theme.canvasFallback) >= 4.5,
        `${label} (${mode}) search contrast too low`,
      )
      assert.ok(
        contrastRatio(theme.controlTextColor, theme.controlBackground, theme.canvasFallback) >= 4.5,
        `${label} (${mode}) control contrast too low`,
      )
      assert.ok(
        contrastRatio(smallTitle, theme.canvasFallback) >= 4.5,
        `${label} (${mode}) small title contrast too low`,
      )
      assert.ok(
        contrastRatio(infoFg, infoBg, theme.canvasFallback) >= 4.5,
        `${label} (${mode}) detail icon contrast too low`,
      )
      assert.ok(
        contrastRatio(smallFg, smallBg, theme.canvasFallback) >= 4.5,
        `${label} (${mode}) small icon contrast too low`,
      )
    }
  }
})

test('home, AppIcon, SystemMonitor, and Style sandbox wire useThemeMode into theme resolution', () => {
  const home = source('src/views/home/index.vue')
  const appIcon = source('src/views/home/components/AppIcon/index.vue')
  const monitor = source('src/components/deskModule/SystemMonitor/index.vue')
  const monitorItem = source('src/components/deskModule/SystemMonitor/AppIconSystemMonitor/index.vue')
  const style = source('src/components/apps/Style/index.vue')

  assert.match(home, /useThemeMode\(/)
  assert.match(home, /resolveHomepageThemeVars\(activePanelConfig\.value,\s*colorMode\.value, solid\.value\)/)
  assert.match(home, /homepageTheme\.value\.wallpaperSrc/)
  assert.match(home, /homepageTheme\.wallpaperMaskColor/)
  assert.match(appIcon, /useThemeMode\(/)
  assert.match(appIcon, /resolveCardAppearance\(effectiveConfig\.value,\s*props\.itemInfo\?\.icon,\s*colorMode\.value, solid\.value\)/)
  assert.match(appIcon, /resolveSmallTitleColor\(effectiveConfig\.value,\s*colorMode\.value\)/)
  assert.match(monitor, /useThemeMode\(/)
  assert.match(monitor, /resolveHomepageThemeVars\(panelState\.activePanelConfig,\s*colorMode\.value\)/)
  assert.match(monitorItem, /useThemeMode\(/)
  assert.match(monitorItem, /resolveMonitorCardAppearance\(panelState\.activePanelConfig,\s*props\.extendParam,\s*colorMode\.value, solid\.value\)/)
  assert.match(style, /useThemeMode\(/)
  assert.match(style, /resolveHomepageThemeVars\(panelState\.activePanelConfig,\s*colorMode\.value\)/)
  assert.match(style, /activeHomepageTheme\.value\.wallpaperSrc/)
  assert.match(style, /activeHomepageTheme\.value\.wallpaperMaskColor/)
})

test('Tahoe Daylight and Midnight Prism Liquid Glass presets use low-opacity optical glass, specular rims, and full light/dark parity', () => {
  assert.equal(isLiquidGlassSurface('tahoe-daylight'), true)
  assert.equal(isLiquidGlassSurface('midnight-prism'), true)
  assert.equal(isLiquidGlassSurface('ocean-glass'), true)
  assert.equal(isLiquidGlassSurface('obsidian-slate'), false)
  assert.equal(isLiquidGlassSurface('bauhaus-grid'), false)
  assert.equal(isLiquidGlassSurface('default', 0), false)
  assert.equal(isLiquidGlassSurface('default', 10), true)

  const tahoe = applyAppearancePreset(legacyConfig(), 'tahoe-daylight')
  const prism = applyAppearancePreset(legacyConfig(), 'midnight-prism')
  assert.equal(PRESET_COUNTERPART_MAP['tahoe-daylight'], 'midnight-prism')
  assert.equal(PRESET_COUNTERPART_MAP['midnight-prism'], 'tahoe-daylight')

  // Low-opacity optical glass bases (never opaque plastic >= 0.7)
  assert.ok((parseCssColor(tahoe.cardBackgroundColor)?.a ?? 1) <= 0.3)
  assert.ok((parseCssColor(prism.cardBackgroundColor)?.a ?? 1) <= 0.3)

  const lightTheme = resolveHomepageThemeVars(prism, 'light')
  assert.equal(lightTheme.isLightCanvas, true)
  assert.equal(lightTheme.isLightCard, true)
  assert.equal(lightTheme.wallpaperSrc, '/assets/wallpapers/tahoe-daylight.svg')
  assert.equal(lightTheme.card.isLiquidGlass, true)
  assert.match(lightTheme.cssVars['--leon-card-backdrop'], /saturate\(185%\)/)

  const darkTheme = resolveHomepageThemeVars(tahoe, 'dark')
  assert.equal(darkTheme.isLightCanvas, false)
  assert.equal(darkTheme.isLightCard, false)
  assert.equal(darkTheme.wallpaperSrc, '/assets/wallpapers/midnight-prism.svg')
  assert.equal(darkTheme.card.isLiquidGlass, true)
  assert.match(darkTheme.cssVars['--leon-card-backdrop'], /saturate\(185%\)/)

  const lightCard = resolveCardAppearance(tahoe, { backgroundColor: LEGACY_DEFAULT_CARD_BG }, 'light')
  const darkCard = resolveCardAppearance(prism, { backgroundColor: LEGACY_DEFAULT_CARD_BG }, 'dark')
  assert.match(lightCard.backdropFilter, /blur\(10px\) saturate\(185%\)/)
  assert.match(darkCard.backdropFilter, /blur\(10px\) saturate\(185%\)/)

  // Verify specular rim element & tokens are wired across cards, search, dock, and login
  const less = source('src/styles/leon-panel.less')
  assert.match(less, /--lp-glass-rim-gradient/)
  assert.match(less, /\.lp-glass-rim\s*\{[^}]*position:\s*absolute/)
  assert.match(less, /\.leon-dock-track\s*\{[^}]*overflow-x:\s*auto/)
  assert.doesNotMatch(less, /\.leon-search-popover\s*\{[^}]*background-color:[^}]*!important/)
  // Cards draw their bevel with an inset shadow. A full-size masked rim can obscure their contents.
  for (const path of ['src/views/home/components/AppIcon/index.vue', 'src/components/common/ItemCard/index.vue', 'src/components/apps/Style/index.vue'])
    assert.doesNotMatch(source(path), /lp-glass-rim|LiquidOpticsLayer|useLiquidGlassHover/)
  assert.doesNotMatch(source('src/App.vue'), /lp-liquid-refract/)
  assert.match(source('src/components/deskModule/SearchBox/index.vue'), /lp-glass-rim/)
  assert.match(source('src/views/login/index.vue'), /lp-glass-rim/)

  // Apple 27 liquid glass hierarchy: semantic tokens, anti-glass-nesting, shared containers, Prominent/Clear tiers, and concentric inner radius
  assert.equal(lightTheme.cssVars['--leon-card-inner-radius'], '10px')
  assert.equal(darkTheme.cssVars['--leon-card-inner-radius'], '10px')
  for (const token of [
    '--lp-glass-surface:',
    '--lp-glass-clear:',
    '--lp-glass-popover:',
    '--lp-fill-nested:',
    '--lp-separator-nonopaque:',
    '--lp-prominent-bg:',
    '--lp-scroll-edge-bg:',
  ])
    assert.ok(less.includes(token), `missing Apple 27 CSS variable ${token}`)

  assert.match(less, /\.n-card\.n-modal \.n-card\s*\{[\s\S]*?backdrop-filter:\s*none\s*!important/)
  assert.match(less, /\.leon-group-count\s*\{[\s\S]*?backdrop-filter:\s*none/)
  assert.match(less, /\.lp-glass-prominent/)
  assert.match(less, /\.lp-glass-clear/)
  assert.match(source('src/views/home/index.vue'), /lp-glass-toolbar/)
  assert.match(source('src/views/home/index.vue'), /lp-glass-segmented/)
  assert.match(source('src/components/apps/Style/index.vue'), /lp-glass-toolbar-nested/)
})

test('theme defaults leave global icons alone, including when switching back from Clear', () => {
  const icons = {
    iconStyle: 1,
    iconBadgeStyle: 'outline' as const,
    iconTextColor: '#d9faff',
    iconTextInfoHideDescription: false,
    iconTextIconHideTitle: true,
    iconMonochrome: true,
  }
  const original = { ...legacyConfig(), ...icons }
  for (const id of APPEARANCE_PRESET_IDS) {
    const next = applyAppearancePreset(original, id)
    const fields = presetFields(id, DEFAULT_APPEARANCE_SCOPES)
    for (const key of Object.keys(icons) as (keyof typeof icons)[]) {
      assert.equal(next[key], icons[key], `${id} ${key}`)
      assert.equal(fields.includes(key), false)
    }
    const reset = applyAppearancePreset(original, id, { iconStyle: true })
    for (const [key, value] of Object.entries(APPEARANCE_PRESETS[id].iconStyle))
      assert.equal(reset[key as keyof typeof icons], value)
  }
})

test('Clear preview cancellation, save and reload preserve icons unless explicitly selected', async () => {
  const original = { ...createDefaultTestConfig(), iconMonochrome: true, iconTextIconHideTitle: true }
  let stored: AppearancePanelConfig = { ...original }
  const fields: string[][] = []
  const controller = createPanelCloudController<AppearancePanelConfig>({
    getToken: () => 'demo',
    getUserId: () => 1,
    createDefaultConfig: createDefaultTestConfig,
    fetchCloudConfig: async () => ({ code: 0, data: { panel: stored } }),
    pushCloudConfig: async (panel, _current, change) => {
      fields.push(change.panelFields)
      stored = { ...stored, ...panel }
      return { code: 0, data: { panel: stored } }
    },
  })
  await controller.loadFromCloud()
  controller.startPreview('clear-glass')
  assert.deepEqual(controller.state.previewScopes, { wallpaper: false, cardStyle: true, iconStyle: false })
  controller.updatePreviewScopes({ iconStyle: true })
  controller.cancelPreview()
  assert.deepEqual(stored, original)
  assert.equal(controller.state.previewScopes?.iconStyle, false)
  controller.startPreview('clear-glass')
  assert.ok((await controller.savePreview('clear-glass')).ok)
  assert.deepEqual(fields[0].sort(), Object.keys(APPEARANCE_PRESETS['clear-glass'].cardStyle).sort())
  await controller.loadFromCloud()
  assert.equal(controller.state.panelConfig.iconStyle, 1)
  assert.equal(controller.state.panelConfig.iconTextIconHideTitle, true)
  assert.equal(controller.state.panelConfig.iconMonochrome, true)
  controller.startPreview('clear-glass', { cardStyle: false, iconStyle: true })
  assert.ok((await controller.savePreview('clear-glass')).ok)
  assert.deepEqual(fields[1].sort(), Object.keys(APPEARANCE_PRESETS['clear-glass'].iconStyle).sort())
  assert.equal(stored.iconStyle, 0)
  assert.equal(stored.iconTextInfoHideDescription, true)
  assert.equal(controller.state.previewScopes?.iconStyle, false)
})

test('Clear inherits legacy card defaults and preserves explicit color-picker alpha values', () => {
  const config = applyAppearancePreset(legacyConfig(), 'clear-glass')
  for (const backgroundColor of ['', LEGACY_DEFAULT_CARD_BG, 'transparent'])
    assert.equal(resolveCardAppearance(config, { backgroundColor }).hasCustomBackground, false)
  for (const backgroundColor of ['#00000000', 'rgba(0,0,0,0)', '#aaccee88', '#18765f']) {
    const app = resolveCardAppearance(config, { backgroundColor })
    const monitor = resolveMonitorCardAppearance(config, { backgroundColor })
    assert.equal(app.hasCustomBackground, true)
    assert.equal(app.backgroundColor, backgroundColor)
    assert.equal(app.backdropFilter, 'none')
    assert.equal(monitor.usesThemeSurface, false)
    assert.equal(monitor.effectiveBackgroundColor, backgroundColor)
  }
})

test('Clear keeps an existing photo and geometry unless its matching wallpaper is selected', () => {
  const original = legacyConfig()
  const clear = applyAppearancePreset(original, 'clear-glass')
  assert.equal(clear.backgroundImageSrc, original.backgroundImageSrc)
  assert.equal(clear.backgroundMaskNumber, original.backgroundMaskNumber)
  assert.equal(clear.backgroundBlur, original.backgroundBlur)
  assert.equal(clear.logoText, original.logoText)
  assert.equal(clear.marginTop, original.marginTop)
  assert.equal(clear.cardBorderRadius, 22)
  assert.equal(clear.cardBlur, 0)
  assert.ok(resolveHomepageThemeVars(clear, 'light').wallpaperRange)
  assert.equal(resolveCardAppearance(clear, { backgroundColor: '#18a058' }).backgroundColor, '#18a058')

  const pair = applyAppearancePreset(clear, 'clear-glass', { wallpaper: true })
  for (const mode of ['light', 'dark'] as const) {
    const resolved = resolveHomepageThemeVars(pair, mode)
    assert.equal(resolved.wallpaperSrc, `/assets/wallpapers/clear-${mode}.webp`)
    assert.equal(resolved.wallpaperRange, undefined)
    assert.equal(resolved.wallpaperMaskColor, 'rgba(0,0,0,0)')
  }
  const restored = applyThemePackJson(original, exportThemePackJson(pair))
  assert.ok(restored.ok)
  assert.equal(restored.config.cardSurface, 'clear-glass')
  assert.equal(restored.config.backgroundImageSrc, pair.backgroundImageSrc)
})

test('Clear displacement points inward at each edge and decays towards the center', () => {
  for (const kind of ['card', 'meter', 'pill', 'search', 'tools'] as const) {
    const data = new Uint8ClampedArray(200 * 80 * 4)
    fillLens(data, 200, 80, 20, kind, false)
    const channel = (x: number, y: number, c = 0) => data[4 * (200 * y + x) + c]
    assert.ok(channel(0, 40) > channel(12, 40))
    assert.ok(channel(199, 40) < channel(187, 40))
    assert.ok(channel(100, 0, 1) > channel(100, 12, 1))
    assert.ok(channel(100, 79, 1) < channel(100, 67, 1))
    assert.ok(Math.abs(channel(100, 40) - 128) <= 1)
    assert.equal(channel(100, 40, 2), 0)
    assert.ok(channel(100, 0, 2) > channel(100, 79, 2))
  }
})

test('solid Clear computes ink per final surface, separately from the wallpaper', () => {
  const initial = applyAppearancePreset(legacyConfig(), 'clear-glass')
  for (const mode of ['light', 'dark'] as const) {
    for (const mask of [0, 0.8]) {
      for (const tone of ['light', 'dark'] as const) {
        const config = { ...initial, backgroundMaskNumber: mask, wallpaperTone: tone }
        const theme = resolveHomepageThemeVars(config, mode, true)
        const card = resolveCardAppearance(config, null, mode, true)
        const meter = resolveMonitorCardAppearance(config, null, mode, true)
        for (const [ink, surface] of [
          [theme.searchTextColor, theme.searchBackground],
          [theme.searchTextColor, theme.cssVars['--clear-menu-bg']],
          [theme.cssVars['--leon-search-placeholder'], theme.searchBackground],
          [theme.controlTextColor, theme.controlBackground],
          [card.textColor, card.backgroundColor],
          [card.secondaryTextColor, card.backgroundColor],
          [meter.textColor, meter.effectiveBackgroundColor],
          [resolveCardIconInk(theme, card, false).color, card.backgroundColor],
        ])
          assert.ok(contrastRatio(ink, surface) >= 4.5, `${mode} / ${mask} / ${tone}: ${ink} on ${surface}`)

        for (const color of ['#ffffff', '#2d5794']) {
          const custom = resolveCardAppearance(config, { backgroundColor: color }, mode, true)
          assert.equal(custom.backgroundColor, color)
          assert.ok(contrastRatio(custom.textColor, color) >= 4.5)
        }
      }
    }
  }
})
