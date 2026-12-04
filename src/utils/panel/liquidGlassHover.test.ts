import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  bindLiquidGlassHover,
  computeLiquidAngleDeg,
  computeLiquidTargetFromRect,
  formatLiquidCssVars,
  isFineHoverPointer,
  isLiquidHoverEnabled,
  stepLiquidDamping,
} from './liquidGlassHover.ts'

function readRepoFile(relPath: string): string {
  const filePath = fileURLToPath(new URL(`../../../${relPath}`, import.meta.url))
  return readFileSync(filePath, 'utf8')
}

test('computeLiquidTargetFromRect clamps bounds and computeLiquidAngleDeg tracks perimeter angles', () => {
  const rect = { left: 100, top: 200, width: 200, height: 100 }
  assert.deepEqual(computeLiquidTargetFromRect(200, 250, rect), { x: 0.5, y: 0.5 })
  assert.deepEqual(computeLiquidTargetFromRect(0, 50, rect), { x: 0, y: 0 })
  assert.deepEqual(computeLiquidTargetFromRect(999, 999, rect), { x: 1, y: 1 })
  assert.deepEqual(computeLiquidTargetFromRect(10, 10, { left: 0, top: 0, width: 0, height: 0 }), { x: 1, y: 1 })

  assert.equal(computeLiquidAngleDeg(0.5, 0.5), 135)
  assert.equal(computeLiquidAngleDeg(0, 0), 135)
  assert.equal(computeLiquidAngleDeg(0.5, 0), 180)
  assert.equal(computeLiquidAngleDeg(1, 0), 225)
  assert.equal(computeLiquidAngleDeg(0.5, 1), 0)
})

test('stepLiquidDamping interpolates smoothly and settles cleanly after leave', () => {
  const state = {
    hovering: true,
    targetX: 0.85,
    targetY: 0.2,
    currentX: 0.5,
    currentY: 0.5,
    enterX: 0.85,
    enterY: 0.2,
    intensity: 0,
  }

  const activeWhileHovering = stepLiquidDamping(state, 0.016)
  assert.equal(activeWhileHovering, true)
  assert.ok(state.currentX > 0.5 && state.currentX < 0.85)
  assert.ok(state.currentY < 0.5 && state.currentY > 0.2)
  assert.ok(state.intensity > 0 && state.intensity < 1)

  const vars = formatLiquidCssVars({
    ...state,
    currentX: 0.8,
    currentY: 0.25,
    intensity: 1,
  })
  assert.equal(vars['--lp-mx'], '80.00%')
  assert.equal(vars['--lp-my'], '25.00%')
  assert.equal(vars['--lp-cx'], '20.00%')
  assert.equal(vars['--lp-cy'], '75.00%')
  assert.equal(vars['--lp-intensity'], '1.000')

  state.hovering = false
  state.targetX = 0.5
  state.targetY = 0.5
  let settled = false
  for (let i = 0; i < 60; i++) {
    if (!stepLiquidDamping(state, 0.032)) {
      settled = true
      break
    }
  }
  assert.equal(settled, true)
  assert.equal(state.intensity, 0)
})

test('isFineHoverPointer and isLiquidHoverEnabled enforce device, surface, and reduced-motion guards', () => {
  const fineMouseWin = {
    matchMedia: (query: string) => ({ matches: query.includes('hover: hover') }),
  } as unknown as Window
  const touchWin = {
    matchMedia: () => ({ matches: false }),
  } as unknown as Window
  const reducedMotionWin = {
    matchMedia: (query: string) => ({ matches: query.includes('prefers-reduced-motion: reduce') }),
  } as unknown as Window

  assert.equal(isFineHoverPointer({ pointerType: 'touch' }, fineMouseWin), false)
  assert.equal(isFineHoverPointer({ pointerType: 'mouse' }, fineMouseWin), true)
  assert.equal(isFineHoverPointer({ pointerType: 'mouse' }, touchWin), false)

  const makeDoc = (surfaceKind: string, reduceMotion: string) => ({
    documentElement: {
      getAttribute(name: string) {
        if (name === 'data-leon-surface-kind')
          return surfaceKind
        if (name === 'data-leon-reduce-motion')
          return reduceMotion
        return null
      },
    },
  }) as unknown as Document

  assert.equal(isLiquidHoverEnabled(makeDoc('liquid-glass', 'false'), fineMouseWin), true)
  assert.equal(isLiquidHoverEnabled(makeDoc('default', 'false'), fineMouseWin), false)
  assert.equal(isLiquidHoverEnabled(makeDoc('liquid-glass', 'true'), fineMouseWin), false)
  assert.equal(isLiquidHoverEnabled(makeDoc('liquid-glass', 'false'), reducedMotionWin), false)
})

