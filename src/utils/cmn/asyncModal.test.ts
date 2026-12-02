import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createSSRApp, defineComponent, h } from 'vue'
import { renderToString } from 'vue/server-renderer'

const naiveUiEsmHook = `
import { fileURLToPath } from 'node:url';
export async function load(url, context, nextLoad) {
  if (url.endsWith('/node_modules/naive-ui/lib/index.js')) {
    const filePath = fileURLToPath(url);
    return {
      shortCircuit: true,
      format: 'module',
      source: 'import { createRequire } from "node:module"; const req = createRequire(import.meta.url); const pkg = req(' + JSON.stringify(filePath) + '); export const NButton = pkg.NButton; export default pkg;',
    };
  }
  return nextLoad(url, context);
}
`
register(`data:text/javascript,${encodeURIComponent(naiveUiEsmHook)}`)

const { defineRecoverableAsyncModal, notifyAsyncModalLoadError } = await import('./asyncModal.ts')

interface StubLink {
  rel: string
  href: string
  sheet: object | null
  listeners: Record<string, Array<() => void>>
  getAttribute: (name: string) => string | null
  addEventListener: (type: string, handler: () => void) => void
  removeEventListener: (type: string, handler: () => void) => void
  remove: () => void
  trigger: (type: 'load' | 'error') => void
}

function createDomStub(initialFailHrefs: Set<string>, delayedHrefs: Set<string> = new Set()) {
  const headLinks: StubLink[] = []
  const insertedHrefs: string[] = []
  const removedHrefs: string[] = []
  const pendingDelayedLinks: StubLink[] = []

  const makeLink = (initialHref = ''): StubLink => {
    const link: StubLink = {
      rel: '',
      href: initialHref,
      sheet: null,
      listeners: { load: [], error: [] },
      getAttribute(name: string) {
        return name === 'href' ? link.href : null
      },
      addEventListener(type: string, handler: () => void) {
        link.listeners[type] ??= []
        link.listeners[type].push(handler)
      },
      removeEventListener(type: string, handler: () => void) {
        const list = link.listeners[type]
        if (!list)
          return
        const idx = list.indexOf(handler)
        if (idx >= 0)
          list.splice(idx, 1)
      },
      remove() {
        const idx = headLinks.indexOf(link)
        if (idx >= 0)
          headLinks.splice(idx, 1)
        removedHrefs.push(link.href)
      },
      trigger(type: 'load' | 'error') {
        if (type === 'load')
          link.sheet = { cssRules: [{}] }
        for (const fn of [...(link.listeners[type] ?? [])])
          fn()
      },
    }
    return link
  }

  const documentStub = {
    createElement(tag: string) {
      assert.equal(tag, 'link')
      return makeLink()
    },
    head: {
      appendChild(link: StubLink) {
        headLinks.push(link)
        insertedHrefs.push(link.href)
        if (delayedHrefs.has(link.href)) {
          pendingDelayedLinks.push(link)
          return link
        }
        queueMicrotask(() => {
          if (initialFailHrefs.has(link.href))
            link.trigger('error')
          else
            link.trigger('load')
        })
        return link
      },
    },
    querySelectorAll(selector: string) {
      if (selector === 'link[rel="stylesheet"]')
        return headLinks.filter(link => link.rel === 'stylesheet')
      return []
    },
  }

  return {
    documentStub,
    headLinks,
    insertedHrefs,
    removedHrefs,
    pendingDelayedLinks,
    makeLink,
  }
}

test('defineRecoverableAsyncModal calls onLoadError on failure and retries on subsequent mount', async () => {
  let attempts = 0
  const errors: Error[] = []

  const AsyncModal = defineRecoverableAsyncModal({
    loader: async () => {
      attempts += 1
      if (attempts === 1)
        throw new Error('503 chunk unavailable')
      return defineComponent({
        render: () => h('div', { 'data-ok': 'true' }, 'loaded'),
      })
    },
    onLoadError: (err) => {
      errors.push(err)
    },
  })

  // First mount fails -> triggers onLoadError and renders empty fallback
  const firstHtml = await renderToString(createSSRApp({
    render: () => h(AsyncModal),
  }))
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(attempts, 1)
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /503 chunk unavailable/)
  assert.equal(firstHtml, '<!---->')

  // Second mount retries loader and renders resolved component
  const secondHtml = await renderToString(createSSRApp({
    render: () => h(AsyncModal),
  }))
  assert.equal(attempts, 2)
  assert.equal(errors.length, 1)
  assert.match(secondHtml, /data-ok="true"/)
  assert.match(secondHtml, /loaded/)
})

