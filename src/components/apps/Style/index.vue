<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  NAlert,
  NButton,
  NCard,
  NCheckbox,
  NColorPicker,
  NInput,
  NModal,
  NPopconfirm,
  NSpin,
  NSwitch,
  NUpload,
  useMessage,
} from 'naive-ui'
import StudioSaveStatus from '../LeonStudio/StudioSaveStatus.vue'
import AppearanceRange from './AppearanceRange.vue'
import PageLayout from './PageLayout.vue'
import { useMediaSource } from '@/hooks/useMediaSource'
import { type TextSize, textSizes } from '@/store/modules/app/textSize'
import { DARK_START_HOUR, LIGHT_START_HOUR } from '@/utils/panel/themeSchedule'
import { SvgIcon } from '@/components/common'
import { PanelPanelConfigStyleEnum } from '@/enums/panel'
import { t } from '@/locales'
import { useScrollEdgeFade } from '@/hooks/useScrollEdgeFade'
import { useSessionImageUpload } from '@/hooks/useSessionImageUpload'
import { usePanelSave } from '@/hooks/usePanelSave'
import { getHomeSession, homeSessionCurrent } from '@/utils/auth/homeSession'
import { useThemeMode } from '@/hooks/useTheme'
import { useAppStore, useAuthStore, usePanelState, useStudioStore } from '@/store'
import { defineRecoverableAsyncModal, notifyAsyncModalLoadError } from '@/utils/cmn/asyncModal'
import {
  APPEARANCE_PRESETS,
  type AppearancePresetId,
  type AppearancePresetScopes,
  DEFAULT_APPEARANCE_SCOPES,
  type IconBadgeStyleId,
  type PanelLayoutMode,
  type PanelStyleUndo,
  VISIBLE_PRESET_IDS,
  applyThemePackJson,
  exportThemePackJson,
  findBuiltinWallpaperPresetId,
  hasSelectedScope,
  inferWallpaperToneFromSrc,
  presetFields,
  resolveHomepageThemeVars,
} from '@/utils/panel/appearance'
import {
  CARD_HOVER_EFFECT_OPTIONS,
  CURSOR_PRESET_OPTIONS,
  type CardHoverEffectId,
  type CursorPresetId,
  FONT_PRESETS,
  FONT_PRESET_IDS,
  type FontPresetId,
  ICON_SHAPE_OPTIONS,
  ICON_TONE_OPTIONS,
  type IconShapeId,
  type IconToneFilterId,
  type StudioModularStyleConfig,
  applyCardPointerFx,
  defaultModularStyleConfig,
  resetCardPointerFx,
} from '@/utils/studio/modularStyle'

interface StyleUndoSnapshot {
  reset?: boolean
  panelUndo?: PanelStyleUndo
  studio?: boolean
  panelConfig: Panel.panelConfig
  modular: StudioModularStyleConfig
  modularReset: boolean
  gridOverlay: boolean
  hardShadowHover: boolean
  reduceMotion: boolean
}

const MAX_UNDO_STEPS = 20

const authStore = useAuthStore()
const panelState = usePanelState()
const studioStore = useStudioStore()
const ms = useMessage()
const isEditable = computed(() => panelState.isCloudConfigReady)
const appStore = useAppStore()
const colorModes = ['auto', 'light', 'dark', 'schedule'] as const
const scheduleTimes = {
  light: `${String(LIGHT_START_HOUR).padStart(2, '0')}:00`,
  dark: `${String(DARK_START_HOUR).padStart(2, '0')}:00`,
}
const layouts: Array<{ label: string; value: PanelLayoutMode }> = [
  { label: t('apps.leonStudio.layoutStandard'), value: 'standard' },
  { label: t('apps.leonStudio.layoutCompact'), value: 'compact' },
  { label: t('apps.leonStudio.layoutDock'), value: 'dock' },
]
const mode = computed({ get: () => appStore.theme, set: appStore.setTheme })
const layout = computed({
  get: () => panelState.panelConfig.layoutMode || 'standard',
  set: (value: PanelLayoutMode) => {
    if (isEditable.value)
      panelState.panelConfig.layoutMode = value
  },
})
function selectTextSize(size: TextSize) {
  if (!appStore.setTextSize(size))
    ms.warning(t('apps.baseSettings.localUnavailable'))
}

const showWallpaperInput = ref(false)
const showPublicWallpapers = ref(false)
const showOwnWallpapers = ref(false)

const OwnGallery = defineRecoverableAsyncModal({
  cacheKey: 'OwnGallery',
  loader: () => import('@/components/apps/OwnGallery/index.vue'),
  onLoadError: () => {
    notifyAsyncModalLoadError(ms, t('common.networkError'), t('common.refresh'))
    showOwnWallpapers.value = false
  },
})

const PublicGallery = defineRecoverableAsyncModal({
  cacheKey: 'PublicGallery',
  loader: () => import('@/components/apps/PublicGallery/index.vue'),
  onLoadError: () => {
    notifyAsyncModalLoadError(ms, t('common.networkError'), t('common.refresh'))
    showPublicWallpapers.value = false
  },
})
const showColorFineTune = ref(false)
const openColor = ref('')
function colorTrigger(name: string) {
  return {
    'role': 'button',
    'data-color': name,
    'placement': 'bottom-end' as const,
    'tabindex': isEditable.value ? 0 : -1,
    'aria-expanded': openColor.value === name,
    'show': openColor.value === name,
    'onUpdate:show': (open: boolean) => {
      if (open || openColor.value === name)
        openColor.value = open ? name : ''
    },
    'onKeydown': (event: KeyboardEvent) => {
      if (!isEditable.value || !['Enter', ' '].includes(event.key))
        return
      event.preventDefault()
      openColor.value = openColor.value === name ? '' : name
    },
  }
}

const previewCollapsed = ref(window.innerWidth < 900 || window.innerHeight < 760)
const activeSection = ref('common')
const scrollPaneRef = ref<HTMLElement | null>(null)
// Naive UI teleports the panel into the settings modal, outside the trigger's
// tab order. Own focus only while this picker is open, before the modal's Esc.
watch(openColor, async (name, _, onCleanup) => {
  if (!name)
    return
  await nextTick()
  if (openColor.value !== name)
    return
  const trigger = scrollPaneRef.value?.querySelector<HTMLElement>(`[data-color="${name}"]`)
  const panels = trigger?.closest('.n-modal')?.querySelectorAll<HTMLElement>('.n-color-picker-panel')
  const popup = panels?.[panels.length - 1]
  if (!popup || !trigger) {
    openColor.value = ''
    return
  }
  function onKey(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      openColor.value = ''
      trigger?.focus()
      return
    }
    if (!popup?.contains(event.target as Node))
      return
    // Whitespace is not part of a color channel. A blur after a lone space
    // can otherwise normalize an untouched legacy RGBA value and save it.
    if (event.key === ' ' && event.target instanceof HTMLInputElement)
      event.preventDefault()
    if (event.key !== 'Tab')
      return
    const inputs = popup.querySelectorAll('input')
    const edge = event.shiftKey ? inputs[0] : inputs[inputs.length - 1]
    if (edge === event.target) {
      event.preventDefault()
      openColor.value = ''
      trigger?.focus()
    }
  }
  function onFocus(event: FocusEvent) {
    if (!popup?.contains(event.target as Node) && event.target !== trigger)
      openColor.value = ''
  }
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('focusin', onFocus)
  onCleanup(() => {
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('focusin', onFocus)
  })
  popup.querySelector('input')?.focus({ preventScroll: true })
})

const styleScrollEdge = useScrollEdgeFade(scrollPaneRef)
const undoStack = ref<StyleUndoSnapshot[]>([])

// Theme JSON export / import modal
const themeJsonModalShow = ref(false)
const themeJsonMode = ref<'export' | 'import'>('export')
const themeJsonText = ref('')
const themePackName = ref('Leon Panel Theme')

const selectedScopes = ref<AppearancePresetScopes>({
  ...(panelState.previewScopes ?? DEFAULT_APPEARANCE_SCOPES),
})

const useClearWallpaper = inject('clearWallpaper', ref(false))
watch(() => selectedScopes.value.wallpaper, (checked) => {
  if (!checked)
    useClearWallpaper.value = false
})
function setClearWallpaper(checked: boolean) {
  if (checked)
    selectedScopes.value.wallpaper = true
  useClearWallpaper.value = checked
}
function scopesFor(presetId: AppearancePresetId) {
  const scopes = { ...selectedScopes.value }
  if (presetId === 'clear-glass' && (scopes.cardStyle || scopes.iconStyle))
    scopes.wallpaper &&= useClearWallpaper.value
  return scopes
}

const { uploadCloud, saveFailedMessage } = usePanelSave()
const savingStudio = ref(false)
const savingStyles = ref(false)
const session = getHomeSession()
const canUndo = computed(() => {
  const last = undoStack.value.at(-1)
  return !!last && (!last.studio || studioStore.loaded) && isEditable.value
    && !savingStyles.value && panelState.panelSaveState !== 'saving'
})
watch([() => authStore.token, () => panelState.cloudConfigState], () => {
  undoStack.value = []
})
const customWallpaper = computed(() => {
  const src = panelState.panelConfig.backgroundImageSrc?.trim()
  return src && !findBuiltinWallpaperPresetId(src)
})
const displayedWallpaperTone = computed(() => panelState.panelConfig.wallpaperTone
  ?? inferWallpaperToneFromSrc(panelState.panelConfig.backgroundImageSrc))

