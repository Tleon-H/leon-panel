import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import test from 'node:test'
import { getLocalSetting, removeLocalState, syncThemeAcrossTabs, updateSetting } from './helper.ts'
import { readTextSize, saveTextSize, syncTextSize, textSizes } from './textSize.ts'

function mockWindow(t: TestContext) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const data = new Map<string, string>()
  const writes: string[] = []
  const localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem(key: string, value: string) {
      writes.push(key)
      data.set(key, value)
    },
    removeItem: (key: string) => data.delete(key),
    clear: () => data.clear(),
  }
  const browser = Object.assign(new EventTarget(), { localStorage })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser })
  t.after(() => {
    if (original)
      Object.defineProperty(globalThis, 'window', original)
    else
      Reflect.deleteProperty(globalThis, 'window')
  })

  function notify(key: string | null, storageArea: object = localStorage, newValue = localStorage.getItem('appSetting')) {
    browser.dispatchEvent(Object.assign(new Event('storage'), { key, storageArea, newValue }))
  }

  return { localStorage, writes, notify }
}

test('a stale tab changing language or sidebar never writes the shared theme key', (t) => {
  const { localStorage, writes } = mockWindow(t)
  const first = getLocalSetting()
  const second = getLocalSetting()
  updateSetting(first, 'theme', 'light')
  assert.equal(second.theme, 'auto')
  updateSetting(second, 'language', 'en-US')
  updateSetting(second, 'siderCollapsed', true)
  assert.deepEqual(writes, ['appSetting', 'appSetting.language', 'appSetting.siderCollapsed'])
  assert.deepEqual(getLocalSetting(), { theme: 'light', language: 'en-US', siderCollapsed: true })

  updateSetting(first, 'theme', 'dark')
  assert.deepEqual(JSON.parse(localStorage.getItem('appSetting')!), {
    data: { theme: 'dark', language: 'en-US', siderCollapsed: true },
    expire: null,
  })
})

test('a theme change interleaved with a language save survives reload in either tab', (t) => {
  const { localStorage } = mockWindow(t)
  const first = getLocalSetting()
  const second = getLocalSetting()
  const setItem = localStorage.setItem
  localStorage.setItem = (key, value) => {
    localStorage.setItem = setItem
    updateSetting(first, 'theme', 'dark')
    setItem(key, value)
  }
  updateSetting(second, 'language', 'zh-CN')
  assert.deepEqual(getLocalSetting(), { theme: 'dark', language: 'zh-CN', siderCollapsed: false })
})

test('legacy appSetting fields still work and explicit false overrides true until logout', (t) => {
  const { localStorage } = mockWindow(t)
  const data = { theme: 'light', language: 'zh-CN', siderCollapsed: true }
  localStorage.setItem('appSetting', JSON.stringify({ data, expire: null }))
  const state = getLocalSetting()
  assert.deepEqual(state, data)
  updateSetting(state, 'siderCollapsed', false)
  updateSetting(state, 'language', 'en-US')
  assert.deepEqual(getLocalSetting(), { theme: 'light', language: 'en-US', siderCollapsed: false })
  removeLocalState()
  for (const key of ['appSetting', 'appSetting.language', 'appSetting.siderCollapsed'])
    assert.equal(localStorage.getItem(key), null)
})

test('a remote theme change updates the open tab without echoing writes or replaying old events', (t) => {
  const { localStorage, writes, notify } = mockWindow(t)
  const first = getLocalSetting()
  const second = getLocalSetting()
  const stop = syncThemeAcrossTabs(second)
  updateSetting(first, 'theme', 'light')
  const oldValue = localStorage.getItem('appSetting')
  notify('unrelated')
  notify('appSetting', {})
  assert.equal(second.theme, 'auto')
  notify('appSetting')
  assert.equal(second.theme, 'light')

  updateSetting(first, 'theme', 'dark')
  notify('appSetting', localStorage, oldValue)
  assert.equal(second.theme, 'dark')
  updateSetting(first, 'theme', 'auto')
  notify('appSetting')
  assert.equal(second.theme, 'auto')
  assert.deepEqual(writes, ['appSetting', 'appSetting', 'appSetting'])

  stop()
  updateSetting(first, 'theme', 'light')
  notify('appSetting')
  assert.equal(second.theme, 'auto')
})

