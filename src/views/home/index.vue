<script setup lang="ts">
import { useEventListener, useMediaQuery } from '@vueuse/core'
import { VueDraggable } from 'vue-draggable-plus'
import type { DropdownOption } from 'naive-ui'
import { NButton, NButtonGroup, NCheckbox, NDropdown, NInput, NModal, NSelect, NSkeleton, NSpin, useDialog, useMessage } from 'naive-ui'
import { computed, h, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import { AppIcon } from './components'
import ClearGlass from './components/ClearGlass.vue'
import { createClearMotion } from './clearMotion'
import type { CardDragEvent, GridSortable } from './clearMotion'
import './clear.css'
import KomariOverview from '@/components/deskModule/KomariOverview/index.vue'
import { Clock, DesktopWidgets, SearchBox, SystemMonitor } from '@/components/deskModule'
import { ItemIcon, SvgIcon } from '@/components/common'
import { deletes, getListByGroupId, saveSort } from '@/api/panel/itemIcon'
import { getList as getGroupList, saveDesktopLayout } from '@/api/panel/itemIconGroup'
import { acceptLoadedIcons, filterIconGroups, mergeVisibleOrder, moveMatchIndex } from '@/utils/search/filterIcons'

import { setTitle, updateLocalUserInfo } from '@/utils/cmn'
import { defineRecoverableAsyncModal, notifyAsyncModalLoadError } from '@/utils/cmn/asyncModal'
import { useScrollEdgeFade } from '@/hooks/useScrollEdgeFade'
import { provideClearGlass } from '@/hooks/useClearGlass'
import { useMediaRefresh, useMediaSource } from '@/hooks/useMediaSource'
import { useThemeMode } from '@/hooks/useTheme'
import { useAuthStore, usePanelState, useStudioStore, useUserStore } from '@/store'
import { beginHomeSession, watchHomeSession } from '@/utils/auth/homeSession'
import { DEFAULT_FOOTER_HTML } from '@/store/modules/panel/helper'
import { PanelPanelConfigStyleEnum } from '@/enums'
import NetworkButton from '@/components/network/NetworkButton.vue'
import { provideNetworkMode } from '@/hooks/useNetworkMode'
import { VisitMode } from '@/enums/auth'
import { router } from '@/router'
import { t } from '@/locales'
import { contentMaxWidth } from '@/utils/panel/maxWidth'
import {
  groupIconStyleControlValue,
  groupIconStyleFollow,
  groupIconStyleSelectOptions,
  normalizeGroupIconStyle,
  resolveGroupIconStyle,
} from '@/utils/panel/groupIconStyle'
import {
  type DesktopLayoutSnapshot,
  buildDesktopLayoutSavePayload,
  createDesktopLayoutSnapshot,
  diffDesktopLayoutChanges,
  moveArrayItem,
  syncGroupOwnership,
} from '@/utils/panel/desktopEdit'
import { APPEARANCE_PRESETS, DEFAULT_APPEARANCE_SCOPES, VISIBLE_PRESET_IDS, hasSelectedScope, isClearGlass, resolveHomepageThemeVars } from '@/utils/panel/appearance'
import type { AppearancePresetId, AppearancePresetScopes } from '@/utils/panel/appearance'
import { contextHostname, contextMenuEntries, contextNewTabFeatures, resolveContextMenuChoice, resolvePrimaryItemOpen } from '@/utils/panel/contextMenu'
import type { ContextMenuEntry } from '@/utils/panel/contextMenu'
import { resolveSafeFooterHtml } from '@/utils/panel/footerHtml'
import { beginHomeListLoad, createHomeListState, disposeHomeList, homeListFeedback, homeListIdentity, homeListRequestCurrent, noteHomeListIdentity } from '@/utils/panel/homeListLoad'
import type { HomeListState } from '@/utils/panel/homeListLoad'
import { attachHomeRequest, createHomeViewCache, receiveHomeViewAuth, receiveHomeViewList, resetHomeViewAuth } from '@/utils/panel/homeCache'
import type { HomeCacheStep, HomeViewCache } from '@/utils/panel/homeCache'
import { browserHomeStorage, consistentHomeList, dropHomeSnapshot, readHomeSnapshot, readHomeSnapshotEpoch, writeHomeSnapshot } from '@/utils/panel/homeSnapshot'
import type { HomeSnapshotIdentity } from '@/utils/panel/homeSnapshot'
import { requestFailureDetails } from '@/utils/request/failure'
import { buildSafeModeExitUrl } from '@/utils/studio/customCode'
import { applyCardPointerFx, resetCardPointerFx } from '@/utils/studio/modularStyle'
import brandLogoSvg from '@/assets/logo.svg'

interface ItemCard extends Panel.ItemInfo {
  userId?: number
}

interface ItemGroup extends Panel.ItemIconGroup {
  sortStatus?: boolean
  hoverStatus: boolean
  userId?: number
  items?: ItemCard[]
}

const ms = useMessage()
const dialog = useDialog()
const panelState = usePanelState()
const authStore = useAuthStore()
const studioStore = useStudioStore()
const userStore = useUserStore()
const session = beginHomeSession(authStore, () => {
  // Discard in-memory state, never log out or persist defaults over the new login.
  authStore.lockSession()
  userStore.userInfo = {}
  panelState.resetPanelConfig()
  studioStore.resetRuntimeState()
  setTitle(t('common.appName'))
})
const network = provideNetworkMode(session.current)

onBeforeUnmount(watchHomeSession(session))

const scrollContainerRef = ref<HTMLElement | undefined>(undefined)
let jiggleObserver: IntersectionObserver | undefined

const editItemInfoShow = ref<boolean>(false)
const editItemInfoData = ref<Panel.ItemInfo | null>(null)
const windowShow = ref<boolean>(false)
const windowSrc = ref<string>('')
const windowTitle = ref<string>('')

const windowIframeRef = ref(null)
const windowIframeIsLoad = ref<boolean>(false)

const dropdownMenuX = ref(0)
const dropdownMenuY = ref(0)
const dropdownShow = ref(false)
const currentRightSelectItem = ref<Panel.ItemInfo | null>(null)
const currentAddItenIconGroupId = ref<number | undefined>()

const settingModalShow = ref(false)
const settingInitialApp = ref<string | undefined>(undefined)

const desktopEditMode = ref(false)
const desktopEditSaving = ref(false)
const desktopEditSnapshot = ref<DesktopLayoutSnapshot<ItemGroup, ItemCard> | null>(null)

const prefersReducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
const reduceMotion = computed(() => prefersReducedMotion.value || studioStore.config.effects.reduceMotion)
const reorderDuration = computed(() => reduceMotion.value ? 0 : 180)
const groupModalShow = ref(false)
const homeScrollEdge = useScrollEdgeFade(scrollContainerRef, { threshold: 6 })
const showBackTop = ref(false)

const items = ref<ItemGroup[]>([])
let listState: HomeListState<ItemGroup> = createHomeListState(homeListIdentity(authStore.token))
let view: HomeViewCache<ItemGroup> = createHomeViewCache(listState)
const homeLoading = ref(false)
const homeRetryVisible = ref(false)
const homeShowNoData = ref(false)
const homeShowSearchEmpty = ref(false)

const { colorMode } = useThemeMode()
const activePanelConfig = computed(() => panelState.activePanelConfig)
const { solid, unavailable } = provideClearGlass()
const homepageTheme = computed(() => resolveHomepageThemeVars(activePanelConfig.value, colorMode.value, solid.value))
const clearGlass = computed(() => isClearGlass(homepageTheme.value.cardSurface))
// Top margins are percentages of the scrollport width. Count the extra gap
// above the default 6% when checking if mobile search can reach the tools.
const insetMobileHeader = useMediaQuery(computed(() => {
  const extra = Math.max(0, (activePanelConfig.value.marginTop ?? 0) - 6)
  return `(max-width: 640px) and (max-height: calc(380px + ${extra}vw))`
}))
// Measure in scroll content coordinates. Opening the engine list or wrapping
// a long site name can reach the fixed controls even on a tall viewport.
// Scrolling itself must never reflow the header or the grids below it.
const headerRef = ref<HTMLElement>()
const toolsRef = ref<HTMLElement>()
const insetHeading = ref(false)
const insetSearch = ref(false)
function measureHeader() {
  const header = headerRef.value
  const tools = toolsRef.value
  const scroll = scrollContainerRef.value
  if (!header || !tools || !scroll || desktopEditMode.value || panelState.isPreviewingAppearance)
    return
  const bar = tools.getBoundingClientRect()
  const box = header.getBoundingClientRect()
  const besideTools = box.right > bar.left
  const scale = clearGlass.value ? (scroll.getBoundingClientRect().height / parseFloat(getComputedStyle(scroll).height) || 1) : 1
  const top = bar.top - scroll.scrollTop * scale
  insetHeading.value = besideTools && (header.firstElementChild?.getBoundingClientRect().bottom ?? 0) > top
  // The expanding overview reserves its own space beside the tools. Only
  // the header above it and the collapsed trigger constrain the search box.
  const anchor = header.querySelector<HTMLElement>('.komari-anchor')
  const pill = anchor?.querySelector<HTMLElement>('.pill')
  let bottom = box.bottom
  if (anchor && pill && clearGlass.value) {
    // The trigger is aligned to the anchor's top margin. Its painted rect
    // also includes the spring translation and the temporary press scale.
    // Keep fractional line heights when status labels wrap at large sizes.
    const origin = anchor.getBoundingClientRect().top
    const style = getComputedStyle(pill)
    const restingBottom = origin + (parseFloat(style.marginTop) + parseFloat(style.height)) * scale
    bottom = Math.max(anchor.classList.contains('is-morphing') ? origin : box.bottom, restingBottom)
  }
  else if (pill) {
    bottom = Math.max(bottom, pill.getBoundingClientRect().bottom)
  }
  insetSearch.value = besideTools && bottom > top
}
let headerObserver: ResizeObserver | undefined
let headerFrame = 0
function observeHeader() {
  measureHeader()
  if (!window.ResizeObserver)
    return
  headerObserver = new ResizeObserver(() => {
    cancelAnimationFrame(headerFrame)
    headerFrame = requestAnimationFrame(measureHeader)
  })
  for (const node of [headerRef.value, toolsRef.value, scrollContainerRef.value]) {
    if (node)
      headerObserver.observe(node)
  }
}
useEventListener('resize', measureHeader)
watch([() => activePanelConfig.value.marginTop, desktopEditMode, () => panelState.isPreviewingAppearance], measureHeader, { flush: 'post' })

const homeRef = ref<HTMLElement>()
const clearMotion = computed(() => clearGlass.value && !!window.PointerEvent)
let motion: ReturnType<typeof createClearMotion> | undefined
watch([homeRef, clearMotion], ([root, enabled], _, onCleanup) => {
  if (!root || !enabled)
    return
  motion = createClearMotion(root, () => reduceMotion.value, suppressGestureClick)
  onCleanup(() => {
    motion?.dispose()
    motion = undefined
  })
})
watch(reduceMotion, () => motion?.wake())
const portraitWallpaper = useMediaQuery('(max-aspect-ratio: 4/5)')
const longWallpaper = useMediaQuery('(max-aspect-ratio: 2/5)')
useMediaRefresh()
const { display: wallpaper } = useMediaSource(() => {
  const src = homepageTheme.value.wallpaperSrc
  if (!portraitWallpaper.value || !/^\/assets\/wallpapers\/clear-(light|dark)\.webp$/.test(src))
    return src
  return src.replace('.webp', longWallpaper.value ? '-long.webp' : '-phone.webp')
})
const previewPresetList = computed(() => VISIBLE_PRESET_IDS.map(id => APPEARANCE_PRESETS[id]))
const activePreviewPreset = computed(() => (panelState.previewPresetId ? APPEARANCE_PRESETS[panelState.previewPresetId] : null))
const activePreviewScopes = computed<AppearancePresetScopes>(() => panelState.previewScopes ?? DEFAULT_APPEARANCE_SCOPES)
const appStarterMounted = ref(false)
const editItemMounted = ref(false)

const appStarterVisible = computed({
  get: () => settingModalShow.value && !panelState.isPreviewingAppearance,
  set: (visible: boolean) => {
    settingModalShow.value = visible
    if (!visible)
      settingInitialApp.value = undefined
  },
})

const AppStarter = defineRecoverableAsyncModal({
  cacheKey: 'AppStarter',
  loader: () => import('./components/AppStarter/index.vue'),
  onLoadError: () => {
    notifyAsyncModalLoadError(ms, t('common.networkError'), t('common.refresh'))
    appStarterVisible.value = false
    appStarterMounted.value = false
  },
})

const EditItem = defineRecoverableAsyncModal({
  cacheKey: 'EditItem',
  loader: () => import('./components/EditItem/index.vue'),
  onLoadError: () => {
    notifyAsyncModalLoadError(ms, t('common.networkError'), t('common.refresh'))
    editItemInfoShow.value = false
    editItemMounted.value = false
  },
})

watch(appStarterVisible, (visible) => {
  if (visible)
    appStarterMounted.value = true
}, { immediate: true })

watch(editItemInfoShow, (visible) => {
  if (visible)
    editItemMounted.value = true
}, { immediate: true })

const dockItems = computed<Array<{ group: ItemGroup; item: ItemCard }>>(() => {
  if (activePanelConfig.value.layoutMode !== 'dock')
    return []
  const list: Array<{ group: ItemGroup; item: ItemCard }> = []
  for (const group of items.value) {
    for (const card of group.items || []) {
      list.push({ group, item: card })
      if (list.length >= 8)
        return list
    }
  }
  return list
})

const { display: safeFooterHtml } = useMediaSource(() => resolveSafeFooterHtml(activePanelConfig.value.footerHtml, studioStore.safeMode), true)

function openStudioInSettings() {
  if (desktopEditMode.value)
    return
  settingInitialApp.value = 'LeonStudio'
  settingModalShow.value = true
}

function exitSafeMode() {
  window.location.href = buildSafeModeExitUrl(window.location)
}

function groupIconStyle(group: ItemGroup) {
  if (panelState.isPreviewingAppearance)
    return resolveGroupIconStyle(group.iconStyle, activePanelConfig.value.iconStyle)
  return resolveGroupIconStyle(group.iconStyle, panelState.panelConfig.iconStyle)
}

function previewScopeSummary(scopes: AppearancePresetScopes): string {
  const labels: string[] = []
  if (scopes.wallpaper)
    labels.push(t('apps.baseSettings.presets.scopeWallpaper'))
  if (scopes.cardStyle)
    labels.push(t('apps.baseSettings.presets.scopeCardStyle'))
  if (scopes.iconStyle)
    labels.push(t('apps.baseSettings.presets.scopeIconStyle'))
  return labels.join('、')
}

const applyingPreview = ref(false)
// The settings modal is unmounted during preview. Keep the Clear-only
// wallpaper opt-in for this session, separate from the general scope.
const clearWallpaper = ref(false)
provide('clearWallpaper', clearWallpaper)
function handlePreviewSwitch(presetId: AppearancePresetId) {
  const scopes = { ...activePreviewScopes.value }
  if (presetId === 'clear-glass' && (scopes.cardStyle || scopes.iconStyle))
    scopes.wallpaper = clearWallpaper.value
  panelState.startAppearancePreview(presetId, scopes)
}

function handlePreviewScopeChange(scopeKey: keyof AppearancePresetScopes, checked: boolean) {
  if (scopeKey === 'wallpaper' && (!checked || panelState.previewPresetId === 'clear-glass'))
    clearWallpaper.value = checked
  panelState.updateAppearancePreviewScopes({ [scopeKey]: checked })
}

function handlePreviewCancel() {
  if (applyingPreview.value)
    return
  panelState.cancelAppearancePreview()
  settingModalShow.value = false
}

function handlePreviewBackToSettings() {
  panelState.cancelAppearancePreview(true)
  settingModalShow.value = true
}

async function handlePreviewApply() {
  const presetId = panelState.previewPresetId
  if (applyingPreview.value || !presetId || !panelState.isCloudConfigReady || !session.current())
    return
  const scopes = { ...activePreviewScopes.value }
  if (!hasSelectedScope(scopes)) {
    ms.warning(t('apps.baseSettings.presets.selectAtLeastOne'))
    return
  }
  const preset = APPEARANCE_PRESETS[presetId]
  applyingPreview.value = true
  try {
    const result = await panelState.saveAppearancePreview(presetId, scopes)
    if (!session.current() || result.stale || result.blocked)
      return
    if (result.ok) {
      settingModalShow.value = false
      ms.success(t('apps.baseSettings.presets.applied', {
        name: t(preset.nameKey),
        scopes: previewScopeSummary(scopes),
      }))
    }
    else {
      ms.error(t('common.saveFail'))
    }
  }
  catch {
    if (session.current())
      ms.error(t('common.saveFail'))
  }
  finally {
    applyingPreview.value = false
  }
}

function handlePreviewKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.isComposing
    || document.querySelector('dialog[open], .komari-anchor.is-morphing'))
    return
  if (panelState.isPreviewingAppearance) {
    event.preventDefault()
    handlePreviewCancel()
    return
  }
  if (
    desktopEditMode.value
    && !editItemInfoShow.value
    && !groupModalShow.value
    && !settingModalShow.value
    && !windowShow.value
  ) {
    event.preventDefault()
    cancelDesktopEditMode()
  }
}