test('defineRecoverableAsyncModal cleans up failed Vite CSS links and preloads recovered stylesheets before reopening', async () => {
  const failHrefs = new Set(['/assets/AsyncModal-broken.css'])
  const dom = createDomStub(failHrefs)
  const originalDocument = (globalThis as { document?: unknown }).document
  ;(globalThis as { document?: unknown }).document = dom.documentStub

  try {
    const events: string[] = []
    const errors: Error[] = []
    let loaderCalls = 0
    let viteSeenBrokenCss = false

    const AsyncModal = defineRecoverableAsyncModal({
      loader: async () => {
        loaderCalls += 1
        events.push(`loader:${loaderCalls}`)

        // Sibling stylesheet that already loaded fine must not be removed
        const okLink = dom.makeLink('/assets/AsyncModal-ok.css')
        okLink.rel = 'stylesheet'
        okLink.sheet = { cssRules: [{}] }
        dom.headLinks.push(okLink)

        // Simulate Vite 4.2 __vitePreload: inserts <link>, marks seen, skips on retry
        // Chromium attaches an empty CSSStyleSheet (cssRules: []) even on HTTP 503 error.
        if (!viteSeenBrokenCss) {
          viteSeenBrokenCss = true
          const deadLink = dom.makeLink('/assets/AsyncModal-broken.css')
          deadLink.rel = 'stylesheet'
          deadLink.sheet = { cssRules: [] }
          dom.headLinks.push(deadLink)
          throw new Error('Unable to preload CSS for /assets/AsyncModal-broken.css')
        }

        // Verify recovered stylesheet is already inserted and loaded before baseModule runs
        const recovered = dom.headLinks.find(
          link => link.href === '/assets/AsyncModal-broken.css' && link.sheet != null,
        )
        assert.ok(recovered, 'recovered stylesheet should be loaded before component resolves')

        return defineComponent({
          render: () => h('div', { 'data-css-recovered': 'true' }, 'styled-modal'),
        })
      },
      onLoadError: (err) => {
        errors.push(err)
      },
    })

    // 1. First open fails on 503 CSS -> dead <link> removed, ok <link> preserved
    const firstHtml = await renderToString(createSSRApp({
      render: () => h(AsyncModal),
    }))
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(firstHtml, '<!---->')
    assert.equal(loaderCalls, 1)
    assert.equal(errors.length, 1)
    assert.match(errors[0].message, /Unable to preload CSS for \/assets\/AsyncModal-broken\.css/)
    assert.deepEqual(dom.removedHrefs, ['/assets/AsyncModal-broken.css'])
    assert.ok(dom.headLinks.some(link => link.href === '/assets/AsyncModal-ok.css'))
    assert.ok(!dom.headLinks.some(link => link.href === '/assets/AsyncModal-broken.css'))

    // 2. Second open while CSS is still 503 -> rejects during CSS pre-flight without calling component loader
    const secondHtml = await renderToString(createSSRApp({
      render: () => h(AsyncModal),
    }))
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(secondHtml, '<!---->')
    assert.equal(loaderCalls, 1)
    assert.equal(errors.length, 2)
    assert.equal(dom.insertedHrefs.length, 1)
    assert.ok(!dom.headLinks.some(link => link.href === '/assets/AsyncModal-broken.css'))

    // 3. CSS recovers to 200 -> pre-flight loads <link>, removes from pending set, then invokes loader
    failHrefs.delete('/assets/AsyncModal-broken.css')
    const thirdHtml = await renderToString(createSSRApp({
      render: () => h(AsyncModal),
    }))
    assert.equal(loaderCalls, 2)
    assert.equal(errors.length, 2)
    assert.equal(dom.insertedHrefs.length, 2)
    assert.ok(dom.headLinks.some(link => link.href === '/assets/AsyncModal-broken.css' && link.sheet != null))
    assert.match(thirdHtml, /data-css-recovered="true"/)
    assert.match(thirdHtml, /styled-modal/)
  }
  finally {
    if (originalDocument === undefined)
      delete (globalThis as { document?: unknown }).document
    else
      (globalThis as { document?: unknown }).document = originalDocument
  }
})

