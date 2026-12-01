import { type AsyncComponentLoader, type Component, defineAsyncComponent, defineComponent, h } from 'vue'
import { type MessageApi, NButton } from 'naive-ui'

export interface RecoverableAsyncModalOptions {
  loader: AsyncComponentLoader<Component>
  onLoadError: (error: Error) => void
}

const EmptyErrorFallback = defineComponent({
  name: 'AsyncModalErrorFallback',
  render: () => null,
})

const PRELOAD_CSS_ERROR_RE = /Unable to preload CSS for (.+)$/

const pendingFailedCssHrefs = new Set<string>()
const inFlightCssLoads = new Map<string, Promise<void>>()

function getLinkHref(link: Pick<HTMLLinkElement, 'href' | 'getAttribute'>): string {
  const attrHref = typeof link.getAttribute === 'function' ? link.getAttribute('href') : null
  return attrHref || link.href || ''
}

function isSameStylesheetHref(link: Pick<HTMLLinkElement, 'href' | 'getAttribute'>, targetHref: string): boolean {
  const attrHref = typeof link.getAttribute === 'function' ? link.getAttribute('href') : null
  return attrHref === targetHref || link.href === targetHref
}

function isStylesheetLinkLoaded(link: Pick<HTMLLinkElement, 'sheet'>): boolean {
  if (!link.sheet)
    return false
  try {
    const rules = link.sheet.cssRules
    return rules == null ? true : rules.length > 0
  }
  catch {
    // Cross-origin stylesheets without CORS throw SecurityError on cssRules access once loaded.
    return true
  }
}

function loadStylesheet(href: string): Promise<void> {
  if (typeof document === 'undefined')
    return Promise.resolve()

  for (const link of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))) {
    if (isSameStylesheetHref(link, href)) {
      if (isStylesheetLinkLoaded(link)) {
        pendingFailedCssHrefs.delete(href)
        return Promise.resolve()
      }
      link.remove()
    }
  }

  const existing = inFlightCssLoads.get(href)
  if (existing)
    return existing

  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = href

  let settled = false
  const promise = new Promise<void>((resolve, reject) => {
    let cleanup = () => {}

    const onLoad = () => {
      if (settled)
        return
      settled = true
      cleanup()
      pendingFailedCssHrefs.delete(href)
      resolve()
    }

    const onError = () => {
      if (settled)
        return
      settled = true
      cleanup()
      link.remove()
      pendingFailedCssHrefs.add(href)
      reject(new Error(`Unable to preload CSS for ${href}`))
    }

    cleanup = () => {
      link.removeEventListener?.('load', onLoad)
      link.removeEventListener?.('error', onError)
      inFlightCssLoads.delete(href)
    }

    link.addEventListener('load', onLoad)
    link.addEventListener('error', onError)
  })

  if (!settled)
    inFlightCssLoads.set(href, promise)

  document.head.appendChild(link)
  return promise
}

/**
 * Shows an error toast with a user-triggered refresh button (never auto-reloads)
 * so browsers with cached failed ES module imports can manually recover.
 */
export function notifyAsyncModalLoadError(
  ms: Pick<MessageApi, 'error'>,
  messageText: string,
  refreshLabel: string,
) {
  return ms.error(
    () => h('span', { class: 'inline-flex items-center gap-2' }, [
      h('span', messageText),
      h(
        NButton,
        {
          'text': true,
          'type': 'primary',
          'size': 'small',
          'data-testid': 'async-modal-refresh-btn',
          'onClick': () => window.location.reload(),
        },
        { default: () => refreshLabel },
      ),
    ]),
    { duration: 8000, closable: true },
  )
}

/**
 * Wraps defineAsyncComponent so chunk/CSS load failures surface an error,
 * clean up Vite's dead stylesheet <link> elements for same-page CSS recovery,
 * and allow subsequent opens to retry.
 */
export function defineRecoverableAsyncModal({ loader, onLoadError }: RecoverableAsyncModalOptions) {
  const recoverableLoader: AsyncComponentLoader<Component> = async () => {
    if (pendingFailedCssHrefs.size > 0)
      await Promise.all([...pendingFailedCssHrefs].map(loadStylesheet))

    const hasDom = typeof document !== 'undefined'
    const beforeLinks = hasDom
      ? new Set(Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')))
      : null

    try {
      return await loader()
    }
    catch (error) {
      if (hasDom && beforeLinks) {
        const message = error instanceof Error ? error.message : String(error)
        const match = PRELOAD_CSS_ERROR_RE.exec(message)
        const failedHrefFromError = match?.[1]?.trim() || ''
        let matchedErrorHrefInDom = false

        for (const link of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))) {
          const isNewLink = !beforeLinks.has(link)
          const matchesErrorHref = failedHrefFromError !== '' && isSameStylesheetHref(link, failedHrefFromError)
          if (matchesErrorHref)
            matchedErrorHrefInDom = true

          if (matchesErrorHref || (isNewLink && !isStylesheetLinkLoaded(link))) {
            const href = getLinkHref(link)
            if (href)
              pendingFailedCssHrefs.add(href)
            link.remove()
          }
        }

        if (failedHrefFromError && !matchedErrorHrefInDom)
          pendingFailedCssHrefs.add(failedHrefFromError)
      }

      throw error
    }
  }

  return defineAsyncComponent({
    loader: recoverableLoader,
    errorComponent: EmptyErrorFallback,
    delay: 0,
    onError(error, _retry, fail) {
      fail()
      queueMicrotask(() => {
        onLoadError(error instanceof Error ? error : new Error(String(error)))
      })
    },
  })
}