const searchKeyword = ref('')
const searchResult = computed(() => filterIconGroups<ItemCard, ItemGroup>(
  items.value, searchKeyword.value, !!activePanelConfig.value.searchBoxSearchIcon,
))
const searchActive = computed(() => searchResult.value.active)
const searchMatches = computed(() => searchResult.value.matches)
const activeMatchIndex = ref(-1)
const quickSortActive = computed(() => !desktopEditMode.value && items.value.some(group => group.sortStatus))
const sorting = computed(() => desktopEditMode.value || quickSortActive.value)
// Starting from search restores and locks the full list. Starting from the
// full list allows a subsequent filter only within a single sorting group.
const sortFromSearch = ref(false)
const searchLocked = computed(() => desktopEditMode.value || (quickSortActive.value && sortFromSearch.value))
const quickSortSaving = ref(false)
const quickSortOriginal = new WeakMap<ItemGroup, ItemCard[]>()
const canLongPress = computed(() => authStore.visitMode === VisitMode.VISIT_MODE_LOGIN
  && !panelState.isPreviewingAppearance && !studioStore.loading && !sorting.value && !searchActive.value)

function matchLabel(item: Panel.ItemInfo) {
  const fields = searchResult.value.fields.get(item)
  if (!fields)
    return ''
  return t('deskModule.searchBox.matched', {
    fields: fields.map(field => t(`deskModule.searchBox.${field}`)).join(' / '),
  })
}

function groupForCard(item: Panel.ItemInfo) {
  return items.value.find(group => group.items?.includes(item))
}

function opensEditor(group: ItemGroup) {
  return desktopEditMode.value || group.sortStatus
}

function destination(item: Panel.ItemInfo, group: ItemGroup) {
  if (opensEditor(group))
    return ''
  const choice = resolvePrimaryItemOpen(item, network.lanActive.value)
  if (!choice)
    return ''
  const host = contextHostname(choice.href, window.location.origin)
  const type = t(choice.kind === 'lan' ? 'panelHome.contextLanAddress' : 'panelHome.contextDefaultAddress')
  return `${t(`network.short.${network.summaryKey.value}`)} · ${type}\n${host}`
}

function cardHints(item: Panel.ItemInfo, group: ItemGroup) {
  return {
    'aria-description': [matchLabel(item), opensEditor(group) ? t('iconItem.edit') : destination(item, group)].filter(Boolean).join(' · '),
  }
}

function openChosenAddress(method: 1 | 2 | 3, href: string, title?: string) {
  if (!session.current())
    return
  if (method === 1) {
    window.location.href = href
    return
  }
  if (method === 2) {
    const opened = window.open(href, '_blank', contextNewTabFeatures)
    if (opened)
      opened.opener = null
    return
  }
  windowShow.value = true
  windowSrc.value = href
  windowTitle.value = title || contextHostname(href, window.location.origin)
  windowIframeIsLoad.value = true
}

function handleItemClick(group: ItemGroup, item: Panel.ItemInfo) {
  if (opensEditor(group)) {
    handleEditItem(item)
    return
  }
  const choice = resolvePrimaryItemOpen(item, network.preferLan())
  if (!choice)
    return
  openChosenAddress(choice.method, choice.href, item.title)
}

function handWindowIframeIdLoad(payload: Event) {
  windowIframeIsLoad.value = false
}

function publishHomeList() {
  const feedback = homeListFeedback({
    loading: listState.loading,
    failure: listState.failure,
    loaded: listState.loaded,
    itemCount: items.value.length,
    searchActive: searchActive.value,
    matchCount: searchMatches.value.length,
  })
  homeLoading.value = feedback.busy
  homeRetryVisible.value = feedback.showRetry
  homeShowNoData.value = feedback.showNoData
  homeShowSearchEmpty.value = feedback.showSearchEmpty
}

function commitHomeList(next: HomeListState<ItemGroup>) {
  if (next === listState)
    return
  const presented = next.items.map(group => ({
    ...group,
    hoverStatus: group.hoverStatus ?? false,
    sortStatus: desktopEditMode.value ? true : (group.sortStatus ?? false),
  }))
  const stored = { ...next, items: presented }
  items.value = presented
  listState = stored
  view = { ...view, list: stored }
  nextTick(() => homeScrollEdge.refresh())
}

function homeEpoch(): number | null {
  try {
    return readHomeSnapshotEpoch(browserHomeStorage())
  }
  catch {
    return null
  }
}

function readCachedGroups(identity: HomeSnapshotIdentity): ItemGroup[] | null {
  try {
    const groups = readHomeSnapshot(browserHomeStorage(), identity, Date.now())
    if (!groups)
      return null
    return groups.map(group => ({ ...group, hoverStatus: false }))
  }
  catch {
    return null
  }
}

function persistHomeCache(result: HomeCacheStep<ItemGroup>) {
  if (!result.write && !result.clear)
    return
  try {
    const storage = browserHomeStorage()
    if (result.clear)
      dropHomeSnapshot(storage, result.clear.identity, result.clear.epoch)
    if (result.write)
      writeHomeSnapshot(storage, result.write.identity, result.write.groups, result.write.epoch, Date.now())
  }
  catch {
    // 浏览器存储不可用时只保留这次页面里的结果。
  }
}

function applyHomeCache(result: HomeCacheStep<ItemGroup>) {
  view = result.state
  commitHomeList(result.state.list)
  persistHomeCache(result)
}

function issuedSnapshotHint(): HomeSnapshotIdentity | null {
  // 只在鉴权失败时提示要删哪一份快照。展示仍然只看这次 authInfo。
  const accountId = authStore.userInfo?.id
  if (typeof accountId !== 'number' || !Number.isInteger(accountId) || accountId <= 0)
    return null
  if (authStore.visitMode === VisitMode.VISIT_MODE_PUBLIC)
    return { kind: 'public', accountId }
  if (authStore.visitMode === VisitMode.VISIT_MODE_LOGIN)
    return { kind: 'login', accountId }
  return null
}

