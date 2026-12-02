import { type AsyncComponentLoader, type Component, defineAsyncComponent, defineComponent, h } from 'vue'
import { type MessageApi, NButton } from 'naive-ui'

export interface RecoverableAsyncModalOptions {
  loader: AsyncComponentLoader<Component>
  onLoadError: (error: Error) => void
  onLoadSettled?: () => void
  cacheKey?: string
}

const EmptyErrorFallback = defineComponent({
  name: 'AsyncModalErrorFallback',
  render: () => null,
})

const PRELOAD_CSS_ERROR_RE = /Unable to preload CSS for (.+)$/

const failedCssByKey = new Map<string, Set<string>>()
const inFlightLoaderByKey = new Map<string, ReturnType<AsyncComponentLoader<Component>>>()
const inFlightCssLoads = new Map<string, Promise<void>>()
const inFlightCssLinks = new WeakSet<HTMLLinkElement>()

function resolveFailedCssSet(cacheKey?: string): Set<string> {
  if (!cacheKey)
    return new Set<string>()
  let set = failedCssByKey.get(cacheKey)
  if (!set) {
    set = new Set<string>()
    failedCssByKey.set(cacheKey, set)
  }
  return set
}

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

function loadStylesheet(href: string, failedCssHrefs: Set<string>): Promise<void> {
  if (typeof document === 'undefined')
    return Promise.resolve()

  const existing = inFlightCssLoads.get(href)
  if (existing) {
    return existing.then(
      () => {
        failedCssHrefs.delete(href)
      },
      (error) => {
        failedCssHrefs.add(href)
        throw error
      },
    )
  }

  for (const link of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))) {
    if (isSameStylesheetHref(link, href)) {
      if (isStylesheetLinkLoaded(link)) {
        failedCssHrefs.delete(href)
        return Promise.resolve()
      }
      if (!inFlightCssLinks.has(link))
        link.remove()
    }
  }

  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = href
  inFlightCssLinks.add(link)

  let settled = false
  const promise = new Promise<void>((resolve, reject) => {
    let cleanup = () => {}

    const onLoad = () => {
      if (settled)
        return
      settled = true
      cleanup()
      failedCssHrefs.delete(href)
      resolve()
    }

    const onError = () => {
      if (settled)
        return
      settled = true
      cleanup()
      link.remove()
      failedCssHrefs.add(href)
      reject(new Error(`Unable to preload CSS for ${href}`))
    }

    cleanup = () => {
      link.removeEventListener?.('load', onLoad)
      link.removeEventListener?.('error', onError)
      inFlightCssLoads.delete(href)
      inFlightCssLinks.delete(link)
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
export function defineRecoverableAsyncModal({ loader, onLoadError, onLoadSettled, cacheKey }: RecoverableAsyncModalOptions) {
  const failedCssHrefs = resolveFailedCssSet(cacheKey)

  const recoverableLoader: AsyncComponentLoader<Component> = async () => {
    let activePromise = cacheKey ? inFlightLoaderByKey.get(cacheKey) : undefined

    if (!activePromise) {
      const loadPromise: ReturnType<AsyncComponentLoader<Component>> = (async () => {
        if (failedCssHrefs.size > 0)
          await Promise.all([...failedCssHrefs].map(href => loadStylesheet(href, failedCssHrefs)))

        const hasDom = typeof document !== 'undefined'

        try {
          return await loader()
        }
        catch (error) {
          if (hasDom) {
            const message = error instanceof Error ? error.message : String(error)
            const match = PRELOAD_CSS_ERROR_RE.exec(message)
            const failedHrefFromError = match?.[1]?.trim() || ''

            if (failedHrefFromError) {
              let matchedErrorHrefInDom = false

              for (const link of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))) {
                if (!isSameStylesheetHref(link, failedHrefFromError))
                  continue

                matchedErrorHrefInDom = true
                if (inFlightCssLinks.has(link) || isStylesheetLinkLoaded(link))
                  continue

                const href = getLinkHref(link) || failedHrefFromError
                failedCssHrefs.add(href)
                link.remove()
              }

              if (!matchedErrorHrefInDom)
                failedCssHrefs.add(failedHrefFromError)
            }
          }

          throw error
        }
      })()

      if (cacheKey) {
        inFlightLoaderByKey.set(cacheKey, loadPromise)
        const clearInFlight = () => {
          if (inFlightLoaderByKey.get(cacheKey) === loadPromise)
            inFlightLoaderByKey.delete(cacheKey)
        }
        loadPromise.then(clearInFlight, clearInFlight)
      }

      activePromise = loadPromise
    }

    try {
      return await activePromise
    }
    finally {
      onLoadSettled?.()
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
