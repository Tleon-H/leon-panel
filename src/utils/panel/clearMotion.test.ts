import assert from 'node:assert/strict'
import test from 'node:test'
import { PointerTrail, Spring } from './clearMotion.ts'

test('critical response converges monotonically and terminates on a stalled frame', () => {
  const press = new Spring(0.305)
  press.snap(0.45)
  press.target = 1
  for (let i = 0; i < 18; i++) {
    const previous = press.value
    press.step(1 / 60)
    assert.ok(previous < press.value && press.value < 1)
  }
  assert.ok(press.value > 0.99)
  press.step(3)
  assert.equal(press.step(1 / 60), false)
  assert.equal(press.value, 1)
  assert.equal(press.velocity, 0)
})

test('reversing a moving slot preserves position and velocity at either frame rate', () => {
  function sample(hz: number, damping: number) {
    const spring = new Spring(0.392)
    spring.damping = damping
    spring.value = -238
    spring.velocity = 700
    for (let i = 0; i < hz / 12; i++)
      spring.step(1 / hz)
    const previous = spring.value + 238
    const velocity = spring.velocity
    spring.value += 238
    assert.equal(spring.value, previous)
    assert.equal(spring.velocity, velocity)
    for (let i = 0; i < hz / 12; i++)
      spring.step(1 / hz)
    assert.ok(spring.velocity < 0)
    return spring.value
  }
  for (const damping of [1, 0.81])
    assert.ok(Math.abs(sample(60, damping) - sample(120, damping)) < 1e-8)
})

test('the last direction determines bounded release speed, which decays on a hold', () => {
  const trail = new PointerTrail()
  trail.add(0, 0, 0)
  assert.deepEqual(trail.speed(0), { x: 0, y: 0 })
  trail.add(500, -500, 30)
  assert.deepEqual(trail.speed(30), { x: 2050, y: -1420 })
  trail.add(500, -500, 55)
  trail.add(490, -505, 200)
  trail.add(486, -510, 250)
  trail.add(485, -510, 250)
  trail.add(480, -510, 300)
  assert.deepEqual(trail.speed(300), { x: -100, y: -50 })
  assert.deepEqual(trail.speed(343), { x: -50, y: -25 })
  assert.equal(Math.abs(trail.speed(386).x), 0)
})