const { colorMode } = useThemeMode()
const presetList = computed(() => VISIBLE_PRESET_IDS.map(id => APPEARANCE_PRESETS[id]))
const fontPresetList = computed(() => FONT_PRESET_IDS.map(id => FONT_PRESETS[id]))
const activeHomepageTheme = computed(() => resolveHomepageThemeVars(panelState.activePanelConfig, colorMode.value))

const sectionNavItems = ['common', 'themes', 'layout', 'cards', 'wallpaper', 'effects'] as const
watch(activeSection, () => {
  openColor.value = ''
  scrollPaneRef.value?.scrollTo(0, 0)
  styleScrollEdge.refresh()
}, { flush: 'post' })

const { display: sandboxWallpaper } = useMediaSource(() => activeHomepageTheme.value.wallpaperSrc.trim())
const sandboxCanvasStyle = computed(() => {
  const bgSrc = sandboxWallpaper.value
  return {
    ...activeHomepageTheme.value.cssVars,
    backgroundColor: activeHomepageTheme.value.canvasFallback,
    backgroundImage: bgSrc ? `url(${JSON.stringify(bgSrc)})` : 'none',
    backgroundSize: 'cover',
    backgroundPosition: 'center',
  }
})

const sandboxMaskStyle = computed(() => {
  const cfg = panelState.activePanelConfig
  const blur = Math.max(0, Number(cfg.backgroundBlur) || 0)
  return {
    backdropFilter: blur > 0 ? `blur(${Math.min(14, blur)}px)` : 'none',
    backgroundColor: activeHomepageTheme.value.wallpaperMaskColor,
  }
})

const sandboxCardStyle = computed(() => {
  const card = activeHomepageTheme.value.card
  const blurFilter = card.blur > 0
    ? (card.isLiquidGlass
        ? `blur(${card.blur}px) saturate(185%) brightness(${card.isLightCard ? '1.04' : '1.08'})`
        : `blur(${card.blur}px)`)
    : 'none'
  return {
    backgroundColor: card.backgroundColor,
    borderColor: card.borderColor,
    borderWidth: card.borderWidth,
    borderStyle: 'solid',
    borderRadius: `${card.borderRadius}px`,
    boxShadow: card.shadow,
    color: card.defaultTextColor,
    backdropFilter: blurFilter,
    WebkitBackdropFilter: blurFilter,
  }
})

const sandboxSecondaryTextColor = computed(() => activeHomepageTheme.value.card.secondaryTextColor)

const iconBadgeOptions: Array<{ id: IconBadgeStyleId; labelKey: string }> = [
  { id: 'precision', labelKey: 'apps.baseSettings.iconBadgePrecision' },
  { id: 'default', labelKey: 'apps.baseSettings.iconBadgeDefault' },
  { id: 'bauhaus', labelKey: 'apps.baseSettings.iconBadgeBauhaus' },
  { id: 'glass', labelKey: 'apps.baseSettings.iconBadgeGlass' },
  { id: 'soft', labelKey: 'apps.baseSettings.iconBadgeSoft' },
  { id: 'outline', labelKey: 'apps.baseSettings.iconBadgeOutline' },
]

const quickAccentColors = ['#0071e3', '#0ea5e9', '#2563eb', '#ff4f00', '#10b981', '#8b5cf6']

function cloneSnapshot(): StyleUndoSnapshot {
  return {
    panelConfig: JSON.parse(JSON.stringify(panelState.panelConfig)) as Panel.panelConfig,
    modular: { ...studioStore.config.modular },
    modularReset: studioStore.modularReset,
    gridOverlay: studioStore.config.effects.gridOverlay,
    hardShadowHover: studioStore.config.effects.hardShadowHover,
    reduceMotion: studioStore.config.effects.reduceMotion,
  }
}

function pushUndoSnapshot(snapshot: StyleUndoSnapshot = { ...cloneSnapshot(), studio: true }) {
  if ((snapshot.studio && !studioStore.loaded) || !isEditable.value)
    return
  undoStack.value.push(snapshot)
  if (undoStack.value.length > MAX_UNDO_STEPS)
    undoStack.value.shift()
}

// Capture both sides synchronously. Sliders and other edits made later
// are not part of this operation and must survive its undo.
function recordPanelChange(change: () => boolean | void, explicit: string[] = [], studio = false) {
  const before = cloneSnapshot()
  if (change() === false)
    return false
  const panelUndo = panelState.captureStyleUndo(before.panelConfig, explicit)
  if (panelUndo.fields.length || studio)
    pushUndoSnapshot({ ...before, panelUndo, studio })
  return true
}

async function undoLastChange() {
  const prev = undoStack.value.at(-1)
  if (!prev || !canUndo.value || !homeSessionCurrent())
    return
  const panel = prev.reset || !!prev.panelUndo?.fields.length
  if (panel && !panelState.restorePanelStyles(prev.panelConfig, prev.panelUndo))
    return
  if (prev.studio) {
    studioStore.config.modular = { ...prev.modular }
    studioStore.modularReset = prev.modularReset
    studioStore.config.effects.gridOverlay = prev.gridOverlay
    studioStore.config.effects.hardShadowHover = prev.hardShadowHover
    studioStore.config.effects.reduceMotion = prev.reduceMotion
    studioStore.applyRuntimeModularStyle()
  }
  // On failure the exact patch remains in the corresponding retry control.
  undoStack.value.pop()
  if (await saveStyles('undo', panel, !!prev.studio))
    ms.info(t('apps.leonStudio.modular.undoSuccess'))
}

function handleStudioKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'SELECT' || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable))
    return
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && canUndo.value) {
    event.preventDefault()
    undoLastChange()
  }
}

onMounted(() => {
  if (authStore.token && panelState.cloudConfigState === 'idle')
    panelState.updatePanelConfigByCloud()
  if (!studioStore.loaded && !studioStore.loadFailed)
    studioStore.loadFromCloud()
  studioStore.applyRuntimeModularStyle()
  window.addEventListener('keydown', handleStudioKeydown)
})

function handleDemoPointerMove(event: PointerEvent) {
  applyCardPointerFx(event, studioStore.config.modular.cardHoverEffect, studioStore.config.effects.reduceMotion)
}

function handleDemoPointerLeave(event: PointerEvent) {
  resetCardPointerFx(event)
}

function handleFxTilePointerMove(event: PointerEvent, effect: CardHoverEffectId) {
  applyCardPointerFx(event, effect, false)
}

function cursorPreviewStyle(cursor: CursorPresetId, svgUri: string) {
  if (cursor === 'system')
    return undefined
  const hotspot = cursor === 'crosshair-tech' ? '12 12' : '3 2'
  return { cursor: `url("${svgUri}") ${hotspot}, pointer` }
}

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleStudioKeydown)
})

function scopeSummary(scopes: AppearancePresetScopes): string {
  const labels: string[] = []
  if (scopes.wallpaper)
    labels.push(t('apps.baseSettings.presets.scopeWallpaper'))
  if (scopes.cardStyle)
    labels.push(t('apps.baseSettings.presets.scopeCardStyle'))
  if (scopes.iconStyle)
    labels.push(t('apps.baseSettings.presets.scopeIconStyle'))
  return labels.join('、')
}

function previewPreset(presetId: AppearancePresetId) {
  if (!panelState.isCloudConfigReady)
    return
  if (!hasSelectedScope(selectedScopes.value)) {
    ms.warning(t('apps.baseSettings.presets.selectAtLeastOne'))
    return
  }
  panelState.startAppearancePreview(presetId, scopesFor(presetId))
}

function applyPanelPreset(presetId: AppearancePresetId, scopes: AppearancePresetScopes) {
  return recordPanelChange(() => panelState.applyAppearancePreset(presetId, scopes), presetFields(presetId, scopes))
}

function applyPreset(presetId: AppearancePresetId) {
  if (!panelState.isCloudConfigReady)
    return
  if (!hasSelectedScope(selectedScopes.value)) {
    ms.warning(t('apps.baseSettings.presets.selectAtLeastOne'))
    return
  }
  const scopesSnapshot = scopesFor(presetId)
  if (!applyPanelPreset(presetId, scopesSnapshot))
    return
  const preset = APPEARANCE_PRESETS[presetId]
  uploadCloud(true).then((ok) => {
    if (ok) {
      ms.success(t('apps.baseSettings.presets.applied', {
        name: t(preset.nameKey),
        scopes: scopeSummary(scopesSnapshot),
      }))
    }
  })
}

function setIconStyleView(style: PanelPanelConfigStyleEnum) {
  if (!isEditable.value)
    return
  recordPanelChange(() => {
    panelState.panelConfig.iconStyle = style
  })
}

function selectIconBadge(style: IconBadgeStyleId) {
  if (!isEditable.value)
    return
  recordPanelChange(() => {
    panelState.panelConfig.iconBadgeStyle = style
  })
}