test('notifyAsyncModalLoadError renders message with click-only refresh button and never auto-reloads', async () => {
  let reloadCalls = 0
  const originalWindow = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = {
    location: {
      reload() {
        reloadCalls += 1
      },
    },
  }

  try {
    let capturedRender: (() => unknown) | undefined
    let capturedOptions: Record<string, unknown> | undefined

    const fakeMessageApi = {
      error(content: string | (() => unknown), options?: Record<string, unknown>) {
        capturedRender = typeof content === 'function' ? content : () => content
        capturedOptions = options
        return { destroy() {} }
      },
    }

    notifyAsyncModalLoadError(fakeMessageApi as never, 'Network error, please try again later', 'Refresh')

    assert.equal(reloadCalls, 0)
    assert.deepEqual(capturedOptions, { duration: 8000, closable: true })
    assert.equal(typeof capturedRender, 'function')

    const vnode = capturedRender!() as { children?: Array<{ props?: Record<string, unknown> }> }
    const html = await renderToString(createSSRApp({
      render: () => vnode as never,
    }))
    assert.match(html, /Network error, please try again later/)
    assert.match(html, /data-testid="async-modal-refresh-btn"/)
    assert.match(html, /Refresh/)
    assert.equal(reloadCalls, 0)

    const refreshBtnVNode = Array.isArray(vnode.children) ? vnode.children[1] : undefined
    assert.equal(typeof refreshBtnVNode?.props?.onClick, 'function')
    ;(refreshBtnVNode!.props!.onClick as () => void)()
    assert.equal(reloadCalls, 1)
  }
  finally {
    if (originalWindow === undefined)
      delete (globalThis as { window?: unknown }).window
    else
      (globalThis as { window?: unknown }).window = originalWindow
  }
})