test('bindLiquidGlassHover manages pointer events, alternates meniscus wave phase, and cleans up rAF on dispose', () => {
  const g = globalThis as Record<string, unknown>
  const prevDoc = g.document
  const prevWin = g.window
  const prevRaf = g.requestAnimationFrame
  const prevCancelRaf = g.cancelAnimationFrame

  const listeners = new Map<string, Set<(e: PointerEvent) => void>>()
  const attrs = new Map<string, string>()
  const styles = new Map<string, string>()
  const classSet = new Set<string>()
  const scheduled = new Map<number, FrameRequestCallback>()
  let nextRafId = 1
  const cancelledIds: number[] = []

  g.document = {
    documentElement: {
      getAttribute(name: string) {
        if (name === 'data-leon-surface-kind')
          return 'liquid-glass'
        if (name === 'data-leon-reduce-motion')
          return 'false'
        return null
      },
    },
  }
  g.window = {
    matchMedia: (query: string) => ({ matches: query.includes('hover: hover') }),
  }
  g.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = nextRafId++
    scheduled.set(id, cb)
    return id
  }
  g.cancelAnimationFrame = (id: number) => {
    cancelledIds.push(id)
    scheduled.delete(id)
  }

  try {
    const mockEl = {
      isConnected: true,
      classList: {
        add(name: string) { classSet.add(name) },
        remove(name: string) { classSet.delete(name) },
        contains(name: string) { return classSet.has(name) },
      },
      style: {
        setProperty(k: string, v: string) { styles.set(k, v) },
        removeProperty(k: string) { styles.delete(k) },
      },
      setAttribute(k: string, v: string) { attrs.set(k, v) },
      removeAttribute(k: string) { attrs.delete(k) },
      closest() { return null },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 200, height: 100 }
      },
      addEventListener(type: string, fn: (e: PointerEvent) => void) {
        if (!listeners.has(type))
          listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener(type: string, fn: (e: PointerEvent) => void) {
        listeners.get(type)?.delete(fn)
      },
    } as unknown as HTMLElement

    const dispose = bindLiquidGlassHover(mockEl)
    const emit = (type: string, clientX = 50, clientY = 25) => {
      for (const fn of listeners.get(type) ?? [])
        fn({ pointerType: 'mouse', clientX, clientY } as unknown as PointerEvent)
    }

    emit('pointerenter', 50, 25)
    assert.equal(classSet.has('lp-liquid-active'), true)
    assert.equal(attrs.get('data-lp-wave'), 'b')
    assert.equal(styles.get('--lp-mx'), '25.00%')
    assert.equal(styles.get('--lp-my'), '25.00%')
    assert.equal(scheduled.size, 1)

    // Advance one rAF step to ramp intensity
    const firstCb = Array.from(scheduled.values())[0]
    scheduled.clear()
    firstCb(16)
    assert.ok(Number(styles.get('--lp-intensity')) > 0)

    emit('pointerleave', 50, 25)
    emit('pointerenter', 160, 75)
    assert.equal(attrs.get('data-lp-wave'), 'a')

    dispose()
    assert.equal(classSet.has('lp-liquid-active'), false)
    assert.equal(attrs.has('data-lp-wave'), false)
    assert.equal(styles.has('--lp-mx'), false)
    assert.equal(listeners.get('pointermove')?.size ?? 0, 0)
    assert.ok(cancelledIds.length > 0)
  }
  finally {
    g.document = prevDoc
    g.window = prevWin
    g.requestAnimationFrame = prevRaf
    g.cancelAnimationFrame = prevCancelRaf
  }
})

test('Liquid refraction optics styles, SVG filter scope, and Spotlight exclusions remain intact', () => {
  const less = readRepoFile('src/styles/leon-panel.less')
  const appVue = readRepoFile('src/App.vue')
  const appIcon = readRepoFile('src/views/home/components/AppIcon/index.vue')
  const itemCard = readRepoFile('src/components/common/ItemCard/index.vue')
  const styleVue = readRepoFile('src/components/apps/Style/index.vue')

  assert.match(appVue, /id="lp-liquid-refract"/)
  assert.match(appVue, /feTurbulence/)
  assert.match(appVue, /feDisplacementMap/)

  assert.match(less, /\.lp-glass-rim::after\s*\{/)
  assert.match(less, /\.lp-liquid-optics\s*\{[^}]*position:\s*absolute\s*!important/)
  assert.match(less, /\.lp-liquid-refract\s*\{[^}]*filter:\s*url\(#lp-liquid-refract\)/)
  assert.match(less, /\[data-leon-hover-fx='spotlight'\]\s+\.leon-themed-card\s*>\s*\*:not\(\.lp-glass-rim\):not\(\.lp-liquid-optics\)/)
  assert.match(less, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)/)
  assert.match(less, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*and\s*\(prefers-reduced-motion:\s*no-preference\)/)
  assert.match(less, /\[data-leon-reduce-motion='true'\]/)
  assert.match(less, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)

  assert.match(appIcon, /LiquidOpticsLayer/)
  assert.match(appIcon, /useLiquidGlassHover/)
  assert.match(itemCard, /LiquidOpticsLayer/)
  assert.match(itemCard, /useLiquidGlassHover/)
  assert.match(styleVue, /LiquidOpticsLayer/)
  assert.match(styleVue, /useLiquidGlassHover/)
})