function selectAccentColor(color: string) {
  if (!isEditable.value)
    return
  recordPanelChange(() => {
    panelState.panelConfig.cardAccentColor = color
  })
}

function setWallpaperTone(tone: 'dark' | 'light') {
  if (!isEditable.value)
    return
  recordPanelChange(() => {
    panelState.panelConfig.wallpaperTone = tone
  })
}

async function persistStudio(scope: 'clock' | 'style' | 'reset' | 'undo' | 'retry' = 'style') {
  if (!studioStore.loaded || !homeSessionCurrent())
    return false
  savingStudio.value = true
  try {
    const res = await studioStore.saveStudioConfig(scope)
    if (res.stale || !homeSessionCurrent())
      return false
    if (res.code === 0)
      return true
    ms.error(t('common.saveFail'))
    return false
  }
  catch {
    if (homeSessionCurrent())
      ms.error(t('common.saveFail'))
    return false
  }
  finally {
    savingStudio.value = false
  }
}

function selectHoverFx(effect: CardHoverEffectId) {
  pushUndoSnapshot()
  studioStore.noteStudioEdit('modular', 'cardHoverEffect')
  studioStore.config.modular.cardHoverEffect = effect
  studioStore.config.effects.hardShadowHover = effect === 'bauhaus-pop'
  studioStore.applyRuntimeModularStyle()
  persistStudio()
}

function selectCursorPreset(cursor: CursorPresetId) {
  pushUndoSnapshot()
  studioStore.noteStudioEdit('modular', 'cursorPreset')
  studioStore.config.modular.cursorPreset = cursor
  studioStore.applyRuntimeModularStyle()
  persistStudio()
}

function selectFontPreset(font: FontPresetId) {
  pushUndoSnapshot()
  studioStore.noteStudioEdit('modular', 'fontPreset')
  studioStore.config.modular.fontPreset = font
  studioStore.applyRuntimeModularStyle()
  persistStudio()
}

function selectIconShape(shape: IconShapeId) {
  pushUndoSnapshot()
  studioStore.noteStudioEdit('modular', 'iconShape')
  studioStore.config.modular.iconShape = shape
  studioStore.applyRuntimeModularStyle()
  persistStudio()
}

function selectIconTone(tone: IconToneFilterId) {
  recordPanelChange(() => {
    studioStore.noteStudioEdit('modular', 'iconToneFilter')
    studioStore.config.modular.iconToneFilter = tone
    if (isEditable.value)
      panelState.panelConfig.iconMonochrome = tone === 'soft-mono'
  }, [], true)
  studioStore.applyRuntimeModularStyle()
  persistStudio()
}

function handleGridOverlayChange(val: boolean) {
  pushUndoSnapshot()
  studioStore.config.effects.gridOverlay = val
  persistStudio()
}

function handleReduceMotionChange(val: boolean) {
  pushUndoSnapshot()
  studioStore.config.effects.reduceMotion = val
  studioStore.applyRuntimeModularStyle()
  persistStudio()
}

// Avoid competing SQLite write transactions for one user action. The two
// modules keep their own drafts and retry controls on partial failure.
async function saveStyles(scope: 'undo' | 'reset', panel = true, studio = true) {
  savingStyles.value = true
  try {
    const panelSaved = !panel || await uploadCloud(true)
    if (!session?.current())
      return false
    const studioSaved = !studio || await persistStudio(scope)
    return panelSaved && studioSaved && session.current()
  }
  finally {
    savingStyles.value = false
  }
}

async function resetAllVisualDefaults() {
  if (!isEditable.value || !studioStore.loaded || panelState.panelSaveState === 'saving' || !homeSessionCurrent())
    return
  const before = cloneSnapshot()
  if (!panelState.restoreDefaultPanelConfig())
    return
  pushUndoSnapshot({ ...before, reset: true, studio: true })
  Object.assign(studioStore.config.modular, defaultModularStyleConfig())
  studioStore.applyRuntimeModularStyle()
  if (await saveStyles('reset'))
    ms.success(t('apps.leonStudio.modular.resetModularDone'))
}

function openExportThemeJson() {
  themeJsonMode.value = 'export'
  themeJsonText.value = exportThemePackJson(panelState.panelConfig, themePackName.value)
  themeJsonModalShow.value = true
}

function openImportThemeJson() {
  themeJsonMode.value = 'import'
  themeJsonText.value = ''
  themeJsonModalShow.value = true
}

function copyThemeJson() {
  navigator.clipboard?.writeText(themeJsonText.value).then(() => {
    ms.success(t('apps.leonStudio.copiedSuccess'))
  }).catch(() => {
    ms.warning(t('apps.leonStudio.copyFailed'))
  })
}