test('defineRecoverableAsyncModal isolates failed CSS state by cacheKey while sharing recovery for matching cacheKey', async () => {
  const failHrefs = new Set(['/assets/OwnGallery-iso.css'])
  const dom = createDomStub(failHrefs)
  const originalDocument = (globalThis as { document?: unknown }).document
  ;(globalThis as { document?: unknown }).document = dom.documentStub

  try {
    const ownErrors: Error[] = []
    const sharedOwnErrors: Error[] = []
    const appStarterErrors: Error[] = []
    const unkeyedErrors: Error[] = []

    const OwnGalleryFromStyle = defineRecoverableAsyncModal({
      cacheKey: 'OwnGallery-iso',
      loader: async () => {
        const deadLink = dom.makeLink('/assets/OwnGallery-iso.css')
        deadLink.rel = 'stylesheet'
        deadLink.sheet = { cssRules: [] }
        dom.headLinks.push(deadLink)
        throw new Error('Unable to preload CSS for /assets/OwnGallery-iso.css')
      },
      onLoadError: err => ownErrors.push(err),
    })

    const OwnGalleryFromIconEditor = defineRecoverableAsyncModal({
      cacheKey: 'OwnGallery-iso',
      loader: async () => {
        const recovered = dom.headLinks.find(
          link => link.href === '/assets/OwnGallery-iso.css' && link.sheet != null,
        )
        assert.ok(recovered, 'shared cacheKey should preload recovered CSS before resolving')
        return defineComponent({
          render: () => h('div', { 'data-own-shared': 'true' }, 'own-shared'),
        })
      },
      onLoadError: err => sharedOwnErrors.push(err),
    })

    const AppStarterModal = defineRecoverableAsyncModal({
      cacheKey: 'AppStarter-iso',
      loader: async () => defineComponent({
        render: () => h('div', { 'data-app-starter': 'true' }, 'app-starter'),
      }),
      onLoadError: err => appStarterErrors.push(err),
    })

    const UnkeyedModal = defineRecoverableAsyncModal({
      loader: async () => defineComponent({
        render: () => h('div', { 'data-unkeyed': 'true' }, 'unkeyed'),
      }),
      onLoadError: err => unkeyedErrors.push(err),
    })

    // 1. OwnGallery CSS 503 failure stays isolated while OwnGallery remains 503
    const ownFailHtml = await renderToString(createSSRApp({ render: () => h(OwnGalleryFromStyle) }))
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(ownFailHtml, '<!---->')
    assert.equal(ownErrors.length, 1)

    // 2. AppStarter and unkeyed modal open cleanly without requesting OwnGallery's failed CSS
    const appStarterHtml = await renderToString(createSSRApp({ render: () => h(AppStarterModal) }))
    const unkeyedHtml = await renderToString(createSSRApp({ render: () => h(UnkeyedModal) }))
    assert.match(appStarterHtml, /data-app-starter="true"/)
    assert.match(unkeyedHtml, /data-unkeyed="true"/)
    assert.equal(appStarterErrors.length, 0)
    assert.equal(unkeyedErrors.length, 0)
    assert.deepEqual(dom.insertedHrefs, [])

    // 3. OwnGallery CSS recovers -> another caller with matching cacheKey recovers it and mounts
    failHrefs.delete('/assets/OwnGallery-iso.css')
    const sharedOwnHtml = await renderToString(createSSRApp({ render: () => h(OwnGalleryFromIconEditor) }))
    assert.equal(sharedOwnErrors.length, 0)
    assert.deepEqual(dom.insertedHrefs, ['/assets/OwnGallery-iso.css'])
    assert.match(sharedOwnHtml, /data-own-shared="true"/)
  }
  finally {
    if (originalDocument === undefined)
      delete (globalThis as { document?: unknown }).document
    else
      (globalThis as { document?: unknown }).document = originalDocument
  }
})

