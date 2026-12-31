import assert from 'node:assert/strict'
import test from 'node:test'
import { createOverviewMotion } from './motion.ts'

test('the shell leads the details, then both stop at the exact target', () => {
  const motion = createOverviewMotion()
  const first = motion.step(true, 0.08)
  assert.ok(first.expansion > 0 && first.expansion < 0.55)
  assert.equal(first.opacity, 0)
  const later = motion.step(true, 0.1)
  assert.ok(later.opacity > 0 && later.opacity < later.expansion)
  assert.deepEqual(motion.step(true, 0.8), { expansion: 1, opacity: 1, offset: 0, settled: true })
  const closing = motion.step(false, 0.15)
  assert.ok(closing.expansion > 0 && closing.opacity === 0)
  assert.deepEqual(motion.step(false, 0.8), { expansion: 0, opacity: 0, offset: 5, settled: true })
})

test('retargeting preserves the current shape, content and velocity in both directions', () => {
  const motion = createOverviewMotion()
  const opening = motion.step(true, 0.18)
  assert.deepEqual(motion.step(false, 0), opening)
  const outward = motion.step(false, 0.001)
  assert.ok(outward.expansion > opening.expansion && outward.opacity > opening.opacity)
  const closing = motion.step(false, 0.08)
  assert.ok(closing.expansion < outward.expansion)
  assert.deepEqual(motion.step(true, 0), closing)
  assert.ok(motion.step(true, 0.001).expansion < closing.expansion)
  assert.ok(motion.step(true, 1).settled)
})

test('shell follows elapsed time across frame rates and sleeps after a suspended tab', () => {
  const motion = createOverviewMotion()
  const single = motion.step(true, 0.2)
  for (const hz of [30, 60, 120]) {
    const split = createOverviewMotion()
    for (let i = 0; i < hz / 5; ++i)
      split.step(true, 1 / hz)
    assert.ok(Math.abs(split.step(true, 0).expansion - single.expansion) < 1e-9)
  }
  assert.ok(motion.step(false, 600).settled)
})

test('reduced motion can take over an in-flight spring and leaves no velocity', () => {
  const motion = createOverviewMotion()
  motion.step(true, 0.16)
  assert.deepEqual(motion.step(false, 0, true), { expansion: 0, opacity: 0, offset: 5, settled: true })
  assert.deepEqual(motion.step(true, 0, true), { expansion: 1, opacity: 1, offset: 0, settled: true })
  assert.equal(motion.step(false, 0).expansion, 1)
})
