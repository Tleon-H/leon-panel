import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import type { TestContext } from 'node:test'
import { canUseLens, loadLens } from './clearLens.ts'
import { createLensPool } from './clearLensPool.ts'
import type { LensTarget } from './clearLensPool.ts'
import { observeGlassScroll } from './clearScroll.ts'

function stub(t: TestContext, name: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, value })
  t.after(() => {
    if (previous)
      Object.defineProperty(globalThis, name, previous)
    else
      Reflect.deleteProperty(globalThis, name)
  })
}

test('refraction requires both SVG primitives, observers, URL syntax and independent layers', (t) => {
  const capabilities = {
    IntersectionObserver: class {},
    ResizeObserver: class {},
    MutationObserver: class {},
    SVGFEDisplacementMapElement: class {},
    SVGFEImageElement: class {},
    CSS: { supports: () => true },
  }
  const env = { ...capabilities }
  stub(t, 'window', env)
  assert.ok(canUseLens())
  for (const name of Object.keys(capabilities)) {
    Reflect.deleteProperty(env, name)
    assert.equal(canUseLens(), false, name)
    Object.assign(env, capabilities)
  }
  for (const feature of ['backdrop-filter', 'selector(:has(> span))']) {
    env.CSS = { supports: (...args: string[]) => args[0] !== feature }
    assert.equal(canUseLens(), false, feature)
  }
})

test('invalid PNG, unusable canvas, blocked or mismatched images leave CSS glass available', async (t) => {
  const texture = 'data:image/png;base64,fixture'
  let failure = ''
  const canvas = {
    getContext() {
      if (failure === 'context')
        return null
      return {
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData() {
          if (failure === 'write')
            throw new Error('canvas disabled')
        },
      }
    },
    toDataURL() {
      if (failure === 'encode')
        throw new Error('unable to export')
      return failure === 'empty' ? 'data:,' : texture
    },
  }
  stub(t, 'document', { createElement: () => canvas })
  stub(t, 'Image', class {
    src = ''
    naturalWidth = failure === 'size' ? 1 : 18
    naturalHeight = 16
    async decode() {
      if (failure === 'policy')
        throw new Error('blocked')
      assert.equal(this.src, texture)
    }
  })
  const load = () => loadLens(18, 16, 6, 'card', false)
  for (failure of ['context', 'write', 'encode', 'empty', 'policy', 'size'])
    assert.equal(await load(), undefined, failure)
  failure = ''
  assert.equal(await load(), texture)
})

function fixture() {
  const targets = new Map<number, LensTarget>()
  const filters = new Map<string, string>()
  return { targets, filters, ...createLensPool(targets, filters) }
}

test('equal geometry shares pending and ready maps until the last target leaves', async () => {
  const pool = fixture()
  let calls = 0
  const load = async () => String(++calls)
  for (let i = 0; i < 100; i++)
    pool.assign(i, 'card', load)
  assert.equal(pool.filters.size, 0)
  await Promise.resolve()
  assert.equal(pool.filters.get('card'), '1')
  pool.assign(99, 'card', load)
  assert.equal(calls, 1)
  for (let i = 0; i < 99; i++)
    pool.release(i)
  assert.equal(pool.filters.size, 1)
  pool.release(99)
  assert.equal(pool.filters.size, 0)
  assert.equal(pool.targets.size, 0)
})

test('late decodes cannot restore old filters after resize, reuse or unmount', async () => {
  const pool = fixture()
  const old = Promise.withResolvers<string>()
  pool.assign(0, 'card', () => old.promise)
  pool.assign(0, 'tile', async () => 'tile')
  pool.assign(1, 'card', async () => 'new')
  await Promise.resolve()
  old.resolve('old')
  await old.promise
  assert.equal(pool.filters.get('card'), 'new')
  assert.equal(pool.filters.get('tile'), 'tile')
  pool.assign(2, 'search', async () => 'detached')
  pool.clear()
  await Promise.resolve()
  assert.equal(pool.filters.size, 0)
  assert.equal(pool.targets.size, 0)
})

