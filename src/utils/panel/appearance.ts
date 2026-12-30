export type AppearancePresetId =
  | 'clear-glass'
  | 'clear-glass-dark'
  | 'tahoe-daylight'
  | 'midnight-prism'
  | 'obsidian-slate'
  | 'alabaster-paper'
  | 'bauhaus-grid'
  | 'swiss-paper'
  | 'mono-ink'
  | 'blueprint-slate'
  | 'nordic-stone'
  | 'ocean-glass'
  | 'mist-paper'
  | 'midnight-graphite'
export type CardSurfacePresetId = 'default' | AppearancePresetId
export type IconBadgeStyleId = 'default' | 'precision' | 'bauhaus' | 'glass' | 'soft' | 'outline'
export type PanelLayoutMode = 'standard' | 'compact' | 'dock'
export type WallpaperTone = 'dark' | 'light'
export type ThemeColorMode = 'dark' | 'light'

export interface AppearancePresetScopes {
  wallpaper: boolean
  cardStyle: boolean
  iconStyle: boolean
}

export interface AppearancePanelConfig {
  backgroundImageSrc?: string
  backgroundBlur?: number
  backgroundMaskNumber?: number
  wallpaperTone?: WallpaperTone
  cardSurface?: CardSurfacePresetId
  cardBackgroundColor?: string
  cardBorderColor?: string
  cardBlur?: number
  cardBorderRadius?: number
  cardAccentColor?: string
  layoutMode?: PanelLayoutMode
  iconStyle?: number
  iconBadgeStyle?: IconBadgeStyleId
  iconMonochrome?: boolean
  iconTextColor?: string
  iconTextInfoHideDescription?: boolean
  iconTextIconHideTitle?: boolean
  logoText?: string
  logoImageSrc?: string
  clockShowSecond?: boolean
  clockColor?: string
  searchBoxShow?: boolean
  searchBoxSearchIcon?: boolean
  marginTop?: number
  marginBottom?: number
  maxWidth?: number
  maxWidthUnit: string
  marginX?: number
  footerHtml?: string
  systemMonitorShow?: boolean
  systemMonitorShowTitle?: boolean
  systemMonitorPublicVisitModeShow?: boolean
  netModeChangeButtonShow?: boolean
}

export interface AppearancePresetDefinition {
  id: AppearancePresetId
  nameKey: string
  descKey: string
  swatch: {
    canvas: string
    card: string
    border: string
    text: string
    accent: string
  }
  wallpaper: {
    backgroundImageSrc: string
    backgroundBlur: number
    backgroundMaskNumber: number
    wallpaperTone: WallpaperTone
  }
  cardStyle: {
    cardSurface: AppearancePresetId
    cardBackgroundColor: string
    cardBorderColor: string
    cardBlur: number
    cardBorderRadius: number
    cardAccentColor: string
  }
  iconStyle: {
    iconStyle: 0 | 1
    iconBadgeStyle: IconBadgeStyleId
    iconTextColor: string
    iconTextInfoHideDescription: boolean
    iconTextIconHideTitle: boolean
    iconMonochrome?: boolean
  }
}

export interface CardSurfaceTokens {
  surface: CardSurfacePresetId
  backgroundColor: string
  borderColor: string
  borderWidth: string
  blur: number
  borderRadius: number
  accentColor: string
  shadow: string
  hoverShadow: string
  hoverBorderColor: string
  defaultTextColor: string
  secondaryTextColor: string
  isLightCard: boolean
  isFlatGeometric?: boolean
  isPrecisionSurface?: boolean
  isLiquidGlass?: boolean
}

export interface HomepageThemeResolution {
  isLightCanvas: boolean
  isLightCard: boolean
  canvasFallback: string
  wallpaperBackdrop: string
  wallpaperRange?: readonly [string, string]
  wallpaperSrc: string
  wallpaperMaskColor: string
  cardSurface: CardSurfacePresetId
  iconBadgeStyle: IconBadgeStyleId
  iconBadgeBackground: string
  card: CardSurfaceTokens
  searchBackground: string
  searchTextColor: string
  controlBackground: string
  controlTextColor: string
  cssVars: Record<string, string>
}

export interface ResolvedCardAppearance {
  hasCustomBackground: boolean
  backgroundColor: string
  borderColor: string
  borderRadius: string
  backdropFilter: string
  textColor: string
  secondaryTextColor: string
  textBackground?: string
  isLightSurface: boolean
  useTextShadow: boolean
}

export const LEGACY_DEFAULT_CARD_BG = '#2a2a2a6b'

export const DEFAULT_APPEARANCE_SCOPES: AppearancePresetScopes = {
  wallpaper: true,
  cardStyle: true,
  // Includes view mode, label visibility and personal badge settings.
  iconStyle: false,
}

export const APPEARANCE_PRESET_IDS: readonly AppearancePresetId[] = [
  'clear-glass',
  'clear-glass-dark',
  'tahoe-daylight',
  'midnight-prism',
  'obsidian-slate',
  'alabaster-paper',
  'bauhaus-grid',
  'swiss-paper',
  'mono-ink',
  'blueprint-slate',
  'nordic-stone',
  'ocean-glass',
  'mist-paper',
  'midnight-graphite',
]

export const PRESET_COUNTERPART_MAP: Record<AppearancePresetId, AppearancePresetId> = {
  'clear-glass': 'clear-glass-dark',
  'clear-glass-dark': 'clear-glass',
  'tahoe-daylight': 'midnight-prism',
  'midnight-prism': 'tahoe-daylight',
  'obsidian-slate': 'alabaster-paper',
  'alabaster-paper': 'obsidian-slate',
  'bauhaus-grid': 'mono-ink',
  'swiss-paper': 'mono-ink',
  'mono-ink': 'swiss-paper',
  'blueprint-slate': 'nordic-stone',
  'nordic-stone': 'blueprint-slate',
  'ocean-glass': 'mist-paper',
  'mist-paper': 'midnight-graphite',
  'midnight-graphite': 'mist-paper',
}

// One picker entry. Both palettes participate in the normal built-in wallpaper
// lookup, so switching mode never rewrites the saved photo or theme pack.
export const VISIBLE_PRESET_IDS = APPEARANCE_PRESET_IDS.filter(id => id !== 'clear-glass-dark')

export function isClearGlass(surface?: CardSurfacePresetId | null): boolean {
  return surface === 'clear-glass' || surface === 'clear-glass-dark'
}

function clearPreset(tone: WallpaperTone): AppearancePresetDefinition {
  const day = tone === 'light'
  const id = day ? 'clear-glass' : 'clear-glass-dark'
  const card = day ? 'rgba(255, 255, 255, 0.026)' : 'rgba(200, 235, 255, 0.033)'
  const border = day ? 'rgba(255, 255, 255, 0.42)' : 'rgba(242, 250, 255, 0.18)'
  const text = day ? '#0c2944' : '#f6faff'
  const accent = day ? '#0d5dbf' : '#56e0f6'
  return {
    id,
    nameKey: 'apps.baseSettings.presets.clearGlass.name',
    descKey: 'apps.baseSettings.presets.clearGlass.desc',
    swatch: { canvas: day ? '#b3dcff' : '#09284b', card, border, text, accent },
    wallpaper: {
      backgroundImageSrc: `/assets/wallpapers/clear-${tone}.webp`,
      backgroundBlur: 0,
      backgroundMaskNumber: 0,
      wallpaperTone: tone,
    },
    cardStyle: {
      cardSurface: id,
      cardBackgroundColor: card,
      cardBorderColor: border,
      cardBlur: 0,
      cardBorderRadius: 22,
      cardAccentColor: accent,
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'default',
      iconTextColor: '#ffffff',
      iconTextInfoHideDescription: true,
      iconTextIconHideTitle: false,
      iconMonochrome: false,
    },
  }
}

function clearSurface(preset: AppearancePresetDefinition): CardSurfaceTokens {
  const { id, swatch, cardStyle } = preset
  const day = preset.wallpaper.wallpaperTone === 'light'
  return {
    surface: id,
    backgroundColor: swatch.card,
    borderColor: swatch.border,
    borderWidth: '1px',
    blur: cardStyle.cardBlur,
    borderRadius: cardStyle.cardBorderRadius,
    accentColor: swatch.accent,
    shadow: day ? '0 7px 18px #1b639322' : '0 7px 18px #00061933',
    hoverShadow: day ? '0 9px 22px #1b639331' : '0 9px 22px #00061952',
    hoverBorderColor: 'rgba(255, 255, 255, 0.68)',
    defaultTextColor: swatch.text,
    secondaryTextColor: day ? '#17324b' : '#e2e8f0',
    isLightCard: day,
  }
}