test('defineRecoverableAsyncModal preserves in-flight stylesheet links during overlapping recoveries and concurrent modal opens', async () => {
  const failHrefs = new Set(['/assets/AppStarter-overlap.css'])
  const delayedHrefs = new Set<string>()
  const dom = createDomStub(failHrefs, delayedHrefs)
  const originalDocument = (globalThis as { document?: unknown }).document
  ;(globalThis as { document?: unknown }).document = dom.documentStub

  try {
    const appStarterErrors: Error[] = []
    const editItemErrors: Error[] = []
    let appStarterAttempts = 0

    const AppStarter = defineRecoverableAsyncModal({
      cacheKey: 'AppStarter-overlap',
      loader: async () => {
        appStarterAttempts += 1
        if (appStarterAttempts === 1) {
          const deadLink = dom.makeLink('/assets/AppStarter-overlap.css')
          deadLink.rel = 'stylesheet'
          deadLink.sheet = { cssRules: [] }
          dom.headLinks.push(deadLink)
          throw new Error('Unable to preload CSS for /assets/AppStarter-overlap.css')
        }
        const loaded = dom.headLinks.find(
          link => link.href === '/assets/AppStarter-overlap.css' && link.sheet != null,
        )
        assert.ok(loaded, 'AppStarter stylesheet must be loaded before resolving')
        return defineComponent({
          render: () => h('div', { 'data-app-overlap': 'true' }, 'app-ok'),
        })
      },
      onLoadError: err => appStarterErrors.push(err),
    })

    const EditItem = defineRecoverableAsyncModal({
      cacheKey: 'EditItem-overlap',
      loader: async () => {
        const okLink = dom.makeLink('/assets/EditItem-overlap.css')
        okLink.rel = 'stylesheet'
        okLink.sheet = { cssRules: [{}] }
        dom.headLinks.push(okLink)
        return defineComponent({
          render: () => h('div', { 'data-edit-overlap': 'true' }, 'edit-ok'),
        })
      },
      onLoadError: err => editItemErrors.push(err),
    })

    // 1. Initial AppStarter CSS 503 failure
    const failHtml = await renderToString(createSSRApp({ render: () => h(AppStarter) }))
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(failHtml, '<!---->')
    assert.equal(appStarterErrors.length, 1)
    assert.deepEqual(dom.removedHrefs, ['/assets/AppStarter-overlap.css'])

    // 2. Reopen AppStarter with delayed CSS 200, then overlap a second AppStarter open and an EditItem open
    failHrefs.delete('/assets/AppStarter-overlap.css')
    delayedHrefs.add('/assets/AppStarter-overlap.css')

    const firstRecoveryPromise = renderToString(createSSRApp({ render: () => h(AppStarter) }))
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(dom.pendingDelayedLinks.length, 1)
    const inFlightLink = dom.pendingDelayedLinks[0]

    const overlappingRecoveryPromise = renderToString(createSSRApp({ render: () => h(AppStarter) }))
    const concurrentEditItemHtml = await renderToString(createSSRApp({ render: () => h(EditItem) }))

    assert.match(concurrentEditItemHtml, /data-edit-overlap="true"/)
    assert.equal(editItemErrors.length, 0)
    // In-flight <link> was neither duplicated nor removed while overlapping call arrived
    assert.equal(dom.insertedHrefs.length, 1)
    assert.deepEqual(dom.removedHrefs, ['/assets/AppStarter-overlap.css'])
    assert.ok(dom.headLinks.includes(inFlightLink))

    // 3. Finish delayed stylesheet load -> both overlapping AppStarter opens resolve and render
    inFlightLink.trigger('load')
    const [firstRecoveredHtml, secondRecoveredHtml] = await Promise.all([
      firstRecoveryPromise,
      overlappingRecoveryPromise,
    ])
    assert.match(firstRecoveredHtml, /data-app-overlap="true"/)
    assert.match(secondRecoveredHtml, /data-app-overlap="true"/)
    assert.equal(appStarterErrors.length, 1)
    assert.deepEqual(dom.removedHrefs, ['/assets/AppStarter-overlap.css'])
  }
  finally {
    if (originalDocument === undefined)
      delete (globalThis as { document?: unknown }).document
    else
      (globalThis as { document?: unknown }).document = originalDocument
  }
})