test('capacity includes pending keys and a failed group can recover without disturbing others', async () => {
  const pool = fixture()
  for (let i = 0; i < 33; i++)
    pool.assign(i, String(i), async () => i ? 'ok' : undefined)
  assert.equal(pool.targets.size, 32)
  assert.ok(!pool.targets.has(32))
  await Promise.resolve()
  assert.ok(!pool.targets.has(0))
  assert.equal(pool.filters.size, 31)
  pool.assign(0, '0', async () => 'recovered')
  pool.assign(33, '1', async () => 'duplicate')
  await Promise.resolve()
  assert.equal(pool.filters.size, 32)
  assert.equal(pool.filters.get('0'), 'recovered')
  assert.equal(pool.filters.get('1'), 'ok')
})

test('the blur does not depend on SVG or replace foreground and hover pseudo-elements', () => {
  const component = (name: string) => readFileSync(new URL(`../../views/home/components/${name}`, import.meta.url), 'utf8')
  const vue = component('ClearGlass.vue')
  const css = component('clearOptics.css')
  assert.match(vue, /<Teleport[^>]+:to="target"/)
  assert.match(vue, /class="leon-clear-optics" aria-hidden="true"/)
  assert.doesNotMatch(vue, /feGaussianBlur/)
  assert.match(css, /\.leon-clear-optics::before\s*\{\s*backdrop-filter: var\(--clear-lens\);/)
  assert.match(css, /\.leon-clear-optics::after\s*\{\s*backdrop-filter: var\(--clear-frost\);/)
  assert.match(css, /:not\(\.leon-clear-solid\)[^{]*:not\(\.leon-card-custom-bg, \.leon-small-tile-fullbleed, \.leon-edit-card-shell \*\)/)
  assert.match(css, /\.leon-clear-optics\s*\{[^}]*pointer-events: none/)
})

function scrollFixture(t: TestContext) {
  let frame: FrameRequestCallback | undefined
  const classes = new Set<string>()
  const scroll = Object.assign(new EventTarget(), {
    classList: {
      add: (name: string) => classes.add(name),
      remove: (name: string) => classes.delete(name),
    },
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  stub(t, 'window', {
    setTimeout,
    clearTimeout,
    requestAnimationFrame(callback: FrameRequestCallback) {
      assert.equal(frame, undefined)
      frame = callback
      return 1
    },
    cancelAnimationFrame() {
      frame = undefined
    },
  })
  const stop = observeGlassScroll(scroll as unknown as HTMLElement)
  function move() {
    scroll.dispatchEvent(new Event('scroll'))
  }
  function tick(now: number, moving = true) {
    if (moving)
      move()
    const sample = frame
    frame = undefined
    sample?.(now)
  }
  return { stop, move, tick, pending: () => Boolean(frame), lighter: () => classes.has('leon-clear-scrolling') }
}

test('fast, sparse and interrupted scrolling retain refraction without idle frames', (t) => {
  const s = scrollFixture(t)
  assert.ok(!s.pending())
  for (const now of [1, 17, 34, 85, 155, 170, 225, 300, 800]) {
    s.move()
    s.tick(now)
    assert.ok(!s.lighter())
  }
  s.tick(850, false)
  assert.ok(!s.pending())
  for (const now of [900, 950, 1000])
    s.tick(now)
  assert.ok(!s.lighter())
  s.stop()
  s.move()
  assert.ok(!s.pending())
})

test('sustained slow frames switch once, restore after the last move and clean up on unmount', (t) => {
  const s = scrollFixture(t)
  for (const now of [1, 65, 125, 190])
    s.tick(now)
  assert.ok(s.lighter())
  assert.ok(!s.pending())
  t.mock.timers.tick(200)
  s.move()
  t.mock.timers.tick(200)
  assert.ok(s.lighter())
  t.mock.timers.tick(40)
  assert.ok(s.pending())
  s.move()
  assert.ok(!s.pending())
  assert.ok(s.lighter())
  t.mock.timers.tick(240)
  s.tick(760, false)
  assert.ok(!s.lighter())
  for (const now of [800, 860, 920, 980])
    s.tick(now)
  assert.ok(s.lighter())
  s.stop()
  t.mock.timers.tick(500)
  assert.ok(!s.lighter())
  assert.ok(!s.pending())
})