function dropIssuedSnapshot(target: { identity: HomeSnapshotIdentity; epoch: number } | null) {
  if (!target)
    return
  try {
    dropHomeSnapshot(browserHomeStorage(), target.identity, target.epoch)
  }
  catch {
    // 存储不可用时无法删除，页面也不展示这份快照。
  }
}

function confirmHomeAuth() {
  // 空令牌是公开访客，无效令牌会由服务端回退成访客。两种都要等这次 authInfo，不能跳过。
  if (listState.disposed || !session.current())
    return
  const generation = view.authGeneration + 1
  const issuedHint = issuedSnapshotHint()
  const epochAtStart = homeEpoch()
  view = {
    ...view,
    auth: 'pending',
    identity: null,
    held: null,
    authGeneration: generation,
  }
  const tokenIdentity = homeListIdentity(authStore.token)
  let clearTarget: { identity: HomeSnapshotIdentity; epoch: number } | null = null
  updateLocalUserInfo(() => {
    // A late authInfo must not write this tab's old login over a newer shared session.
    const current = !listState.disposed && view.authGeneration === generation
      && homeListIdentity(authStore.token) === tokenIdentity && network.authCurrent()
    clearTarget = (current && issuedHint && epochAtStart !== null)
      ? { identity: issuedHint, epoch: epochAtStart }
      : null
    return current
  }).then((res) => {
    if (res.code === 1000 || res.code === 1001)
      dropIssuedSnapshot(clearTarget)
    if (!session.current())
      return
    applyHomeCache(receiveHomeViewAuth(view, {
      generation,
      tokenIdentity,
      response: res,
      clearHint: issuedHint,
      readCache: readCachedGroups,
      epochNow: homeEpoch(),
    }))
    if (!listState.disposed && view.authGeneration === generation && homeListIdentity(authStore.token) === tokenIdentity)
      network.confirm(view.identity)
  }).catch((error: unknown) => {
    if (!session.current())
      return
    applyHomeCache(receiveHomeViewAuth(view, {
      generation,
      tokenIdentity,
      failure: requestFailureDetails(error),
      clearHint: issuedHint,
      readCache: () => null,
      epochNow: homeEpoch(),
    }))
  })
}

function getList() {
  requestHomeList('refresh')
}

function retryHomeList() {
  if (view.auth === 'rejected' || view.auth === 'unavailable')
    confirmHomeAuth()
  requestHomeList('retry')
}

function requestHomeList(mode: 'refresh' | 'retry') {
  if (listState.disposed || !session.current())
    return
  const identity = homeListIdentity(authStore.token)
  const begun = beginHomeListLoad(listState, identity, mode)
  if (begun.requestId === null && begun.state === listState)
    return
  view = attachHomeRequest(view, begun.state, begun.requestId, begun.requestId === null ? view.epoch : homeEpoch())
  commitHomeList(view.list)
  if (begun.requestId === null)
    return
  const requestId = begun.requestId
  const issuedHint = issuedSnapshotHint()
  const epochAtStart = homeEpoch()
  // 1000/1001 会先清掉令牌，身份监听随即让这次请求变成旧请求。
  // 删除目标要在清令牌之前记下：已确认的身份优先，否则只用发出请求时的账号。
  let clearTarget: { identity: HomeSnapshotIdentity; epoch: number } | null = null
  getGroupList<Common.ListResponse<ItemGroup[]>>(true, () => {
    const current = homeListRequestCurrent(listState, requestId, identity) && homeListIdentity(authStore.token) === identity
      && session.current()
    const snapshotIdentity = (view.auth === 'confirmed' && view.identity) ? view.identity : issuedHint
    clearTarget = (current && snapshotIdentity && epochAtStart !== null)
      ? { identity: snapshotIdentity, epoch: epochAtStart }
      : null
    return current
  }).then((res) => {
    if (res.code === 1000 || res.code === 1001)
      dropIssuedSnapshot(clearTarget)
    if (!session.current())
      return
    applyHomeCache(receiveHomeViewList(view, {
      requestId,
      tokenIdentity: identity,
      response: res,
      clearHint: issuedHint,
      epochNow: homeEpoch(),
      readCache: readCachedGroups,
    }))
  }).catch((error: unknown) => {
    if (!session.current())
      return
    applyHomeCache(receiveHomeViewList(view, {
      requestId,
      tokenIdentity: identity,
      failure: requestFailureDetails(error),
      clearHint: issuedHint,
      epochNow: homeEpoch(),
    }))
  })
}

function updateItemIconGroupByNet(itemIconGroupId: number, requestId = listState.generation) {
  getListByGroupId<Common.ListResponse<Panel.ItemInfo[]>>(itemIconGroupId).then((res) => {
    if (res.code !== 0 || !session.current() || sorting.value)
      return
    const group = items.value.find(group => group.id === itemIconGroupId)
    const icons = res.data?.list
    if (!group || group.sortStatus || !consistentHomeList([{ id: group.id, userId: group.userId, items: icons }]))
      return
    acceptLoadedIcons({
      groups: items.value,
      requestId,
      currentRequestId: listState.generation,
      groupId: itemIconGroupId,
      icons,
    })
  }).catch(() => undefined)
}

function handleRightMenuSelect(key: string | number) {
  dropdownShow.value = false
  const item = currentRightSelectItem.value
  const group = item && groupForCard(item)
  if (!item || !group || opensEditor(group))
    return
  if (key === 'edit') {
    if (authStore.visitMode !== VisitMode.VISIT_MODE_LOGIN)
      return
    // 这里有个奇怪的问题，如果不使用{...}的方式 父组件的值会同步修改 标记一下
    handleEditItem({ ...item } as Panel.ItemInfo)
    return
  }
  if (key === 'delete') {
    if (authStore.visitMode !== VisitMode.VISIT_MODE_LOGIN)
      return
    dialog.warning({
      title: t('common.warning'),
      content: t('common.deleteConfirmByName', { name: item.title }),
      positiveText: t('common.confirm'),
      negativeText: t('common.cancel'),
      onPositiveClick: () => {
        deletes([item.id as number]).then(({ code, msg }) => {
          if (code === 0) {
            ms.success(t('common.deleteSuccess'))
            getList()
          }
          else {
            ms.error(`${t('common.deleteFail')}:${msg}`)
          }
        })
      },
    })
    return
  }
  const choice = resolveContextMenuChoice(item, String(key))
  if (!choice || choice === 'edit' || choice === 'delete')
    return
  openChosenAddress(choice.method, choice.href, item.title)
}

function handleContextMenu(e: MouseEvent, group: ItemGroup, item: Panel.ItemInfo) {
  e.preventDefault()
  if (opensEditor(group) || ((canLongPress.value || searchActive.value) && 'pointerType' in e && e.pointerType === 'touch'))
    return

  currentRightSelectItem.value = item
  dropdownShow.value = false
  nextTick().then(() => {
    dropdownShow.value = true
    dropdownMenuX.value = e.clientX
    dropdownMenuY.value = e.clientY
  })
}

function onClickoutside() {
  // message.info('clickoutside')
  dropdownShow.value = false
}

function handleEditSuccess(item: Panel.ItemInfo) {
  getList()
}

async function handleSaveSort(itemGroup: ItemGroup) {
  const original = quickSortOriginal.get(itemGroup)
  if (!itemGroup.id || desktopEditMode.value || quickSortSaving.value || !session.current()
    || !itemGroup.sortStatus || !itemGroup.items || !items.value.includes(itemGroup)
    || !original || original.length !== itemGroup.items.length)
    return
  // The API also sets group ownership. Always submit this group's complete order.
  const remaining = new Set(original.map(item => item.id))
  const sortItems: Common.SortItemRequest[] = []
  for (const item of itemGroup.items) {
    if (!item.id || !remaining.delete(item.id) || (item.itemIconGroupId != null && item.itemIconGroupId !== itemGroup.id))
      return
    sortItems.push({ id: item.id, sort: sortItems.length + 1 })
  }
  const id = itemGroup.id
  quickSortSaving.value = true
  try {
    const { code } = await saveSort({ itemIconGroupId: id, sortItems })
    if (!session.current() || !items.value.includes(itemGroup))
      return
    if (code === 0) {
      ms.success(t('common.saveSuccess'))
      quickSortOriginal.delete(itemGroup)
      itemGroup.sortStatus = false
    }
    else {
      ms.error(t('common.saveFail'))
    }
  }
  catch {
    if (session.current())
      ms.error(t('common.saveFail'))
  }
  finally {
    quickSortSaving.value = false
  }
}

function toDropdownOptions(entries: ContextMenuEntry[], item: Panel.ItemInfo): DropdownOption[] {
  return entries.map((entry) => {
    const label = t(entry.labelKey)
    if (!entry.children)
      return { key: entry.key, label }
    const host = contextHostname(entry.key === 'address:lan' ? item.lanUrl : item.url, window.location.origin)
    return {
      key: entry.key,
      label: () => h('div', { class: 'leon-address-option' }, [
        h('span', label),
        h('small', { title: host }, host),
      ]),
      children: toDropdownOptions(entry.children, item),
    }
  })
}

function getDropdownMenuOptions() {
  const item = currentRightSelectItem.value
  const group = item && groupForCard(item)
  if (!item || !group || opensEditor(group))
    return []
  const options = toDropdownOptions(contextMenuEntries(item, authStore.visitMode === VisitMode.VISIT_MODE_LOGIN), item)
  const target = destination(item, group)
  if (!target)
    return options
  return [{
    type: 'render' as const,
    key: 'current-address',
    render: () => h('div', { class: 'leon-current-address' }, [t('network.current'), ' · ', target]),
  }, ...options]
}

// Preview hides the modal without ending this session. On a real close,
// discard both opt-ins even if a sort draft prevents refreshing the list.
watch(settingModalShow, (visible) => {
  if (visible)
    return
  panelState.cancelAppearancePreview()
  clearWallpaper.value = false
  if (items.value.some(group => group.sortStatus))
    return
  getList()
})

watch(() => homeListIdentity(authStore.token), (identity, previous) => {
  if (identity === previous || listState.disposed || authStore.sessionLocked)
    return
  desktopEditMode.value = false
  desktopEditSnapshot.value = null
  panelState.cancelAppearancePreview()
  panelState.resetPanelConfig()
  studioStore.resetRuntimeState()
  const noted = noteHomeListIdentity(listState, identity)
  if (!noted.changed)
    return
  view = resetHomeViewAuth(view, noted.state)
  commitHomeList(view.list)
  // 令牌从有到无是退出或当前 1001 清掉会话。只清视图，不再发空令牌 authInfo。
  // 正常的空令牌访客仍由 onMounted 确认；换成另一个非空令牌才在这里确认。
  if (!identity && previous)
    return
  if (!session.current())
    return
  confirmHomeAuth()
  panelState.updatePanelConfigByCloud()
  studioStore.loadFromCloud()
  if (identity)
    getList()
})

onMounted(() => {
  if (!session.current())
    return
  observeHeader()
  window.addEventListener('keydown', handlePreviewKeydown)
  confirmHomeAuth()
  getList()

  // 更新同步云端配置与 Leon Studio 扩展
  panelState.updatePanelConfigByCloud()
  studioStore.loadFromCloud()

  // 设置标题
  if (panelState.panelConfig.logoText)
    setTitle(panelState.panelConfig.logoText)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(headerFrame)
  headerObserver?.disconnect()
  jiggleObserver?.disconnect()
  window.removeEventListener('keydown', handlePreviewKeydown)
  panelState.cancelAppearancePreview()
  listState = disposeHomeList(listState)
  view = { ...view, list: listState, held: null }
})

