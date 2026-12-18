import { computed, inject, onBeforeUnmount, provide, ref, watch } from 'vue'
import type { InjectionKey } from 'vue'
import { useAuthStore } from '@/store'
import { networkPolicy } from '@/api/system/network'
import type { NetworkStatus } from '@/utils/network/detection'
import { createNetworkSelector, recheckMs } from '@/utils/network/detection'
import type { NetworkMode } from '@/utils/network/preference'
import { modeKey, readMode } from '@/utils/network/preference'
import type { HomeSnapshotIdentity } from '@/utils/panel/homeSnapshot'
import { ss } from '@/utils/storage'

const key: InjectionKey<ReturnType<typeof provideNetworkMode>> = Symbol('networkMode')

export function useNetworkMode() {
  const state = inject(key)
  if (!state)
    throw new Error('Network controls require the home session')
  return state
}

export function provideNetworkMode() {
  const auth = useAuthStore()
  const confirmed = ref(false)
  const accountId = ref<number | null>(null)
  const signedIn = computed(() => accountId.value !== null)
  const admin = computed(() => signedIn.value && auth.userInfo?.role === 1)
  const mode = ref<NetworkMode>('default')
  const status = ref<NetworkStatus>('manual')
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const selector = createNetworkSelector({
    origin: window.location.origin,
    secure: window.isSecureContext,
    loadConfig: signal => networkPolicy(auth.token!, signal),
    request: (url, options) => window.fetch(url, options),
    publish(value) {
      clearTimeout(retryTimer)
      status.value = value
      if (value !== 'manual' && value !== 'checking')
        retryTimer = setTimeout(refresh, recheckMs)
    },
  })

  function refresh() {
    if (document.hidden)
      suspend()
    else
      selector.refresh(mode.value, signedIn.value)
  }

  function suspend() {
    selector.reset(mode.value)
  }

  function reset() {
    confirmed.value = false
    accountId.value = null
    mode.value = 'default'
    suspend()
  }

  function restore() {
    mode.value = readMode(ss.get(modeKey(accountId.value)), accountId.value)
    refresh()
  }

  // Only a fresh, server-confirmed home identity may restore automatic mode.
  function confirm(identity: HomeSnapshotIdentity | null) {
    if (!identity || (identity.kind === 'login' && !auth.token))
      return reset()
    accountId.value = identity.kind === 'login' ? identity.accountId : null
    confirmed.value = true
    restore()
  }

  function choose(value: NetworkMode) {
    if (!confirmed.value || (value === 'auto' && !signedIn.value))
      return
    mode.value = value
    ss.set(modeKey(accountId.value), value)
    refresh()
  }

  function storageChanged(event: StorageEvent) {
    if (confirmed.value && (!event.key || event.key === modeKey(accountId.value)))
      restore()
  }

  watch([() => auth.token, () => auth.userInfo?.id, () => auth.visitMode], reset, { flush: 'sync' })
  const connection = (navigator as Navigator & { connection?: EventTarget }).connection
  connection?.addEventListener('change', refresh)
  document.addEventListener('visibilitychange', refresh)
  document.addEventListener('freeze', suspend)
  document.addEventListener('resume', refresh)
  window.addEventListener('pagehide', suspend)
  window.addEventListener('pageshow', refresh)
  window.addEventListener('online', refresh)
  window.addEventListener('offline', refresh)
  window.addEventListener('storage', storageChanged)
  onBeforeUnmount(() => {
    reset()
    connection?.removeEventListener('change', refresh)
    document.removeEventListener('visibilitychange', refresh)
    document.removeEventListener('freeze', suspend)
    document.removeEventListener('resume', refresh)
    window.removeEventListener('pagehide', suspend)
    window.removeEventListener('pageshow', refresh)
    window.removeEventListener('online', refresh)
    window.removeEventListener('offline', refresh)
    window.removeEventListener('storage', storageChanged)
  })

  const network = { confirm, confirmed, accountId, admin, signedIn, mode, status, choose, refresh, preferLan: selector.preferLan }
  provide(key, network)
  return network
}