function downloadThemeJson() {
  const blob = new Blob([themeJsonText.value], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'leon-panel-theme.json'
  a.click()
  URL.revokeObjectURL(url)
}

function confirmImportThemeJson() {
  if (!isEditable.value)
    return
  const result = applyThemePackJson(panelState.panelConfig, themeJsonText.value)
  if (!result.ok) {
    ms.error(t('apps.leonStudio.invalidThemeJson'))
    return
  }
  recordPanelChange(() => {
    panelState.notePanelFields(result.fields)
    panelState.panelConfig = result.config
  }, result.fields)
  uploadCloud(true).then((ok) => {
    if (ok) {
      themeJsonModalShow.value = false
      ms.success(t('apps.leonStudio.themeImported', { name: result.name }))
    }
  })
}

function handleWallpaperUrlInput(src: string) {
  panelState.setWallpaperSource(src)
}

const wallpaperUpload = useSessionImageUpload({
  category: 'wallpaper',
  enabled: () => isEditable.value,
  apply(src) {
    recordPanelChange(() => panelState.setWallpaperSource(src), ['backgroundImageSrc', 'wallpaperTone'])
  },
})

function usePublicWallpaper(src: string) {
  recordPanelChange(() => panelState.setWallpaperSource(src), ['backgroundImageSrc', 'wallpaperTone'])
  showPublicWallpapers.value = false
}

function useOwnWallpaper(src: string) {
  recordPanelChange(() => panelState.setWallpaperSource(src), ['backgroundImageSrc', 'wallpaperTone'])
  showOwnWallpapers.value = false
}

function retryLoadCloudConfig() {
  panelState.updatePanelConfigByCloud()
}
</script>

<template>
  <div class="leon-visual-studio" :inert="savingStyles ? '' : undefined">
    <div class="leon-pinned-dock">
      <div class="leon-section-nav" role="group" :aria-label="$t('apps.baseSettings.appName')">
        <button
          v-for="nav in sectionNavItems"
          :key="nav"
          type="button"
          class="leon-section-nav-pill"
          :class="{ 'is-active': activeSection === nav }"
          :aria-pressed="activeSection === nav"
          :data-testid="`appearance-${nav}`"
          @click="activeSection = nav"
        >
          {{ $t(`apps.baseSettings.sections.${nav}`) }}
        </button>
      </div>
      <div class="leon-sandbox-toolbar lp-glass-toolbar-nested">
        <button
          type="button"
          class="preview-toggle"
          data-testid="toggle-preview-collapse"
          :aria-expanded="!previewCollapsed"
          @click="previewCollapsed = !previewCollapsed"
        >
          <SvgIcon :icon="previewCollapsed ? 'lucide:chevron-down' : 'lucide:chevron-up'" />
          {{ $t('apps.leonStudio.modular.sandboxTitleShort') }}
        </button>
        <NButton
          size="tiny"
          secondary
          :disabled="!canUndo"
          data-testid="style-undo-btn"
          :title="$t('apps.leonStudio.modular.undoTooltip')"
          @click="undoLastChange"
        >
          <template #icon>
            <SvgIcon icon="lucide:refresh-cw" class="text-[12px]" />
          </template>
          {{ $t('apps.leonStudio.modular.undoBtn') }}
        </NButton>
        <NPopconfirm style="max-width: min(24em, 90vw);" @positive-click="resetAllVisualDefaults">
          <template #trigger>
            <NButton size="tiny" secondary :disabled="!isEditable || !studioStore.loaded || panelState.panelSaveState === 'saving'" :loading="savingStudio" data-testid="modular-reset-btn">
              {{ $t('common.reset') }}
            </NButton>
          </template>
          {{ $t('apps.baseSettings.resetWarnText') }}
        </NPopconfirm>
      </div>
      <div
        v-if="!previewCollapsed"
        class="leon-sandbox-shell"
        :class="{
          'leon-fx-grid-overlay': studioStore.config.effects.gridOverlay,
          'leon-tone-light': activeHomepageTheme.isLightCanvas,
          'leon-glass-surface': activeHomepageTheme.card.isLiquidGlass,
        }"
        :style="sandboxCanvasStyle"
        data-testid="modular-live-sandbox"
      >
        <div class="leon-sandbox-mask" :style="sandboxMaskStyle" />
        <div class="leon-sandbox-inner">
          <div class="grid grid-cols-2 gap-2">
            <div class="leon-hover-demo-wrap">
              <div
                class="leon-hover-demo-card"
                :class="{ 'leon-themed-card': activeHomepageTheme.card.isLiquidGlass }"
                :style="sandboxCardStyle"
                @pointerenter="handleDemoPointerMove"
                @pointermove="handleDemoPointerMove"
                @pointerleave="handleDemoPointerLeave"
              >
                <div class="leon-icon-badge leon-icon-badge-fullbleed shrink-0">
                  <div class="item-icon leon-demo-icon-full" style="background: linear-gradient(135deg, #0ea5e9, #2563eb);">
                    <SvgIcon icon="lucide:container" class="text-[20px] text-white" />
                  </div>
                </div>
                <div class="min-w-0 flex-1">
                  <div class="text-xs font-semibold truncate">
                    {{ $t('apps.leonStudio.modular.sandboxCardDockerTitle') }}
                  </div>
                  <div class="text-[11px] truncate mt-0.5" :style="{ color: sandboxSecondaryTextColor }">
                    Leon Panel
                  </div>
                </div>
              </div>
            </div>

            <div class="leon-hover-demo-wrap">
              <div
                class="leon-hover-demo-card"
                :class="{ 'leon-themed-card': activeHomepageTheme.card.isLiquidGlass }"
                :style="sandboxCardStyle"
                @pointerenter="handleDemoPointerMove"
                @pointermove="handleDemoPointerMove"
                @pointerleave="handleDemoPointerLeave"
              >
                <div class="leon-icon-badge leon-icon-badge-fullbleed shrink-0">
                  <div class="item-icon leon-demo-icon-full" style="background: linear-gradient(135deg, #8b5cf6, #ec4899);">
                    <SvgIcon icon="lucide:play-circle" class="text-[20px] text-white" />
                  </div>
                </div>
                <div class="min-w-0 flex-1">
                  <div class="text-xs font-semibold truncate">
                    {{ $t('apps.leonStudio.modular.sandboxCardMediaTitle') }}
                  </div>
                  <div class="text-[11px] truncate mt-0.5" :style="{ color: sandboxSecondaryTextColor }">
                    4K HDR
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div class="lp-scroll-edge-host flex-1 min-h-0 flex flex-col">
      <div ref="scrollPaneRef" class="leon-visual-scroll">
        <div>
          <div aria-live="polite">
            <NAlert
              v-if="panelState.cloudConfigState === 'loading' || panelState.cloudConfigState === 'idle'"
              type="info"
              class="mb-2"
              data-testid="panel-config-loading"
            >
              <div class="flex items-center gap-2">
                <NSpin size="small" />
                <span>{{ $t('apps.baseSettings.configLoading') }}</span>
              </div>
            </NAlert>

            <NAlert
              v-else-if="panelState.cloudConfigState === 'error'"
              type="error"
              class="mb-2"
              data-testid="panel-config-load-error"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span>{{ panelState.cloudConfigError || $t('apps.baseSettings.configLoadFailed') }}</span>
                <NButton size="tiny" type="error" secondary data-testid="panel-config-load-retry" @click="retryLoadCloudConfig">
                  {{ $t('apps.baseSettings.configLoadRetry') }}
                </NButton>
              </div>
            </NAlert>

            <NAlert
              v-if="saveFailedMessage && isEditable"
              type="warning"
              class="mb-2"
              data-testid="panel-config-save-error"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span>{{ saveFailedMessage }}</span>
                <NButton size="tiny" type="warning" secondary data-testid="panel-config-save-retry" @click="uploadCloud()">
                  {{ $t('apps.baseSettings.configSaveRetry') }}
                </NButton>
              </div>
            </NAlert>

            <StudioSaveStatus :busy="savingStudio" @retry="persistStudio('retry')" />
          </div>

          <div v-if="activeSection === 'common'" class="space-y-3" data-section="common">
            <NCard size="small">
              <h3 class="leon-mod-title">
                {{ $t('apps.baseSettings.device') }}
              </h3>
              <div class="setting-row">
                <span>{{ $t('apps.baseSettings.textSize') }}</span>
                <div class="size-choices" role="group" :aria-label="$t('apps.baseSettings.textSize')">
                  <button
                    v-for="size in textSizes"
                    :key="size"
                    type="button"
                    :aria-pressed="appStore.textSize === size"
                    :data-testid="`text-size-${size}`"
                    @click="selectTextSize(size)"
                  >
                    {{ $t(`apps.baseSettings.sizes.${size}`) }}
                  </button>
                </div>
              </div>
              <label class="setting-row">
                <span>{{ $t('apps.userInfo.theme') }}</span>
                <select v-model="mode" data-testid="color-mode">
                  <option v-for="value in colorModes" :key="value" :value="value">
                    {{ $t(`apps.userInfo.themeStyle.${value}`) }}
                  </option>
                </select>
              </label>
              <p v-if="mode === 'schedule'" class="text-xs mt-1" data-testid="theme-schedule-hint">
                {{ $t('apps.userInfo.scheduleHint', scheduleTimes) }}
              </p>
            </NCard>
            <NCard size="small">
              <h3 class="leon-mod-title">
                {{ $t('apps.baseSettings.personal') }}
              </h3>
              <label class="setting-row">
                <span>{{ $t('apps.baseSettings.layout') }}</span>
                <select v-model="layout" data-testid="layout-mode-select" :disabled="!isEditable">
                  <option v-for="option in layouts" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
              </label>
              <div class="setting-row">
                <span>{{ $t('apps.baseSettings.cardStyleSection') }}</span>
                <div class="flex items-center gap-2 text-xs">
                  <label v-if="panelState.panelConfig.iconStyle === PanelPanelConfigStyleEnum.info" class="flex items-center gap-1.5">
                    <span class="opacity-75">{{ $t('apps.baseSettings.hideDescription') }}</span>
                    <NSwitch v-model:value="panelState.panelConfig.iconTextInfoHideDescription" :disabled="!isEditable" :aria-label="$t('apps.baseSettings.hideDescription')" size="small" />
                  </label>
                  <label v-else-if="panelState.panelConfig.iconStyle === PanelPanelConfigStyleEnum.icon" class="flex items-center gap-1.5">
                    <span class="opacity-75">{{ $t('apps.baseSettings.hideTitle') }}</span>
                    <NSwitch v-model:value="panelState.panelConfig.iconTextIconHideTitle" :disabled="!isEditable" :aria-label="$t('apps.baseSettings.hideTitle')" size="small" />
                  </label>
                </div>
              </div>
              <div class="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  class="leon-visual-tile"
                  :class="{ 'is-active': panelState.panelConfig.iconStyle === PanelPanelConfigStyleEnum.info }"
                  :aria-pressed="panelState.panelConfig.iconStyle === PanelPanelConfigStyleEnum.info"
                  :disabled="!isEditable"
                  data-testid="icon-view-info"
                  @click="setIconStyleView(PanelPanelConfigStyleEnum.info)"
                >
                  <span class="leon-wireframe-info" aria-hidden="true">
                    <span class="wf-sq" />
                    <span class="wf-lines"><i /><i class="short" /></span>
                  </span>
                  <span class="text-xs font-semibold">{{ $t('apps.baseSettings.detailIcon') }}</span>
                </button>

                <button
                  type="button"
                  class="leon-visual-tile"
                  :class="{ 'is-active': panelState.panelConfig.iconStyle === PanelPanelConfigStyleEnum.icon }"
                  :aria-pressed="panelState.panelConfig.iconStyle === PanelPanelConfigStyleEnum.icon"
                  :disabled="!isEditable"
                  data-testid="icon-view-small"
                  @click="setIconStyleView(PanelPanelConfigStyleEnum.icon)"
                >
                  <span class="leon-wireframe-small" aria-hidden="true">
                    <span class="wf-sq" />
                    <i />
                  </span>
                  <span class="text-xs font-semibold">{{ $t('apps.baseSettings.smallIcon') }}</span>
                </button>
              </div>
            </NCard>
          </div>

          <PageLayout v-else-if="activeSection === 'layout'" :disabled="!isEditable" @save-clock="persistStudio('clock')" />

          <NCard v-else-if="activeSection === 'themes'" size="small" data-section="presets" data-testid="appearance-presets-card">
            <div class="flex flex-wrap items-center gap-2 mb-3">
              <NButton size="tiny" secondary :disabled="!isEditable" data-testid="theme-json-export" :title="$t('apps.leonStudio.exportThemeJson')" @click="openExportThemeJson">
                <template #icon>
                  <SvgIcon icon="lucide:file-down" class="text-[12px]" />
                </template>
                {{ $t('apps.leonStudio.exportThemeJson') }}
              </NButton>
              <NButton size="tiny" secondary :disabled="!isEditable" data-testid="theme-json-import" :title="$t('apps.leonStudio.importThemeJson')" @click="openImportThemeJson">
                <template #icon>
                  <SvgIcon icon="lucide:file-up" class="text-[12px]" />
                </template>
                {{ $t('apps.leonStudio.importThemeJson') }}
              </NButton>
            </div>
            <div class="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div class="leon-mod-title">
                <SvgIcon icon="lucide:palette" class="text-[14px] opacity-80" />
                <span>{{ $t('apps.baseSettings.presets.scopeLabel') }}</span>
              </div>
              <div class="flex flex-wrap items-center gap-3 text-xs">
                <NCheckbox v-model:checked="selectedScopes.wallpaper" size="small" :disabled="!isEditable" data-testid="preset-scope-wallpaper">
                  {{ $t('apps.baseSettings.presets.scopeWallpaper') }}
                </NCheckbox>
                <NCheckbox v-model:checked="selectedScopes.cardStyle" size="small" :disabled="!isEditable" data-testid="preset-scope-cardStyle">
                  {{ $t('apps.baseSettings.presets.scopeCardStyle') }}
                </NCheckbox>
                <NCheckbox v-model:checked="selectedScopes.iconStyle" size="small" :disabled="!isEditable" data-testid="preset-scope-iconStyle">
                  {{ $t('apps.baseSettings.presets.scopeIconStyle') }}
                </NCheckbox>
              </div>
            </div>

            <p class="mb-2 text-xs">
              {{ $t('apps.baseSettings.presets.hint') }}
            </p>
            <div class="preset-grid">
              <div
                v-for="preset in presetList"
                :key="preset.id"
                class="preset-option"
                :class="{ 'is-active': panelState.panelConfig.cardSurface === preset.id }"
                :title="$t(preset.descKey)"
                :data-testid="`preset-card-${preset.id}`"
              >
                <div
                  class="preset-swatch"
                  :style="{
                    backgroundColor: preset.swatch.canvas,
                    backgroundImage: preset.id === 'clear-glass' ? 'linear-gradient(150deg,#0c2854,#2c99cb 29%,#8af5ff 31%,#0d6d93 37%,#082541 64%,#15bec3)' : `url(${preset.wallpaper.backgroundImageSrc})`,
                    backgroundSize: 'cover',
                    backgroundPosition: 'center',
                  }"
                >
                  <span v-if="panelState.panelConfig.cardSurface === preset.id" class="leon-selected-check" role="img" :aria-label="$t('apps.baseSettings.currentSurface')" :title="$t('apps.baseSettings.currentSurface')">
                    <SvgIcon icon="lucide:check" class="text-[10px]" />
                  </span>
                  <div
                    class="preset-swatch-card"
                    :style="{
                      background: preset.swatch.card,
                      borderColor: preset.swatch.border,
                    }"
                  >
                    <span class="preset-swatch-dot" :style="{ background: preset.swatch.accent }" />
                    <div class="preset-swatch-lines">
                      <span class="preset-swatch-line" :style="{ background: preset.swatch.text }" />
                      <span class="preset-swatch-line short" :style="{ background: preset.swatch.text }" />
                    </div>
                  </div>
                </div>

                <div class="flex items-center justify-between gap-1 mt-1.5">
                  <span class="font-semibold text-xs truncate">{{ $t(preset.nameKey) }}</span>
                </div>

                <NCheckbox
                  v-if="preset.id === 'clear-glass' && (selectedScopes.cardStyle || selectedScopes.iconStyle)"
                  :checked="useClearWallpaper" size="small" :disabled="!isEditable"
                  data-testid="clear-use-wallpaper"
                  @update:checked="setClearWallpaper"
                >
                  {{ $t('apps.baseSettings.presets.clearGlass.wallpaper') }}
                </NCheckbox>
                <div class="grid grid-cols-2 gap-1.5 mt-1.5">
                  <NButton
                    size="tiny"
                    secondary
                    :disabled="!isEditable"
                    :aria-label="`${$t('apps.baseSettings.presets.preview')} ${$t(preset.nameKey)}`"
                    :data-testid="`preset-preview-${preset.id}`"
                    @click="previewPreset(preset.id)"
                  >
                    {{ $t('apps.baseSettings.presets.preview') }}
                  </NButton>
                  <NButton
                    size="tiny"
                    type="primary"
                    :disabled="!isEditable"
                    :aria-label="`${$t('apps.leonStudio.modular.applyShort')} ${$t(preset.nameKey)}`"
                    :data-testid="`preset-apply-${preset.id}`"
                    @click="applyPreset(preset.id)"
                  >
                    {{ $t('apps.leonStudio.modular.applyShort') }}
                  </NButton>
                </div>
              </div>
            </div>
          </NCard>

          <NCard v-else-if="activeSection === 'wallpaper'" size="small" data-section="wallpaper">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div class="leon-mod-title">
                <SvgIcon icon="lucide:wallpaper" class="text-[14px] opacity-80" />
                <span>{{ $t('apps.leonStudio.modular.navWallpaper') }}</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <NUpload v-bind="wallpaperUpload" :disabled="!isEditable">
                  <NButton size="tiny" secondary :disabled="!isEditable" data-testid="upload-wallpaper-btn">
                    <template #icon>
                      <SvgIcon icon="lucide:upload" class="text-[12px]" />
                    </template>
                    {{ $t('apps.leonStudio.modular.uploadShort') }}
                  </NButton>
                </NUpload>
                <NButton size="tiny" secondary :disabled="!isEditable" data-testid="open-own-wallpapers" @click="showOwnWallpapers = true">
                  <template #icon>
                    <SvgIcon icon="lucide:image" class="text-[12px]" />
                  </template>
                  {{ $t('apps.leonStudio.modular.ownGalleryShort') }}
                </NButton>
                <NButton size="tiny" secondary :disabled="!isEditable" data-testid="open-public-wallpapers" @click="showPublicWallpapers = true">
                  <template #icon>
                    <SvgIcon icon="lucide:images" class="text-[12px]" />
                  </template>
                  {{ $t('apps.leonStudio.modular.publicGalleryShort') }}
                </NButton>
                <NButton
                  size="tiny"
                  :type="showWallpaperInput ? 'primary' : 'default'"
                  secondary
                  :disabled="!isEditable"
                  :aria-expanded="showWallpaperInput"
                  @click="showWallpaperInput = !showWallpaperInput"
                >
                  URL
                </NButton>
              </div>
            </div>

            <div v-if="showWallpaperInput" class="mt-2">
              <NInput
                :value="panelState.panelConfig.backgroundImageSrc"
                type="text"
                size="small"
                clearable
                :disabled="!isEditable"
                data-testid="wallpaper-url-input"
                :input-props="{ 'aria-label': $t('apps.baseSettings.customImageAddress') }"
                placeholder="https://... /assets/..."
                @update:value="handleWallpaperUrlInput"
              />
            </div>

            <div class="tune-grid mt-3">
              <AppearanceRange v-model:value="panelState.panelConfig.backgroundBlur" :disabled="!isEditable" :label="$t('apps.baseSettings.vague')" :max="20" suffix="px" />
              <AppearanceRange v-model:value="panelState.panelConfig.backgroundMaskNumber" :disabled="!isEditable" :label="$t('apps.baseSettings.mask')" :max="1" :step="0.05" suffix="%" />
              <div v-if="customWallpaper" class="flex flex-wrap items-center gap-1.5">
                <span class="text-xs">{{ $t('apps.baseSettings.wallpaperTone') }}</span>
                <button
                  type="button"
                  class="leon-mod-chip"
                  :class="{ 'is-active': displayedWallpaperTone === 'dark' }"
                  :aria-pressed="displayedWallpaperTone === 'dark'"
                  :disabled="!isEditable"
                  data-testid="wallpaper-tone-dark"
                  @click="setWallpaperTone('dark')"
                >
                  {{ $t('apps.leonStudio.modular.toneDarkShort') }}
                </button>
                <button
                  type="button"
                  class="leon-mod-chip"
                  :class="{ 'is-active': displayedWallpaperTone === 'light' }"
                  :aria-pressed="displayedWallpaperTone === 'light'"
                  :disabled="!isEditable"
                  data-testid="wallpaper-tone-light"
                  @click="setWallpaperTone('light')"
                >
                  {{ $t('apps.leonStudio.modular.toneLightShort') }}
                </button>
              </div>
              <label class="flex items-center justify-end gap-2 text-xs">
                <span class="opacity-80">{{ $t('apps.leonStudio.fxGridOverlay') }}</span>
                <NSwitch :disabled="!studioStore.loaded" :value="studioStore.config.effects.gridOverlay" :aria-label="$t('apps.leonStudio.fxGridOverlay')" size="small" @update:value="handleGridOverlayChange" />
              </label>
            </div>

            <NModal v-model:show="showOwnWallpapers" preset="card" :title="$t('apps.ownGallery.title')" style="width: min(720px, 96vw);">
              <OwnGallery v-if="showOwnWallpapers" selectable @select="useOwnWallpaper" />
            </NModal>
            <NModal v-model:show="showPublicWallpapers" preset="card" :title="$t('apps.publicGallery.appName')" style="width: min(720px, 96vw);">
              <PublicGallery v-if="showPublicWallpapers" locked-category="wallpaper" selectable @select="usePublicWallpaper" />
            </NModal>
          </NCard>

          <div v-else-if="activeSection === 'cards'" class="space-y-3">
            <NCard size="small" data-section="card" data-testid="card-style-settings">
              <div class="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                <div class="leon-mod-title">
                  <SvgIcon icon="lucide:layout-grid" class="text-[14px] opacity-80" />
                  <span>{{ $t('apps.leonStudio.modular.navCard') }}</span>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <button
                    v-for="color in quickAccentColors"
                    :key="color"
                    type="button"
                    class="leon-color-dot"
                    :aria-label="`${$t('apps.baseSettings.cardAccentColor')} ${color}`"
                    :class="{ 'is-active': panelState.panelConfig.cardAccentColor === color }"
                    :aria-pressed="panelState.panelConfig.cardAccentColor === color"
                    :style="{ backgroundColor: color }"
                    :title="color"
                    :disabled="!isEditable"
                    @click="selectAccentColor(color)"
                  />
                  <NButton size="tiny" secondary :aria-expanded="showColorFineTune" @click="showColorFineTune = !showColorFineTune">
                    {{ $t('apps.leonStudio.modular.fineTuneShort') }}
                  </NButton>
                </div>
              </div>

              <div class="tune-grid">
                <AppearanceRange v-model:value="panelState.panelConfig.cardBorderRadius" :disabled="!isEditable" :label="$t('apps.baseSettings.cardRadius')" :max="24" suffix="px" />
                <AppearanceRange v-model:value="panelState.panelConfig.cardBlur" :disabled="!isEditable" :label="$t('apps.baseSettings.cardBlur')" :step="2" :max="24" suffix="px" />
              </div>
              <div v-if="showColorFineTune" class="color-fields mt-2.5 pt-2.5 border-t border-slate-300/40 dark:border-zinc-700/60 tune-grid">
                <div class="flex items-center gap-2">
                  <span class="text-xs opacity-75 shrink-0">{{ $t('apps.baseSettings.cardBackgroundColor') }}</span>
                  <NColorPicker
                    v-model:value="panelState.panelConfig.cardBackgroundColor"
                    :aria-label="$t('apps.baseSettings.cardBackgroundColor')"
                    v-bind="colorTrigger('cardBackgroundColor')"
                    :disabled="!isEditable"
                    :show-alpha="true"
                    size="small"
                    :modes="['rgb', 'hex']"
                  />
                </div>
                <div class="flex items-center gap-2">
                  <span class="text-xs opacity-75 shrink-0">{{ $t('apps.baseSettings.cardAccentColor') }}</span>
                  <NColorPicker
                    v-model:value="panelState.panelConfig.cardAccentColor"
                    :aria-label="$t('apps.baseSettings.cardAccentColor')"
                    v-bind="colorTrigger('cardAccentColor')"
                    :disabled="!isEditable"
                    :show-alpha="false"
                    size="small"
                    :modes="['hex']"
                  />
                </div>
              </div>
            </NCard>

            <NCard size="small" data-section="icon">
              <div class="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                <div class="leon-mod-title">
                  <SvgIcon icon="lucide:boxes" class="text-[14px] opacity-80" />
                  <span>{{ $t('apps.leonStudio.modular.navIcon') }}</span>
                </div>
              </div>
              <div class="space-y-3">
                <div class="choice-grid">
                  <button
                    v-for="shape in ICON_SHAPE_OPTIONS"
                    :key="shape.id"
                    type="button"
                    class="leon-visual-tile is-centered"
                    :class="{ 'is-active': studioStore.config.modular.iconShape === shape.id }"
                    :aria-pressed="studioStore.config.modular.iconShape === shape.id"
                    :title="$t(shape.descKey)"
                    :disabled="!studioStore.loaded"
                    :data-testid="`modular-shape-${shape.id}`"
                    @click="selectIconShape(shape.id)"
                  >
                    <span class="leon-shape-glyph-lg" :class="`is-${shape.id}`" />
                    <span class="text-[11px] font-semibold truncate">{{ $t(shape.nameKey) }}</span>
                  </button>
                </div>

                <div class="choice-grid">
                  <button
                    v-for="tone in ICON_TONE_OPTIONS"
                    :key="tone.id"
                    type="button"
                    class="leon-visual-tile is-centered"
                    :class="{ 'is-active': studioStore.config.modular.iconToneFilter === tone.id }"
                    :aria-pressed="studioStore.config.modular.iconToneFilter === tone.id"
                    :title="$t(tone.descKey)"
                    :disabled="!studioStore.loaded || !isEditable"
                    :data-testid="`modular-tone-${tone.id}`"
                    @click="selectIconTone(tone.id)"
                  >
                    <span class="leon-tone-sample-icon" :class="`is-${tone.id}`">
                      <SvgIcon icon="lucide:sparkles" class="text-[14px] text-white" />
                    </span>
                    <span class="text-[11px] font-semibold truncate">{{ $t(tone.nameKey) }}</span>
                  </button>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div class="flex flex-wrap gap-1.5">
                    <button
                      v-for="badge in iconBadgeOptions"
                      :key="badge.id"
                      type="button"
                      class="leon-mod-chip"
                      :class="{ 'is-active': (panelState.panelConfig.iconBadgeStyle || 'precision') === badge.id }"
                      :aria-pressed="(panelState.panelConfig.iconBadgeStyle || 'precision') === badge.id"
                      :disabled="!isEditable"
                      @click="selectIconBadge(badge.id)"
                    >
                      {{ $t(badge.labelKey) }}
                    </button>
                  </div>
                  <div class="flex items-center gap-1.5">
                    <span class="text-[11px] opacity-70">{{ $t('common.textColor') }}</span>
                    <NColorPicker
                      v-model:value="panelState.panelConfig.iconTextColor"
                      :aria-label="$t('common.textColor')"
                      v-bind="colorTrigger('iconTextColor')"
                      :disabled="!isEditable"
                      style="width: 72px;"
                      :show-alpha="false"
                      size="small"
                      :modes="['hex']"
                    />
                  </div>
                </div>
              </div>
            </NCard>
          </div>

          <div v-else-if="activeSection === 'effects'" class="space-y-3">
            <NCard size="small" data-section="font-cursor">
              <div class="leon-mod-title mb-2">
                <SvgIcon icon="lucide:book-open" class="text-[14px] opacity-80" />
                <span>{{ $t('apps.leonStudio.modular.fontTitle') }}</span>
              </div>

              <div class="choice-grid mb-3.5">
                <button
                  v-for="font in fontPresetList"
                  :key="font.id"
                  type="button"
                  class="leon-visual-tile is-centered"
                  :class="{ 'is-active': studioStore.config.modular.fontPreset === font.id }"
                  :aria-pressed="studioStore.config.modular.fontPreset === font.id"
                  :disabled="!studioStore.loaded"
                  :data-testid="`modular-font-${font.id}`"
                  @click="selectFontPreset(font.id)"
                >
                  <span
                    class="text-base font-bold leading-tight"
                    :style="{ fontFamily: font.fontFamily, letterSpacing: font.letterSpacing }"
                  >
                    {{ $t('apps.baseSettings.fontSample') }}
                  </span>
                  <span class="text-[11px] opacity-75 truncate">{{ $t(font.nameKey) }}</span>
                </button>
              </div>

              <div class="pt-3 border-t border-slate-300/40 dark:border-zinc-700/60">
                <div class="leon-mod-title mb-2">
                  <SvgIcon icon="lucide:compass" class="text-[14px] opacity-80" />
                  <span>{{ $t('apps.leonStudio.modular.cursorTitleShort') }}</span>
                </div>

                <div class="choice-grid">
                  <button
                    v-for="opt in CURSOR_PRESET_OPTIONS"
                    :key="opt.id"
                    type="button"
                    class="leon-visual-tile is-centered"
                    :class="{ 'is-active': studioStore.config.modular.cursorPreset === opt.id }"
                    :aria-pressed="studioStore.config.modular.cursorPreset === opt.id"
                    :style="cursorPreviewStyle(opt.id, opt.previewSvgUri)"
                    :title="$t(opt.descKey)"
                    :disabled="!studioStore.loaded"
                    :data-testid="`modular-cursor-${opt.id}`"
                    @click="selectCursorPreset(opt.id)"
                  >
                    <span class="leon-cursor-svg-box">
                      <img :src="opt.previewSvgUri" width="24" height="24" alt="" class="block select-none">
                    </span>
                    <span class="text-[11px] font-semibold truncate">{{ $t(opt.nameKey) }}</span>
                  </button>
                </div>
              </div>
            </NCard>

            <NCard size="small" data-section="hover-fx">
              <div class="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                <div class="leon-mod-title">
                  <SvgIcon icon="lucide:sparkles" class="text-[14px] opacity-80" />
                  <span>{{ $t('apps.leonStudio.modular.navHoverFx') }}</span>
                </div>
                <label class="flex items-center gap-2 text-xs">
                  <span class="opacity-80">{{ $t('apps.leonStudio.fxReduceMotion') }}</span>
                  <NSwitch :disabled="!studioStore.loaded" :value="studioStore.config.effects.reduceMotion" :aria-label="$t('apps.leonStudio.fxReduceMotion')" size="small" @update:value="handleReduceMotionChange" />
                </label>
              </div>

              <div class="choice-grid">
                <button
                  v-for="opt in CARD_HOVER_EFFECT_OPTIONS"
                  :key="opt.id"
                  type="button"
                  class="leon-fx-live-tile"
                  :class="[`fx-preview-${opt.id}`, { 'is-active': studioStore.config.modular.cardHoverEffect === opt.id }]"
                  :title="$t(opt.descKey)"
                  :disabled="!studioStore.loaded"
                  :aria-pressed="studioStore.config.modular.cardHoverEffect === opt.id"
                  :data-testid="`modular-hover-${opt.id}`"
                  @pointerenter="(e) => handleFxTilePointerMove(e, opt.id)"
                  @pointermove="(e) => handleFxTilePointerMove(e, opt.id)"
                  @pointerleave="resetCardPointerFx"
                  @click="selectHoverFx(opt.id)"
                >
                  <span class="leon-fx-mini-card" aria-hidden="true">
                    <i class="fx-dot" />
                    <i class="fx-bar" />
                  </span>
                  <span class="text-xs font-semibold truncate relative z-10">{{ $t(opt.nameKey) }}</span>
                </button>
              </div>
            </NCard>
          </div>
        </div>
      </div>
      <span class="lp-scroll-edge is-top" :class="{ 'is-visible': styleScrollEdge.showTop.value }" aria-hidden="true" />
      <span class="lp-scroll-edge is-bottom" :class="{ 'is-visible': styleScrollEdge.showBottom.value }" aria-hidden="true" />
    </div>

    <NModal
      v-model:show="themeJsonModalShow"
      preset="card"
      :title="themeJsonMode === 'export' ? $t('apps.leonStudio.exportThemeJson') : $t('apps.leonStudio.importThemeJson')"
      style="width: min(620px, 95vw);"
    >
      <div class="space-y-3">
        <p class="text-sm">
          {{ $t('apps.leonStudio.themeFileHint') }}
        </p>
        <NInput
          v-model:value="themeJsonText"
          type="textarea"
          :rows="9"
          :input-props="{ 'aria-label': $t(themeJsonMode === 'export' ? 'apps.leonStudio.exportThemeJson' : 'apps.leonStudio.importThemeJson') }"
          :readonly="themeJsonMode === 'export'"
          class="font-mono"
          :placeholder="$t('apps.leonStudio.importThemeJsonPlaceholder')"
        />
        <div class="flex flex-wrap justify-end gap-2">
          <template v-if="themeJsonMode === 'export'">
            <NButton size="small" @click="copyThemeJson">
              {{ $t('apps.leonStudio.copyJson') }}
            </NButton>
            <NButton size="small" type="primary" @click="downloadThemeJson">
              {{ $t('apps.leonStudio.downloadJson') }}
            </NButton>
          </template>
          <template v-else>
            <NButton size="small" @click="themeJsonModalShow = false">
              {{ $t('common.cancel') }}
            </NButton>
            <NButton size="small" type="primary" data-testid="confirm-import-theme-json" @click="confirmImportThemeJson">
              {{ $t('common.confirm') }}
            </NButton>
          </template>
        </div>
      </div>
    </NModal>
  </div>