const activeSearchItem = computed(() => searchMatches.value[activeMatchIndex.value])

watch(searchResult, ({ matches }) => {
  // A menu cannot outlive the visible list that supplied its addresses.
  dropdownShow.value = false
  currentRightSelectItem.value = null
  activeMatchIndex.value = matches.length ? Math.min(Math.max(activeMatchIndex.value, 0), matches.length - 1) : -1
  publishHomeList()
})

// 前端搜索过滤
function itemFrontEndSearch(keyword?: string) {
  searchKeyword.value = searchLocked.value ? '' : keyword ?? ''
  activeMatchIndex.value = 0
  nextTick(() => homeScrollEdge.refresh())
}

function handleMoveMatch(delta: number) {
  activeMatchIndex.value = moveMatchIndex(activeMatchIndex.value, delta, searchMatches.value.length)
}

function openActiveMatch() {
  const item = activeSearchItem.value
  if (!item)
    return
  const group = groupForCard(item)
  if (group)
    handleItemClick(group, item)
}

function toggleGroupSort(groupId?: number) {
  const group = items.value.find(entry => entry.id === groupId)
  if (!group?.id || !group.items || desktopEditMode.value || quickSortSaving.value)
    return
  if (group.sortStatus) {
    group.items = quickSortOriginal.get(group) ?? group.items
    quickSortOriginal.delete(group)
    group.sortStatus = false
    updateItemIconGroupByNet(group.id)
    return
  }
  if (quickSortActive.value)
    return
  // Resolve by ID before leaving search, then sort the complete group.
  sortFromSearch.value = !!searchKeyword.value
  itemFrontEndSearch()
  quickSortOriginal.set(group, [...group.items])
  group.sortStatus = true
}

function handleEditItem(item: Panel.ItemInfo) {
  editItemInfoData.value = item
  editItemInfoShow.value = true
  currentAddItenIconGroupId.value = undefined
}

function handleAddItem(itemIconGroupId?: number) {
  editItemInfoData.value = null
  editItemInfoShow.value = true
  if (itemIconGroupId)
    currentAddItenIconGroupId.value = itemIconGroupId
}

// ==================== 全局桌面编辑模式（纯草稿态 + 单事务原子提交） ====================
let nextDraftTempId = -1

const dragSession = ref(0)
const holdingCard = ref(false)
const groupModalSaving = ref(false)
const groupModalModel = ref<Panel.ItemIconGroup>({
  title: '',
  icon: 'lucide:folder-kanban',
  sort: 9999,
})
const groupModalStyle = ref<string | number>(groupIconStyleFollow)
const groupStyleOptions = computed(() => groupIconStyleSelectOptions(key => t(key)))
const draftGroupSelectOptions = computed(() =>
  items.value
    .filter((group): group is ItemGroup & { id: number } => typeof group.id === 'number')
    .map(group => ({
      label: group.title || '',
      value: group.id,
    })),
)

const desktopEditDiff = computed(() =>
  desktopEditMode.value
    ? diffDesktopLayoutChanges(desktopEditSnapshot.value, items.value, studioStore.config.widgets)
    : {
        groupsReordered: false,
        groupMetaChanged: false,
        deletedGroupIds: [],
        deletedItemIds: [],
        groupSortItems: [],
        dirtyItemGroups: [],
        movedItems: [],
        widgetsChanged: false,
        hasChanges: false,
        changeCount: 0,
      },
)

// Render the original groups. Only the cards in each grid are filtered.
const draggableGroups = computed<ItemGroup[]>({
  get: () => searchActive.value ? Array.from(searchResult.value.byGroup.keys()) : items.value,
  set: (next) => {
    if (desktopEditMode.value && !desktopEditSaving.value && !searchActive.value)
      items.value = next
  },
})

function visibleCards(group: ItemGroup) {
  return searchActive.value ? searchResult.value.byGroup.get(group) ?? [] : group.items ?? []
}

function reorderCards(group: ItemGroup, next: ItemCard[]) {
  if (!group.sortStatus || !group.items || !items.value.includes(group) || desktopEditSaving.value || quickSortSaving.value)
    return
  if (desktopEditMode.value && !searchActive.value)
    group.items = next
  else if (quickSortOriginal.has(group))
    group.items = mergeVisibleOrder(group.items, visibleCards(group), next)
}

// Sortable compares the two cross-list insertion zones with strict < and >.
// A tiny overlap includes an exact, whole-pixel slot midpoint in a drop.
const crossGroupThreshold = 1.000001
// Sortable captures the source group at pointerdown, before a long press
// enters edit mode. Check permissions at the time of the actual transfer.
const cardDragGroup = {
  name: 'leon-desktop-items',
  pull: (to: unknown, from: unknown) => to === from || (desktopEditMode.value && !searchActive.value),
  put: ['leon-desktop-items'],
}

// Only animate visible cards. Observe the stationary slot, never the rotating child.
function observeJiggle(el: HTMLElement, { value, oldValue }: { value: boolean; oldValue: boolean | null }) {
  if (!!value === !!oldValue)
    return
  if (!value) {
    jiggleObserver?.unobserve(el)
    el.removeAttribute('data-jiggle')
    return
  }
  if (!window.IntersectionObserver)
    return
  jiggleObserver ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries)
      target.toggleAttribute('data-jiggle', isIntersecting && target.classList.contains('leon-edit-card-shell'))
  }, { root: scrollContainerRef.value })
  jiggleObserver.observe(el)
}

const vJiggle = {
  mounted: observeJiggle,
  updated: observeJiggle,
  beforeUnmount: (el: HTMLElement) => jiggleObserver?.unobserve(el),
}

// A long hold can outlive any timeout. Ignore only the release click of this
// gesture, including when the grid moved under the pointer. Keep keyboard clicks.
let suppressRelease = false
let blockedPressAt: number | undefined
function startPointerGesture(event: PointerEvent) {
  suppressRelease = false
  blockedPressAt = undefined
  if ((searchActive.value || quickSortActive.value) && event.button === 0
    && event.target instanceof Element && event.target.closest('.leon-card-item:not(.leon-edit-card-shell)'))
    blockedPressAt = event.timeStamp
}

function suppressGestureClick() {
  suppressRelease = true
}

// Sortable 1.15 suppresses the next document click until the first dragover.
// A short touch can stay inside the source slot until release or Escape.
// Send the source grid a local dragover with no drop target or coordinates.
const fallbackListeners = new WeakMap<HTMLElement, EventListener>()
function filterDrag(event: Event, item: HTMLElement, sortable: GridSortable) {
  if (event.target instanceof Element && event.target.closest('.not-drag, .leon-card-edit-ctl'))
    return true
  if (sortable.nativeDraggable === false && sortable.handleEvent)
    fallbackListeners.set(sortable.el, sortable.handleEvent.bind(sortable))
  motion?.track(sortable, item)
  return false
}

// Sortable rechecks a stationary pointer after a swap. Keep the source
// grid's space until drop so the next group cannot jump under the finger.
let dragSource: HTMLElement | undefined
function releaseDragSource() {
  dragSource?.style.removeProperty('--leon-drag-source-height')
  dragSource?.classList.remove('leon-drag-source')
  dragSource = undefined
}

function handleDragStart({ from, item }: { from: HTMLElement; item: HTMLElement }) {
  suppressGestureClick()
  if (desktopEditMode.value && from.matches('.icon-info-box, .icon-small-box')) {
    dragSource = from
    from.style.setProperty('--leon-drag-source-height', `${from.getBoundingClientRect().height}px`)
    from.classList.add('leon-drag-source')
  }
  if (!from.querySelector(':scope > .sortable-fallback'))
    return
  const listener = fallbackListeners.get(from)
  if (listener)
    from.addEventListener('dragover', listener, { once: true })
  from.dispatchEvent(Object.assign(new Event('dragover'), { rootEl: from }))
  motion?.start({ from, item })
}

function handleGestureClick(event: MouseEvent) {
  const blockedHold = blockedPressAt !== undefined && event.timeStamp - blockedPressAt >= 550
  blockedPressAt = undefined
  if ((suppressRelease || blockedHold) && event.detail > 0) {
    event.preventDefault()
    event.stopPropagation()
    suppressRelease = false
  }
}

// Let Sortable own the delay and motion threshold, so lifting the finger
// between choosing an icon and dragging it is optional.
function handleCardLongPressStart(item: HTMLElement, groupId?: number) {
  motion?.choose(item)
  // Sortable can retain its initial listener after Cancel replaces the draft.
  const group = items.value.find(item => item.id === groupId)
  if (!group || group.sortStatus || !canLongPress.value)
    return
  suppressGestureClick()
  enterDesktopEditMode()
  // Do not shrink the drop area under an already pressed bottom-row card.
  holdingCard.value = desktopEditMode.value
}

function enterDesktopEditMode() {
  if (authStore.visitMode !== VisitMode.VISIT_MODE_LOGIN || panelState.isPreviewingAppearance)
    return
  if (sorting.value || studioStore.loading || quickSortSaving.value || !session.current())
    return
  itemFrontEndSearch()
  desktopEditSnapshot.value = createDesktopLayoutSnapshot(items.value, studioStore.config.widgets)
  desktopEditMode.value = true
  for (const group of items.value)
    group.sortStatus = true
}

function cancelDesktopEditMode() {
  if (!desktopEditMode.value || desktopEditSaving.value)
    return
  motion?.abort()
  holdingCard.value = false
  releaseDragSource()
  // Escape can arrive before touchend. Destroy the active Sortable instance
  // and its pointer copy before restoring the snapshot in that case.
  if (scrollContainerRef.value?.querySelector('.leon-card-region .sortable-fallback'))
    dragSession.value++
  const snap = desktopEditSnapshot.value
  groupModalShow.value = false
  editItemInfoShow.value = false
  desktopEditMode.value = false
  desktopEditSnapshot.value = null
  if (snap) {
    items.value = JSON.parse(JSON.stringify(snap.groups)).map((group: ItemGroup) => ({
      ...group,
      hoverStatus: false,
      sortStatus: false,
    }))
    studioStore.config.widgets = JSON.parse(JSON.stringify(snap.widgets))
  }
  else {
    for (const group of items.value)
      group.sortStatus = false
  }
}

async function saveDesktopEditMode() {
  if (!desktopEditMode.value || desktopEditSaving.value || !session.current())
    return
  syncGroupOwnership(items.value)
  const diff = diffDesktopLayoutChanges(desktopEditSnapshot.value, items.value, studioStore.config.widgets)
  if (!diff.hasChanges) {
    for (const group of items.value)
      group.sortStatus = false
    desktopEditMode.value = false
    desktopEditSnapshot.value = null
    ms.success(t('panelHome.editModeDone'))
    return
  }

  const payload = buildDesktopLayoutSavePayload(desktopEditSnapshot.value, items.value, studioStore.config)
  const originalWidths = new Map(desktopEditSnapshot.value?.widgets.map(w => [w.id, w.colSpan]))
  const widths = studioStore.config.widgets
    .filter(w => w.colSpan !== originalWidths.get(w.id))
    .map(w => ({ section: 'widgets' as const, widgetId: w.id, field: 'colSpan' }))
  desktopEditSaving.value = true
  try {
    const res = diff.widgetsChanged
      ? await studioStore.queueStudioWrite((deletedWidgetIds, studioConfig, studioBase, studioTargets) => saveDesktopLayout({ ...payload, deletedWidgetIds, studioConfig, studioBase, studioTargets }), undefined, false, widths)
      : await saveDesktopLayout(payload)
    if (!session.current() || ('stale' in res && res.stale))
      return
    if (res.code !== 0) {
      ms.error(t('common.saveFail'))
      return
    }

    for (const group of items.value)
      group.sortStatus = false
    desktopEditMode.value = false
    desktopEditSnapshot.value = null
    ms.success(t('panelHome.editModeSaved'))
    getList()
  }
  catch {
    if (session.current())
      ms.error(t('common.saveFail'))
  }
  finally {
    desktopEditSaving.value = false
  }
}

