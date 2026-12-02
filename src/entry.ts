import { loadLegacyCustomAssets } from './utils/studio/customCode'
import { prefetchHomeRoute } from './router/prefetch'

function loadBootStylesNonBlocking(): Promise<void> {
  const preloadLinks = Array.from(
    document.head.querySelectorAll<HTMLLinkElement>('link[rel="preload"][as="style"][data-leon-boot-css="1"][href]'),
  )
  if (preloadLinks.length === 0)
    return Promise.resolve()

  return Promise.all(
    preloadLinks.map((preloadLink) => {
      const href = preloadLink.getAttribute('href')
      if (!href)
        return Promise.resolve()

      const existing = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))
        .find(el => el.getAttribute('href') === href)
      if (existing)
        return Promise.resolve()

      return new Promise<void>((resolve) => {
        const sheet = document.createElement('link')
        sheet.rel = 'stylesheet'
        sheet.media = 'print'
        sheet.href = href
        const finish = () => {
          sheet.media = 'all'
          resolve()
        }
        sheet.addEventListener('load', finish, { once: true })
        sheet.addEventListener('error', () => {
          sheet.remove()
          resolve()
        }, { once: true })
        document.head.appendChild(sheet)
      })
    }),
  ).then(() => undefined)
}

function preloadHomeNetworkAssets(): Promise<unknown> {
  const raw = document.head.querySelector<HTMLMetaElement>('meta[name="leon-home-preload"]')?.content
  if (raw) {
    const [jsPart = '', cssPart = ''] = raw.split('|')
    const js = jsPart.split(',').filter(Boolean)
    const css = cssPart.split(',').filter(Boolean)
    for (const href of js) {
      const link = document.createElement('link')
      link.rel = 'modulepreload'
      link.crossOrigin = ''
      link.href = href
      document.head.appendChild(link)
    }
    for (const href of css) {
      const link = document.createElement('link')
      link.rel = 'preload'
      link.as = 'style'
      link.href = href
      document.head.appendChild(link)
    }
    return Promise.resolve()
  }
  return import('./views/home/index.vue')
}

async function start() {
  prefetchHomeRoute(window.location, preloadHomeNetworkAssets)

  const legacyPromise = loadLegacyCustomAssets(window.location)
  await loadBootStylesNonBlocking()

  const [{ bootstrap }] = await Promise.all([import('./main'), legacyPromise])
  await bootstrap()
}

void start()
