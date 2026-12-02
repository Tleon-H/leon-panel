import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildCombinedCss,
  buildSafeModeExitUrl,
  executeCustomJsSnippets,
  isSafeModeActive,
  loadLegacyCustomAssets,
  normalizeCustomCodeConfig,
} from './customCode.ts'

test('isSafeModeActive recognizes safe=1 in both search query and hash query and builds clean exit URL', () => {
  assert.equal(isSafeModeActive({ search: '?safe=1', hash: '#/' }), true)
  assert.equal(isSafeModeActive({ search: '?foo=bar&safe=1', hash: '#/' }), true)
  assert.equal(isSafeModeActive({ search: '', hash: '#/?safe=1' }), true)
  assert.equal(isSafeModeActive({ search: '', hash: '#/login?safe=true' }), true)
  assert.equal(isSafeModeActive({ search: '?safe=0', hash: '#/' }), false)
  assert.equal(isSafeModeActive({ search: '', hash: '#/' }), false)

  assert.equal(
    buildSafeModeExitUrl({ pathname: '/', search: '?safe=1&tab=2', hash: '#/?safe=1&k=v' }),
    '/?tab=2#/?k=v',
  )
  assert.equal(
    buildSafeModeExitUrl({ pathname: '/', search: '?safe=1', hash: '#/' }),
    '/#/',
  )
})

test('safe mode and meta="none" skip legacy assets, while normal mode preloads JS in parallel and enforces CSS -> JS order', async () => {
  type MockElement = EventTarget & { href?: string; src?: string; rel?: string; as?: string }
  function createMockDoc(metaContent?: string | null) {
    const headAppended: MockElement[] = []
    const bodyAppended: MockElement[] = []
    const doc = {
      createElement: () => new EventTarget(),
      querySelector: (selector: string) => {
        if (metaContent != null && selector.includes('leon-legacy-custom'))
          return { getAttribute: () => metaContent }
        return null
      },
      head: { appendChild: (el: MockElement) => headAppended.push(el) },
      body: { appendChild: (el: MockElement) => bodyAppended.push(el) },
    } as unknown as Document
    return { doc, headAppended, bodyAppended }
  }

  // Safe mode skips even when meta declares css,js
  {
    const { doc, headAppended, bodyAppended } = createMockDoc('css,js')
    await loadLegacyCustomAssets({ search: '?safe=1' }, doc)
    await loadLegacyCustomAssets({ search: '?safe=true' }, doc)
    await loadLegacyCustomAssets({ hash: '#/?safe=1' }, doc)
    await loadLegacyCustomAssets({ hash: '#/login?safe=true' }, doc)
    assert.equal(headAppended.length, 0)
    assert.equal(bodyAppended.length, 0)
  }

  // Meta content="none" produces zero network requests
  {
    const { doc, headAppended, bodyAppended } = createMockDoc('none')
    await loadLegacyCustomAssets({ search: '' }, doc)
    assert.equal(headAppended.length, 0)
    assert.equal(bodyAppended.length, 0)
  }

  // Meta content="css" loads only CSS
  {
    const { doc, headAppended, bodyAppended } = createMockDoc('css')
    const p = loadLegacyCustomAssets({ search: '' }, doc)
    assert.equal(headAppended.length, 1)
    assert.equal(headAppended[0].rel, 'stylesheet')
    assert.equal(headAppended[0].href, '/custom/index.css')
    assert.equal(bodyAppended.length, 0)
    headAppended[0].dispatchEvent(new Event('load'))
    await p
  }

  // Meta content="js" loads only JS
  {
    const { doc, headAppended, bodyAppended } = createMockDoc('js')
    const p = loadLegacyCustomAssets({ search: '' }, doc)
    assert.equal(headAppended.length, 0)
    assert.equal(bodyAppended.length, 1)
    assert.equal(bodyAppended[0].src, '/custom/index.js')
    bodyAppended[0].dispatchEvent(new Event('load'))
    await p
  }

  // Absent meta (or "css,js"): preload script starts immediately alongside stylesheet,
  // while <script src="/custom/index.js"> waits until CSS settles!
  for (const meta of [null, 'css,js']) {
    const { doc, headAppended, bodyAppended } = createMockDoc(meta)
    let settled = false
    const pending = loadLegacyCustomAssets({ search: '' }, doc).then(() => {
      settled = true
    })

    // Preload for JS and stylesheet for CSS are both appended immediately in parallel,
    // while executable <script> is NOT appended yet.
    assert.equal(headAppended.length, 2)
    assert.equal(headAppended[0].rel, 'preload')
    assert.equal(headAppended[0].as, 'script')
    assert.equal(headAppended[0].href, '/custom/index.js')
    assert.equal(headAppended[1].rel, 'stylesheet')
    assert.equal(headAppended[1].href, '/custom/index.css')
    assert.equal(bodyAppended.length, 0)
    assert.equal(settled, false)

    // Once CSS settles, executable <script> is appended
    headAppended[1].dispatchEvent(new Event('load'))
    await Promise.resolve()
    assert.equal(bodyAppended.length, 1)
    assert.equal(bodyAppended[0].src, '/custom/index.js')
    assert.equal(settled, false)

    bodyAppended[0].dispatchEvent(new Event('load'))
    await pending
    assert.equal(settled, true)
  }
})

test('safeMode blocks both CSS generation and JS execution while normal mode executes once per snippet hash and isolates errors', () => {
  const normalized = normalizeCustomCodeConfig({
    snippets: [
      { id: 'c1', name: 'Sharp', type: 'css', enabled: true, code: '.sun-main { letter-spacing: 0.02em; }' },
      { id: 'c2', name: 'Disabled', type: 'css', enabled: false, code: 'body { display: none; }' },
      { id: 'j1', name: 'Good JS', type: 'js', enabled: true, code: 'window.__ok = 1' },
      { id: 'j2', name: 'Broken JS', type: 'js', enabled: true, code: 'throw new Error("boom")' },
    ],
  })

  // Safe mode skips everything
  assert.equal(buildCombinedCss(normalized.snippets, true), '')
  const safeSet = new Set<string>()
  const safeRuns: string[] = []
  const safeRes = executeCustomJsSnippets(normalized.snippets, true, safeSet, code => safeRuns.push(code))
  assert.equal(safeRes.executed, 0)
  assert.equal(safeRuns.length, 0)

  // Normal mode combines only enabled CSS
  const css = buildCombinedCss(normalized.snippets, false)
  assert.match(css, /Sharp/)
  assert.doesNotMatch(css, /display: none/)

  // Normal mode executes enabled JS once per hash and isolates failures
  const executedSet = new Set<string>()
  const ran: string[] = []
  const firstRun = executeCustomJsSnippets(normalized.snippets, false, executedSet, (code, name) => {
    if (name === 'Broken JS')
      throw new Error('boom')
    ran.push(code)
  })
  assert.equal(firstRun.executed, 1)
  assert.equal(firstRun.errors.length, 1)
  assert.equal(firstRun.errors[0].name, 'Broken JS')
  assert.equal(ran.length, 1)

  // Re-running with same snippets does not duplicate execution
  const secondRun = executeCustomJsSnippets(normalized.snippets, false, executedSet, code => ran.push(code))
  assert.equal(secondRun.executed, 0)
  assert.equal(ran.length, 1)
})
