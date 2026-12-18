import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { Overview } from './summary'
import { useAuthStore } from '@/store'
import { VisitMode } from '@/enums/auth'
import { AUTH_STORAGE_KEY, readStoredAuthState } from '@/utils/auth/sessionStorage'

const endpoint = `${import.meta.env.VITE_GLOB_API_URL.replace(/\/+$/, '')}/system/komari/overview`

export function useOverview() {
  const auth = useAuthStore()
  const hidden = ref(false)
  const enabled = ref(false)
  const expanded = ref(false)
  const overview = shallowRef<Overview>()
  let request: AbortController | undefined
  let timer: number | undefined
  const preference = () => `leon.komari.hidden.${auth.userInfo?.id}`

  function clear() {
    request?.abort()
    request = undefined
    window.clearTimeout(timer)
    overview.value = undefined
    enabled.value = false
    expanded.value = false
  }

  // A remembered login can be replaced by another tab before Pinia sees it.
  function current() {
    try {
      const stored = readStoredAuthState<User.Info>()
      return !!auth.token && !!auth.userInfo?.id && auth.userInfo.role === 1
        && auth.visitMode === VisitMode.VISIT_MODE_LOGIN && stored?.visitMode === auth.visitMode
        && stored.token === auth.token && stored.userInfo?.id === auth.userInfo.id && stored.userInfo.role === 1
    }
    catch {
      return false
    }
  }

  async function refresh() {
    if (!current() || document.hidden) {
      clear()
      return
    }
    const controller = new AbortController()
    request = controller
    const timeout = window.setTimeout(() => controller.abort(), 7000)
    const active = () => request === controller && !document.hidden && current()
    try {
      // Keep this background read independent of global login redirects and error toasts.
      const response = await fetch(hidden.value ? `${endpoint}?enabledOnly=1` : endpoint, {
        method: 'POST',
        headers: { token: auth.token! },
        redirect: 'error',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (!active())
        return
      if (response.status === 401 || response.status === 403) {
        clear()
        return
      }
      if (!response.ok)
        throw new Error('Overview unavailable')
      const result = await response.json()
      if (!active())
        return
      if (result.code !== 0 || result.data?.accountId !== auth.userInfo?.id) {
        clear()
        return
      }
      enabled.value = true
      if (hidden.value)
        return
      overview.value = result.data.overview
    }
    catch {
      if (!active())
        return
      if (enabled.value && !hidden.value)
        overview.value = { url: '', updated: overview.value?.updated ?? null, unavailable: true, nodes: [] }
    }
    finally {
      window.clearTimeout(timeout)
    }
    if (active() && !hidden.value)
      timer = window.setTimeout(refresh, 20000)
  }

  function restart() {
    clear()
    if (!document.hidden)
      void refresh()
  }

  function resetAccount() {
    hidden.value = false
    try {
      hidden.value = localStorage.getItem(preference()) === '1'
    }
    catch {}
    restart()
  }

  function toggle() {
    hidden.value = !hidden.value
    try {
      if (hidden.value)
        localStorage.setItem(preference(), '1')
      else
        localStorage.removeItem(preference())
    }
    catch {}
    restart()
  }

  function onStorage(event: StorageEvent) {
    if (event.key === null || event.key === preference() || (event.key === AUTH_STORAGE_KEY && !current()))
      resetAccount()
  }

  watch([() => auth.token, () => auth.userInfo?.id, () => auth.userInfo?.role, () => auth.visitMode], resetAccount)
  onMounted(() => {
    resetAccount()
    document.addEventListener('visibilitychange', restart)
    window.addEventListener('storage', onStorage)
    window.addEventListener('pagehide', clear)
    window.addEventListener('pageshow', onRestore)
  })
  function onRestore(event: PageTransitionEvent) {
    if (event.persisted)
      resetAccount()
  }
  onBeforeUnmount(() => {
    clear()
    document.removeEventListener('visibilitychange', restart)
    window.removeEventListener('storage', onStorage)
    window.removeEventListener('pagehide', clear)
    window.removeEventListener('pageshow', onRestore)
  })
  return { enabled, hidden, overview, expanded, toggle }
}