export const APPEARANCE_PRESETS: Record<AppearancePresetId, AppearancePresetDefinition> = {
  'clear-glass': clearPreset('light'),
  'clear-glass-dark': clearPreset('dark'),
  'tahoe-daylight': {
    id: 'tahoe-daylight',
    nameKey: 'apps.baseSettings.presets.tahoeDaylight.name',
    descKey: 'apps.baseSettings.presets.tahoeDaylight.desc',
    swatch: {
      canvas: 'linear-gradient(135deg, #e5effb 0%, #d4e6fb 52%, #bedbfa 100%)',
      card: 'rgba(255, 255, 255, 0.30)',
      border: 'rgba(255, 255, 255, 0.80)',
      text: '#0f172a',
      accent: '#0071e3',
    },
    wallpaper: {
      backgroundImageSrc: '/assets/wallpapers/tahoe-daylight.svg',
      backgroundBlur: 0,
      backgroundMaskNumber: 0,
      wallpaperTone: 'light',
    },
    cardStyle: {
      cardSurface: 'tahoe-daylight',
      cardBackgroundColor: 'rgba(255, 255, 255, 0.24)',
      cardBorderColor: 'rgba(255, 255, 255, 0.68)',
      cardBlur: 10,
      cardBorderRadius: 18,
      cardAccentColor: '#0071e3',
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'glass',
      iconTextColor: '#0f172a',
      iconTextInfoHideDescription: false,
      iconTextIconHideTitle: false,
      iconMonochrome: false,
    },
  },
  'midnight-prism': {
    id: 'midnight-prism',
    nameKey: 'apps.baseSettings.presets.midnightPrism.name',
    descKey: 'apps.baseSettings.presets.midnightPrism.desc',
    swatch: {
      canvas: 'linear-gradient(135deg, #030712 0%, #071226 52%, #0a2042 100%)',
      card: 'rgba(26, 26, 26, 0.34)',
      border: 'rgba(255, 255, 255, 0.24)',
      text: '#f5f5f5',
      accent: '#0071e3',
    },
    wallpaper: {
      backgroundImageSrc: '/assets/wallpapers/midnight-prism.svg',
      backgroundBlur: 0,
      backgroundMaskNumber: 0,
      wallpaperTone: 'dark',
    },
    cardStyle: {
      cardSurface: 'midnight-prism',
      cardBackgroundColor: 'rgba(26, 26, 26, 0.28)',
      cardBorderColor: 'rgba(255, 255, 255, 0.22)',
      cardBlur: 10,
      cardBorderRadius: 18,
      cardAccentColor: '#0071e3',
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'glass',
      iconTextColor: '#f8fafc',
      iconTextInfoHideDescription: false,
      iconTextIconHideTitle: false,
      iconMonochrome: false,
    },
  },
  'obsidian-slate': {
    id: 'obsidian-slate',
    nameKey: 'apps.baseSettings.presets.obsidianSlate.name',
    descKey: 'apps.baseSettings.presets.obsidianSlate.desc',
    swatch: {
      canvas: '#0b0d11',
      card: '#14171f',
      border: 'rgba(255, 255, 255, 0.10)',
      text: '#f8fafc',
      accent: '#0ea5e9',
    },
    wallpaper: {
      backgroundImageSrc: '/assets/wallpapers/obsidian-slate.svg',
      backgroundBlur: 0,
      backgroundMaskNumber: 0,
      wallpaperTone: 'dark',
    },
    cardStyle: {
      cardSurface: 'obsidian-slate',
      cardBackgroundColor: '#14171f',
      cardBorderColor: 'rgba(255, 255, 255, 0.09)',
      cardBlur: 0,
      cardBorderRadius: 12,
      cardAccentColor: '#0ea5e9',
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'precision',
      iconTextColor: '#f8fafc',
      iconTextInfoHideDescription: false,
      iconTextIconHideTitle: false,
      iconMonochrome: false,
    },
  },
  'alabaster-paper': {
    id: 'alabaster-paper',
    nameKey: 'apps.baseSettings.presets.alabasterPaper.name',
    descKey: 'apps.baseSettings.presets.alabasterPaper.desc',
    swatch: {
      canvas: '#f4f4f1',
      card: '#ffffff',
      border: 'rgba(15, 23, 42, 0.09)',
      text: '#0f172a',
      accent: '#0284c7',
    },
    wallpaper: {
      backgroundImageSrc: '/assets/wallpapers/alabaster-paper.svg',
      backgroundBlur: 0,
      backgroundMaskNumber: 0,
      wallpaperTone: 'light',
    },
    cardStyle: {
      cardSurface: 'alabaster-paper',
      cardBackgroundColor: '#ffffff',
      cardBorderColor: 'rgba(15, 23, 42, 0.09)',
      cardBlur: 0,
      cardBorderRadius: 12,
      cardAccentColor: '#0284c7',
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'precision',
      iconTextColor: '#0f172a',
      iconTextInfoHideDescription: false,
      iconTextIconHideTitle: false,
      iconMonochrome: false,
    },
  },
  'bauhaus-grid': {
    id: 'bauhaus-grid',
    nameKey: 'apps.baseSettings.presets.bauhausGrid.name',
    descKey: 'apps.baseSettings.presets.bauhausGrid.desc',
    swatch: {
      canvas: '#f4f1ea',
      card: '#ffffff',
      border: '#18181b',
      text: '#09090b',
      accent: '#ff4f00',
    },
    wallpaper: {
      backgroundImageSrc: '/assets/wallpapers/bauhaus-grid.svg',
      backgroundBlur: 0,
      backgroundMaskNumber: 0,
      wallpaperTone: 'light',
    },
    cardStyle: {
      cardSurface: 'bauhaus-grid',
      cardBackgroundColor: '#ffffff',
      cardBorderColor: '#18181b',
      cardBlur: 0,
      cardBorderRadius: 0,
      cardAccentColor: '#ff4f00',
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'bauhaus',
      iconTextColor: '#09090b',
      iconTextInfoHideDescription: false,
      iconTextIconHideTitle: false,
      iconMonochrome: false,
    },
  },
  'swiss-paper': {
    id: 'swiss-paper',
    nameKey: 'apps.baseSettings.presets.swissPaper.name',
    descKey: 'apps.baseSettings.presets.swissPaper.desc',
    swatch: {
      canvas: '#f5f5f3',
      card: '#ffffff',
      border: '#d4d4d8',
      text: '#09090b',
      accent: '#2563eb',
    },
    wallpaper: {
      backgroundImageSrc: '/assets/wallpapers/swiss-paper.svg',
      backgroundBlur: 0,
      backgroundMaskNumber: 0,
      wallpaperTone: 'light',
    },
    cardStyle: {
      cardSurface: 'swiss-paper',
      cardBackgroundColor: '#ffffff',
      cardBorderColor: '#d4d4d8',
      cardBlur: 0,
      cardBorderRadius: 4,
      cardAccentColor: '#2563eb',
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'bauhaus',
      iconTextColor: '#09090b',
      iconTextInfoHideDescription: false,
      iconTextIconHideTitle: false,
      iconMonochrome: false,
    },
  },
  'mono-ink': {
    id: 'mono-ink',
    nameKey: 'apps.baseSettings.presets.monoInk.name',
    descKey: 'apps.baseSettings.presets.monoInk.desc',
    swatch: {
      canvas: '#09090b',
      card: '#121215',
      border: '#27272a',
      text: '#fafafa',
      accent: '#ff4f00',
    },
    wallpaper: {
      backgroundImageSrc: '/assets/wallpapers/mono-ink.svg',
      backgroundBlur: 0,
      backgroundMaskNumber: 0,
      wallpaperTone: 'dark',
    },
    cardStyle: {
      cardSurface: 'mono-ink',
      cardBackgroundColor: '#121215',
      cardBorderColor: '#27272a',
      cardBlur: 0,
      cardBorderRadius: 4,
      cardAccentColor: '#ff4f00',
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'bauhaus',
      iconTextColor: '#fafafa',
      iconTextInfoHideDescription: false,
      iconTextIconHideTitle: false,
      iconMonochrome: false,
    },
  },
  'blueprint-slate': {
    id: 'blueprint-slate',
    nameKey: 'apps.baseSettings.presets.blueprintSlate.name',
    descKey: 'apps.baseSettings.presets.blueprintSlate.desc',
    swatch: {
      canvas: '#0c1220',
      card: '#11192b',
      border: '#23314b',
      text: '#f1f5f9',
      accent: '#00c2a8',
    },
    wallpaper: {
      backgroundImageSrc: '/assets/wallpapers/blueprint-slate.svg',
      backgroundBlur: 0,
      backgroundMaskNumber: 0,
      wallpaperTone: 'dark',
    },
    cardStyle: {
      cardSurface: 'blueprint-slate',
      cardBackgroundColor: '#11192b',
      cardBorderColor: '#23314b',
      cardBlur: 0,
      cardBorderRadius: 2,
      cardAccentColor: '#00c2a8',
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'bauhaus',
      iconTextColor: '#f1f5f9',
      iconTextInfoHideDescription: false,
      iconTextIconHideTitle: false,
      iconMonochrome: false,
    },
  },
  'nordic-stone': {
    id: 'nordic-stone',
    nameKey: 'apps.baseSettings.presets.nordicStone.name',
    descKey: 'apps.baseSettings.presets.nordicStone.desc',
    swatch: {
      canvas: '#eceef0',
      card: '#ffffff',
      border: '#cbd5e1',
      text: '#111827',
      accent: '#0f766e',
    },
    wallpaper: {
      backgroundImageSrc: '/assets/wallpapers/nordic-stone.svg',
      backgroundBlur: 0,
      backgroundMaskNumber: 0,
      wallpaperTone: 'light',
    },
    cardStyle: {
      cardSurface: 'nordic-stone',
      cardBackgroundColor: '#ffffff',
      cardBorderColor: '#cbd5e1',
      cardBlur: 0,
      cardBorderRadius: 6,
      cardAccentColor: '#0f766e',
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'bauhaus',
      iconTextColor: '#111827',
      iconTextInfoHideDescription: false,
      iconTextIconHideTitle: false,
      iconMonochrome: false,
    },
  },
  'ocean-glass': {
    id: 'ocean-glass',
    nameKey: 'apps.baseSettings.presets.oceanGlass.name',
    descKey: 'apps.baseSettings.presets.oceanGlass.desc',
    swatch: {
      canvas: 'linear-gradient(135deg, #051326 0%, #0b2c52 55%, #124676 100%)',
      card: 'rgba(15, 42, 74, 0.62)',
      border: 'rgba(147, 197, 253, 0.36)',
      text: '#f8fafc',
      accent: '#38bdf8',
    },
    wallpaper: {
      backgroundImageSrc: '/assets/wallpapers/ocean-glass.svg',
      backgroundBlur: 0,
      backgroundMaskNumber: 0.1,
      wallpaperTone: 'dark',
    },
    cardStyle: {
      cardSurface: 'ocean-glass',
      cardBackgroundColor: 'rgba(15, 42, 74, 0.56)',
      cardBorderColor: 'rgba(147, 197, 253, 0.28)',
      cardBlur: 14,
      cardBorderRadius: 18,
      cardAccentColor: '#38bdf8',
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'glass',
      iconTextColor: '#f8fafc',
      iconTextInfoHideDescription: false,
      iconTextIconHideTitle: false,
    },
  },
  'mist-paper': {
    id: 'mist-paper',
    nameKey: 'apps.baseSettings.presets.mistPaper.name',
    descKey: 'apps.baseSettings.presets.mistPaper.desc',
    swatch: {
      canvas: 'linear-gradient(135deg, #f6f4ef 0%, #eff2f6 55%, #e5ebf1 100%)',
      card: 'rgba(255, 252, 246, 0.94)',
      border: 'rgba(148, 163, 184, 0.38)',
      text: '#1e293b',
      accent: '#0284c7',
    },
    wallpaper: {
      backgroundImageSrc: '/assets/wallpapers/mist-paper.svg',
      backgroundBlur: 0,
      backgroundMaskNumber: 0,
      wallpaperTone: 'light',
    },
    cardStyle: {
      cardSurface: 'mist-paper',
      cardBackgroundColor: 'rgba(255, 252, 246, 0.92)',
      cardBorderColor: 'rgba(148, 163, 184, 0.36)',
      cardBlur: 6,
      cardBorderRadius: 14,
      cardAccentColor: '#0284c7',
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'soft',
      iconTextColor: '#1e293b',
      iconTextInfoHideDescription: false,
      iconTextIconHideTitle: false,
    },
  },
  'midnight-graphite': {
    id: 'midnight-graphite',
    nameKey: 'apps.baseSettings.presets.midnightGraphite.name',
    descKey: 'apps.baseSettings.presets.midnightGraphite.desc',
    swatch: {
      canvas: 'linear-gradient(135deg, #080a0f 0%, #101520 60%, #151e2c 100%)',
      card: 'rgba(17, 21, 28, 0.90)',
      border: 'rgba(34, 211, 238, 0.28)',
      text: '#f1f5f9',
      accent: '#22d3ee',
    },
    wallpaper: {
      backgroundImageSrc: '/assets/wallpapers/midnight-graphite.svg',
      backgroundBlur: 0,
      backgroundMaskNumber: 0.15,
      wallpaperTone: 'dark',
    },
    cardStyle: {
      cardSurface: 'midnight-graphite',
      cardBackgroundColor: 'rgba(17, 21, 28, 0.88)',
      cardBorderColor: 'rgba(56, 189, 248, 0.26)',
      cardBlur: 10,
      cardBorderRadius: 14,
      cardAccentColor: '#22d3ee',
    },
    iconStyle: {
      iconStyle: 0,
      iconBadgeStyle: 'outline',
      iconTextColor: '#f1f5f9',
      iconTextInfoHideDescription: false,
      iconTextIconHideTitle: false,
    },
  },
}

const SURFACE_DEFAULTS: Record<CardSurfacePresetId, CardSurfaceTokens> = {
  'clear-glass': clearSurface(APPEARANCE_PRESETS['clear-glass']),
  'clear-glass-dark': clearSurface(APPEARANCE_PRESETS['clear-glass-dark']),
  'tahoe-daylight': {
    surface: 'tahoe-daylight',
    backgroundColor: 'rgba(255, 255, 255, 0.24)',
    borderColor: 'rgba(255, 255, 255, 0.68)',
    borderWidth: '1px',
    blur: 10,
    borderRadius: 18,
    accentColor: '#0071e3',
    shadow: '0 18px 48px rgba(0, 0, 0, 0.12), 0 4px 12px rgba(0, 0, 0, 0.05), inset 0 1px 1px rgba(255, 255, 255, 0.78), inset 0 -1px 2px rgba(0, 0, 0, 0.06)',
    hoverShadow: '0 22px 54px rgba(0, 0, 0, 0.17), 0 6px 16px rgba(0, 136, 255, 0.10), inset 0 1px 1.5px rgba(255, 255, 255, 0.94), inset 0 -1px 2px rgba(0, 0, 0, 0.06)',
    hoverBorderColor: 'rgba(255, 255, 255, 0.92)',
    defaultTextColor: '#0f172a',
    secondaryTextColor: '#334155',
    isLightCard: true,
    isLiquidGlass: true,
  },
  'midnight-prism': {
    surface: 'midnight-prism',
    backgroundColor: 'rgba(26, 26, 26, 0.28)',
    borderColor: 'rgba(255, 255, 255, 0.22)',
    borderWidth: '1px',
    blur: 10,
    borderRadius: 18,
    accentColor: '#0071e3',
    shadow: '0 18px 48px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.24), inset 0 1px 1px rgba(255, 255, 255, 0.26), inset 0 -1px 2px rgba(0, 0, 0, 0.42)',
    hoverShadow: '0 22px 54px rgba(0, 0, 0, 0.56), 0 0 22px rgba(0, 145, 255, 0.16), inset 0 1px 1.5px rgba(255, 255, 255, 0.42), inset 0 -1px 2px rgba(0, 0, 0, 0.42)',
    hoverBorderColor: 'rgba(255, 255, 255, 0.44)',
    defaultTextColor: '#f5f5f5',
    secondaryTextColor: '#d4d4d8',
    isLightCard: false,
    isLiquidGlass: true,
  },
  'default': {
    surface: 'default',
    backgroundColor: LEGACY_DEFAULT_CARD_BG,
    borderColor: 'transparent',
    borderWidth: '1px',
    blur: 0,
    borderRadius: 16,
    accentColor: '#7dd3fc',
    shadow: 'none',
    hoverShadow: '0 0 20px 10px rgba(0, 0, 0, 0.2)',
    hoverBorderColor: 'transparent',
    defaultTextColor: '#ffffff',
    secondaryTextColor: 'rgba(255, 255, 255, 0.86)',
    isLightCard: false,
  },
  'obsidian-slate': {
    surface: 'obsidian-slate',
    backgroundColor: '#14171f',
    borderColor: 'rgba(255, 255, 255, 0.09)',
    borderWidth: '1px',
    blur: 0,
    borderRadius: 12,
    accentColor: '#0ea5e9',
    shadow: '0 1px 2px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.06)',
    hoverShadow: '0 8px 24px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.12)',
    hoverBorderColor: 'rgba(255, 255, 255, 0.20)',
    defaultTextColor: '#f8fafc',
    secondaryTextColor: '#94a3b8',
    isLightCard: false,
    isPrecisionSurface: true,
  },
  'alabaster-paper': {
    surface: 'alabaster-paper',
    backgroundColor: '#ffffff',
    borderColor: 'rgba(15, 23, 42, 0.09)',
    borderWidth: '1px',
    blur: 0,
    borderRadius: 12,
    accentColor: '#0284c7',
    shadow: '0 1px 2px rgba(15, 23, 42, 0.04), 0 4px 12px rgba(15, 23, 42, 0.03)',
    hoverShadow: '0 6px 20px rgba(15, 23, 42, 0.08), 0 1px 3px rgba(15, 23, 42, 0.05)',
    hoverBorderColor: 'rgba(15, 23, 42, 0.18)',
    defaultTextColor: '#0f172a',
    secondaryTextColor: '#475569',
    isLightCard: true,
    isPrecisionSurface: true,
  },
  'bauhaus-grid': {
    surface: 'bauhaus-grid',
    backgroundColor: '#ffffff',
    borderColor: '#18181b',
    borderWidth: '1.5px',
    blur: 0,
    borderRadius: 0,
    accentColor: '#ff4f00',
    shadow: 'none',
    hoverShadow: '4px 4px 0 0 #09090b',
    hoverBorderColor: '#ff4f00',
    defaultTextColor: '#09090b',
    secondaryTextColor: '#52525b',
    isLightCard: true,
    isFlatGeometric: true,
  },
  'swiss-paper': {
    surface: 'swiss-paper',
    backgroundColor: '#ffffff',
    borderColor: '#d4d4d8',
    borderWidth: '1px',
    blur: 0,
    borderRadius: 4,
    accentColor: '#2563eb',
    shadow: 'none',
    hoverShadow: '3px 3px 0 0 #09090b',
    hoverBorderColor: '#09090b',
    defaultTextColor: '#09090b',
    secondaryTextColor: '#52525b',
    isLightCard: true,
    isFlatGeometric: true,
  },
  'mono-ink': {
    surface: 'mono-ink',
    backgroundColor: '#121215',
    borderColor: '#27272a',
    borderWidth: '1px',
    blur: 0,
    borderRadius: 4,
    accentColor: '#ff4f00',
    shadow: 'none',
    hoverShadow: '3px 3px 0 0 #ff4f00',
    hoverBorderColor: '#ff4f00',
    defaultTextColor: '#fafafa',
    secondaryTextColor: '#a1a1aa',
    isLightCard: false,
    isFlatGeometric: true,
  },
  'blueprint-slate': {
    surface: 'blueprint-slate',
    backgroundColor: '#11192b',
    borderColor: '#23314b',
    borderWidth: '1px',
    blur: 0,
    borderRadius: 2,
    accentColor: '#00c2a8',
    shadow: 'none',
    hoverShadow: '3px 3px 0 0 #00c2a8',
    hoverBorderColor: '#00c2a8',
    defaultTextColor: '#f1f5f9',
    secondaryTextColor: '#94a3b8',
    isLightCard: false,
    isFlatGeometric: true,
  },
  'nordic-stone': {
    surface: 'nordic-stone',
    backgroundColor: '#ffffff',
    borderColor: '#cbd5e1',
    borderWidth: '1px',
    blur: 0,
    borderRadius: 6,
    accentColor: '#0f766e',
    shadow: 'none',
    hoverShadow: '3px 3px 0 0 #0f766e',
    hoverBorderColor: '#0f766e',
    defaultTextColor: '#111827',
    secondaryTextColor: '#4b5563',
    isLightCard: true,
    isFlatGeometric: true,
  },
  'ocean-glass': {
    surface: 'ocean-glass',
    backgroundColor: 'rgba(15, 42, 74, 0.56)',
    borderColor: 'rgba(147, 197, 253, 0.28)',
    borderWidth: '1px',
    blur: 14,
    borderRadius: 18,
    accentColor: '#38bdf8',
    shadow: '0 10px 28px rgba(2, 12, 27, 0.26), inset 0 1px 0 rgba(255, 255, 255, 0.14)',
    hoverShadow: '0 14px 32px rgba(2, 18, 40, 0.38), 0 0 0 1px rgba(56, 189, 248, 0.45)',
    hoverBorderColor: 'rgba(56, 189, 248, 0.58)',
    defaultTextColor: '#f8fafc',
    secondaryTextColor: 'rgba(226, 232, 240, 0.88)',
    isLightCard: false,
    isLiquidGlass: true,
  },
  'mist-paper': {
    surface: 'mist-paper',
    backgroundColor: 'rgba(255, 252, 246, 0.92)',
    borderColor: 'rgba(148, 163, 184, 0.36)',
    borderWidth: '1px',
    blur: 6,
    borderRadius: 14,
    accentColor: '#0284c7',
    shadow: '0 4px 16px rgba(15, 23, 42, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.75)',
    hoverShadow: '0 10px 24px rgba(15, 23, 42, 0.13), 0 0 0 1px rgba(2, 132, 199, 0.28)',
    hoverBorderColor: 'rgba(2, 132, 199, 0.48)',
    defaultTextColor: '#1e293b',
    secondaryTextColor: '#475569',
    isLightCard: true,
  },
  'midnight-graphite': {
    surface: 'midnight-graphite',
    backgroundColor: 'rgba(17, 21, 28, 0.88)',
    borderColor: 'rgba(56, 189, 248, 0.26)',
    borderWidth: '1px',
    blur: 10,
    borderRadius: 14,
    accentColor: '#22d3ee',
    shadow: '0 8px 24px rgba(2, 6, 23, 0.46), inset 0 1px 0 rgba(255, 255, 255, 0.05)',
    hoverShadow: '0 12px 28px rgba(2, 6, 23, 0.6), 0 0 0 1px rgba(34, 211, 238, 0.42)',
    hoverBorderColor: 'rgba(34, 211, 238, 0.65)',
    defaultTextColor: '#f1f5f9',
    secondaryTextColor: '#cbd5e1',
    isLightCard: false,
  },
}

