import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { computeScrollEdgeState } from './scrollEdge.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')

test('computeScrollEdgeState computes top/bottom fade visibility accurately across scroll positions', () => {
  // Non-scrollable content: both fades remain hidden
  assert.deepEqual(
    computeScrollEdgeState({ scrollTop: 0, clientHeight: 600, scrollHeight: 600 }),
    { scrollable: false, showTop: false, showBottom: false },
  )
  assert.deepEqual(
    computeScrollEdgeState({ scrollTop: 0, clientHeight: 600, scrollHeight: 604, threshold: 6 }),
    { scrollable: false, showTop: false, showBottom: false },
  )

  // Scrollable content at top: only bottom fade shown
  assert.deepEqual(
    computeScrollEdgeState({ scrollTop: 0, clientHeight: 600, scrollHeight: 1200 }),
    { scrollable: true, showTop: false, showBottom: true },
  )
  assert.deepEqual(
    computeScrollEdgeState({ scrollTop: 4, clientHeight: 600, scrollHeight: 1200, threshold: 6 }),
    { scrollable: true, showTop: false, showBottom: true },
  )

  // Scrolled into middle: both fades shown
  assert.deepEqual(
    computeScrollEdgeState({ scrollTop: 120, clientHeight: 600, scrollHeight: 1200 }),
    { scrollable: true, showTop: true, showBottom: true },
  )

  // Scrolled to bottom (within threshold): only top fade shown
  assert.deepEqual(
    computeScrollEdgeState({ scrollTop: 596, clientHeight: 600, scrollHeight: 1200, threshold: 6 }),
    { scrollable: true, showTop: true, showBottom: false },
  )

  // Guard negative / NaN metrics safely
  assert.deepEqual(
    computeScrollEdgeState({ scrollTop: -10, clientHeight: Number.NaN, scrollHeight: 100 }),
    { scrollable: true, showTop: false, showBottom: true },
  )
})

test('home, AppStarter, and Style wire non-blocking scroll-edge fade overlays', () => {
  const home = readFileSync(join(root, 'src/views/home/index.vue'), 'utf8')
  const starter = readFileSync(join(root, 'src/views/home/components/AppStarter/index.vue'), 'utf8')
  const style = readFileSync(join(root, 'src/components/apps/Style/index.vue'), 'utf8')
  const less = readFileSync(join(root, 'src/styles/leon-panel.less'), 'utf8')

  assert.match(home, /useScrollEdgeFade\(/)
  assert.match(home, /lp-scroll-edge-home/)
  assert.match(starter, /useScrollEdgeFade\(/)
  assert.match(starter, /lp-scroll-edge-host/)
  assert.match(style, /useScrollEdgeFade\(/)
  assert.match(style, /lp-scroll-edge-host/)
  assert.match(less, /\.lp-scroll-edge\s*\{[^}]*pointer-events:\s*none/)
  // Never mask the home scroll container itself: mask-image creates a backdrop root that blocks glass blur over the wallpaper
  assert.doesNotMatch(less, /\.lp-home-scroll[\s\S]*?mask-image/)
})