function toggleDesktopEditMode() {
  if (desktopEditMode.value)
    saveDesktopEditMode()
  else
    enterDesktopEditMode()
}

function handleCardUnchoose(event: CardDragEvent) {
  motion?.unchoose(event)
  holdingCard.value = false
}

function handleDesktopItemsDragEnd(event: CardDragEvent) {
  motion?.end(event)
  releaseDragSource()
  if (desktopEditMode.value && !searchActive.value)
    syncGroupOwnership(items.value)
}

function handleMoveGroupStep(group: ItemGroup, delta: number) {
  const index = items.value.indexOf(group)
  if (index < 0 || searchActive.value)
    return
  const next = moveArrayItem(items.value, index, delta)
  items.value = next
}

function openDesktopGroupModal(group?: ItemGroup) {
  if (group) {
    groupModalModel.value = {
      id: group.id,
      title: group.title,
      icon: group.icon || 'lucide:folder-kanban',
      sort: group.sort,
      iconStyle: group.iconStyle,
    }
    groupModalStyle.value = groupIconStyleControlValue(group.iconStyle)
  }
  else {
    groupModalModel.value = {
      title: '',
      icon: 'lucide:folder-kanban',
      sort: (items.value.length + 1) * 10,
    }
    groupModalStyle.value = groupIconStyleFollow
  }
  groupModalShow.value = true
}

function handleSaveDesktopGroupModal() {
  const title = (groupModalModel.value.title || '').trim()
  if (!title) {
    ms.warning(t('form.required'))
    return
  }
  const nextStyle = normalizeGroupIconStyle(groupModalStyle.value)
  if (typeof groupModalModel.value.id === 'number' && groupModalModel.value.id !== 0) {
    const target = items.value.find(g => g.id === groupModalModel.value.id)
    if (target) {
      target.title = title
      target.iconStyle = nextStyle
    }
  }
  else {
    const tempId = nextDraftTempId--
    const newGroup: ItemGroup = {
      id: tempId,
      title,
      icon: groupModalModel.value.icon || 'lucide:folder-kanban',
      iconStyle: nextStyle,
      sort: items.value.length + 1,
      sortStatus: true,
      hoverStatus: false,
      items: [],
    }
    items.value = [...items.value, newGroup]
  }
  groupModalShow.value = false
}

function handleCycleGroupStyle(group: ItemGroup) {
  const current = groupIconStyle(group)
  const nextStyle = current === PanelPanelConfigStyleEnum.info
    ? PanelPanelConfigStyleEnum.icon
    : PanelPanelConfigStyleEnum.info
  group.iconStyle = nextStyle
}

