import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import { t } from '@/locales'
import { useAuthStore, usePanelState } from '@/store'
import { getHomeSession } from '@/utils/auth/homeSession'
import { shouldAutoSavePanelConfig } from '@/utils/panel/appearance'

export function usePanelSave() {
  const panel = usePanelState()
  const auth = useAuthStore()
  const message = useMessage()
  const session = getHomeSession()
  const token = auth.token
  const current = () => token === auth.token && (session?.current() ?? true)
  const waiting = ref(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  let mounted = true

  const dirty = computed(() => shouldAutoSavePanelConfig(panel.panelConfig, panel.lastSyncedPanelJson ?? null))
  const saveFailedMessage = computed(() => {
    if (waiting.value || panel.panelSaveState === 'saving')
      return ''
    if (panel.panelSaveState === 'failed')
      return t('common.saveFail')
    return dirty.value ? t('apps.baseSettings.configUnsaved') : ''
  })

  function cancelTimer() {
    clearTimeout(timer)
    waiting.value = false
  }

  async function uploadCloud(silentSuccess = false) {
    cancelTimer()
    if (!current() || panel.isPreviewingAppearance)
      return false
    const result = await panel.savePanelConfigToCloud()
    if (!current() || result.stale || result.blocked)
      return false
    if (!result.ok) {
      message.error(t('common.saveFail'))
      return false
    }
    if (!mounted || (dirty.value && !result.stylesOnly))
      return false
    if (!silentSuccess && !dirty.value)
      message.success(t('apps.baseSettings.configSaved'))
    return true
  }

  function shouldSubmit() {
    // Reverting to the previously synced value while another write is in
    // flight can still require a compensating save.
    return current() && panel.isCloudConfigReady && !panel.isPreviewingAppearance
      && (panel.panelSaveState !== 'idle' || dirty.value)
  }

  function flush() {
    const pending = waiting.value
    cancelTimer()
    if (pending && shouldSubmit())
      void uploadCloud(true)
  }

  watch(() => panel.panelConfig, () => {
    cancelTimer()
    if (!shouldSubmit())
      return
    waiting.value = true
    timer = setTimeout(flush, 450)
  }, { deep: true, flush: 'sync' })

  // Preview hides the settings dialog and can unmount it. A pre-existing
  // draft stays editable; only a new edit or an explicit save submits it.
  watch(() => panel.isPreviewingAppearance, cancelTimer, { flush: 'sync' })
  onBeforeUnmount(() => {
    mounted = false
    flush()
  })
  return { uploadCloud, saveFailedMessage }
}