export function isAppearancePresetId(value: unknown): value is AppearancePresetId {
  return typeof value === 'string' && (APPEARANCE_PRESET_IDS as readonly string[]).includes(value)
}

export function isLiquidGlassSurface(surface?: CardSurfacePresetId | null, blur?: number): boolean {
  if (surface === 'tahoe-daylight' || surface === 'midnight-prism' || surface === 'ocean-glass')
    return true
  if (surface === 'mist-paper' || surface === 'midnight-graphite')
    return blur === undefined ? true : blur > 0
  if (surface === 'default')
    return typeof blur === 'number' && blur > 0
  return false
}

export function isPrecisionSurface(surface?: CardSurfacePresetId | null): boolean {
  return surface === 'obsidian-slate' || surface === 'alabaster-paper'
}

export function isFlatGeometricSurface(surface?: CardSurfacePresetId | null): boolean {
  return surface === 'bauhaus-grid'
    || surface === 'swiss-paper'
    || surface === 'mono-ink'
    || surface === 'blueprint-slate'
    || surface === 'nordic-stone'
}

export function isPanelLayoutMode(value: unknown): value is PanelLayoutMode {
  return value === 'standard' || value === 'compact' || value === 'dock'
}

export function isCardSurfacePresetId(value: unknown): value is CardSurfacePresetId {
  return value === 'default' || isAppearancePresetId(value)
}

export function isIconBadgeStyleId(value: unknown): value is IconBadgeStyleId {
  return value === 'default' || value === 'precision' || value === 'bauhaus' || value === 'glass' || value === 'soft' || value === 'outline'
}

export function isWallpaperTone(value: unknown): value is WallpaperTone {
  return value === 'dark' || value === 'light'
}

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = (typeof value === 'string' && value.trim() !== '') ? Number(value) : value
  if (typeof num !== 'number' || !Number.isFinite(num))
    return fallback
  return Math.min(max, Math.max(min, num))
}

export function isLegacyDefaultCardBackground(color?: string | null): boolean {
  if (!color)
    return true
  const normalized = color.trim().toLowerCase()
  return normalized === '' || normalized === LEGACY_DEFAULT_CARD_BG
}

export function normalizeScopes(scopes?: Partial<AppearancePresetScopes> | null, presetId?: AppearancePresetId): AppearancePresetScopes {
  return {
    wallpaper: scopes?.wallpaper ?? (isClearGlass(presetId) ? false : DEFAULT_APPEARANCE_SCOPES.wallpaper),
    cardStyle: scopes?.cardStyle ?? DEFAULT_APPEARANCE_SCOPES.cardStyle,
    iconStyle: scopes?.iconStyle ?? DEFAULT_APPEARANCE_SCOPES.iconStyle,
  }
}

export function hasSelectedScope(scopes: AppearancePresetScopes): boolean {
  return scopes.wallpaper || scopes.cardStyle || scopes.iconStyle
}

const DEFAULT_LIGHT_SURFACE_TOKENS: CardSurfaceTokens = {
  surface: 'default',
  backgroundColor: 'rgba(255, 255, 255, 0.88)',
  borderColor: 'rgba(15, 23, 42, 0.12)',
  borderWidth: '1px',
  blur: 0,
  borderRadius: 16,
  accentColor: '#0284c7',
  shadow: '0 4px 16px rgba(15, 23, 42, 0.08)',
  hoverShadow: '0 10px 24px rgba(15, 23, 42, 0.14)',
  hoverBorderColor: 'rgba(15, 23, 42, 0.22)',
  defaultTextColor: '#0f172a',
  secondaryTextColor: '#475569',
  isLightCard: true,
}

const BUILTIN_WALLPAPER_BY_PATH = new Map<string, AppearancePresetId>(
  APPEARANCE_PRESET_IDS.map(id => [APPEARANCE_PRESETS[id].wallpaper.backgroundImageSrc, id]),
)

export function findBuiltinWallpaperPresetId(
  src?: string | null,
  currentOrigin?: string | null,
): AppearancePresetId | null {
  if (!src)
    return null
  const trimmed = src.trim()
  if (!trimmed)
    return null

  // Exact leading-slash or repo-relative built-in path (never protocol-relative "//host/..." or external schemes)
  if (!trimmed.startsWith('//') && !/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    const withoutQueryOrHash = trimmed.split(/[?#]/, 1)[0]
    const normalizedPath = withoutQueryOrHash.startsWith('./')
      ? withoutQueryOrHash.slice(1)
      : withoutQueryOrHash.startsWith('/')
        ? withoutQueryOrHash
        : `/${withoutQueryOrHash}`
    return BUILTIN_WALLPAPER_BY_PATH.get(normalizedPath) ?? null
  }

  // Absolute and protocol-relative URLs must resolve to this panel's origin.
  const origin = currentOrigin ?? (typeof window !== 'undefined' ? window.location?.origin : undefined)
  if (!origin || origin === 'null')
    return null
  try {
    const parsed = new URL(trimmed, origin)
    if (parsed.origin !== origin)
      return null
    return BUILTIN_WALLPAPER_BY_PATH.get(parsed.pathname) ?? null
  }
  catch {
    return null
  }
}

export function inferWallpaperToneFromSrc(src?: string | null): WallpaperTone {
  const presetId = findBuiltinWallpaperPresetId(src)
  if (presetId)
    return APPEARANCE_PRESETS[presetId].wallpaper.wallpaperTone
  return 'dark'
}

export function applyWallpaperSource<T extends AppearancePanelConfig>(
  current: T,
  backgroundImageSrc: string,
): T {
  const presetId = findBuiltinWallpaperPresetId(backgroundImageSrc)
  return normalizePanelAppearance({
    ...current,
    backgroundImageSrc,
    wallpaperTone: presetId ? APPEARANCE_PRESETS[presetId].wallpaper.wallpaperTone : undefined,
  })
}

export function isPresetTextProtectionActive(rawConfig: AppearancePanelConfig): boolean {
  if (isWallpaperTone(rawConfig.wallpaperTone))
    return true
  if (isAppearancePresetId(rawConfig.cardSurface))
    return true
  if (isIconBadgeStyleId(rawConfig.iconBadgeStyle) && rawConfig.iconBadgeStyle !== 'default')
    return true
  return findBuiltinWallpaperPresetId(rawConfig.backgroundImageSrc) !== null
}

export function mergePanelAppearanceWithDefaults<T extends AppearancePanelConfig>(
  defaults: T,
  raw?: Partial<T> | null,
): T {
  if (!raw)
    return normalizePanelAppearance<T>({ ...defaults })

  const merged: T = {
    ...defaults,
    ...raw,
  }

  // When incoming config switches cardSurface without explicitly specifying card tokens,
  // reset omitted card tokens to the incoming surface's own defaults rather than leaking
  // the base defaults' colors/borders as bogus "custom overrides".
  if (isCardSurfacePresetId(raw.cardSurface) && raw.cardSurface !== defaults.cardSurface) {
    const nextSurfaceDefaults = SURFACE_DEFAULTS[raw.cardSurface]
    if (typeof raw.cardBackgroundColor !== 'string' || raw.cardBackgroundColor.trim() === '')
      merged.cardBackgroundColor = nextSurfaceDefaults.backgroundColor
    if (typeof raw.cardBorderColor !== 'string' || raw.cardBorderColor.trim() === '')
      merged.cardBorderColor = nextSurfaceDefaults.borderColor
    if (raw.cardBlur === undefined)
      merged.cardBlur = nextSurfaceDefaults.blur
    if (raw.cardBorderRadius === undefined)
      merged.cardBorderRadius = nextSurfaceDefaults.borderRadius
    if (typeof raw.cardAccentColor !== 'string' || raw.cardAccentColor.trim() === '')
      merged.cardAccentColor = nextSurfaceDefaults.accentColor
  }

  // If incoming config provides a wallpaper without an explicit wallpaperTone, avoid
  // inheriting a stale tone from defaults (preserving unknown tone on legacy custom wallpapers).
  if (typeof raw.backgroundImageSrc === 'string' && !isWallpaperTone(raw.wallpaperTone)) {
    const builtinId = findBuiltinWallpaperPresetId(raw.backgroundImageSrc)
    if (builtinId)
      merged.wallpaperTone = APPEARANCE_PRESETS[builtinId].wallpaper.wallpaperTone
    else
      delete merged.wallpaperTone
  }

  return normalizePanelAppearance<T>(merged)
}

export function mergeStoredPanelAppearance<T extends AppearancePanelConfig>(defaults: T, raw?: Partial<T> | null): T {
  // Stored configurations from before appearance presets used the legacy card and badge.
  return mergePanelAppearanceWithDefaults<T>(defaults, raw && {
    ...raw,
    cardSurface: isCardSurfacePresetId(raw.cardSurface) ? raw.cardSurface : 'default',
    iconBadgeStyle: isIconBadgeStyleId(raw.iconBadgeStyle) ? raw.iconBadgeStyle : 'default',
  })
}

export function normalizePanelAppearance<T extends AppearancePanelConfig>(config: T): T {
  const surface: CardSurfacePresetId = isCardSurfacePresetId(config.cardSurface) ? config.cardSurface : 'default'
  const surfaceDefaults = SURFACE_DEFAULTS[surface]
  const explicitTone: WallpaperTone | undefined = isWallpaperTone(config.wallpaperTone)
    ? config.wallpaperTone
    : undefined
  const iconBadgeStyle: IconBadgeStyleId = isIconBadgeStyleId(config.iconBadgeStyle) ? config.iconBadgeStyle : 'default'

  const cardBlur = config.cardBlur === undefined
    ? surfaceDefaults.blur
    : clampNumber(config.cardBlur, 0, 24, surfaceDefaults.blur)
  const cardBorderRadius = config.cardBorderRadius === undefined
    ? surfaceDefaults.borderRadius
    : clampNumber(config.cardBorderRadius, 0, 24, surfaceDefaults.borderRadius)

  const normalized: T = {
    ...config,
    cardSurface: surface,
    cardBackgroundColor: (typeof config.cardBackgroundColor === 'string' && config.cardBackgroundColor.trim() !== '')
      ? config.cardBackgroundColor
      : surfaceDefaults.backgroundColor,
    cardBorderColor: (typeof config.cardBorderColor === 'string' && config.cardBorderColor.trim() !== '')
      ? config.cardBorderColor
      : surfaceDefaults.borderColor,
    cardBlur,
    cardBorderRadius,
    cardAccentColor: (typeof config.cardAccentColor === 'string' && config.cardAccentColor.trim() !== '')
      ? config.cardAccentColor
      : surfaceDefaults.accentColor,
    iconBadgeStyle,
  }
  if (typeof config.iconMonochrome === 'boolean')
    normalized.iconMonochrome = config.iconMonochrome
  if (isPanelLayoutMode(config.layoutMode))
    normalized.layoutMode = config.layoutMode
  if (explicitTone)
    normalized.wallpaperTone = explicitTone
  else
    delete normalized.wallpaperTone
  return normalized
}

export function applyAppearancePreset<T extends AppearancePanelConfig>(
  current: T,
  presetId: AppearancePresetId,
  rawScopes?: Partial<AppearancePresetScopes>,
): T {
  const scopes = normalizeScopes(rawScopes, presetId)
  const preset = APPEARANCE_PRESETS[presetId]
  const next: T = { ...current }

  if (!hasSelectedScope(scopes))
    return next

  if (scopes.wallpaper) {
    next.backgroundImageSrc = preset.wallpaper.backgroundImageSrc
    next.backgroundBlur = preset.wallpaper.backgroundBlur
    next.backgroundMaskNumber = preset.wallpaper.backgroundMaskNumber
    next.wallpaperTone = preset.wallpaper.wallpaperTone
  }

  if (scopes.cardStyle) {
    next.cardSurface = preset.cardStyle.cardSurface
    next.cardBackgroundColor = preset.cardStyle.cardBackgroundColor
    next.cardBorderColor = preset.cardStyle.cardBorderColor
    next.cardBlur = preset.cardStyle.cardBlur
    next.cardBorderRadius = preset.cardStyle.cardBorderRadius
    next.cardAccentColor = preset.cardStyle.cardAccentColor
  }

  if (scopes.iconStyle) {
    next.iconStyle = preset.iconStyle.iconStyle
    next.iconBadgeStyle = preset.iconStyle.iconBadgeStyle
    next.iconTextColor = preset.iconStyle.iconTextColor
    next.iconTextInfoHideDescription = preset.iconStyle.iconTextInfoHideDescription
    next.iconTextIconHideTitle = preset.iconStyle.iconTextIconHideTitle
    if (preset.iconStyle.iconMonochrome !== undefined)
      next.iconMonochrome = preset.iconStyle.iconMonochrome
  }

  return normalizePanelAppearance(next)
}

export function applyCardSurfaceDefaults<T extends AppearancePanelConfig>(
  current: T,
  surface: CardSurfacePresetId,
): T {
  const tokens = SURFACE_DEFAULTS[surface]
  return normalizePanelAppearance({
    ...current,
    cardSurface: surface,
    cardBackgroundColor: tokens.backgroundColor,
    cardBorderColor: tokens.borderColor,
    cardBlur: tokens.blur,
    cardBorderRadius: tokens.borderRadius,
    cardAccentColor: tokens.accentColor,
  })
}

export interface ParsedRgba {
  r: number
  g: number
  b: number
  a: number
}

export function parseCssColor(color?: string | null): ParsedRgba | null {
  if (!color)
    return null
  const value = color.trim().toLowerCase()
  if (!value || value === 'transparent')
    return { r: 0, g: 0, b: 0, a: 0 }

  if (value === 'white')
    return { r: 255, g: 255, b: 255, a: 1 }
  if (value === 'black')
    return { r: 0, g: 0, b: 0, a: 1 }

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value)
  if (hexMatch) {
    const hex = hexMatch[1]
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16)
      const g = parseInt(hex[1] + hex[1], 16)
      const b = parseInt(hex[2] + hex[2], 16)
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1
      return { r, g, b, a }
    }
    const r = parseInt(hex.slice(0, 2), 16)
    const g = parseInt(hex.slice(2, 4), 16)
    const b = parseInt(hex.slice(4, 6), 16)
    const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
    return { r, g, b, a }
  }

  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(value)
  if (rgbMatch) {
    return {
      r: clampNumber(Number(rgbMatch[1]), 0, 255, 0),
      g: clampNumber(Number(rgbMatch[2]), 0, 255, 0),
      b: clampNumber(Number(rgbMatch[3]), 0, 255, 0),
      a: rgbMatch[4] === undefined ? 1 : clampNumber(Number(rgbMatch[4]), 0, 1, 1),
    }
  }

  return null
}