function handleQuickDeleteGroup(group: ItemGroup) {
  if (typeof group.id !== 'number' || items.value.length <= 1)
    return
  const targetId = group.id
  dialog.warning({
    title: t('common.warning'),
    content: t('apps.itemGroupManage.deleteWarnText', { name: group.title }),
    positiveText: t('common.confirm'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => {
      if (items.value.length <= 1)
        return
      const next = items.value.filter(g => g.id !== targetId)
      items.value = next
    },
  })
}

function handleQuickDeleteItem(item: Panel.ItemInfo) {
  if (typeof item.id !== 'number')
    return
  const targetId = item.id
  dialog.warning({
    title: t('common.warning'),
    content: t('common.deleteConfirmByName', { name: item.title }),
    positiveText: t('common.confirm'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => {
      for (const group of items.value) {
        if (!Array.isArray(group.items))
          continue
        const idx = group.items.findIndex(entry => entry.id === targetId)
        if (idx !== -1) {
          group.items.splice(idx, 1)
          break
        }
      }
    },
  })
}

function handleDraftItemSave(draft: Panel.Info) {
  const targetGroupId = draft.itemIconGroupId ?? items.value[0]?.id
  const targetGroup = items.value.find(g => g.id === targetGroupId) || items.value[0]
  if (!targetGroup)
    return
  if (!Array.isArray(targetGroup.items))
    targetGroup.items = []

  if (typeof draft.id === 'number' && draft.id !== 0) {
    let existingGroup: ItemGroup | undefined
    let existingIndex = -1
    for (const group of items.value) {
      const idx = (group.items || []).findIndex(entry => entry.id === draft.id)
      if (idx !== -1) {
        existingGroup = group
        existingIndex = idx
        break
      }
    }
    const updatedCard: ItemCard = {
      ...(existingGroup?.items?.[existingIndex] || {}),
      ...draft,
      itemIconGroupId: targetGroup.id,
    }
    if (existingGroup && existingGroup.id === targetGroup.id && existingIndex !== -1) {
      existingGroup.items!.splice(existingIndex, 1, updatedCard)
    }
    else {
      if (existingGroup && existingIndex !== -1)
        existingGroup.items!.splice(existingIndex, 1)
      targetGroup.items.push(updatedCard)
    }
  }
  else {
    const newCard: ItemCard = {
      ...draft,
      id: nextDraftTempId--,
      itemIconGroupId: targetGroup.id,
      sort: targetGroup.items.length + 1,
    }
    targetGroup.items.push(newCard)
  }
}
</script>

<template>
  <div
    ref="homeRef"
    class="w-full h-full sun-main"
    :class="[
      homepageTheme.isLightCanvas ? 'leon-tone-light' : 'leon-tone-dark',
      `leon-card-surface-${homepageTheme.cardSurface}`,
      `leon-layout-${activePanelConfig.layoutMode || 'standard'}`,
      {
        'leon-clear': clearGlass,
        'leon-clear-solid': clearGlass && solid,
        'leon-clear-light-card': clearGlass && homepageTheme.isLightCard,
        'leon-flat-geometric': homepageTheme.card.isFlatGeometric,
        'leon-precision-surface': homepageTheme.card.isPrecisionSurface,
        'leon-glass-surface': homepageTheme.card.isLiquidGlass,
        'leon-fx-grid-overlay': studioStore.config.effects.gridOverlay,
        'leon-fx-no-hard-shadow': !studioStore.config.effects.hardShadowHover,
        'leon-fx-reduce-motion': studioStore.config.effects.reduceMotion,
        'leon-preview-active': panelState.isPreviewingAppearance,
        'leon-desktop-edit-active': desktopEditMode,
        'leon-card-hold': holdingCard,
      },
    ]"
    :style="homepageTheme.cssVars"
    :data-card-surface="homepageTheme.cardSurface"
    :data-wallpaper-tone="homepageTheme.isLightCanvas ? 'light' : 'dark'"
    :data-theme-mode="colorMode"
    :data-layout-mode="activePanelConfig.layoutMode || 'standard'"
    :data-preview-preset="panelState.previewPresetId || ''"
    :data-desktop-edit="desktopEditMode ? 'true' : 'false'"
    @pointerdown.capture="startPointerGesture"
    @click.capture="handleGestureClick"
  >
    <!-- /?safe=1 防锁死安全模式提示条 -->
    <div v-if="studioStore.safeMode" class="leon-safe-banner" role="status" data-testid="home-safe-mode-banner">
      <span>{{ $t('apps.leonStudio.safeModeBanner') }}</span>
      <div class="flex items-center gap-2">
        <button
          v-if="authStore.visitMode === VisitMode.VISIT_MODE_LOGIN"
          type="button"
          class="leon-safe-btn"
          @click="openStudioInSettings"
        >
          {{ $t('apps.leonStudio.openStudio') }}
        </button>
        <button type="button" class="leon-safe-btn is-primary" @click="exitSafeMode">
          {{ $t('apps.leonStudio.exitSafeMode') }}
        </button>
      </div>
    </div>

    <!-- 全局桌面编辑模式悬浮控制条 -->
    <div
      v-if="desktopEditMode && !holdingCard"
      class="leon-edit-mode-bar"
      role="region"
      aria-live="polite"
      data-testid="desktop-edit-bar"
    >
      <div class="leon-edit-mode-info">
        <span class="leon-edit-mode-dot" aria-hidden="true" />
        <strong class="leon-edit-mode-title">{{ $t('panelHome.editModeTitle') }}</strong>
        <span class="leon-edit-mode-tip">{{ $t('panelHome.editModeHint') }}</span>
        <span v-if="desktopEditDiff.hasChanges" class="leon-edit-mode-badge">
          {{ $t('panelHome.editModePendingChanges', { count: desktopEditDiff.changeCount }) }}
        </span>
      </div>
      <div class="leon-edit-mode-actions">
        <button
          type="button"
          class="leon-edit-bar-btn"
          :disabled="desktopEditSaving"
          data-testid="desktop-edit-add-group"
          @click="openDesktopGroupModal()"
        >
          <SvgIcon icon="lucide:folder-kanban" class="text-[13px]" />
          <span>{{ $t('panelHome.editModeNewGroup') }}</span>
        </button>
        <button
          type="button"
          class="leon-edit-bar-btn"
          :disabled="desktopEditSaving"
          data-testid="desktop-edit-add-item"
          @click="handleAddItem(items[0]?.id)"
        >
          <SvgIcon icon="lucide:plus" class="text-[13px]" />
          <span>{{ $t('panelHome.editModeNewItem') }}</span>
        </button>
        <button
          type="button"
          class="leon-edit-bar-btn is-secondary"
          :disabled="desktopEditSaving"
          data-testid="desktop-edit-cancel"
          @click="cancelDesktopEditMode"
        >
          {{ $t('common.cancel') }}
        </button>
        <button
          type="button"
          class="leon-edit-bar-btn is-primary lp-glass-prominent"
          :disabled="desktopEditSaving"
          data-testid="desktop-edit-save"
          @click="saveDesktopEditMode"
        >
          <SvgIcon icon="lucide:check" class="text-[13px]" />
          <span>{{ desktopEditSaving ? $t('panelHome.editModeSaving') : $t('panelHome.editModeSave') }}</span>
        </button>
      </div>
    </div>

    <div
      v-if="homeLoading"
      class="leon-home-loading"
      role="progressbar"
      aria-busy="true"
      aria-valuemin="0"
      aria-valuemax="100"
      data-testid="home-loading-bar"
      :aria-label="$t('panelHome.loading')"
    />
    <ClearGlass v-if="clearGlass && !solid" :radius="homepageTheme.card.borderRadius" @unavailable="unavailable = true" />
    <div
      class="cover wallpaper" :style="{
        filter: `blur(${activePanelConfig.backgroundBlur}px)`,
        background: wallpaper ? `url(${JSON.stringify(wallpaper)}) no-repeat` : 'none',
        backgroundSize: 'cover',
        backgroundPosition: 'center',
      }"
    />
    <div class="mask" :style="{ backgroundColor: homepageTheme.wallpaperMaskColor }" />
    <div
      ref="scrollContainerRef"
      :inert="desktopEditSaving ? '' : undefined"
      class="relative w-full min-h-0 overflow-auto lp-home-scroll"
      :data-scroll-top="homeScrollEdge.showTop.value ? 'true' : 'false'"
      :data-scroll-bottom="homeScrollEdge.showBottom.value ? 'true' : 'false'"
      @scroll.passive="showBackTop = (scrollContainerRef?.scrollTop ?? 0) >= 180"
    >
      <div
        class="p-2.5 mx-auto leon-home-content"
        :class="{
          'leon-home-content-dock-pad pb-[140px]': panelState.isPreviewingAppearance,
        }"
        :style="{
          marginTop: `${activePanelConfig.marginTop}%`,
          marginBottom: `${activePanelConfig.marginBottom}%`,
          maxWidth: contentMaxWidth(activePanelConfig.maxWidth, activePanelConfig.maxWidthUnit),
        }"
      >
        <!-- 头 -->
        <div ref="headerRef" class="mx-[auto] w-[80%] leon-home-header" :class="{ 'is-inset': insetMobileHeader || insetSearch, 'inset-heading': insetHeading }">
          <div class="flex mx-[auto] items-center justify-center gap-3 leon-chrome-text">
            <div class="logo flex items-center gap-2.5">
              <img
                v-if="homepageTheme.card.isFlatGeometric || homepageTheme.card.isPrecisionSurface || homepageTheme.card.isLiquidGlass || clearGlass"
                :src="brandLogoSvg"
                alt="Leon Panel"
                class="leon-header-emblem"
              >
              <span class="text-2xl md:text-4xl font-bold tracking-tight text-shadow">
                {{ activePanelConfig.logoText }}
              </span>
            </div>
            <span class="divider leon-header-divider leon-header-sep" aria-hidden="true" />
            <div class="text-shadow">
              <Clock :hide-second="!activePanelConfig.clockShowSecond" />
            </div>
          </div>
          <div
            v-if="studioStore.config.effects.enhancedClock && studioStore.config.effects.clockGreeting"
            class="leon-header-greeting"
          >
            {{ studioStore.config.effects.clockGreeting }}
          </div>
          <div v-if="activePanelConfig.searchBoxShow" class="flex flex-col mt-[20px] mx-auto w-full sm:w-full lg:w-[70%] max-w-[680px]">
            <SearchBox
              :clear-glass="clearGlass"
              :disabled="searchLocked"
              :background="homepageTheme.searchBackground"
              :text-color="homepageTheme.searchTextColor"
              :local-search-enabled="!!activePanelConfig.searchBoxSearchIcon"
              :match-count="searchMatches.length"
              @item-search="itemFrontEndSearch"
              @move-match="handleMoveMatch"
              @open-local="openActiveMatch"
            />
            <p v-if="homeShowSearchEmpty" class="leon-search-empty" role="status" data-testid="home-search-empty">
              {{ $t('deskModule.searchBox.empty') }}
            </p>
          </div>
          <KomariOverview v-if="authStore.visitMode === VisitMode.VISIT_MODE_LOGIN && authStore.token" />
        </div>

        <!-- 应用盒子 -->
        <div class="leon-home-modules" :style="{ '--module-margin': `${activePanelConfig.marginX ?? 0}px` }">
          <!-- Leon Studio 桌面小组件 -->
          <DesktopWidgets :edit-mode="desktopEditMode" />

          <!-- 系统监控状态 -->
          <div
            v-if="activePanelConfig.systemMonitorShow
              && ((activePanelConfig.systemMonitorPublicVisitModeShow && authStore.visitMode === VisitMode.VISIT_MODE_PUBLIC)
                || authStore.visitMode === VisitMode.VISIT_MODE_LOGIN)"
            class="flex mx-auto"
          >
            <SystemMonitor
              :allow-edit="authStore.visitMode === VisitMode.VISIT_MODE_LOGIN"
              :show-title="activePanelConfig.systemMonitorShowTitle"
            />
          </div>

          <div
            class="leon-card-region"
            data-testid="home-card-region"
            :aria-busy="homeLoading ? 'true' : 'false'"
          >
            <div v-if="homeRetryVisible" class="leon-home-retry" role="alert" data-testid="home-list-error">
              <p class="leon-home-retry-text">
                {{ $t('panelHome.loadFailed') }}
              </p>
              <button type="button" class="leon-home-retry-button" data-testid="home-list-retry" @click="retryHomeList">
                {{ $t('panelHome.retry') }}
              </button>
            </div>
            <p v-if="homeShowNoData" class="leon-home-empty" role="status" data-testid="home-no-data">
              {{ $t('common.noData') }}
            </p>

            <!-- 组纵向排列（桌面编辑模式下支持拖拽重排分组顺序） -->
            <VueDraggable
              :key="dragSession"
              v-model="draggableGroups"
              item-key="id"
              handle=".leon-group-drag-handle"
              :filter="filterDrag"
              :prevent-on-filter="false"
              :animation="reorderDuration"
              chosen-class="leon-group-drag-chosen"
              :disabled="!desktopEditMode || desktopEditSaving || searchActive"
              ghost-class="leon-group-drag-ghost"
              @start="handleDragStart"
            >
              <div
                v-for="(itemGroup, itemGroupIndex) in draggableGroups"
                :key="itemGroup.id || itemGroupIndex"
                class="item-list leon-section"
                :inert="itemGroup.sortStatus && quickSortSaving ? '' : undefined"
                :data-group-id="itemGroup.id"
                :data-group-title="itemGroup.title"
                :data-group-style="groupIconStyle(itemGroup)"
                @mouseenter="itemGroup.hoverStatus = true"
                @mouseleave="itemGroup.hoverStatus = false"
              >
                <!-- 分组标题 -->
                <div class="leon-group-header leon-chrome-text">
                  <button
                    v-if="desktopEditMode && !searchActive"
                    type="button"
                    class="leon-group-drag-handle"
                    :title="$t('panelHome.editModeDragGroup')"
                    :aria-label="$t('panelHome.editModeDragGroup')"
                  >
                    <SvgIcon icon="lucide:grip-vertical" class="text-[14px]" />
                  </button>
                  <span v-if="homepageTheme.card.isFlatGeometric" class="leon-group-index" aria-hidden="true">
                    {{ String(itemGroupIndex + 1).padStart(2, '0') }}
                  </span>
                  <span class="group-title text-[15px] font-semibold tracking-tight text-shadow" :title="itemGroup.title">
                    {{ itemGroup.title }}
                  </span>
                  <span class="leon-group-count lp-glass-clear" aria-hidden="true">
                    {{ visibleCards(itemGroup).length }}
                  </span>
                  <span class="leon-group-rule" aria-hidden="true" />
                  <div
                    v-if="authStore.visitMode === VisitMode.VISIT_MODE_LOGIN"
                    class="group-buttons leon-hover-actions lp-glass-toolbar flex items-center gap-1"
                    :class="desktopEditMode || itemGroup.hoverStatus || itemGroup.sortStatus ? 'is-open' : ''"
                  >
                    <template v-if="desktopEditMode">
                      <button
                        type="button"
                        class="leon-group-action-btn"
                        :disabled="searchActive || itemGroupIndex === 0"
                        data-testid="desktop-edit-group-up"
                        :title="$t('deskModule.searchBox.engineUp')"
                        @click="handleMoveGroupStep(itemGroup, -1)"
                      >
                        <SvgIcon icon="lucide:chevron-up" />
                      </button>
                      <button
                        type="button"
                        class="leon-group-action-btn"
                        :disabled="searchActive || itemGroupIndex === draggableGroups.length - 1"
                        data-testid="desktop-edit-group-down"
                        :title="$t('deskModule.searchBox.engineDown')"
                        @click="handleMoveGroupStep(itemGroup, 1)"
                      >
                        <SvgIcon icon="lucide:chevron-down" />
                      </button>
                      <button
                        type="button"
                        class="leon-group-style-pill"
                        data-testid="desktop-edit-group-style"
                        :title="$t('apps.itemGroupManage.cardStyle')"
                        @click="handleCycleGroupStyle(itemGroup)"
                      >
                        {{ groupIconStyle(itemGroup) === PanelPanelConfigStyleEnum.info ? $t('apps.baseSettings.detailIcon') : $t('apps.baseSettings.smallIcon') }}
                      </button>
                      <button
                        type="button"
                        class="leon-group-action-btn"
                        data-testid="desktop-edit-group-rename"
                        :title="$t('common.edit')"
                        :aria-label="$t('common.edit')"
                        @click="openDesktopGroupModal(itemGroup)"
                      >
                        <SvgIcon icon="lucide:pencil" />
                      </button>
                      <button
                        type="button"
                        class="leon-group-action-btn"
                        :title="t('common.add')"
                        :aria-label="t('common.add')"
                        @click="handleAddItem(itemGroup.id)"
                      >
                        <SvgIcon icon="lucide:plus" />
                      </button>
                      <button
                        v-if="items.length > 1"
                        type="button"
                        class="leon-group-action-btn is-danger"
                        data-testid="desktop-edit-group-delete"
                        :title="$t('common.delete')"
                        :aria-label="$t('common.delete')"
                        @click="handleQuickDeleteGroup(itemGroup)"
                      >
                        <SvgIcon icon="lucide:trash-2" />
                      </button>
                    </template>
                    <template v-else>
                      <button
                        type="button"
                        class="leon-group-action-btn"
                        :title="t('common.add')"
                        :aria-label="t('common.add')"
                        @click="handleAddItem(itemGroup.id)"
                      >
                        <SvgIcon icon="lucide:plus" />
                      </button>
                      <button
                        v-if="itemGroup.sortStatus"
                        type="button"
                        class="leon-group-action-btn leon-group-save"
                        :disabled="quickSortSaving"
                        @click="handleSaveSort(itemGroup)"
                      >
                        <SvgIcon icon="lucide:check" />
                        <span>{{ $t('common.saveSort') }}</span>
                      </button>
                      <button
                        type="button"
                        class="leon-group-action-btn"
                        :class="{ 'is-active': itemGroup.sortStatus }"
                        :aria-pressed="!!itemGroup.sortStatus"
                        :title="t('common.sort')"
                        :aria-label="t('common.sort')"
                        :disabled="quickSortSaving || (quickSortActive && !itemGroup.sortStatus)"
                        @click="toggleGroupSort(itemGroup.id)"
                      >
                        <SvgIcon icon="lucide:grip-vertical" />
                      </button>
                    </template>
                  </div>
                </div>

                <!-- 详情图标 -->
                <div v-if="groupIconStyle(itemGroup) === PanelPanelConfigStyleEnum.info">
                  <div v-if="itemGroup.items">
                    <VueDraggable
                      :key="Number(clearMotion)"
                      :model-value="visibleCards(itemGroup)"
                      item-key="id"
                      :force-fallback="clearMotion"
                      :animation="clearMotion ? 0 : reorderDuration"
                      easing="cubic-bezier(0.2, 0, 0.2, 1)"
                      :fallback-tolerance="8"
                      :scroll-sensitivity="holdingCard ? 0 : 30"
                      class="icon-info-box"
                      :group="cardDragGroup"
                      :inverted-swap-threshold="crossGroupThreshold"
                      ghost-class="leon-drag-ghost"
                      chosen-class="leon-drag-chosen"
                      :filter="filterDrag"
                      :prevent-on-filter="false"
                      :delay="itemGroup.sortStatus ? 0 : 550"
                      :touch-start-threshold="8"
                      :disabled="desktopEditSaving || quickSortSaving || (!itemGroup.sortStatus && !canLongPress)"
                      :sort="!!itemGroup.sortStatus"
                      @move="motion?.capture($event)"
                      @change="motion?.shift()"
                      @choose="handleCardLongPressStart($event.item, itemGroup.id)"
                      @unchoose="handleCardUnchoose"
                      @start="handleDragStart"
                      @update:model-value="reorderCards(itemGroup, $event)"
                      @end="handleDesktopItemsDragEnd"
                    >
                      <div
                        v-for="(item, index) in visibleCards(itemGroup)"
                        :key="item.id || index"
                        v-jiggle="!clearMotion && !!itemGroup.sortStatus && !!reorderDuration"
                        class="leon-card-item"
                        role="link"
                        tabindex="0"
                        :aria-label="item.title"
                        v-bind="cardHints(item, itemGroup)"
                        :class="[
                          item === activeSearchItem ? 'leon-search-hit' : '',
                          itemGroup.sortStatus ? 'leon-edit-card-shell' : '',
                        ]"
                        @contextmenu="(e) => handleContextMenu(e, itemGroup, item)"
                        @keydown.enter.self.prevent="handleItemClick(itemGroup, item)"
                        @pointerenter="(e) => { if (!itemGroup.sortStatus) applyCardPointerFx(e, studioStore.config.modular.cardHoverEffect, studioStore.config.effects.reduceMotion) }"
                        @pointermove="(e) => { if (!itemGroup.sortStatus) applyCardPointerFx(e, studioStore.config.modular.cardHoverEffect, studioStore.config.effects.reduceMotion) }"
                        @pointerleave="resetCardPointerFx"
                      >
                        <button
                          v-if="desktopEditMode"
                          type="button"
                          class="leon-card-edit-ctl leon-card-del-badge"
                          :title="$t('common.delete')"
                          :aria-label="$t('common.delete')"
                          @click.stop="handleQuickDeleteItem(item)"
                        >
                          <SvgIcon icon="lucide:x" class="text-[11px]" />
                        </button>
                        <button
                          v-if="desktopEditMode"
                          type="button"
                          class="leon-card-edit-ctl leon-card-edit-badge"
                          :title="$t('common.edit')"
                          :aria-label="$t('common.edit')"
                          @click.stop="handleEditItem(item)"
                        >
                          <SvgIcon icon="lucide:pencil" class="text-[10px]" />
                        </button>
                        <AppIcon
                          :class="itemGroup.sortStatus ? 'cursor-move' : 'cursor-pointer'"
                          :item-info="item"
                          :sorting="itemGroup.sortStatus"
                          :match-label="matchLabel(item)"
                          :icon-text-color="activePanelConfig.iconTextColor"
                          :icon-text-info-hide-description="activePanelConfig.iconTextInfoHideDescription || false"
                          :icon-text-icon-hide-title="activePanelConfig.iconTextIconHideTitle || false"
                          :style="0"
                          @click="handleItemClick(itemGroup, item)"
                        />
                      </div>

                      <div v-if="itemGroup.items.length === 0" class="not-drag">
                        <AppIcon
                          :class="itemGroup.sortStatus ? 'cursor-move' : 'cursor-pointer'"
                          :item-info="{ icon: { itemType: 3, text: 'lucide:plus' }, title: desktopEditMode ? t('panelHome.editModeDropHere') : t('common.add'), url: '', openMethod: 0 }"
                          :icon-text-color="activePanelConfig.iconTextColor"
                          :icon-text-info-hide-description="activePanelConfig.iconTextInfoHideDescription || false"
                          :icon-text-icon-hide-title="activePanelConfig.iconTextIconHideTitle || false"
                          :style="0"
                          @click="handleAddItem(itemGroup.id)"
                        />
                      </div>
                    </VueDraggable>
                  </div>
                </div>

                <!-- APP图标宫型盒子 -->
                <div v-if="groupIconStyle(itemGroup) === PanelPanelConfigStyleEnum.icon">
                  <div v-if="itemGroup.items">
                    <VueDraggable
                      :key="Number(clearMotion)"
                      :model-value="visibleCards(itemGroup)"
                      item-key="id"
                      :force-fallback="clearMotion"
                      :animation="clearMotion ? 0 : reorderDuration"
                      easing="cubic-bezier(0.2, 0, 0.2, 1)"
                      :fallback-tolerance="8"
                      :scroll-sensitivity="holdingCard ? 0 : 30"
                      class="icon-small-box"
                      :group="cardDragGroup"
                      :inverted-swap-threshold="crossGroupThreshold"
                      ghost-class="leon-drag-ghost"
                      chosen-class="leon-drag-chosen"
                      :filter="filterDrag"
                      :prevent-on-filter="false"
                      :delay="itemGroup.sortStatus ? 0 : 550"
                      :touch-start-threshold="8"
                      :disabled="desktopEditSaving || quickSortSaving || (!itemGroup.sortStatus && !canLongPress)"
                      :sort="!!itemGroup.sortStatus"
                      @move="motion?.capture($event)"
                      @change="motion?.shift()"
                      @choose="handleCardLongPressStart($event.item, itemGroup.id)"
                      @unchoose="handleCardUnchoose"
                      @start="handleDragStart"
                      @update:model-value="reorderCards(itemGroup, $event)"
                      @end="handleDesktopItemsDragEnd"
                    >
                      <div
                        v-for="(item, index) in visibleCards(itemGroup)"
                        :key="item.id || index"
                        v-jiggle="!clearMotion && !!itemGroup.sortStatus && !!reorderDuration"
                        class="leon-card-item"
                        role="link"
                        tabindex="0"
                        :aria-label="item.title"
                        v-bind="cardHints(item, itemGroup)"
                        :class="[
                          item === activeSearchItem ? 'leon-search-hit' : '',
                          itemGroup.sortStatus ? 'leon-edit-card-shell is-small' : '',
                        ]"
                        @contextmenu="(e) => handleContextMenu(e, itemGroup, item)"
                        @keydown.enter.self.prevent="handleItemClick(itemGroup, item)"
                        @pointerenter="(e) => { if (!itemGroup.sortStatus) applyCardPointerFx(e, studioStore.config.modular.cardHoverEffect, studioStore.config.effects.reduceMotion) }"
                        @pointermove="(e) => { if (!itemGroup.sortStatus) applyCardPointerFx(e, studioStore.config.modular.cardHoverEffect, studioStore.config.effects.reduceMotion) }"
                        @pointerleave="resetCardPointerFx"
                      >
                        <button
                          v-if="desktopEditMode"
                          type="button"
                          class="leon-card-edit-ctl leon-card-del-badge"
                          :title="$t('common.delete')"
                          :aria-label="$t('common.delete')"
                          @click.stop="handleQuickDeleteItem(item)"
                        >
                          <SvgIcon icon="lucide:x" class="text-[11px]" />
                        </button>
                        <button
                          v-if="desktopEditMode"
                          type="button"
                          class="leon-card-edit-ctl leon-card-edit-badge"
                          :title="$t('common.edit')"
                          :aria-label="$t('common.edit')"
                          @click.stop="handleEditItem(item)"
                        >
                          <SvgIcon icon="lucide:pencil" class="text-[10px]" />
                        </button>
                        <AppIcon
                          :class="itemGroup.sortStatus ? 'cursor-move' : 'cursor-pointer'"
                          :item-info="item"
                          :sorting="itemGroup.sortStatus"
                          :match-label="matchLabel(item)"
                          :icon-text-color="activePanelConfig.iconTextColor"
                          :icon-text-info-hide-description="!activePanelConfig.iconTextInfoHideDescription"
                          :icon-text-icon-hide-title="activePanelConfig.iconTextIconHideTitle || false"
                          :style="1"
                          @click="handleItemClick(itemGroup, item)"
                        />
                      </div>

                      <div v-if="itemGroup.items.length === 0" class="not-drag">
                        <AppIcon
                          class="cursor-pointer"
                          :item-info="{ icon: { itemType: 3, text: 'lucide:plus' }, title: desktopEditMode ? $t('panelHome.editModeDropHere') : $t('common.add'), url: '', openMethod: 0 }"
                          :icon-text-color="activePanelConfig.iconTextColor"
                          :icon-text-info-hide-description="!activePanelConfig.iconTextInfoHideDescription"
                          :icon-text-icon-hide-title="activePanelConfig.iconTextIconHideTitle || false"
                          :style="1"
                          @click="handleAddItem(itemGroup.id)"
                        />
                      </div>
                    </VueDraggable>
                  </div>
                </div>
              </div>
            </VueDraggable>
          </div>
        </div>
        <div
          v-if="safeFooterHtml"
          class="mt-5 footer"
          :class="{ 'leon-default-footer': homepageTheme.wallpaperRange && activePanelConfig.footerHtml === DEFAULT_FOOTER_HTML }"
          data-testid="home-footer"
          v-html="safeFooterHtml"
        />
      </div>
    </div>
    <div
      class="lp-scroll-edge lp-scroll-edge-home is-top"
      :class="{ 'is-visible': !desktopEditMode && homeScrollEdge.showTop.value }"
      aria-hidden="true"
    />
    <div
      class="lp-scroll-edge lp-scroll-edge-home is-bottom"
      :class="{ 'is-visible': !desktopEditMode && homeScrollEdge.showBottom.value }"
      aria-hidden="true"
    />

    <!-- 菜单缩放会让悬停位置从内网地址滑到默认地址。保持点击目标固定。 -->
    <NDropdown
      :animated="false"
      placement="bottom-start" trigger="manual" :x="dropdownMenuX" :y="dropdownMenuY"
      :options="getDropdownMenuOptions()" :show="dropdownShow" :on-clickoutside="onClickoutside" @select="handleRightMenuSelect"
    />

    <!-- 实时外观预设预览栏 -->
    <div
      v-if="panelState.isPreviewingAppearance && activePreviewPreset"
      class="leon-preview-bar"
      role="region"
      :aria-label="$t('apps.baseSettings.presets.previewBanner', { name: $t(activePreviewPreset.nameKey) })"
      aria-live="polite"
      data-testid="appearance-preview-bar"
    >
      <div class="leon-preview-bar-header">
        <div class="leon-preview-bar-title">
          <strong>{{ $t('apps.baseSettings.presets.previewBanner', { name: $t(activePreviewPreset.nameKey) }) }}</strong>
          <span class="leon-preview-bar-tip">{{ $t('apps.baseSettings.presets.previewBannerTip') }}</span>
        </div>
        <div class="leon-preview-bar-presets lp-glass-segmented">
          <button
            v-for="preset in previewPresetList"
            :key="preset.id"
            type="button"
            :disabled="applyingPreview"
            class="leon-preview-pill"
            :class="{ 'is-active lp-glass-prominent': panelState.previewPresetId === preset.id }"
            :data-testid="`preview-switch-${preset.id}`"
            @click="handlePreviewSwitch(preset.id)"
          >
            {{ $t(preset.nameKey) }}
          </button>
        </div>
      </div>

      <div class="leon-preview-bar-controls">
        <div class="leon-preview-bar-scopes">
          <NCheckbox
            :disabled="applyingPreview"
            :checked="activePreviewScopes.wallpaper"
            data-testid="preview-scope-wallpaper"
            @update:checked="(val: boolean) => handlePreviewScopeChange('wallpaper', val)"
          >
            {{ $t('apps.baseSettings.presets.scopeWallpaper') }}
          </NCheckbox>
          <NCheckbox
            :disabled="applyingPreview"
            :checked="activePreviewScopes.cardStyle"
            data-testid="preview-scope-cardStyle"
            @update:checked="(val: boolean) => handlePreviewScopeChange('cardStyle', val)"
          >
            {{ $t('apps.baseSettings.presets.scopeCardStyle') }}
          </NCheckbox>
          <NCheckbox
            :disabled="applyingPreview"
            :checked="activePreviewScopes.iconStyle"
            data-testid="preview-scope-iconStyle"
            @update:checked="(val: boolean) => handlePreviewScopeChange('iconStyle', val)"
          >
            {{ $t('apps.baseSettings.presets.scopeIconStyle') }}
          </NCheckbox>
        </div>

        <div class="leon-preview-bar-actions">
          <button type="button" class="leon-preview-btn leon-preview-btn-ghost" :disabled="applyingPreview" data-testid="preview-back-settings" @click="handlePreviewBackToSettings">
            {{ $t('apps.baseSettings.presets.backToSettings') }}
          </button>
          <button type="button" class="leon-preview-btn leon-preview-btn-secondary" :disabled="applyingPreview" data-testid="preview-cancel" @click="handlePreviewCancel">
            {{ $t('apps.baseSettings.presets.exitPreview') }}
          </button>
          <button
            type="button"
            class="leon-preview-btn leon-preview-btn-primary lp-glass-prominent"
            :disabled="applyingPreview || !panelState.isCloudConfigReady"
            data-testid="preview-apply"
            @click="handlePreviewApply"
          >
            {{ $t('apps.baseSettings.presets.applySelected') }}
          </button>
        </div>
      </div>
    </div>

    <!-- 底部悬浮 Dock 栏（Dock 布局模式） -->
    <nav
      v-if="activePanelConfig.layoutMode === 'dock' && dockItems.length > 0 && !panelState.isPreviewingAppearance"
      class="leon-dock-bar"
      aria-label="Quick Dock"
      data-testid="home-dock-bar"
    >
      <span class="lp-glass-rim" aria-hidden="true" />
      <div class="leon-dock-track">
        <span class="leon-dock-label">DOCK</span>
        <button
          v-for="entry in dockItems"
          :key="entry.item.id || entry.item.title"
          type="button"
          class="leon-dock-item"
          :aria-label="entry.item.title"
          :aria-description="destination(entry.item, entry.group)"
          @click="handleItemClick(entry.group, entry.item)"
        >
          <ItemIcon
            :item-icon="entry.item.icon"
            :show-error-title="false"
            :fallback-text="entry.item.title"
            :size="36"
          />
        </button>
      </div>
    </nav>

    <!-- 长按松开后再切换到编辑布局，避免拖动中的卡片移位。 -->
    <div v-show="!panelState.isPreviewingAppearance" ref="toolsRef" class="fixed-element leon-floating-dock">
      <span class="lp-glass-rim" aria-hidden="true" />
      <NButtonGroup :vertical="!desktopEditMode || holdingCard">
        <NetworkButton
          v-if="activePanelConfig.netModeChangeButtonShow"
          :color="homepageTheme.controlBackground"
          :text-color="homepageTheme.controlTextColor"
        />

        <!-- 一键进入 / 保存桌面布局编辑模式 -->
        <NButton
          v-if="authStore.visitMode === VisitMode.VISIT_MODE_LOGIN"
          :color="desktopEditMode ? homepageTheme.card.accentColor : homepageTheme.controlBackground"
          :text-color="desktopEditMode ? '#ffffff' : homepageTheme.controlTextColor"
          class="leon-control-btn"
          :class="{ 'is-active': desktopEditMode }"
          :title="desktopEditMode ? $t('panelHome.editModeSave') : $t('panelHome.editModeEnter')"
          data-testid="home-toggle-edit-mode"
          :disabled="studioStore.loading || quickSortActive || desktopEditSaving"
          @click="toggleDesktopEditMode"
        >
          <template #icon>
            <SvgIcon class="text-[18px]" :icon="desktopEditMode ? 'lucide:check' : 'lucide:pencil'" />
          </template>
        </NButton>

        <NButton
          v-if="authStore.visitMode === VisitMode.VISIT_MODE_LOGIN"
          :color="homepageTheme.controlBackground"
          :text-color="homepageTheme.controlTextColor"
          class="leon-control-btn"
          :title="$t('appLauncher.title')"
          :disabled="desktopEditMode"
          data-testid="home-open-settings"
          @click="settingModalShow = !settingModalShow"
        >
          <template #icon>
            <SvgIcon class="text-[18px]" icon="lucide:layout-grid" />
          </template>
        </NButton>

        <NButton
          v-if="authStore.visitMode === VisitMode.VISIT_MODE_PUBLIC"
          :color="homepageTheme.controlBackground"
          :text-color="homepageTheme.controlTextColor"
          class="leon-control-btn"
          :title="$t('panelHome.goToLogin')"
          @click="router.push('/login')"
        >
          <template #icon>
            <SvgIcon class="text-[18px]" icon="lucide:user" />
          </template>
        </NButton>
      </NButtonGroup>

      <AppStarter v-if="appStarterMounted" v-model:visible="appStarterVisible" :initial-app="settingInitialApp" />
    </div>

    <div v-if="showBackTop && !panelState.isPreviewingAppearance" class="home-back-top leon-floating-dock">
      <NButton
        :color="homepageTheme.controlBackground"
        :text-color="homepageTheme.controlTextColor"
        class="leon-control-btn"
        :aria-label="$t('common.backToTop')"
        :title="$t('common.backToTop')"
        data-testid="home-back-top"
        @click="scrollContainerRef?.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' })"
      >
        <template #icon>
          <SvgIcon class="text-[18px]" icon="lucide:arrow-up" />
        </template>
      </NButton>
    </div>

    <EditItem
      v-if="editItemMounted"
      v-model:visible="editItemInfoShow"
      :item-info="editItemInfoData"
      :item-group-id="currentAddItenIconGroupId"
      :draft-mode="desktopEditMode"
      :draft-groups="draftGroupSelectOptions"
      @done="handleEditSuccess"
      @draft-save="handleDraftItemSave"
    />

    <!-- 桌面快速新建 / 编辑分组弹窗 -->
    <NModal
      v-model:show="groupModalShow"
      preset="card"
      size="small"
      style="width: min(420px, 92vw); border-radius: 1rem;"
      :title="groupModalModel.id ? $t('common.edit') : $t('panelHome.editModeNewGroup')"
    >
      <div class="flex flex-col gap-3">
        <div>
          <div class="text-xs opacity-75 mb-1">
            {{ $t('apps.itemGroupManage.groupName') }}
          </div>
          <NInput
            v-model:value="groupModalModel.title"
            :maxlength="20"
            show-count
            data-testid="desktop-group-title-input"
            :placeholder="$t('apps.itemGroupManage.groupName')"
            @keydown.enter.prevent="handleSaveDesktopGroupModal"
          />
        </div>
        <div>
          <div class="text-xs opacity-75 mb-1">
            {{ $t('apps.itemGroupManage.cardStyle') }}
          </div>
          <NSelect v-model:value="groupModalStyle" :options="groupStyleOptions" />
        </div>
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <NButton size="small" @click="groupModalShow = false">
            {{ $t('common.cancel') }}
          </NButton>
          <NButton size="small" type="primary" :loading="groupModalSaving" data-testid="desktop-group-modal-confirm" @click="handleSaveDesktopGroupModal">
            {{ $t('common.confirm') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 弹窗 -->
    <NModal
      v-model:show="windowShow" :mask-closable="false" preset="card"
      style="max-width: 1000px;height: 600px;border-radius: 1rem;" :bordered="true" size="small" role="dialog"
      aria-modal="true"
    >
      <template #header>
        <div class="flex items-center">
          <span class="mr-[20px]">
            {{ windowTitle }}
          </span>

          <NSpin v-if="windowIframeIsLoad" size="small" />
        </div>
      </template>
      <div class="w-full h-full rounded-2xl overflow-hidden border dark:border-zinc-700">
        <div v-if="windowIframeIsLoad" class="flex flex-col p-5">
          <NSkeleton height="50px" width="100%" class="rounded-lg" />
          <NSkeleton height="180px" width="100%" class="mt-[20px] rounded-lg" />
          <NSkeleton height="180px" width="100%" class="mt-[20px] rounded-lg" />
        </div>
        <iframe
          v-show="!windowIframeIsLoad" id="windowIframeId" ref="windowIframeRef" :src="windowSrc"
          class="w-full h-full" frameborder="0" @load="handWindowIframeIdLoad"
        />
      </div>
    </NModal>
  </div>
</template>

<style>
body,
html {
  overflow: hidden;
  background-color: var(--leon-ui-canvas, #f5f5f3);
}
</style>

<style scoped>
.mask {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.sun-main {
  --tools-right: calc(10px + env(safe-area-inset-right));
  --tools-width: 48px;
  --tools-space: calc(var(--tools-right) + var(--tools-width) + 10px);
  --tools-inset: max(0px, calc(var(--tools-space) - (100vw - 100%) / 2));
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr) auto auto;
  position: relative;
  overflow: hidden;
  user-select: none;
}

.cover {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  /* background: url(@/assets/start_sky.jpg) no-repeat; */

  transform: scale(1.05);
}

.text-shadow {
  text-shadow: 2px 2px 50px rgb(0, 0, 0);
}

.app-icon-text-shadow {
  text-shadow: 2px 2px 5px rgb(0, 0, 0);
}

.sun-main.leon-glass-surface,
.sun-main.leon-clear {
  --tools-width: 62px; /* 48px button plus glass rim and padding */
}

/* Widgets, monitors and bookmarks share the same gutter, even during a drag. */
.leon-home-modules {
  margin-inline: var(--module-margin);
}

.sun-main:not(.leon-preview-active) .leon-home-modules {
  margin-right: max(var(--module-margin), var(--tools-inset));
}

/* A large user margin must still leave space for one full detail column. */
@media (max-width: 500px) {
  .sun-main:not(.leon-preview-active) .leon-home-modules {
    --margin-room: calc(100% - var(--column-min, 150px));
    --side-gap: max(0px, min(var(--module-margin), var(--margin-room) / 2, var(--margin-room) - var(--tools-inset)));
    margin-left: var(--side-gap);
    margin-right: max(var(--side-gap), var(--tools-inset));
  }

  .leon-layout-compact .leon-home-modules {
    --column-min: 175px;
  }
}

.leon-home-header .logo {
  min-width: 0;
  overflow-wrap: anywhere;
}

.sun-main:not(.leon-preview-active) .leon-home-header.inset-heading > .leon-chrome-text,
.sun-main:not(.leon-preview-active) .leon-home-header.is-inset > :is(.flex-col, .komari-anchor) {
  padding-right: var(--tools-inset);
}

.leon-dock-bar {
  max-width: calc(100% - 2 * var(--tools-space));
}

.sun-main:not(.leon-desktop-edit-active) .leon-dock-bar,
.leon-card-hold .leon-dock-bar {
  margin-bottom: calc(10px + env(safe-area-inset-bottom));
}

.fixed-element.leon-floating-dock,
.home-back-top.leon-floating-dock {
  position: fixed;
  right: var(--tools-right);
  bottom: calc(50px + env(safe-area-inset-bottom) + 2 * var(--lp-text-step, 0px));
  display: flex;
  overflow: visible;
  z-index: 46;
}

.home-back-top.leon-floating-dock {
  bottom: calc(10px + env(safe-area-inset-bottom));
  padding-block: 0;
}

.leon-desktop-edit-active:not(.leon-card-hold) .fixed-element {
  position: relative;
  justify-self: center;
  right: auto;
  bottom: auto;
  z-index: 66; /* Keep the open network menu above the edit actions. */
  margin: 8px auto calc(10px + env(safe-area-inset-bottom));
}

.leon-floating-dock :deep(.leon-control-btn) {
  width: 48px;
  padding-inline: 0;
}

.lp-home-scroll,
.lp-scroll-edge-home {
  grid-area: 1 / 1;
}

.leon-drag-source {
  min-height: var(--leon-drag-source-height);
  align-content: start;
}

.icon-info-box {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 18px;

}

.icon-small-box {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(75px, 1fr));
  gap: 18px;

}

@media (max-width: 500px) {
  .icon-info-box{
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  }
}
</style>