test('scheduled mode persists across reloads and syncs between tabs independently of system mode', (t) => {
  const { localStorage, writes, notify } = mockWindow(t)
  const first = getLocalSetting()
  const second = getLocalSetting()
  const stop = syncThemeAcrossTabs(second)
  assert.equal(first.theme, 'auto')

  updateSetting(first, 'theme', 'schedule')
  assert.equal(JSON.parse(localStorage.getItem('appSetting')!).data.theme, 'schedule')
  updateSetting(second, 'language', 'zh-CN')
  notify('appSetting')
  assert.equal(second.theme, 'schedule')
  assert.equal(getLocalSetting().theme, 'schedule')

  updateSetting(first, 'theme', 'auto')
  notify('appSetting')
  assert.equal(second.theme, 'auto')
  assert.equal(getLocalSetting().theme, 'auto')
  assert.deepEqual(writes, ['appSetting', 'appSetting.language', 'appSetting'])
  stop()
})

test('logout or clear restores auto in other tabs and stale settings cannot restore the removed theme', (t) => {
  const { localStorage, notify } = mockWindow(t)
  const first = getLocalSetting()
  updateSetting(first, 'theme', 'dark')
  const second = getLocalSetting()
  const stop = syncThemeAcrossTabs(second)
  removeLocalState()
  notify('appSetting')
  assert.equal(second.theme, 'auto')
  assert.equal(localStorage.getItem('appSetting'), null)
  updateSetting(first, 'language', 'zh-CN')
  assert.equal(getLocalSetting().theme, 'auto')

  updateSetting(first, 'theme', 'light')
  notify('appSetting')
  assert.equal(second.theme, 'light')
  localStorage.clear()
  notify(null)
  assert.equal(second.theme, 'auto')
  assert.equal(localStorage.getItem('appSetting'), null)
  stop()
})

test('a failed write still applies the selected theme to the current tab', (t) => {
  const { localStorage } = mockWindow(t)
  const state = getLocalSetting()
  localStorage.setItem = () => {
    throw new DOMException('Full', 'QuotaExceededError')
  }
  updateSetting(state, 'theme', 'dark')
  assert.equal(state.theme, 'dark')
  assert.equal(getLocalSetting().theme, 'auto')
})

test('a failed read cannot reset a tab or overwrite an existing preference with defaults', (t) => {
  const { localStorage, writes, notify } = mockWindow(t)
  const state = getLocalSetting()
  updateSetting(state, 'theme', 'dark')
  const stop = syncThemeAcrossTabs(state)
  const getItem = localStorage.getItem
  localStorage.getItem = () => {
    throw new DOMException('Blocked', 'SecurityError')
  }
  notify('appSetting', localStorage, null)
  assert.equal(state.theme, 'dark')
  updateSetting(state, 'language', 'zh-CN')
  assert.equal(state.language, 'zh-CN')
  assert.deepEqual(writes, ['appSetting', 'appSetting.language'])
  localStorage.getItem = getItem
  assert.equal(getLocalSetting().theme, 'dark')
  stop()
})

test('text size is read-only until chosen, remains device-local and ignores stale events', (t) => {
  const { localStorage, writes, notify } = mockWindow(t)
  const legacy = JSON.stringify({ data: { language: 'zh-CN', theme: 'schedule', extra: 0 }, expire: null })
  localStorage.setItem('appSetting', legacy)
  assert.equal(readTextSize(), 'standard')
  const key = 'appSetting.textSize'
  localStorage.setItem(key, 'future-value')
  assert.equal(readTextSize(), 'standard')
  assert.equal(localStorage.getItem(key), 'future-value')
  const updates: string[] = []
  const stop = syncTextSize(value => updates.push(value))
  for (const size of textSizes) {
    assert.equal(saveTextSize(size), true)
    assert.equal(readTextSize(), size)
    notify('appSetting')
    notify(key, {})
    notify(key, localStorage, 'stale')
  }
  assert.deepEqual(updates, [...textSizes])
  assert.deepEqual(writes, ['appSetting', key, key, key, key])
  assert.equal(localStorage.getItem('appSetting'), legacy)
  removeLocalState()
  assert.equal(readTextSize(), 'large')
  localStorage.removeItem(key)
  notify(null)
  assert.equal(updates.at(-1), 'standard')
  stop()
  notify(key)
  assert.equal(updates.length, 4)
})

test('text size reports unavailable storage and never rewrites a failed read', (t) => {
  const { localStorage, writes } = mockWindow(t)
  localStorage.getItem = () => {
    throw new Error('disabled')
  }
  localStorage.setItem = () => {
    throw new Error('quota')
  }
  assert.equal(readTextSize(), 'standard')
  assert.equal(saveTextSize('large'), false)
  assert.deepEqual(writes, [])
})
