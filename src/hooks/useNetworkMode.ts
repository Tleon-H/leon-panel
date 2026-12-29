import { computed, inject, onBeforeUnmount, provide, ref, watch } from 'vue'
import type { InjectionKey } from 'vue'
import { useEventListener, useRafFn } from '@vueuse/core'
import { useAuthStore } from '@/store'
import { networkPolicy } from '@/api/system/network'
import { VisitMode } from '@/enums/auth'
import { AUTH_STORAGE_KEY, AUTH_TAB_LOGGED_OUT_KEY } from '@/utils/auth/sessionStorage'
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

export function provideNetworkMode(homeCurrent: () => boolean) {
  const auth = useAuthStore()
  const confirmed = ref(false)
  const accountId = ref<number | null>(null)
  const signedIn = computed(() => accountId.value !== null)
  const admin = computed(() => confirmed.value && signedIn.value && auth.userInfo?.role === 1)
  const mode = ref<NetworkMode>('default')
  const status = ref<NetworkStatus>('manual')
  const lanActive = ref(false)
  const summaryKey = computed(() => {
    if (mode.value !== 'auto')
      return mode.value
    if (status.value === 'checking')
      return 'checking'
    return lanActive.value ? 'active' : 'fallback'
  })
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const selector = createNetworkSelector({
    origin: window.location.origin,
    secure: window.isSecureContext,
    sessionCurrent,
    loadConfig: signal => networkPolicy(auth.token!, signal),
    request: (url, options) => window.fetch(url, options),
    publish(value, lan) {
      status.value = value
      lanActive.value = lan
      // Keep the original scheduled recheck when a late timer is detected.
      if (value === 'expired')
        return
      clearTimeout(retryTimer)
      if (value !== 'manual' && value !== 'checking')
        retryTimer = setTimeout(refresh, recheckMs)
    },
  })

  // Background throttling can delay the recheck past its deadline. Check
  // before painting a positive Auto result and before handling user input.
  // These checks never read storage, start a request or extend the lease.
  const expiry = useRafFn(selector.expire, { immediate: false })
  watch([mode, lanActive], ([current, lan]) => {
    if (current === 'auto' && lan)
      expiry.resume()
    else
      expiry.pause()
  })
  useEventListener(document, ['pointerover', 'pointerdown', 'focusin', 'keydown', 'contextmenu'], selector.expire, true)
  useEventListener(window, 'focus', selector.expire)

  function refresh() {
    if (!sessionCurrent())
      return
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

  // A storage event can be delayed until after a click, a response or a
  // page restore. A mismatch revokes this confirmation until fresh authInfo.
  function authCurrent() {
    if (homeCurrent())
      return true
    reset()
    return false
  }

  function sessionCurrent() {
    return confirmed.value && authCurrent()
  }

  function preferLan() {
    return sessionCurrent() && selector.preferLan()
  }

  function restore() {
    mode.value = readMode(ss.get(modeKey(accountId.value)), accountId.value)
    refresh()
  }

  // Only a fresh, server-confirmed home identity may restore automatic mode.
  function confirm(identity: HomeSnapshotIdentity | null) {
    if (!identity || !authCurrent() || identity.accountId !== auth.userInfo?.id
      || (identity.kind === 'login' && (!auth.token || auth.visitMode !== VisitMode.VISIT_MODE_LOGIN))
      || (identity.kind === 'public' && auth.visitMode !== VisitMode.VISIT_MODE_PUBLIC))
      return reset()
    accountId.value = identity.kind === 'login' ? identity.accountId : null
    confirmed.value = true
    restore()
  }

  function choose(value: NetworkMode) {
    if (!sessionCurrent() || (value === 'auto' && !signedIn.value))
      return
    mode.value = value
    ss.set(modeKey(accountId.value), value)
    refresh()
  }

  function storageChanged(event: StorageEvent) {
    const preference = event.key === null || event.key === modeKey(accountId.value)
    if (!preference && event.key !== AUTH_STORAGE_KEY && event.key !== AUTH_TAB_LOGGED_OUT_KEY)
      return
    if (sessionCurrent() && preference)
      restore()
  }

  watch([() => auth.token, () => auth.remember, () => auth.userInfo?.id, () => auth.userInfo?.role, () => auth.visitMode], reset, { flush: 'sync' })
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

  const network = { confirm, authCurrent, sessionCurrent, confirmed, accountId, admin, signedIn, mode, status, lanActive, summaryKey, choose, refresh, preferLan }
  provide(key, network)
  return network
}
