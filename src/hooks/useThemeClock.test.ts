import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import type { TestContext } from 'node:test'
import test from 'node:test'
import { computed, effectScope, reactive } from 'vue'
import type { Theme } from '../store/modules/app/helper.ts'
import { resolveThemeColorMode } from '../utils/panel/naiveTheme.ts'
import { useThemeClock } from './useThemeClock.ts'

function mockPage(t: TestContext) {
  const scope = effectScope()
  const originals = new Map<string, PropertyDescriptor | undefined>()
  for (const name of ['window', 'document']) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, value: new EventTarget() })
  }
  t.after(() => {
    scope.stop()
    for (const [name, original] of originals) {
      if (original)
        Object.defineProperty(globalThis, name, original)
      else
        Reflect.deleteProperty(globalThis, name)
    }
  })
  return scope
}

test('the shared clock switches at both local boundaries and stops when the last consumer leaves', (t) => {
  const app = mockPage(t)
  const icon = app.run(() => effectScope())!
  const now = new Date(2026, 3, 8, 5, 59, 59, 750).getTime()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const settings = reactive({ theme: 'schedule' as Theme })
  const hour = app.run(() => useThemeClock(settings))!
  const mode = computed(() => resolveThemeColorMode(settings.theme, 'dark', hour.value))
  assert.equal(icon.run(() => useThemeClock(settings)), hour)
  assert.equal(getEventListeners(window, 'focus').length, 1)
  assert.equal(mode.value, 'dark')
  t.mock.timers.tick(249)
  assert.equal(mode.value, 'dark')
  t.mock.timers.tick(1)
  assert.equal(mode.value, 'light')
  assert.equal(resolveThemeColorMode('schedule', null), 'light')

  icon.stop()
  t.mock.timers.tick(12 * 60 * 60 * 1000 - 1)
  assert.equal(mode.value, 'light')
  t.mock.timers.tick(1)
  assert.equal(mode.value, 'dark')
  assert.equal(resolveThemeColorMode('schedule', null), 'dark')
  assert.equal(settings.theme, 'schedule')

  app.stop()
  assert.equal(getEventListeners(window, 'focus').length, 0)
  assert.equal(getEventListeners(document, 'visibilitychange').length, 0)
  t.mock.timers.tick(12 * 60 * 60 * 1000)
  assert.equal(hour.value, 18)
})

test('entering schedule and returning from sleep recheck the clock, leaving it cancels pending work', (t) => {
  const scope = mockPage(t)
  const at = (hour: number) => new Date(2026, 3, 8, hour).getTime()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at(4) })
  const settings = reactive({ theme: 'auto' as Theme })
  const hour = scope.run(() => useThemeClock(settings))!
  const mode = computed(() => resolveThemeColorMode(settings.theme, 'light', hour.value))
  assert.equal(mode.value, 'light')
  assert.equal(getEventListeners(window, 'pageshow').length, 0)
  settings.theme = 'schedule'
  assert.equal(mode.value, 'dark')

  for (const [target, event, time, expected] of [
    [document, 'visibilitychange', 8, 'light'],
    [window, 'focus', 19, 'dark'],
    [window, 'pageshow', 12, 'light'],
    [document, 'resume', 21, 'dark'],
  ] as const) {
    t.mock.timers.setTime(at(time))
    target.dispatchEvent(new Event(event))
    assert.equal(mode.value, expected)
  }

  settings.theme = 'light'
  assert.equal(mode.value, 'light')
  assert.equal(getEventListeners(window, 'pageshow').length, 0)
  assert.equal(getEventListeners(document, 'resume').length, 0)
  t.mock.timers.tick(10 * 60 * 60 * 1000)
  assert.equal(hour.value, 21)
  settings.theme = 'dark'
  assert.equal(mode.value, 'dark')
  settings.theme = 'schedule'
  assert.equal(mode.value, 'light')
  settings.theme = 'auto'
  assert.equal(getEventListeners(window, 'focus').length, 0)
})