</template>

<style scoped>
.leon-visual-studio {
  height: 100%;
  max-height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  gap: 8px;
  container-type: inline-size;
}

.leon-pinned-dock {
  flex-shrink: 0;
  z-index: 15;
}

.leon-visual-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 2px;
  padding-bottom: 12px;
}

.leon-sandbox-shell {
  position: relative;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid rgba(148, 163, 184, 0.28);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

.leon-sandbox-mask {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 0;
}

.leon-sandbox-inner {
  position: relative;
  z-index: 2;
  padding: 9px 11px;
}

.leon-sandbox-toolbar {
  display: flex;
  align-items: center;
  gap: 0.5em;
  flex-wrap: wrap;
  padding: 0.5em 0;
}

.preview-toggle {
  margin-right: auto;
  display: flex;
  align-items: center;
  gap: 0.35em;
  padding: 0.25em 0.5em;
  font-size: var(--lp-setting-size, 13px);
}

.leon-hover-demo-wrap {
  display: block;
}

.leon-hover-demo-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  cursor: pointer;
  user-select: none;
  transition: transform 0.2s cubic-bezier(0.2, 0, 0, 1), border-color 0.2s ease, box-shadow 0.2s ease;
}

.leon-demo-icon-full {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.18s cubic-bezier(0.2, 0, 0, 1), filter 0.2s ease;
}