function compositeOver(fg: ParsedRgba, bg: ParsedRgba): ParsedRgba {
  const alpha = clampNumber(fg.a, 0, 1, 1)
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
    a: 1,
  }
}

export function relativeLuminance(color: ParsedRgba): number {
  const toLinear = (channel: number) => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * toLinear(color.r) + 0.7152 * toLinear(color.g) + 0.0722 * toLinear(color.b)
}

export function contrastRatio(foregroundColor: string, backgroundColor: string, canvasFallback = '#0b192c'): number {
  const fg = parseCssColor(foregroundColor)
  const bgRaw = parseCssColor(backgroundColor)
  const canvas = parseCssColor(canvasFallback) ?? { r: 11, g: 25, b: 44, a: 1 }
  if (!fg || !bgRaw)
    return 1
  const bg = bgRaw.a < 1 ? compositeOver(bgRaw, canvas) : bgRaw
  const effectiveFg = fg.a < 1 ? compositeOver(fg, bg) : fg
  const l1 = relativeLuminance(effectiveFg)
  const l2 = relativeLuminance(bg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

export function isLightColor(color?: string | null, canvasFallback = '#111827'): boolean {
  const parsed = parseCssColor(color)
  if (!parsed)
    return false
  const canvas = parseCssColor(canvasFallback) ?? { r: 17, g: 24, b: 39, a: 1 }
  const effective = parsed.a < 1 ? compositeOver(parsed, canvas) : parsed
  // WCAG 2.1 exact perceptual midpoint where dark and light text have equal contrast (~0.1791)
  return relativeLuminance(effective) > 0.179
}

export function pickReadableTextColor(
  backgroundColor: string,
  canvasFallback = '#111827',
  darkCandidate = '#0f172a',
  lightCandidate = '#f8fafc',
): string {
  const darkRatio = contrastRatio(darkCandidate, backgroundColor, canvasFallback)
  const lightRatio = contrastRatio(lightCandidate, backgroundColor, canvasFallback)
  return darkRatio >= lightRatio ? darkCandidate : lightCandidate
}

export function resolveAccessibleTextColor(
  backgroundColor: string,
  canvasFallback = '#111827',
  preferredDark = '#1e293b',
  preferredLight = '#f8fafc',
): string {
  const tier1 = pickReadableTextColor(backgroundColor, canvasFallback, preferredDark, preferredLight)
  if (contrastRatio(tier1, backgroundColor, canvasFallback) >= 4.5)
    return tier1
  const tier2 = pickReadableTextColor(backgroundColor, canvasFallback, '#0f172a', '#ffffff')
  if (contrastRatio(tier2, backgroundColor, canvasFallback) >= 4.5)
    return tier2
  return pickReadableTextColor(backgroundColor, canvasFallback, '#000000', '#ffffff')
}

export function resolveIconForegroundColor(
  iconBackground?: string | null,
  canvasFallback = '#111827',
): string {
  const effectiveBg = (iconBackground && iconBackground.trim() !== '' && iconBackground.trim().toLowerCase() !== 'transparent')
    ? iconBackground
    : canvasFallback
  return resolveAccessibleTextColor(effectiveBg, canvasFallback, '#1e293b', '#f8fafc')
}

function areCssColorsEqual(a?: string | null, b?: string | null): boolean {
  if (!a || !b)
    return false
  const trimA = a.trim().toLowerCase()
  const trimB = b.trim().toLowerCase()
  if (trimA === trimB)
    return true
  const parsedA = parseCssColor(trimA)
  const parsedB = parseCssColor(trimB)
  if (!parsedA || !parsedB)
    return false
  return parsedA.r === parsedB.r && parsedA.g === parsedB.g && parsedA.b === parsedB.b && parsedA.a === parsedB.a
}

function formatRgbaColor(r: number, g: number, b: number, a: number): string {
  const cr = Math.max(0, Math.min(255, Math.round(r)))
  const cg = Math.max(0, Math.min(255, Math.round(g)))
  const cb = Math.max(0, Math.min(255, Math.round(b)))
  if (a === 1)
    return `#${[cr, cg, cb].map(v => v.toString(16).padStart(2, '0')).join('')}`
  return `rgba(${cr}, ${cg}, ${cb}, ${a})`
}

function adaptCardColorForMode(
  rawColor: string | undefined,
  activeSurfaceDefaultColor: string,
  modeBaseColor: string,
  targetMode: ThemeColorMode,
  canvasFallback: string,
): string {
  const trimmed = rawColor?.trim()
  if (!trimmed || areCssColorsEqual(trimmed, activeSurfaceDefaultColor))
    return modeBaseColor

  const wantLight = targetMode === 'light'
  if (isLightColor(trimmed, canvasFallback) === wantLight)
    return trimmed

  const parsedCustom = parseCssColor(trimmed)
  const parsedTarget = parseCssColor(modeBaseColor)
  if (!parsedCustom || !parsedTarget)
    return modeBaseColor

  // Blend RGB toward the target mode's surface while preserving user's custom alpha/opacity and subtle hue
  const blend = 0.84
  const adapted = formatRgbaColor(
    parsedCustom.r + (parsedTarget.r - parsedCustom.r) * blend,
    parsedCustom.g + (parsedTarget.g - parsedCustom.g) * blend,
    parsedCustom.b + (parsedTarget.b - parsedCustom.b) * blend,
    parsedCustom.a,
  )
  if (isLightColor(adapted, canvasFallback) === wantLight)
    return adapted
  return formatRgbaColor(parsedTarget.r, parsedTarget.g, parsedTarget.b, parsedCustom.a)
}

function resolveCanvasFallbackForSurface(
  paletteSurface: CardSurfacePresetId,
  isLightCanvas: boolean,
  wallpaperPresetId?: AppearancePresetId | null,
): string {
  const refSurface: CardSurfacePresetId = (paletteSurface === 'default' && wallpaperPresetId)
    ? wallpaperPresetId
    : paletteSurface

  if (isClearGlass(refSurface))
    return isLightCanvas ? '#c6e7ff' : '#072040'
  if (isLightCanvas) {
    if (refSurface === 'tahoe-daylight')
      return '#e3effc'
    if (refSurface === 'alabaster-paper')
      return '#f4f4f1'
    if (refSurface === 'bauhaus-grid')
      return '#f4f1ea'
    if (refSurface === 'swiss-paper')
      return '#f5f5f3'
    if (refSurface === 'nordic-stone')
      return '#eceef0'
    return '#eef2f5'
  }
  if (refSurface === 'midnight-prism')
    return '#060d1c'
  if (refSurface === 'obsidian-slate')
    return '#0b0d11'
  if (refSurface === 'mono-ink')
    return '#09090b'
  if (refSurface === 'blueprint-slate')
    return '#0c1220'
  if (refSurface === 'ocean-glass')
    return '#071b34'
  if (refSurface === 'midnight-graphite')
    return '#0a0d14'
  return '#363636'
}

export function resolveHomepageThemeVars(
  rawConfig: AppearancePanelConfig,
  colorMode?: ThemeColorMode,
  solidGlass = false,
): HomepageThemeResolution {
  const config = normalizePanelAppearance(rawConfig)
  const surface = config.cardSurface ?? 'default'
  const base = SURFACE_DEFAULTS[surface]
  const clear = isClearGlass(surface)
  const rawBgSrc = config.backgroundImageSrc?.trim() ?? ''
  const rawMaskNumber = clampNumber(config.backgroundMaskNumber, 0, 1, 0)
  const builtinWallpaperId = findBuiltinWallpaperPresetId(rawBgSrc)
  const configuredTone = config.wallpaperTone ?? inferWallpaperToneFromSrc(rawBgSrc)

  let effectiveWallpaperPresetId: AppearancePresetId | null = builtinWallpaperId
  let wallpaperSrc = rawBgSrc
  let wallpaperMaskColor = `rgba(0,0,0,${rawMaskNumber})`
  let isLightCanvas = configuredTone === 'light'
  let isDarkScrimmedCustomWallpaper = false

  if (colorMode) {
    if (builtinWallpaperId) {
      const presetWall = APPEARANCE_PRESETS[builtinWallpaperId].wallpaper
      if (presetWall.wallpaperTone !== colorMode) {
        const counterpartWallId = PRESET_COUNTERPART_MAP[builtinWallpaperId]
        const counterpartWall = APPEARANCE_PRESETS[counterpartWallId].wallpaper
        effectiveWallpaperPresetId = counterpartWallId
        wallpaperSrc = counterpartWall.backgroundImageSrc
        const isDefaultMask = Math.abs(rawMaskNumber - presetWall.backgroundMaskNumber) < 0.001
        const effectiveMask = isDefaultMask ? counterpartWall.backgroundMaskNumber : rawMaskNumber
        wallpaperMaskColor = `rgba(0,0,0,${effectiveMask})`
      }
      isLightCanvas = colorMode === 'light'
    }
    else if (!rawBgSrc) {
      isLightCanvas = colorMode === 'light'
    }
    else if (colorMode === 'dark' && !clear) {
      isLightCanvas = false
      if (configuredTone === 'light') {
        // Account for pure white wallpaper and the translucent group-count badge above it.
        const scrimOpacity = Math.max(rawMaskNumber, 0.64)
        wallpaperMaskColor = `rgba(9,11,16,${scrimOpacity})`
        isDarkScrimmedCustomWallpaper = true
      }
    }
    else {
      // Custom photo wallpaper in Light Mode: keep white chrome text over dark photos so text never vanishes
      isLightCanvas = configuredTone === 'light'
    }
  }

  const surfaceMatchesMode = !colorMode || (colorMode === 'light') === base.isLightCard
  const effectivePaletteSurface: CardSurfacePresetId = surfaceMatchesMode
    ? surface
    : surface === 'default'
      ? 'default'
      : PRESET_COUNTERPART_MAP[surface]
  const modeBase: CardSurfaceTokens = surfaceMatchesMode
    ? base
    : surface === 'default'
      ? DEFAULT_LIGHT_SURFACE_TOKENS
      : SURFACE_DEFAULTS[PRESET_COUNTERPART_MAP[surface]]

  const blur = config.cardBlur ?? base.blur
  const isFlat = isFlatGeometricSurface(surface)
  const isPrecision = isPrecisionSurface(surface)
  const isLiquidGlass = isLiquidGlassSurface(surface, blur)
  const canvasFallback = resolveCanvasFallbackForSurface(effectivePaletteSurface, isLightCanvas, effectiveWallpaperPresetId)
  const wallpaperBackdrop = compositeColorOver(wallpaperMaskColor, isDarkScrimmedCustomWallpaper ? '#ffffff' : canvasFallback)
  const wallpaperRange = (colorMode && rawBgSrc && !builtinWallpaperId)
    ? compositeBackgroundRange(wallpaperMaskColor, ['#000000', '#ffffff'])
    : undefined

  const borderRadius = config.cardBorderRadius ?? base.borderRadius
  const accentColor = config.cardAccentColor || base.accentColor

  const configuredBackground = colorMode
    ? adaptCardColorForMode(config.cardBackgroundColor, base.backgroundColor, modeBase.backgroundColor, colorMode, canvasFallback)
    : (config.cardBackgroundColor || base.backgroundColor)

  // Resolve the final fill before calculating any ink, badges or rails.
  // A light wallpaper under a strong user mask can actually be dark.
  const opaqueGlass = (color: string) => isLightColor(color, wallpaperBackdrop) ? '#f3faff' : '#112c45'
  const glassControl = solidGlass ? opaqueGlass(modeBase.backgroundColor) : modeBase.backgroundColor
  const backgroundColor = (clear && solidGlass && (parseCssColor(configuredBackground)?.a ?? 1) < 1)
    ? opaqueGlass(configuredBackground)
    : configuredBackground
  const rawBorder = config.cardBorderColor?.trim()
  let borderColor: string
  if (colorMode && (!rawBorder || areCssColorsEqual(rawBorder, base.borderColor))) {
    borderColor = (colorMode === 'dark' && surface === 'bauhaus-grid')
      ? '#3f3f46'
      : modeBase.borderColor
  }
  else {
    borderColor = rawBorder || modeBase.borderColor
  }

  let hoverShadow = modeBase.hoverShadow
  let hoverBorderColor = modeBase.hoverBorderColor
  if (colorMode === 'dark' && !surfaceMatchesMode && isFlat) {
    hoverBorderColor = accentColor
    hoverShadow = surface === 'bauhaus-grid'
      ? `4px 4px 0 0 ${accentColor}`
      : `3px 3px 0 0 ${accentColor}`
  }

  const isLightCard = isLightColor(backgroundColor, wallpaperBackdrop)
  const cardDefaultTextColor = resolveAccessibleTextColor(backgroundColor, wallpaperBackdrop, '#0f172a', '#f8fafc')
  const cardSecondaryTextColor = resolveSecondaryTextColor(backgroundColor, wallpaperBackdrop, cardDefaultTextColor, '#94a3b8')

  const card: CardSurfaceTokens = {
    surface,
    backgroundColor,
    borderColor,
    borderWidth: base.borderWidth,
    blur,
    borderRadius,
    accentColor,
    shadow: modeBase.shadow,
    hoverShadow,
    hoverBorderColor,
    defaultTextColor: cardDefaultTextColor,
    secondaryTextColor: cardSecondaryTextColor,
    isLightCard,
    isFlatGeometric: isFlat,
    isPrecisionSurface: isPrecision,
    isLiquidGlass,
  }

  const preferredChromeText = isLightCanvas ? '#0f172a' : '#ffffff'
  const chromeTextColor = contrastRatio(preferredChromeText, wallpaperBackdrop) >= 4.5
    ? preferredChromeText
    : resolveAccessibleTextColor(wallpaperBackdrop)
  const chromeMutedColor = resolveSecondaryTextColor(
    wallpaperBackdrop, wallpaperBackdrop, chromeTextColor,
    isDarkScrimmedCustomWallpaper ? '#f1f5f9' : '#94a3b8',
  )
  const groupCountRange = compositeBackgroundRange('rgba(148, 163, 184, 0.14)', wallpaperRange)
  const chromeBackground = resolveTextBackground(chromeTextColor, wallpaperRange)
    ?? resolveTextBackground(chromeMutedColor, wallpaperRange)
    ?? resolveTextBackground(chromeMutedColor, groupCountRange)
  const useChromeShadow = !isLightCanvas && (isDarkScrimmedCustomWallpaper || (!isFlat && !isPrecision))
  const chromeTextShadow = useChromeShadow ? '0 2px 16px rgba(0, 0, 0, 0.55)' : 'none'
  const smallTitleShadow = useChromeShadow ? '0 1px 3px rgba(0, 0, 0, 0.88)' : 'none'

  const searchSurface = clear
    ? glassControl
    : (effectivePaletteSurface === 'alabaster-paper' || effectivePaletteSurface === 'bauhaus-grid' || effectivePaletteSurface === 'swiss-paper' || effectivePaletteSurface === 'nordic-stone')
        ? '#ffffff'
        : effectivePaletteSurface === 'tahoe-daylight'
          ? 'rgba(255, 255, 255, 0.26)'
          : effectivePaletteSurface === 'midnight-prism'
            ? 'rgba(26, 26, 26, 0.30)'
            : effectivePaletteSurface === 'obsidian-slate'
              ? '#14171f'
              : effectivePaletteSurface === 'mono-ink'
                ? '#121215'
                : effectivePaletteSurface === 'blueprint-slate'
                  ? '#11192b'
                  : isLightCard
                    ? (effectivePaletteSurface === 'default' ? 'rgba(255, 255, 255, 0.92)' : 'rgba(255, 252, 246, 0.94)')
                    : effectivePaletteSurface === 'ocean-glass'
                      ? 'rgba(15, 42, 74, 0.62)'
                      : effectivePaletteSurface === 'midnight-graphite'
                        ? 'rgba(17, 21, 28, 0.90)'
                        : isLightCanvas
                          ? 'rgba(255, 252, 246, 0.90)'
                          : LEGACY_DEFAULT_CARD_BG

  const searchIsLight = isLightColor(searchSurface, clear ? wallpaperBackdrop : canvasFallback)
  const searchTextColor = searchIsLight ? '#0f172a' : '#f8fafc'
  const searchBorderColor = effectivePaletteSurface === 'tahoe-daylight'
    ? 'rgba(255, 255, 255, 0.68)'
    : effectivePaletteSurface === 'midnight-prism'
      ? 'rgba(255, 255, 255, 0.22)'
      : effectivePaletteSurface === 'obsidian-slate'
        ? 'rgba(255, 255, 255, 0.11)'
        : effectivePaletteSurface === 'alabaster-paper'
          ? 'rgba(15, 23, 42, 0.12)'
          : effectivePaletteSurface === 'bauhaus-grid'
            ? '#18181b'
            : effectivePaletteSurface === 'swiss-paper'
              ? '#d4d4d8'
              : effectivePaletteSurface === 'nordic-stone'
                ? '#cbd5e1'
                : effectivePaletteSurface === 'mono-ink'
                  ? (surface === 'bauhaus-grid' ? '#3f3f46' : '#27272a')
                  : effectivePaletteSurface === 'blueprint-slate'
                    ? '#23314b'
                    : searchIsLight
                      ? (effectivePaletteSurface === 'default' ? 'rgba(15, 23, 42, 0.16)' : 'rgba(148, 163, 184, 0.52)')
                      : effectivePaletteSurface === 'midnight-graphite'
                        ? 'rgba(56, 189, 248, 0.34)'
                        : effectivePaletteSurface === 'ocean-glass'
                          ? 'rgba(147, 197, 253, 0.36)'
                          : 'rgba(255, 255, 255, 0.42)'
  const searchPlaceholderColor = searchIsLight ? '#475569' : '#cbd5e1'
  const searchRange = compositeBackgroundRange(searchSurface, wallpaperRange)
  const searchBackground = resolveTextBackground(searchTextColor, searchRange)
    ?? resolveTextBackground(searchPlaceholderColor, searchRange)
    ?? searchSurface

  const useLightControl = isLightCanvas || (colorMode === 'light' && isLightCard)
  const controlSurface = clear
    ? glassControl
    : (effectivePaletteSurface === 'alabaster-paper' || effectivePaletteSurface === 'bauhaus-grid' || effectivePaletteSurface === 'swiss-paper' || effectivePaletteSurface === 'nordic-stone')
        ? '#ffffff'
        : effectivePaletteSurface === 'tahoe-daylight'
          ? 'rgba(255, 255, 255, 0.28)'
          : effectivePaletteSurface === 'midnight-prism'
            ? 'rgba(26, 26, 26, 0.32)'
            : effectivePaletteSurface === 'obsidian-slate'
              ? '#14171f'
              : effectivePaletteSurface === 'mono-ink'
                ? '#121215'
                : effectivePaletteSurface === 'blueprint-slate'
                  ? '#11192b'
                  : useLightControl
                    ? (effectivePaletteSurface === 'default' ? 'rgba(255, 255, 255, 0.92)' : 'rgba(255, 252, 246, 0.92)')
                    : effectivePaletteSurface === 'ocean-glass'
                      ? 'rgba(15, 42, 74, 0.72)'
                      : effectivePaletteSurface === 'midnight-graphite'
                        ? 'rgba(17, 21, 28, 0.88)'
                        : LEGACY_DEFAULT_CARD_BG
  const controlIsLight = isLightColor(controlSurface, clear ? wallpaperBackdrop : canvasFallback)
  const controlTextColor = controlIsLight ? '#09090b' : '#f8fafc'
  const controlBackground = resolveTextBackground(controlTextColor, compositeBackgroundRange(controlSurface, wallpaperRange))
    ?? controlSurface
  const controlBorderColor = effectivePaletteSurface === 'tahoe-daylight'
    ? 'rgba(255, 255, 255, 0.68)'
    : effectivePaletteSurface === 'midnight-prism'
      ? 'rgba(255, 255, 255, 0.22)'
      : effectivePaletteSurface === 'obsidian-slate'
        ? 'rgba(255, 255, 255, 0.11)'
        : effectivePaletteSurface === 'alabaster-paper'
          ? 'rgba(15, 23, 42, 0.11)'
          : effectivePaletteSurface === 'bauhaus-grid'
            ? '#18181b'
            : effectivePaletteSurface === 'swiss-paper'
              ? '#d4d4d8'
              : effectivePaletteSurface === 'nordic-stone'
                ? '#cbd5e1'
                : effectivePaletteSurface === 'mono-ink'
                  ? (surface === 'bauhaus-grid' ? '#3f3f46' : '#27272a')
                  : effectivePaletteSurface === 'blueprint-slate'
                    ? '#23314b'
                    : controlIsLight
                      ? (effectivePaletteSurface === 'default' ? 'rgba(15, 23, 42, 0.16)' : 'rgba(148, 163, 184, 0.46)')
                      : effectivePaletteSurface === 'midnight-graphite'
                        ? 'rgba(56, 189, 248, 0.32)'
                        : effectivePaletteSurface === 'ocean-glass'
                          ? 'rgba(147, 197, 253, 0.32)'
                          : 'rgba(255, 255, 255, 0.16)'

  const iconBadgeStyle = config.iconBadgeStyle ?? 'default'
  const iconBadgeBackground = isLightCard
    ? effectivePaletteSurface === 'alabaster-paper'
      ? '#f1f3f5'
      : effectivePaletteSurface === 'swiss-paper'
        ? '#f4f4f5'
        : effectivePaletteSurface === 'nordic-stone'
          ? '#eef0f2'
          : '#f4f1ea'
    : effectivePaletteSurface === 'obsidian-slate'
      ? '#1d222e'
      : effectivePaletteSurface === 'mono-ink'
        ? '#27272a'
        : '#1e293b'
  const iconBadgeBorder = isLightCard
    ? 'rgba(15, 23, 42, 0.08)'
    : 'rgba(255, 255, 255, 0.08)'
  const searchBadgeBackground = searchIsLight ? '#f4f4f5' : '#1e293b'

  const cssVars: Record<string, string> = {
    '--leon-canvas-fallback': canvasFallback,
    '--leon-chrome-text': chromeTextColor,
    '--leon-chrome-muted': chromeMutedColor,
    ...(chromeBackground && { '--leon-chrome-bg': chromeBackground }),
    '--leon-chrome-shadow': chromeTextShadow,
    '--leon-small-title-shadow': smallTitleShadow,
    '--leon-card-bg': card.backgroundColor,
    '--leon-card-border': card.borderColor,
    '--leon-card-border-width': card.borderWidth,
    '--leon-card-hover-border': card.hoverBorderColor,
    '--leon-card-blur': `${card.blur}px`,
    '--leon-card-backdrop': card.blur > 0
      ? (isLiquidGlass ? `blur(${card.blur}px) saturate(185%) brightness(${isLightCard ? '1.04' : '1.08'})` : `blur(${card.blur}px)`)
      : 'none',
    '--leon-card-radius': `${card.borderRadius}px`,
    '--leon-card-inner-radius': `${isFlat ? Math.max(0, card.borderRadius - 2) : Math.max(8, card.borderRadius - 8)}px`,
    '--leon-card-shadow': card.shadow,
    '--leon-card-hover-shadow': card.hoverShadow,
    '--leon-card-text': card.defaultTextColor,
    '--leon-card-text-secondary': card.secondaryTextColor,
    '--leon-accent-color': card.accentColor,
    '--leon-icon-badge-bg': iconBadgeBackground,
    '--leon-icon-badge-border': iconBadgeBorder,
    ...(clear && { '--clear-menu-bg': opaqueGlass(searchSurface) }),
    '--leon-search-bg': searchBackground,
    '--leon-search-text': searchTextColor,
    '--leon-search-border': searchBorderColor,
    '--leon-search-placeholder': searchPlaceholderColor,
    '--leon-search-badge-bg': searchBadgeBackground,
    '--leon-control-bg': controlBackground,
    '--leon-control-text': controlTextColor,
    '--leon-control-border': controlBorderColor,
  }

  return {
    isLightCanvas,
    isLightCard,
    canvasFallback,
    wallpaperBackdrop,
    wallpaperRange,
    wallpaperSrc,
    wallpaperMaskColor,
    cardSurface: surface,
    iconBadgeStyle,
    iconBadgeBackground,
    card,
    searchBackground,
    searchTextColor,
    controlBackground,
    controlTextColor,
    cssVars,
  }
}

function formatRgb(color: ParsedRgba): string {
  return `rgb(${Math.round(color.r)}, ${Math.round(color.g)}, ${Math.round(color.b)})`
}

function compositeColorOver(topColor: string, bottomColor: string): string {
  const bottom = parseCssColor(bottomColor)
  const top = parseCssColor(topColor)
  if (!top)
    return bottomColor
  if (!bottom)
    return topColor
  if (top.a >= 1)
    return topColor
  return formatRgb(compositeOver(top, bottom))
}

function compositeBackgroundRange(
  layer: string,
  range?: readonly [string, string],
): readonly [string, string] | undefined {
  return range && [compositeColorOver(layer, range[0]), compositeColorOver(layer, range[1])]
}

export function resolveTextBackground(
  textColor: string,
  range?: readonly [string, string],
): string | undefined {
  const ink = parseCssColor(textColor)
  if (!range || !ink)
    return

  // The wallpaper pixels are bounded by black and white through each composited layer.
  // Keep the foreground on the same side of the entire luminance range.
  const darkest = parseCssColor(range[0])
  const lightest = parseCssColor(range[1])
  if (!darkest || !lightest)
    return
  const darkestInk = relativeLuminance(compositeOver(ink, darkest))
  const lightestInk = relativeLuminance(compositeOver(ink, lightest))
  if ((darkestInk + 0.05) / (relativeLuminance(lightest) + 0.05) >= 4.5
    || (relativeLuminance(darkest) + 0.05) / (lightestInk + 0.05) >= 4.5)
    return

  const prefersLight = contrastRatio(textColor, '#ffffff') > contrastRatio(textColor, '#000000')
  const background = prefersLight ? '#f8fafc' : '#0f172a'
  if (contrastRatio(textColor, background) >= 4.5)
    return background
  return prefersLight ? '#ffffff' : '#000000'
}

function resolveSecondaryTextColor(
  background: string,
  backdrop: string,
  primary: string,
  preferredLight: string,
): string {
  const candidates = isLightColor(primary, background)
    ? [preferredLight, '#f8fafc']
    : ['#475569', '#1e293b']
  return candidates.find(color => contrastRatio(color, background, backdrop) >= 4.5) ?? primary
}

function resolveBadgeOverlayBackground(
  badgeStyle: IconBadgeStyleId,
  bauhausBackground: string,
  baseBackground: string,
  isLightSurface = false,
): string {
  switch (badgeStyle) {
    case 'precision':
    case 'bauhaus':
      return bauhausBackground
    case 'glass':
      return compositeColorOver(
        isLightSurface ? 'rgba(116, 116, 128, 0.08)' : 'rgba(118, 118, 128, 0.22)',
        baseBackground,
      )
    case 'soft':
      return compositeColorOver(
        isLightSurface ? 'rgba(15, 23, 42, 0.055)' : 'rgba(255, 255, 255, 0.09)',
        baseBackground,
      )
    case 'outline':
      return compositeColorOver(
        isLightSurface ? 'rgba(15, 23, 42, 0.05)' : 'rgba(30, 41, 59, 0.72)',
        baseBackground,
      )
    default:
      return baseBackground
  }
}

export interface MonitorCardExtendParam {
  backgroundColor?: string
  color?: string
  progressColor?: string
  progressRailColor?: string
}

export interface ResolvedMonitorCardAppearance {
  usesThemeSurface: boolean
  effectiveBackgroundColor: string
  textColor: string
  textBackground?: string
  progressColor: string
  railColor: string
}

export function resolveMonitorCardAppearance(
  rawConfig: AppearancePanelConfig,
  extendParam?: MonitorCardExtendParam | null,
  colorMode?: ThemeColorMode,
  solidGlass = false,
): ResolvedMonitorCardAppearance {
  const theme = resolveHomepageThemeVars(rawConfig, colorMode, solidGlass)
  const usesThemeSurface = isLegacyDefaultCardBackground(extendParam?.backgroundColor)
  const effectiveBackgroundColor = usesThemeSurface
    ? theme.card.backgroundColor
    : (extendParam?.backgroundColor?.trim() || theme.card.backgroundColor)

  const backdrop = theme.wallpaperBackdrop
  const safeText = resolveAccessibleTextColor(effectiveBackgroundColor, backdrop, '#0f172a', '#f8fafc')

  const rawTextColor = extendParam?.color?.trim()
  const usesDefaultText = usesThemeSurface && areCssColorsEqual(rawTextColor, '#fff')
  const textColor = (rawTextColor && !usesDefaultText && contrastRatio(rawTextColor, effectiveBackgroundColor, backdrop) >= 4.5)
    ? rawTextColor
    : safeText

  const rawProgressColor = extendParam?.progressColor?.trim()
  const usesDefaultProgress = usesThemeSurface && areCssColorsEqual(rawProgressColor, '#fff')
  const fallbackProgress = contrastRatio(theme.card.accentColor, effectiveBackgroundColor, backdrop) >= 3
    ? theme.card.accentColor
    : safeText
  const progressColor = (rawProgressColor && !usesDefaultProgress && contrastRatio(rawProgressColor, effectiveBackgroundColor, backdrop) >= 3)
    ? rawProgressColor
    : fallbackProgress

  const defaultRailColor = isLightColor(effectiveBackgroundColor, backdrop) ? 'rgba(9, 9, 11, 0.14)' : 'rgba(255, 255, 255, 0.18)'
  const rawRailColor = extendParam?.progressRailColor?.trim()
  const railColor = (usesThemeSurface && areCssColorsEqual(rawRailColor, '#cfcfcfa8'))
    ? defaultRailColor
    : (rawRailColor || defaultRailColor)

  return {
    usesThemeSurface,
    effectiveBackgroundColor,
    textColor,
    textBackground: resolveTextBackground(textColor, compositeBackgroundRange(effectiveBackgroundColor, theme.wallpaperRange)),
    progressColor,
    railColor,
  }
}

export function resolveCardAppearance(
  rawConfig: AppearancePanelConfig,
  itemIcon?: { backgroundColor?: string } | null,
  colorMode?: ThemeColorMode,
  solidGlass = false,
): ResolvedCardAppearance {
  const theme = resolveHomepageThemeVars(rawConfig, colorMode, solidGlass)
  const hasCustomBackground = !isLegacyDefaultCardBackground(itemIcon?.backgroundColor)
    && !(isClearGlass(theme.cardSurface) && itemIcon?.backgroundColor?.trim().toLowerCase() === 'transparent')
  const backgroundColor = hasCustomBackground
    ? (itemIcon?.backgroundColor as string)
    : theme.card.backgroundColor
  const backdrop = theme.wallpaperBackdrop
  const isLightSurface = isLightColor(backgroundColor, backdrop)

  const configuredText = rawConfig.iconTextColor?.trim()
  const isDefaultWhite = !configuredText || configuredText.toLowerCase() === '#ffffff' || configuredText.toLowerCase() === '#fff'
  const safePrimary = resolveAccessibleTextColor(backgroundColor, backdrop)
  const hasKnownBackground = parseCssColor(backgroundColor)?.a === 1 || (Boolean(colorMode) && !theme.wallpaperSrc)

  const rawCardBg = rawConfig.cardBackgroundColor?.trim() || SURFACE_DEFAULTS[theme.cardSurface].backgroundColor
  const isCardModeAdapted = Boolean(colorMode)
    && !hasCustomBackground
    && (
      (colorMode === 'light') !== SURFACE_DEFAULTS[theme.cardSurface].isLightCard
      || !areCssColorsEqual(backgroundColor, rawCardBg)
    )

  let textColor: string
  if (isDefaultWhite) {
    textColor = safePrimary
  }
  else if (!isPresetTextProtectionActive(rawConfig) && !isCardModeAdapted && !hasKnownBackground) {
    textColor = configuredText
  }
  else {
    // Preserve explicit custom text color unless contrast against the actual card surface drops below WCAG AA (4.5:1)
    const ratio = contrastRatio(configuredText, backgroundColor, backdrop)
    textColor = ratio < 4.5 ? safePrimary : configuredText
  }

  const textIsDark = !isLightColor(textColor, backgroundColor)
  const cardRange = compositeBackgroundRange(backgroundColor, theme.wallpaperRange)
  const textBackground = resolveTextBackground(textColor, cardRange)
  const textSurface = textBackground ?? backgroundColor
  const readablePrimary = contrastRatio(textColor, textSurface, backdrop) >= 4.5 ? textColor : safePrimary
  let secondaryTextColor = resolveSecondaryTextColor(textSurface, backdrop, readablePrimary, '#e2e8f0')
  if (!textBackground && resolveTextBackground(secondaryTextColor, cardRange))
    secondaryTextColor = textColor

  return {
    hasCustomBackground,
    backgroundColor,
    borderColor: hasCustomBackground ? 'rgba(255, 255, 255, 0.16)' : theme.card.borderColor,
    borderRadius: `${theme.card.borderRadius}px`,
    backdropFilter: (!hasCustomBackground && theme.card.blur > 0)
      ? (theme.card.isLiquidGlass
          ? `blur(${theme.card.blur}px) saturate(185%) brightness(${isLightSurface ? '1.04' : '1.08'})`
          : `blur(${theme.card.blur}px)`)
      : 'none',
    textColor,
    secondaryTextColor,
    textBackground,
    isLightSurface,
    useTextShadow: !textIsDark && !isLightSurface,
  }
}

export function resolveIconBadgeBackgroundColor(
  rawConfig: AppearancePanelConfig,
  itemIcon?: { backgroundColor?: string } | null,
  colorMode?: ThemeColorMode,
): string {
  const theme = resolveHomepageThemeVars(rawConfig, colorMode)
  const card = resolveCardAppearance(rawConfig, itemIcon, colorMode)
  return resolveCardIconBackground(theme, card, theme.wallpaperBackdrop, false)
}

export function resolveSmallIconBackgroundColor(
  rawConfig: AppearancePanelConfig,
  itemIcon?: { backgroundColor?: string } | null,
  forceBackground?: string | null,
  colorMode?: ThemeColorMode,
): string {
  const theme = resolveHomepageThemeVars(rawConfig, colorMode)
  const card = resolveCardAppearance(rawConfig, itemIcon, colorMode)
  return resolveCardIconBackground(theme, card, theme.wallpaperBackdrop, true, forceBackground)
}

function resolveCardIconBackground(
  theme: HomepageThemeResolution,
  card: ResolvedCardAppearance,
  backdrop: string,
  small: boolean,
  forceBackground?: string | null,
): string {
  const base = small ? backdrop : compositeColorOver(card.backgroundColor, backdrop)
  const badge = card.hasCustomBackground
    ? base
    : resolveBadgeOverlayBackground(theme.iconBadgeStyle, theme.iconBadgeBackground, base, card.isLightSurface)
  return small ? compositeColorOver(forceBackground?.trim() || card.backgroundColor, badge) : badge
}

export function resolveCardIconInk(
  theme: HomepageThemeResolution,
  card: ResolvedCardAppearance,
  small: boolean,
  forceBackground?: string | null,
): { color: string; background?: string } {
  const backgroundOver = (backdrop: string) => resolveCardIconBackground(theme, card, backdrop, small, forceBackground)
  const color = resolveIconForegroundColor(backgroundOver(theme.wallpaperBackdrop), theme.canvasFallback)
  const range = theme.wallpaperRange
  const background = range && resolveTextBackground(color, [backgroundOver(range[0]), backgroundOver(range[1])])
  return { color, background }
}

export function resolveSmallTitleColor(
  rawConfig: AppearancePanelConfig,
  colorMode?: ThemeColorMode,
): string {
  const theme = resolveHomepageThemeVars(rawConfig, colorMode)
  const defaultText = theme.isLightCanvas ? '#1e293b' : '#f8fafc'
  const fallback = contrastRatio(defaultText, theme.wallpaperBackdrop) >= 4.5
    ? defaultText
    : resolveAccessibleTextColor(theme.wallpaperBackdrop)
  const configured = rawConfig.iconTextColor?.trim()
  const isDefaultWhite = !configured || configured.toLowerCase() === '#ffffff' || configured.toLowerCase() === '#fff'

  if (isDefaultWhite)
    return fallback

  const protectsText = isPresetTextProtectionActive(rawConfig)
  const hasCustomWallpaper = Boolean(rawConfig.backgroundImageSrc?.trim())
  const hasUnknownWallpaperTone = hasCustomWallpaper && !rawConfig.wallpaperTone
    && !findBuiltinWallpaperPresetId(rawConfig.backgroundImageSrc)

  if ((colorMode && hasUnknownWallpaperTone) || (!protectsText && (!colorMode || hasCustomWallpaper)))
    return configured

  if (contrastRatio(configured, theme.wallpaperBackdrop) < 4.5 || contrastRatio(configured, theme.canvasFallback) < 4.5)
    return fallback

  return configured
}

export function serializePanelConfig(config: AppearancePanelConfig): string {
  const normalized = normalizePanelAppearance(config)
  const sortedKeys = Object.keys(normalized).sort()
  const canonical: Record<string, unknown> = {}
  for (const key of sortedKeys)
    canonical[key] = (normalized as unknown as Record<string, unknown>)[key]
  canonical.__explicitWallpaperTone = isWallpaperTone(config.wallpaperTone) ? config.wallpaperTone : null
  return JSON.stringify(canonical)
}

export function shouldAutoSavePanelConfig(
  currentConfig: AppearancePanelConfig,
  lastSyncedJson: string | null,
): boolean {
  if (!lastSyncedJson)
    return true
  return serializePanelConfig(currentConfig) !== lastSyncedJson
}

export function isPanelStateOwnedByAccount(
  storedOwnerUserId: unknown,
  activeUserId: unknown,
): boolean {
  const storedId = (typeof storedOwnerUserId === 'number' && Number.isInteger(storedOwnerUserId) && storedOwnerUserId > 0)
    ? storedOwnerUserId
    : null
  const currentId = (typeof activeUserId === 'number' && Number.isInteger(activeUserId) && activeUserId > 0)
    ? activeUserId
    : null

  if (storedId === null)
    return currentId === null
  return storedId === currentId
}

export type CloudConfigLoadState = 'idle' | 'loading' | 'ready' | 'error'

export interface PanelCloudResponse<TConfig extends AppearancePanelConfig = AppearancePanelConfig> {
  code: number
  msg?: string
  data?: {
    userId?: number
    panel?: Partial<TConfig> | null
  } | null
}

export interface PanelSaveResult {
  ok: boolean
  stylesOnly?: boolean
  stale?: boolean
  blocked?: boolean
  msg?: string
}

export type PanelSaveState = 'idle' | 'saving' | 'failed'

// Keep this list in sync with the reset confirmation. Display toggles,
// layout and unrelated settings must never be replaced by style defaults.
const RESET_STYLE_KEYS: readonly (keyof LeonThemePackAppearance)[] = [
  'backgroundImageSrc', 'backgroundBlur', 'backgroundMaskNumber', 'wallpaperTone',
  'cardSurface', 'cardBackgroundColor', 'cardBorderColor', 'cardBlur', 'cardBorderRadius', 'cardAccentColor',
  'iconStyle', 'iconBadgeStyle', 'iconMonochrome', 'iconTextColor',
]

// Ordinary edits can include preset visibility switches and imported layout.
// Reset remains restricted to RESET_STYLE_KEYS.
const STYLE_EDIT_KEYS: readonly (keyof LeonThemePackAppearance)[] = [
  ...RESET_STYLE_KEYS, 'iconTextInfoHideDescription', 'iconTextIconHideTitle', 'layoutMode',
]

export interface PanelStyleUndo {
  fields: (keyof LeonThemePackAppearance)[]
  stored: Partial<AppearancePanelConfig>
}

export function presetFields(id: AppearancePresetId, scopes: AppearancePresetScopes) {
  const preset = APPEARANCE_PRESETS[id]
  return (['wallpaper', 'cardStyle', 'iconStyle'] as const)
    .flatMap(section => scopes[section] ? Object.keys(preset[section]) : [])
}

export function copyStyleFields<T extends AppearancePanelConfig>(
  base: T, styles: T, fields: readonly (keyof LeonThemePackAppearance)[] = RESET_STYLE_KEYS,
): T {
  const next = { ...base }
  for (const key of fields as readonly (keyof T)[]) {
    if (styles[key] === undefined)
      delete next[key]
    else
      next[key] = styles[key]
  }
  return next
}

export interface PanelCloudTargetState<TConfig extends AppearancePanelConfig = AppearancePanelConfig> {
  panelConfig: TConfig
  lastSyncedPanelJson?: string
  panelSaveState?: PanelSaveState
  cloudConfigState?: CloudConfigLoadState
  cloudConfigError?: string
  ownerUserId?: number | null
  previewPresetId?: AppearancePresetId | null
  previewScopes?: AppearancePresetScopes
}

export interface PanelCloudSyncDeps<TConfig extends AppearancePanelConfig = AppearancePanelConfig> {
  getState?: () => PanelCloudTargetState<TConfig>
  getToken: () => string
  getUserId: () => number | null
  getSessionGuard?: () => (() => boolean) | undefined
  createDefaultConfig: () => TConfig
  fetchCloudConfig: (sessionCurrent: () => boolean) => Promise<PanelCloudResponse<TConfig>>
  pushCloudConfig: (panel: TConfig, sessionCurrent: () => boolean, change: {
    panelBase: Partial<TConfig> | null
    panelFields: string[]
    stylesOnly: boolean
    styleUndo?: boolean
  }) => Promise<PanelCloudResponse<TConfig>>
  onRecordState?: (confirmed: TConfig) => void
}

export function isCloudConfigNotFound(res?: { code?: unknown; msg?: unknown } | null): boolean {
  return res?.code === 1202
}

export function createPanelCloudController<TConfig extends AppearancePanelConfig = AppearancePanelConfig>(
  deps: PanelCloudSyncDeps<TConfig>,
  initialConfig?: TConfig,
) {
  let internalState: PanelCloudTargetState<TConfig> | null = null

  function target(): PanelCloudTargetState<TConfig> {
    if (deps.getState)
      return deps.getState()
    if (!internalState) {
      const initial = initialConfig ? { ...initialConfig } : deps.createDefaultConfig()
      internalState = {
        panelConfig: initial,
        lastSyncedPanelJson: serializePanelConfig(initial),
        panelSaveState: 'idle',
        cloudConfigState: 'idle',
        cloudConfigError: '',
        ownerUserId: deps.getUserId(),
        previewPresetId: null,
        previewScopes: { ...DEFAULT_APPEARANCE_SCOPES },
      }
    }
    return internalState
  }

  let cloudSyncGeneration = 0
  let cloudSaveGeneration = 0
  let previewGeneration = 0
  let cloudSaveQueue: Promise<void> = Promise.resolve()

  let readyToken = ''
  let sessionCurrent: (() => boolean) | undefined
  let missingDefaults: Partial<TConfig> = {}
  // Compare cloud values with the exact record read, never its rendering defaults.
  let rawBase: Partial<TConfig> | null = null
  const pendingFields = new Set<string>()
  // A retry may be combined with a later autosave. Keep raw nulls and
  // deletions until the specific field is committed or explicitly edited.
  const undoValues = new Map<string, { displayed: unknown; stored: unknown }>()

  function notePanelFields(keys: string[]) {
    if (!canEdit())
      return
    for (const key of keys) {
      undoValues.delete(key)
      pendingFields.add(key)
    }
  }
  let confirmed: TConfig | undefined
  let styleDraft: { json: string; undo?: PanelStyleUndo } | undefined

  function canEdit(): boolean {
    const state = target()
    return Boolean(readyToken.trim()) && deps.getToken() === readyToken && state.cloudConfigState === 'ready'
      && state.ownerUserId != null && state.ownerUserId === deps.getUserId() && (sessionCurrent?.() ?? true)
  }

  function markSynced(config?: TConfig) {
    const s = target()
    confirmed = JSON.parse(JSON.stringify(config ?? s.panelConfig)) as TConfig
    styleDraft = undefined
    s.lastSyncedPanelJson = serializePanelConfig(confirmed)
    return confirmed
  }

  async function loadFromCloud(): Promise<{ ok: boolean; stale?: boolean; msg?: string }> {
    const s = target()
    const expectedToken = deps.getToken()
    const generation = ++cloudSyncGeneration
    const expectedUser = deps.getUserId()
    sessionCurrent = deps.getSessionGuard?.()
    cloudSaveGeneration++
    readyToken = ''
    s.panelSaveState = 'idle'
    s.cloudConfigState = 'loading'
    s.cloudConfigError = ''

    const isCurrent = () => generation === cloudSyncGeneration && deps.getToken() === expectedToken
      && (expectedUser === null || deps.getUserId() === expectedUser) && (sessionCurrent?.() ?? true)

    try {
      const res = await deps.fetchCloudConfig(isCurrent)
      if (!isCurrent())
        return { ok: false, stale: true }

      const currentTarget = target()
      const raw = res?.data?.panel
      const missing = isCloudConfigNotFound(res)
      const ownerMatches = expectedUser === null || res?.data?.userId === undefined || expectedUser === res.data.userId
      if (missing || (res?.code === 0 && ownerMatches && raw && typeof raw === 'object' && !Array.isArray(raw))) {
        const defaults = deps.createDefaultConfig()
        const next = missing ? defaults : mergeStoredPanelAppearance<TConfig>(defaults, raw)
        // Defaults used for rendering a sparse legacy record must not become
        // additional unrelated fields on a style reset.
        missingDefaults = {}
        if (!missing && raw) {
          for (const key of Object.keys(defaults) as (keyof TConfig)[]) {
            if (!Object.prototype.hasOwnProperty.call(raw, key) && !RESET_STYLE_KEYS.includes(key as keyof LeonThemePackAppearance))
              missingDefaults[key] = next[key]
          }
        }
        rawBase = raw ? JSON.parse(JSON.stringify(raw)) : null
        pendingFields.clear()
        undoValues.clear()
        currentTarget.panelConfig = next
        currentTarget.previewPresetId = null
        const loaded = markSynced(next)
        currentTarget.ownerUserId = deps.getUserId()
        readyToken = expectedToken
        currentTarget.cloudConfigState = 'ready'
        currentTarget.cloudConfigError = ''
        deps.onRecordState?.(loaded)
        return { ok: true }
      }

      currentTarget.cloudConfigState = 'error'
      currentTarget.cloudConfigError = (typeof res?.msg === 'string' && res.msg.trim() !== '') ? res.msg : ''
      return { ok: false, msg: currentTarget.cloudConfigError }
    }
    catch (err: unknown) {
      if (!isCurrent())
        return { ok: false, stale: true }
      const currentTarget = target()
      currentTarget.cloudConfigState = 'error'
      const msg = (err && typeof err === 'object' && 'msg' in err && typeof (err as { msg?: unknown }).msg === 'string')
        ? ((err as { msg: string }).msg)
        : ''
      currentTarget.cloudConfigError = msg
      return { ok: false, msg }
    }
  }

  function saveToCloud() {
    return saveSnapshot()
  }

  function savePreview(preset: AppearancePresetId, scopes?: Partial<AppearancePresetScopes>) {
    return saveSnapshot(preset, scopes)
  }

  async function saveSnapshot(preset?: AppearancePresetId, scopes?: Partial<AppearancePresetScopes>): Promise<PanelSaveResult> {
    const s = target()
    if (!canEdit() || (s.previewPresetId ?? undefined) !== preset)
      return { ok: false, blocked: true }

    const syncAtSubmit = cloudSyncGeneration
    const generation = ++cloudSaveGeneration
    const previewAtSubmit = previewGeneration
    const draftJson = serializePanelConfig(s.panelConfig)
    // A reset (or its undo/retry) must not submit an unrelated failed
    // layout edit. Keep that draft in memory for a separate explicit save.
    const stylesOnly = !preset && draftJson === styleDraft?.json
    const undo = stylesOnly ? styleDraft?.undo : undefined
    const explicit = preset ? presetFields(preset, normalizeScopes(scopes ?? s.previewScopes, preset)) : [...pendingFields]
    let next = s.panelConfig
    if (preset)
      next = applyAppearancePreset(next, preset, scopes ?? s.previewScopes)
    else if (stylesOnly && confirmed)
      next = copyStyleFields(confirmed, next, undo?.fields)
    else
      styleDraft = undefined
    const snapshot = JSON.parse(JSON.stringify(normalizePanelAppearance(next))) as TConfig
    const payload = undo ? { ...undo.stored } as TConfig : { ...snapshot }
    for (const key of Object.keys(missingDefaults) as (keyof TConfig)[]) {
      if (!undo && payload[key] === missingDefaults[key] && !explicit.includes(String(key)))
        delete payload[key]
    }

    if (!stylesOnly) {
      for (const [field, prior] of undoValues) {
        const key = field as keyof TConfig
        if ((preset && explicit.includes(field)) || snapshot[key] !== prior.displayed)
          continue
        if (prior.stored === undefined)
          delete payload[key]
        else
          payload[key] = prior.stored as TConfig[keyof TConfig]
      }
    }

    const previousState = s.panelSaveState
    s.panelSaveState = 'saving'
    const sameSession = () => syncAtSubmit === cloudSyncGeneration && canEdit()
    const isCurrent = () => generation === cloudSaveGeneration && sameSession()
    const stale: PanelSaveResult = { ok: false, stale: true }
    const run = cloudSaveQueue.then(async (): Promise<PanelSaveResult> => {
      if (!isCurrent())
        return stale
      // Even a quick preview/cancel cycle must invalidate a queued autosave.
      if (previewGeneration !== previewAtSubmit || (s.previewPresetId ?? undefined) !== preset) {
        s.panelSaveState = previousState === 'failed' ? 'failed' : 'idle'
        return stale
      }

      // Work out the delta when the job runs. An earlier request may have
      // committed while this one was queued, including a change now undone.
      const fields = new Set<string>(stylesOnly ? undo?.fields ?? RESET_STYLE_KEYS : [...pendingFields, ...explicit])
      if (!stylesOnly) {
        for (const field of new Set([...Object.keys(confirmed ?? {}), ...Object.keys(snapshot)])) {
          const key = field as keyof TConfig
          if (JSON.stringify(confirmed?.[key]) !== JSON.stringify(snapshot[key]))
            fields.add(field)
        }
      }
      const panelFields = [...fields]
      let panelBase = rawBase
      if (undo && rawBase) {
        // Scope the comparison snapshot just as narrowly as the write.
        panelBase = {}
        for (const key of undo.fields as (keyof TConfig)[]) {
          if (rawBase[key] !== undefined)
            panelBase[key] = rawBase[key]
        }
      }
      let response
      try {
        response = await deps.pushCloudConfig(payload, isCurrent, {
          panelBase, panelFields, stylesOnly: stylesOnly && !undo, styleUndo: !!undo,
        })
      }
      catch (err: unknown) {
        const msg = (err && typeof err === 'object' && 'msg' in err && typeof err.msg === 'string') ? err.msg : undefined
        response = { code: -1, msg }
      }

      if (!sameSession())
        return stale
      const sameDraft = serializePanelConfig(s.panelConfig) === draftJson && (s.previewPresetId ?? undefined) === preset
      const actual = response?.data?.panel
      const mismatch = actual && panelFields.some((field) => {
        const key = field as keyof TConfig
        return JSON.stringify(actual[key]) !== JSON.stringify(payload[key])
      })
      if (response?.code !== 0 || mismatch) {
        if (!preset)
          panelFields.forEach(key => pendingFields.add(key))
        if (!isCurrent())
          return stale
        s.panelSaveState = preset ? (previousState === 'failed' ? 'failed' : 'idle') : 'failed'
        return sameDraft ? { ok: false, msg: response?.msg } : stale
      }
      const base = { ...rawBase } as Partial<TConfig>
      for (const field of panelFields) {
        const key = field as keyof TConfig
        pendingFields.delete(field)
        undoValues.delete(field)
        if (payload[key] === undefined)
          delete base[key]
        else
          base[key] = payload[key]
      }
      // First creation also persists defaults. A queued edit to a different
      // field must compare against those defaults, not against a missing row.
      if (!rawBase && actual) {
        for (const key of Object.keys(actual) as (keyof TConfig)[]) {
          if (JSON.stringify(actual[key]) === JSON.stringify(snapshot[key]))
            base[key] = actual[key]
        }
      }
      // Only a clean reset can adopt unrelated live settings. Ordinary saves
      // retain their original projection so Undo cannot restore unseen changes.
      const clean = stylesOnly && !undo && sameDraft && isCurrent() && serializePanelConfig(snapshot) === draftJson
      const fresh = (actual && clean) ? mergeStoredPanelAppearance(deps.createDefaultConfig(), actual) : undefined
      rawBase = clean ? actual ?? base : base
      confirmed = snapshot
      if (!isCurrent())
        return stale
      const saved = markSynced(fresh ?? snapshot)
      s.panelSaveState = 'idle'
      if (!sameDraft)
        return stale
      if (preset || (fresh && serializePanelConfig(fresh) !== draftJson))
        s.panelConfig = fresh ?? snapshot
      if (preset)
        cancelPreview()
      deps.onRecordState?.(saved)
      return stylesOnly ? { ok: true, stylesOnly } : { ok: true }
    })

    cloudSaveQueue = run.then(() => undefined, () => undefined)
    return run
  }

  function startPreview(presetId: AppearancePresetId, scopes?: Partial<AppearancePresetScopes>): boolean {
    if (!canEdit())
      return false
    const s = target()
    previewGeneration++
    s.previewPresetId = presetId
    s.previewScopes = normalizeScopes(scopes, presetId)
    return true
  }

  function updatePreviewScopes(scopes: Partial<AppearancePresetScopes>): boolean {
    if (!canEdit())
      return false
    const s = target()
    s.previewScopes = normalizeScopes({
      ...s.previewScopes,
      ...scopes,
    })
    return true
  }

  function cancelPreview(keepScopes = false) {
    const s = target()
    s.previewPresetId = null
    if (!keepScopes)
      s.previewScopes = { ...DEFAULT_APPEARANCE_SCOPES }
  }

  function applyPreset(presetId: AppearancePresetId, scopes?: Partial<AppearancePresetScopes>): boolean {
    if (!canEdit())
      return false
    const s = target()
    const effectiveScopes = normalizeScopes(scopes ?? (s.previewPresetId === presetId ? s.previewScopes : undefined), presetId)
    notePanelFields(presetFields(presetId, effectiveScopes))
    const next = applyAppearancePreset(s.panelConfig, presetId, effectiveScopes)
    s.panelConfig = next
    cancelPreview()
    return true
  }

  function setWallpaper(src: string): boolean {
    if (!canEdit())
      return false
    const s = target()
    notePanelFields(['backgroundImageSrc', 'wallpaperTone'])
    s.panelConfig = applyWallpaperSource(s.panelConfig, src)
    return true
  }

  function setCardSurface(surface: CardSurfacePresetId): boolean {
    if (!canEdit())
      return false
    const s = target()
    notePanelFields(Object.keys(APPEARANCE_PRESETS['midnight-prism'].cardStyle))
    s.panelConfig = applyCardSurfaceDefaults(s.panelConfig, surface)
    return true
  }

  function captureStyleUndo(before: TConfig, explicit: string[] = []): PanelStyleUndo {
    const after = target().panelConfig
    const fields: PanelStyleUndo['fields'] = []
    const stored: Record<string, unknown> = {}
    for (const key of STYLE_EDIT_KEYS) {
      // Preserve absence and legacy values behind the rendering defaults.
      // A pre-existing local draft takes precedence over the cloud baseline.
      const original = (rawBase && confirmed?.[key] === before[key]) ? rawBase[key] : before[key]
      if (before[key] === after[key] && (!explicit.includes(key) || original === after[key]))
        continue
      fields.push(key)
      if (original !== undefined)
        stored[key] = original
    }
    return { fields, stored }
  }

  function restoreStyles(styles: TConfig, undo?: PanelStyleUndo): boolean {
    const s = target()
    if (!canEdit() || !confirmed || s.previewPresetId || s.panelSaveState === 'saving')
      return false
    const next = copyStyleFields(s.panelConfig, styles, undo?.fields)
    if (undo) {
      for (const field of undo.fields)
        undoValues.set(field, { displayed: next[field], stored: undo.stored[field] })
    }
    styleDraft = { json: serializePanelConfig(next), undo }
    s.panelConfig = next
    return true
  }

  function resetToDefaults() {
    return restoreStyles(deps.createDefaultConfig())
  }

  function resetRuntimeState() {
    cloudSyncGeneration++
    cloudSaveGeneration++
    readyToken = ''
    sessionCurrent = undefined
    missingDefaults = {}
    rawBase = null
    pendingFields.clear()
    undoValues.clear()
    const s = target()
    s.cloudConfigState = 'idle'
    s.panelSaveState = 'idle'
    s.cloudConfigError = ''
    s.ownerUserId = null
    s.previewPresetId = null
    s.previewScopes = { ...DEFAULT_APPEARANCE_SCOPES }
    s.panelConfig = deps.createDefaultConfig()
    markSynced()
  }

  return {
    get state() {
      const s = target()
      return {
        panelConfig: s.panelConfig,
        lastSyncedPanelJson: s.lastSyncedPanelJson ?? '',
        panelSaveState: s.panelSaveState ?? 'idle',
        cloudConfigState: s.cloudConfigState ?? 'idle',
        cloudConfigError: s.cloudConfigError ?? '',
        ownerUserId: s.ownerUserId ?? null,
        previewPresetId: s.previewPresetId ?? null,
        previewScopes: s.previewScopes ?? { ...DEFAULT_APPEARANCE_SCOPES },
      }
    },
    notePanelFields,
    setPanelConfig(next: TConfig) {
      target().panelConfig = next
    },
    canEdit,
    markSynced,
    loadFromCloud,
    saveToCloud,
    savePreview,
    startPreview,
    updatePreviewScopes,
    cancelPreview,
    applyPreset,
    setWallpaper,
    setCardSurface,
    captureStyleUndo,
    restoreStyles,
    resetToDefaults,
    resetRuntimeState,
    clearForAccountSwitch: resetRuntimeState,
  }
}

export interface LeonThemePackAppearance {
  backgroundImageSrc?: string
  backgroundBlur?: number
  backgroundMaskNumber?: number
  wallpaperTone?: WallpaperTone
  cardSurface?: CardSurfacePresetId
  cardBackgroundColor?: string
  cardBorderColor?: string
  cardBlur?: number
  cardBorderRadius?: number
  cardAccentColor?: string
  layoutMode?: PanelLayoutMode
  iconStyle?: number
  iconBadgeStyle?: IconBadgeStyleId
  iconMonochrome?: boolean
  iconTextColor?: string
  iconTextInfoHideDescription?: boolean
  iconTextIconHideTitle?: boolean
}

export interface LeonThemePackV1 {
  schema: 'leon-panel-theme'
  version: 1
  name: string
  appearance: LeonThemePackAppearance
}

function isSafeWallpaperSrc(src: unknown): src is string {
  if (typeof src !== 'string')
    return false
  const trimmed = src.trim()
  if (!trimmed)
    return false
  if (trimmed.startsWith('/') && !trimmed.startsWith('//'))
    return true
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  }
  catch {
    return false
  }
}

export function exportThemePackJson(config: AppearancePanelConfig, name = 'Leon Panel Theme'): string {
  const normalized = normalizePanelAppearance(config)
  const pack: LeonThemePackV1 = {
    schema: 'leon-panel-theme',
    version: 1,
    name: name.trim() || 'Leon Panel Theme',
    appearance: {
      backgroundImageSrc: normalized.backgroundImageSrc,
      backgroundBlur: normalized.backgroundBlur,
      backgroundMaskNumber: normalized.backgroundMaskNumber,
      wallpaperTone: normalized.wallpaperTone,
      cardSurface: normalized.cardSurface,
      cardBackgroundColor: normalized.cardBackgroundColor,
      cardBorderColor: normalized.cardBorderColor,
      cardBlur: normalized.cardBlur,
      cardBorderRadius: normalized.cardBorderRadius,
      cardAccentColor: normalized.cardAccentColor,
      layoutMode: normalized.layoutMode ?? 'standard',
      iconStyle: normalized.iconStyle,
      iconBadgeStyle: normalized.iconBadgeStyle,
      iconMonochrome: Boolean(normalized.iconMonochrome),
      iconTextColor: normalized.iconTextColor,
      iconTextInfoHideDescription: Boolean(normalized.iconTextInfoHideDescription),
      iconTextIconHideTitle: Boolean(normalized.iconTextIconHideTitle),
    },
  }
  return JSON.stringify(pack, null, 2)
}

export function parseThemePackJson(rawJson: string): { ok: true; pack: LeonThemePackV1 } | { ok: false; error: 'json' | 'schema' } {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  }
  catch {
    return { ok: false, error: 'json' }
  }
  if (!parsed || typeof parsed !== 'object')
    return { ok: false, error: 'schema' }
  const obj = parsed as Record<string, unknown>
  if (obj.schema !== 'leon-panel-theme' || obj.version !== 1 || !obj.appearance || typeof obj.appearance !== 'object')
    return { ok: false, error: 'schema' }

  const raw = obj.appearance as Record<string, unknown>
  const appearance: LeonThemePackAppearance = {}

  if (isSafeWallpaperSrc(raw.backgroundImageSrc))
    appearance.backgroundImageSrc = raw.backgroundImageSrc.trim()
  if (typeof raw.backgroundBlur === 'number' && Number.isFinite(raw.backgroundBlur))
    appearance.backgroundBlur = clampNumber(raw.backgroundBlur, 0, 30, 0)
  if (typeof raw.backgroundMaskNumber === 'number' && Number.isFinite(raw.backgroundMaskNumber))
    appearance.backgroundMaskNumber = clampNumber(raw.backgroundMaskNumber, 0, 1, 0)
  if (isWallpaperTone(raw.wallpaperTone))
    appearance.wallpaperTone = raw.wallpaperTone
  if (isCardSurfacePresetId(raw.cardSurface))
    appearance.cardSurface = raw.cardSurface
  if (typeof raw.cardBackgroundColor === 'string' && parseCssColor(raw.cardBackgroundColor))
    appearance.cardBackgroundColor = raw.cardBackgroundColor.trim()
  if (typeof raw.cardBorderColor === 'string' && parseCssColor(raw.cardBorderColor))
    appearance.cardBorderColor = raw.cardBorderColor.trim()
  if (typeof raw.cardBlur === 'number' && Number.isFinite(raw.cardBlur))
    appearance.cardBlur = clampNumber(raw.cardBlur, 0, 24, 0)
  if (typeof raw.cardBorderRadius === 'number' && Number.isFinite(raw.cardBorderRadius))
    appearance.cardBorderRadius = clampNumber(raw.cardBorderRadius, 0, 24, 0)
  if (typeof raw.cardAccentColor === 'string' && parseCssColor(raw.cardAccentColor))
    appearance.cardAccentColor = raw.cardAccentColor.trim()
  if (isPanelLayoutMode(raw.layoutMode))
    appearance.layoutMode = raw.layoutMode
  if (raw.iconStyle === 0 || raw.iconStyle === 1)
    appearance.iconStyle = raw.iconStyle
  if (isIconBadgeStyleId(raw.iconBadgeStyle))
    appearance.iconBadgeStyle = raw.iconBadgeStyle
  if (typeof raw.iconMonochrome === 'boolean')
    appearance.iconMonochrome = raw.iconMonochrome
  if (typeof raw.iconTextColor === 'string' && parseCssColor(raw.iconTextColor))
    appearance.iconTextColor = raw.iconTextColor.trim()
  if (typeof raw.iconTextInfoHideDescription === 'boolean')
    appearance.iconTextInfoHideDescription = raw.iconTextInfoHideDescription
  if (typeof raw.iconTextIconHideTitle === 'boolean')
    appearance.iconTextIconHideTitle = raw.iconTextIconHideTitle

  return {
    ok: true,
    pack: {
      schema: 'leon-panel-theme',
      version: 1,
      name: (typeof obj.name === 'string' && obj.name.trim() !== '') ? obj.name.trim().slice(0, 80) : 'Imported Theme',
      appearance,
    },
  }
}

export function applyThemePackJson<T extends AppearancePanelConfig>(
  current: T,
  rawJson: string,
): { ok: true; config: T; name: string; fields: string[] } | { ok: false; error: 'json' | 'schema' } {
  const result = parseThemePackJson(rawJson)
  if (!result.ok)
    return result
  return {
    ok: true,
    name: result.pack.name,
    fields: Object.keys(result.pack.appearance),
    config: mergePanelAppearanceWithDefaults<T>(current, result.pack.appearance as Partial<T>),
  }
}