test('AppLoader uses defineRecoverableAsyncModal with targetName cacheKey and notifyAsyncModalLoadError', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
  const appLoaderSource = readFileSync(join(root, 'src/components/common/AppLoader/index.vue'), 'utf8')
  const styleSource = readFileSync(join(root, 'src/components/apps/Style/index.vue'), 'utf8')
  const iconEditorSource = readFileSync(join(root, 'src/views/home/components/EditItem/IconEditor.vue'), 'utf8')

  assert.doesNotMatch(appLoaderSource, /\bdefineAsyncComponent\b/)
  assert.match(appLoaderSource, /defineRecoverableAsyncModal\s*\(\s*\{[\s\S]*?cacheKey:\s*targetName\b/)
  assert.match(appLoaderSource, /onLoadSettled:\s*\(\)\s*=>\s*\{[\s\S]*?loading\.value\s*=\s*false/)
  assert.match(appLoaderSource, /notifyAsyncModalLoadError\s*\(/)
  assert.match(styleSource, /cacheKey:\s*'PublicGallery'/)
  assert.match(iconEditorSource, /cacheKey:\s*'PublicGallery'/)
})

test('shared PublicGallery cacheKey recovers CSS bidirectionally between sidebar AppLoader and IconEditor callers', async () => {
  const scenarios = [
    { name: 'AppLoader -> IconEditor', cacheKey: 'PublicGallery-bidir-a', cssHref: '/assets/PublicGallery-bidir-a.css' },
    { name: 'IconEditor -> AppLoader', cacheKey: 'PublicGallery-bidir-b', cssHref: '/assets/PublicGallery-bidir-b.css' },
  ]

  for (const scenario of scenarios) {
    const failHrefs = new Set([scenario.cssHref])
    const dom = createDomStub(failHrefs)
    const originalDocument = (globalThis as { document?: unknown }).document
    ;(globalThis as { document?: unknown }).document = dom.documentStub

    try {
      const firstErrors: Error[] = []
      const secondErrors: Error[] = []

      const FirstEntry = defineRecoverableAsyncModal({
        cacheKey: scenario.cacheKey,
        loader: async () => {
          const deadLink = dom.makeLink(scenario.cssHref)
          deadLink.rel = 'stylesheet'
          deadLink.sheet = { cssRules: [] }
          dom.headLinks.push(deadLink)
          throw new Error(`Unable to preload CSS for ${scenario.cssHref}`)
        },
        onLoadError: err => firstErrors.push(err),
      })

      const SecondEntry = defineRecoverableAsyncModal({
        cacheKey: scenario.cacheKey,
        loader: async () => {
          const loaded = dom.headLinks.find(link => link.href === scenario.cssHref && link.sheet != null)
          assert.ok(loaded, `${scenario.name}: second entry must preload CSS before resolving`)
          return defineComponent({
            render: () => h('div', { 'data-bidir-ok': scenario.name }, 'recovered'),
          })
        },
        onLoadError: err => secondErrors.push(err),
      })

      const failHtml = await renderToString(createSSRApp({ render: () => h(FirstEntry) }))
      await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(failHtml, '<!---->')
      assert.equal(firstErrors.length, 1)
      assert.deepEqual(dom.removedHrefs, [scenario.cssHref])

      failHrefs.delete(scenario.cssHref)
      const okHtml = await renderToString(createSSRApp({ render: () => h(SecondEntry) }))
      assert.equal(secondErrors.length, 0)
      assert.deepEqual(dom.insertedHrefs, [scenario.cssHref])
      assert.match(okHtml, /data-bidir-ok/)
    }
    finally {
      if (originalDocument === undefined)
        delete (globalThis as { document?: unknown }).document
      else
        (globalThis as { document?: unknown }).document = originalDocument
    }
  }
})

test('shared cacheKey deduplicates in-flight initial loads so delayed CSS 503 fails both callers and recovers cleanly on retry', async () => {
  const cssHref = '/assets/PublicGallery-inflight-race.css'
  const failHrefs = new Set([cssHref])
  const dom = createDomStub(failHrefs)
  const originalDocument = (globalThis as { document?: unknown }).document
  ;(globalThis as { document?: unknown }).document = dom.documentStub

  try {
    let rejectFirstCss!: (err: Error) => void
    const firstCssPending = new Promise<never>((_resolve, reject) => {
      rejectFirstCss = reject
    })

    let entryACalls = 0
    let entryBCalls = 0
    const entryAErrors: Error[] = []
    const entryBErrors: Error[] = []

    const EntryA = defineRecoverableAsyncModal({
      cacheKey: 'PublicGallery-inflight-race',
      loader: async () => {
        entryACalls += 1
        const deadLink = dom.makeLink(cssHref)
        deadLink.rel = 'stylesheet'
        deadLink.sheet = { cssRules: [] }
        dom.headLinks.push(deadLink)
        return await firstCssPending
      },
      onLoadError: err => entryAErrors.push(err),
    })

    const EntryB = defineRecoverableAsyncModal({
      cacheKey: 'PublicGallery-inflight-race',
      loader: async () => {
        entryBCalls += 1
        const loaded = dom.headLinks.find(link => link.href === cssHref && link.sheet != null)
        assert.ok(loaded, 'EntryB retry must preload recovered CSS before resolving')
        return defineComponent({
          render: () => h('div', { 'data-entry-b-recovered': 'true' }, 'entry-b-ok'),
        })
      },
      onLoadError: err => entryBErrors.push(err),
    })

    // 1. EntryA starts first CSS load (slow 503); before it settles, EntryB opens with the same cacheKey
    const entryAPromise = renderToString(createSSRApp({ render: () => h(EntryA) }))
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(entryACalls, 1)

    const entryBPromise = renderToString(createSSRApp({ render: () => h(EntryB) }))
    await new Promise(resolve => setTimeout(resolve, 10))
    // EntryB must reuse EntryA's in-flight promise instead of calling its own raw loader prematurely
    assert.equal(entryBCalls, 0)

    // 2. EntryA's delayed CSS returns 503 -> both EntryA and EntryB fail cleanly and record failed CSS
    rejectFirstCss(new Error(`Unable to preload CSS for ${cssHref}`))
    const [entryAHtml, entryBHtml] = await Promise.all([entryAPromise, entryBPromise])
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(entryAHtml, '<!---->')
    assert.equal(entryBHtml, '<!---->')
    assert.equal(entryAErrors.length, 1)
    assert.equal(entryBErrors.length, 1)
    assert.deepEqual(dom.removedHrefs, [cssHref])

    // 3. CSS recovers to 200 -> reopening via EntryB alone preloads CSS and renders styled component
    failHrefs.delete(cssHref)
    const entryBRecoveredHtml = await renderToString(createSSRApp({ render: () => h(EntryB) }))
    assert.equal(entryBCalls, 1)
    assert.equal(entryBErrors.length, 1)
    assert.deepEqual(dom.insertedHrefs, [cssHref])
    assert.match(entryBRecoveredHtml, /data-entry-b-recovered="true"/)
    assert.match(entryBRecoveredHtml, /entry-b-ok/)
  }
  finally {
    if (originalDocument === undefined)
      delete (globalThis as { document?: unknown }).document
    else
      (globalThis as { document?: unknown }).document = originalDocument
  }
})

test('shared cacheKey invokes onLoadSettled on secondary callers reusing an in-flight successful load', async () => {
  let resolveEntryA!: (comp: ReturnType<typeof defineComponent>) => void
  const entryAPending = new Promise<ReturnType<typeof defineComponent>>((resolve) => {
    resolveEntryA = resolve
  })

  let entryACalls = 0
  let entryBCalls = 0
  let entryALoading = true
  let entryBLoading = true
  let entryASettledCalls = 0
  let entryBSettledCalls = 0
  const errors: Error[] = []

  const IconEditorEntry = defineRecoverableAsyncModal({
    cacheKey: 'PublicGallery-settled-test',
    loader: async () => {
      entryACalls += 1
      return await entryAPending
    },
    onLoadSettled: () => {
      entryASettledCalls += 1
      entryALoading = false
    },
    onLoadError: err => errors.push(err),
  })

  const AppLoaderEntry = defineRecoverableAsyncModal({
    cacheKey: 'PublicGallery-settled-test',
    loader: async () => {
      entryBCalls += 1
      return defineComponent({
        render: () => h('div', 'should-not-run'),
      })
    },
    onLoadSettled: () => {
      entryBSettledCalls += 1
      entryBLoading = false
    },
    onLoadError: err => errors.push(err),
  })

  const iconEditorPromise = renderToString(createSSRApp({ render: () => h(IconEditorEntry) }))
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(entryACalls, 1)
  assert.equal(entryALoading, true)

  // Secondary caller (AppLoader) mounts while EntryA is still pending -> skips own loader
  const appLoaderPromise = renderToString(createSSRApp({ render: () => h(AppLoaderEntry) }))
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(entryBCalls, 0)
  assert.equal(entryBLoading, true)
  assert.equal(entryBSettledCalls, 0)

  // Resolve shared load -> BOTH onLoadSettled callbacks run and clear loading state
  resolveEntryA(defineComponent({
    render: () => h('div', { 'data-shared-settled': 'true' }, 'gallery-ready'),
  }))
  const [htmlA, htmlB] = await Promise.all([iconEditorPromise, appLoaderPromise])
  assert.match(htmlA, /data-shared-settled="true"/)
  assert.match(htmlB, /data-shared-settled="true"/)
  assert.equal(entryBCalls, 0)
  assert.equal(entryALoading, false)
  assert.equal(entryBLoading, false)
  assert.equal(entryASettledCalls, 1)
  assert.equal(entryBSettledCalls, 1)
  assert.equal(errors.length, 0)
})
