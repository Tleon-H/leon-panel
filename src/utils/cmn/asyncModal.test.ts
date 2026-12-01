import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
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

function createDomStub(initialFailHrefs: Set<string>) {
  const headLinks: StubLink[] = []
  const insertedHrefs: string[] = []
  const removedHrefs: string[] = []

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
