import { defineStore } from 'pinia'
import { defaultStatePanelConfig, getLocalState, removeLocalState, setLocalState } from './helper'
import { router } from '@/router'
import { post } from '@/utils/request'
import { useAuthStore } from '@/store/modules/auth'
import { getHomeSession } from '@/utils/auth/homeSession'
import {
  applyAppearancePreset as buildPresetPanelConfig,
  createPanelCloudController,
  normalizePanelAppearance,
} from '@/utils/panel/appearance'
import type { PanelSaveResult, PanelSaveState, PanelStyleUndo } from '@/utils/panel/appearance'

function currentAuthOwnerId(): number | null {
  const authStore = useAuthStore()
  if (!authStore.token)
    return null
  const id = authStore.userInfo?.id
  return (typeof id === 'number' && Number.isInteger(id) && id > 0) ? id : null
}

// Keep the queue and its confirmed snapshots with the owning Pinia state.
function createController(state: Panel.State) {
  return createPanelCloudController<Panel.panelConfig>({
    getState: () => state,
    getToken: () => useAuthStore().token || '',
    getUserId: currentAuthOwnerId,
    createDefaultConfig: defaultStatePanelConfig,
    getSessionGuard: () => getHomeSession()?.current,
    fetchCloudConfig: sessionCurrent => post<Panel.userConfig>({
      url: '/panel/userConfig/get',
      sessionCurrent,
    }),
    pushCloudConfig: async (panel, sessionCurrent, change) => {
      const result = await post<Panel.userConfig>({
        url: '/panel/userConfig/set',
        data: { panel, ...change },
        sessionCurrent,
      })
      const actual = result?.data?.panel
      if (result?.code === 0 && (!actual || typeof actual !== 'object' || Array.isArray(actual)))
        return { code: -1 }
      return result
    },
    onRecordState: confirmed => setLocalState({ ...state, panelConfig: confirmed }),
  })
}

const controllers = new WeakMap<Panel.State, ReturnType<typeof createController>>()
function controllerFor(state: Panel.State) {
  let controller = controllers.get(state)
  if (!controller) {
    controller = createController(state)
    controllers.set(state, controller)
  }
  return controller
}

export const usePanelState = defineStore('panel', {
  state: () => ({ ...getLocalState(), panelSaveState: 'idle' as PanelSaveState }),

  getters: {
    isPreviewingAppearance(state): boolean {
      return Boolean(state.previewPresetId)
    },

    isCloudConfigReady(state): boolean {
      return state.cloudConfigState === 'ready' && state.ownerUserId != null && state.ownerUserId === currentAuthOwnerId()
    },

    activePanelConfig(state): Panel.panelConfig {
      if (state.previewPresetId)
        return buildPresetPanelConfig(state.panelConfig, state.previewPresetId, state.previewScopes)
      return normalizePanelAppearance(state.panelConfig)
    },
  },

  actions: {
    setLeftSiderCollapsed(Collapsed: boolean) {
      this.leftSiderCollapsed = Collapsed
    },

    setRightSiderCollapsed(Collapsed: boolean) {
      this.rightSiderCollapsed = Collapsed
    },

    canMutatePanelConfig(): boolean {
      return controllerFor(this.$state).canEdit()
    },

    markPanelConfigSynced(config?: Panel.panelConfig) {
      controllerFor(this.$state).markSynced(config)
    },

    startAppearancePreview(presetId: Panel.AppearancePresetId, scopes?: Partial<Panel.AppearancePresetScopes>): boolean {
      return controllerFor(this.$state).startPreview(presetId, scopes)
    },

    updateAppearancePreviewScopes(scopes: Partial<Panel.AppearancePresetScopes>): boolean {
      return controllerFor(this.$state).updatePreviewScopes(scopes)
    },

    cancelAppearancePreview(keepScopes = false) {
      controllerFor(this.$state).cancelPreview(keepScopes)
    },

    applyAppearancePreset(presetId: Panel.AppearancePresetId, scopes?: Partial<Panel.AppearancePresetScopes>): boolean {
      return controllerFor(this.$state).applyPreset(presetId, scopes)
    },

    notePanelFields(keys: string[]) {
      controllerFor(this.$state).notePanelFields(keys)
    },

    setWallpaperSource(backgroundImageSrc: string): boolean {
      return controllerFor(this.$state).setWallpaper(backgroundImageSrc)
    },

    setCardSurface(surface: Panel.CardSurfacePresetId): boolean {
      return controllerFor(this.$state).setCardSurface(surface)
    },

    async saveAppearancePreview(presetId: Panel.AppearancePresetId, scopes?: Partial<Panel.AppearancePresetScopes>): Promise<PanelSaveResult> {
      return controllerFor(this.$state).savePreview(presetId, scopes)
    },

    async savePanelConfigToCloud(): Promise<PanelSaveResult> {
      return controllerFor(this.$state).saveToCloud()
    },

    // 获取云端（搭建的服务器）的面板配置
    updatePanelConfigByCloud() {
      return controllerFor(this.$state).loadFromCloud()
    },

    resetPanelConfig() {
      controllerFor(this.$state).resetRuntimeState()
    },

    restoreDefaultPanelConfig(): boolean {
      return controllerFor(this.$state).resetToDefaults()
    },

    captureStyleUndo(before: Panel.panelConfig, explicit: string[]): PanelStyleUndo {
      return controllerFor(this.$state).captureStyleUndo(before, explicit)
    },

    restorePanelStyles(snapshot: Panel.panelConfig, undo?: PanelStyleUndo): boolean {
      return controllerFor(this.$state).restoreStyles(snapshot, undo)
    },

    async reloadRoute(id?: number) {
      await router.push({ name: 'AppletDialog', params: { aiAppletId: id } })
    },

    recordState() {
      this.ownerUserId = currentAuthOwnerId()
      setLocalState(this.$state)
    },

    removeState() {
      controllerFor(this.$state).clearForAccountSwitch()
      removeLocalState()
    },
  },
})