.leon-section-nav {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 3px;
  padding: 4px;
  border-radius: 12px;
  background: var(--lp-fill-quaternary, rgba(116, 116, 128, 0.08));
  border: 1px solid var(--lp-separator-nonopaque, rgba(148, 163, 184, 0.2));
}

.leon-section-nav-pill, .size-choices button {
  padding: 0.4em 0.25em;
  border-radius: 8px;
  font-size: var(--lp-setting-size, 13px);
  font-weight: 500;
  line-height: 1.45;
  overflow-wrap: anywhere;
  color: inherit;
  cursor: pointer;
}

.leon-section-nav-pill:hover,
.leon-section-nav-pill:focus-visible {
  outline: none;
  background: var(--lp-fill-nested, rgba(118, 118, 128, 0.14));
}

.leon-section-nav-pill:active {
  transform: scale(0.97);
}

.size-choices [aria-pressed='true'],
.leon-section-nav-pill.is-active {
  background: var(--lp-segmented-active-bg, color-mix(in srgb, var(--leon-ui-primary, #0ea5e9) 15%, transparent));
  color: var(--lp-segmented-active-fg, var(--leon-ui-primary, #0ea5e9));
  box-shadow: var(--lp-segmented-active-shadow, 0 2px 10px rgba(0, 0, 0, 0.06));
  font-weight: 600;
}

.preset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 10.5em), 1fr));
  gap: 8px;
}

.preset-option {
  display: flex;
  flex-direction: column;
  padding: 7px;
  border-radius: 10px;
  border: 1.5px solid rgba(148, 163, 184, 0.24);
  background: rgba(148, 163, 184, 0.04);
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
  min-width: 0;
}

.preset-option.is-active {
  border-color: var(--leon-ui-primary, #0ea5e9);
  box-shadow: 0 0 0 1px var(--leon-ui-primary, #0ea5e9);
}

.preset-swatch {
  position: relative;
  height: 52px;
  border-radius: 8px;
  padding: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.preset-swatch-card {
  width: 100%;
  height: 32px;
  border-radius: 7px;
  border: 1px solid transparent;
  padding: 4px 7px;
  display: flex;
  align-items: center;
  gap: 6px;
}

.preset-swatch-dot {
  width: 12px;
  height: 12px;
  border-radius: 4px;
  flex: 0 0 12px;
}

.preset-swatch-lines {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
  min-width: 0;
}

.preset-swatch-line {
  height: 4px;
  border-radius: 999px;
  width: 78%;
  opacity: 0.9;
}

.preset-swatch-line.short {
  width: 48%;
  opacity: 0.55;
}

.leon-selected-check {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 16px;
  height: 16px;
  border-radius: 999px;
  background: var(--leon-ui-primary, #0ea5e9);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
}

.leon-mod-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
}

.leon-color-dot {
  width: 18px;
  height: 18px;
  border-radius: 999px;
  border: 2px solid transparent;
  cursor: pointer;
  transition: transform 0.14s ease, box-shadow 0.14s ease;
}

.leon-color-dot:hover,
.leon-color-dot:focus-visible {
  outline: none;
  transform: scale(1.12);
}

.leon-color-dot.is-active {
  border-color: #ffffff;
  box-shadow: 0 0 0 2px var(--leon-ui-primary, #0ea5e9);
}

.leon-visual-tile {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1.5px solid rgba(148, 163, 184, 0.25);
  background: rgba(148, 163, 184, 0.05);
  color: inherit;
  cursor: pointer;
  width: 100%;
  transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
}

.leon-visual-tile.is-centered {
  flex-direction: column;
  justify-content: center;
  text-align: center;
  gap: 6px;
  padding: 10px 6px;
}

.leon-visual-tile:hover:not(:disabled),
.leon-visual-tile:focus-visible:not(:disabled) {
  outline: none;
  border-color: var(--leon-ui-primary, #0ea5e9);
  background: color-mix(in srgb, var(--leon-ui-primary, #0ea5e9) 7%, transparent);
}

.leon-visual-tile.is-active {
  border-color: var(--leon-ui-primary, #0ea5e9);
  background: color-mix(in srgb, var(--leon-ui-primary, #0ea5e9) 13%, transparent);
  box-shadow: 0 0 0 1px var(--leon-ui-primary, #0ea5e9);
}

.leon-wireframe-info {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  width: 44px;
  height: 24px;
  padding: 3px 4px;
  border-radius: 5px;
  border: 1px solid currentColor;
  opacity: 0.78;
}

.leon-wireframe-info .wf-sq {
  width: 14px;
  height: 14px;
  border-radius: 3px;
  background: currentColor;
  opacity: 0.55;
  flex-shrink: 0;
}

.leon-wireframe-info .wf-lines {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
}

.leon-wireframe-info .wf-lines i {
  display: block;
  height: 3px;
  border-radius: 2px;
  background: currentColor;
  opacity: 0.65;
}

.leon-wireframe-info .wf-lines i.short {
  width: 65%;
  opacity: 0.4;
}

.leon-wireframe-small {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: 30px;
  height: 28px;
  opacity: 0.78;
}

.leon-wireframe-small .wf-sq {
  width: 18px;
  height: 18px;
  border-radius: 5px;
  background: currentColor;
  opacity: 0.55;
}

.leon-wireframe-small i {
  display: block;
  width: 20px;
  height: 3px;
  border-radius: 2px;
  background: currentColor;
  opacity: 0.55;
}

.leon-shape-glyph-lg {
  display: inline-block;
  width: 24px;
  height: 24px;
  border: 2px solid currentColor;
  background: color-mix(in srgb, var(--leon-ui-primary, #0ea5e9) 18%, transparent);
}

.leon-shape-glyph-lg.is-squircle {
  border-radius: 7px;
}

.leon-shape-glyph-lg.is-circle {
  border-radius: 999px;
}

.leon-shape-glyph-lg.is-sharp {
  border-radius: 0;
}

.leon-shape-glyph-lg.is-pill {
  border-radius: 11px;
}

.leon-tone-sample-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: linear-gradient(135deg, #0ea5e9, #ec4899);
}

.leon-tone-sample-icon.is-soft-mono {
  filter: grayscale(92%) opacity(0.84);
}

.leon-tone-sample-icon.is-high-contrast {
  filter: contrast(1.24) saturate(1.28);
}

.leon-tone-sample-icon.is-luminous {
  box-shadow: 0 3px 10px rgba(14, 165, 233, 0.58);
}

.leon-mod-chip {
  padding: 5px 11px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  border: 1px solid var(--lp-separator-nonopaque, rgba(148, 163, 184, 0.24));
  background: var(--lp-fill-quaternary, rgba(148, 163, 184, 0.06));
  color: inherit;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease, transform 0.12s ease;
  cursor: pointer;
}

.leon-mod-chip:hover:not(:disabled),
.leon-mod-chip:focus-visible:not(:disabled) {
  outline: none;
  background: var(--lp-fill-nested, rgba(148, 163, 184, 0.12));
  border-color: var(--leon-ui-primary, #0ea5e9);
}

.leon-mod-chip:active:not(:disabled) {
  transform: scale(0.96);
}

.leon-mod-chip.is-active {
  border-color: var(--leon-ui-primary, #0ea5e9);
  background: color-mix(in srgb, var(--leon-ui-primary, #0ea5e9) 16%, transparent);
  color: var(--leon-ui-primary, #0ea5e9);
  font-weight: 600;
}

.leon-mod-chip:disabled,
.leon-visual-tile:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.leon-cursor-svg-box {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: rgba(148, 163, 184, 0.14);
  border: 1px solid rgba(148, 163, 184, 0.22);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

/* Interactive Hover FX Tiles — each tile previews its own effect directly on hover */
.leon-fx-live-tile {
  position: relative;
  overflow: hidden;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 11px 8px;
  border-radius: 10px;
  border: 1.5px solid rgba(148, 163, 184, 0.26);
  background: rgba(148, 163, 184, 0.05);
  color: inherit;
  cursor: pointer;
  transition: transform 0.18s cubic-bezier(0.2, 0, 0, 1), border-color 0.16s ease, box-shadow 0.16s ease, background-color 0.16s ease;
}

.leon-fx-live-tile:focus-visible {
  outline: none;
  border-color: var(--leon-ui-primary, #0ea5e9);
}

.leon-fx-live-tile.is-active {
  border-color: var(--leon-ui-primary, #0ea5e9);
  background: color-mix(in srgb, var(--leon-ui-primary, #0ea5e9) 13%, transparent);
  box-shadow: 0 0 0 1px var(--leon-ui-primary, #0ea5e9);
}

.leon-fx-mini-card {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  width: 44px;
  height: 20px;
  padding: 0 5px;
  border-radius: 5px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(148, 163, 184, 0.12);
}

.leon-fx-mini-card .fx-dot {
  width: 8px;
  height: 8px;
  border-radius: 3px;
  background: var(--leon-ui-primary, #0ea5e9);
  display: block;
}

.leon-fx-mini-card .fx-bar {
  flex: 1;
  height: 4px;
  border-radius: 2px;
  background: currentColor;
  opacity: 0.45;
  display: block;
}

.fx-preview-liquid-glass .leon-fx-mini-card {
  border-color: rgba(255, 255, 255, 0.46);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45);
}

@media (hover: hover) and (pointer: fine) {
  .fx-preview-liquid-glass::before,
  .fx-preview-liquid-glass::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.14s ease;
  }

  .fx-preview-liquid-glass::before {
    background: radial-gradient(
      34px circle at var(--leon-mx, 50%) var(--leon-my, 50%),
      rgba(255, 255, 255, 0.22) 0%,
      transparent 76%
    );
  }

  .fx-preview-liquid-glass::after {
    padding: 1.5px;
    background: radial-gradient(
      40px circle at var(--leon-mx, 50%) var(--leon-my, 50%),
      rgba(255, 255, 255, 0.96) 0%,
      rgba(125, 211, 252, 0.56) 45%,
      transparent 78%
    );
    -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
    -webkit-mask-composite: xor;
    mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
    mask-composite: exclude;
  }

  .fx-preview-liquid-glass:hover {
    border-color: rgba(186, 230, 253, 0.72);
    box-shadow: 0 8px 18px rgba(15, 35, 68, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.55);
  }

  @media (prefers-reduced-motion: no-preference) {
    .fx-preview-liquid-glass:hover {
      transform: translateY(-2px);
    }

    .fx-preview-liquid-glass:hover::before,
    .fx-preview-liquid-glass:hover::after {
      opacity: 1;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .fx-preview-liquid-glass::before,
    .fx-preview-liquid-glass::after {
      display: none;
    }
  }
}

.fx-preview-tilt-3d:hover {
  transform: perspective(420px) rotateX(var(--leon-rx, 4deg)) rotateY(var(--leon-ry, -4deg)) translateY(-2px);
}

.fx-preview-shimmer::after {
  content: '';
  position: absolute;
  top: -20%;
  left: -120%;
  width: 55%;
  height: 140%;
  background: linear-gradient(112deg, transparent 0%, rgba(255, 255, 255, 0.35) 50%, transparent 100%);
  transform: skewX(-18deg);
  pointer-events: none;
}

.fx-preview-shimmer:hover::after {
  left: 145%;
  transition: left 0.55s ease;
}

.fx-preview-border-glow:hover {
  border-color: var(--leon-ui-primary, #0ea5e9);
  box-shadow: 0 0 12px color-mix(in srgb, var(--leon-ui-primary, #0ea5e9) 45%, transparent);
}

.fx-preview-magnetic:hover {
  transform: translate3d(var(--leon-tx, 2px), var(--leon-ty, -2px), 0);
}

.fx-preview-lift:hover {
  transform: translateY(-3px);
}

.fx-preview-bauhaus-pop:hover {
  transform: translate(-2px, -2px);
  border-color: var(--leon-ui-primary, #0ea5e9);
  box-shadow: 3px 3px 0 0 var(--leon-ui-primary, #0ea5e9);
}

.leon-visual-studio :focus-visible {
  outline: 2px solid var(--leon-ui-primary);
  outline-offset: -2px;
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.4em 0.8em;
  margin: 0.5em 0;
}

.setting-row:last-child {
  margin-bottom: 0;
}

.setting-row select, .size-choices {
  width: min(100%, 16em);
  padding: 0.28em;
  background: var(--leon-ui-surface);
  border: 1px solid var(--leon-ui-border);
  border-radius: 10px;
  font-size: var(--lp-setting-size, 13px);
}

.setting-row select {
  height: 2.65em;
  padding-inline: 0.65em;
  color: inherit;
}

.size-choices {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

html[lang="zh-CN"] .preset-grid {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 9.1em), 1fr));
}

html[lang="en-US"] .size-choices {
  min-width: min(100%, 13em);
}

.tune-grid, .choice-grid {
  display: grid;
  gap: 0.65em;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16em), 1fr));
}

.color-fields > div {
  flex-direction: column;
  align-items: stretch;
}

@media (max-height: 540px) {
  .leon-visual-studio {
    display: block;
    overflow-y: auto;
  }

  .leon-visual-scroll {
    overflow: visible;
  }

  .leon-pinned-dock {
    margin-bottom: 8px;
  }

  :global(.n-modal:has(.leon-visual-studio) .n-color-picker-pallete) {
    height: min(18vh, 80px);
  }
}

.choice-grid {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 8em), 1fr));
}

.leon-visual-scroll .truncate {
  white-space: normal;
  overflow-wrap: anywhere;
  overflow: visible;
}

@container (max-width: 550px) {
  .leon-section-nav {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .size-choices button {
    padding-inline: 0.1em;
  }

  .setting-row select, .size-choices {
    width: min(100%, 12.5em);
    flex: 1;
    min-width: 8em;
  }

  .setting-row {
    margin-block: 0.35em;
    gap: 0.35em;
  }

  .leon-visual-tile {
    padding: 0.55em 0.35em;
    justify-content: center;
    gap: 0.25em;
    flex-wrap: wrap;
  }
  .leon-visual-scroll :deep(.n-card__content) {
    padding: 10px;
  }

  html[lang="en-US"] [data-section="common"] .leon-visual-tile {
    padding: 0.35em 0.2em;
    gap: 0;
  }

  .leon-hover-demo-wrap + .leon-hover-demo-wrap {
    display: none;
  }
  .leon-hover-demo-wrap {
    grid-column: 1 / -1;
  }
  .leon-sandbox-inner {
    padding: 5px;
  }
}
</style>
