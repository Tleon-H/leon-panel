import { onBeforeUnmount, ref, watch } from 'vue'
import { useAuthStore } from '@/store'
import { VisitMode } from '@/enums/auth'
import { getHomeSession } from '@/utils/auth/homeSession'
import { localMediaPath, readMedia, svgDataUrl } from '@/utils/file/media'

// No shared cache of image data. A change to sharing or deletion also closes
// existing gallery previews in other tabs of this browser.
export const mediaRevision = ref(0)
let channel: BroadcastChannel | undefined

export function invalidateMedia() {
  mediaRevision.value++
  channel?.postMessage('refresh')
}

export function useMediaRefresh() {
  const refresh = () => {
    mediaRevision.value++
  }
  function restored(event: PageTransitionEvent) {
    if (event.persisted)
      refresh()
  }
  window.addEventListener('pageshow', restored)
  try {
    channel = new BroadcastChannel('leon-media')
    channel.onmessage = refresh
  }
  catch {
    // Storage partitioning may disable BroadcastChannel. Each read is still checked.
  }
  onBeforeUnmount(() => {
    channel?.close()
    channel = undefined
    window.removeEventListener('pageshow', restored)
  })
}

// Scope each display URL to one source, component and tab session. Never let
// a late response update a replacement source or account.
export function useMediaSource(source: () => string | undefined, footer = false) {
  const auth = useAuthStore()
  const session = getHomeSession()
  const display = ref('')
  const failed = ref(false)
  watch([source, () => auth.token, () => auth.visitMode, () => auth.sessionLocked, mediaRevision], ([value, token, mode, locked], _, onCleanup) => {
    display.value = ''
    failed.value = false
    if (!value || locked || (session && !session.current()))
      return

    const abort = new AbortController()
    const urls: string[] = []
    const current = () => !abort.signal.aborted && (!session || session.current())
    const release = () => {
      abort.abort()
      display.value = ''
      urls.splice(0).forEach(url => URL.revokeObjectURL(url))
    }
    session?.signal.addEventListener('abort', release, { once: true })
    onCleanup(() => {
      session?.signal.removeEventListener('abort', release)
      release()
    })

    async function resolve(src: string, path: string) {
      try {
        const blob = await readMedia(path, mode === VisitMode.VISIT_MODE_PUBLIC ? null : token, abort.signal)
        if (!current())
          return ''
        if (!blob)
          return src
        const fragment = new URL(src, location.origin).hash
        if (blob.type === 'image/svg+xml')
          return (await svgDataUrl(blob)) + fragment
        const url = URL.createObjectURL(blob)
        urls.push(url)
        return url + fragment
      }
      catch {
        if (current())
          failed.value = true
        return ''
      }
    }

    if (!footer) {
      const path = localMediaPath(value, location.origin)
      if (!path) {
        display.value = value
      }
      else {
        resolve(value, path).then((url) => {
          if (current())
            display.value = url
        })
      }
      return
    }

    // Only receive HTML already allowlisted by resolveSafeFooterHtml. Resolve
    // local <img> sources in an inert template before it enters the document.
    const template = document.createElement('template')
    template.innerHTML = value
    const pending: Promise<void>[] = []
    template.content.querySelectorAll('img[src]').forEach((img) => {
      const src = img.getAttribute('src')!
      const path = localMediaPath(src, location.origin)
      if (path) {
        img.removeAttribute('src')
        pending.push(resolve(src, path).then((url) => {
          if (url && current())
            img.setAttribute('src', url)
        }))
      }
    })
    display.value = pending.length ? template.innerHTML : value
    if (pending.length) {
      Promise.all(pending).then(() => {
        if (current())
          display.value = template.innerHTML
      })
    }
  }, { immediate: true })
  return { display, failed }
}
