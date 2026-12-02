import assert from 'node:assert/strict'
import test from 'node:test'
import { createLocalStorage } from './local.ts'

test('createLocalStorage degrades gracefully when window.localStorage throws SecurityError or is disabled', () => {
  const originalWindow = (globalThis as { window?: unknown }).window
  try {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        get localStorage() {
          throw new DOMException('Blocked by sandbox', 'SecurityError')
        },
      },
    })

    const ss = createLocalStorage({ expire: null, crypto: false })
    const ls = createLocalStorage()
    assert.equal(ss.get('appSetting'), undefined)
    assert.equal(ls.get('authStorage'), undefined)
    assert.doesNotThrow(() => ss.set('appSetting', { theme: 'dark' }))
    assert.doesNotThrow(() => ls.set('authStorage', { token: 't' }))
    assert.doesNotThrow(() => ss.remove('appSetting'))
    assert.doesNotThrow(() => ss.clear())
  }
  finally {
    if (originalWindow === undefined)
      delete (globalThis as { window?: unknown }).window
    else
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow })
  }
})

test('createLocalStorage handles storage method errors and supports encrypted and plain round-trips', () => {
  const originalWindow = (globalThis as { window?: unknown }).window
  const store = new Map<string, string>()

  try {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => { store.set(k, v) },
          removeItem: (k: string) => { store.delete(k) },
          clear: () => { store.clear() },
        },
      },
    })

    const ss = createLocalStorage({ expire: null, crypto: false })
    ss.set('appSetting', { theme: 'dark' })
    assert.deepEqual(ss.get('appSetting'), { theme: 'dark' })

    const ls = createLocalStorage()
    ls.set('authStorage', { token: 'abc' })
    assert.deepEqual(ls.get('authStorage'), { token: 'abc' })

    // Method-level throwing (e.g., QuotaExceededError / SecurityError)
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: () => { throw new Error('SecurityError') },
          setItem: () => { throw new Error('QuotaExceededError') },
          removeItem: () => { throw new Error('SecurityError') },
          clear: () => { throw new Error('SecurityError') },
        },
      },
    })

    assert.equal(ss.get('appSetting'), undefined)
    assert.doesNotThrow(() => ss.set('appSetting', { theme: 'light' }))
    assert.doesNotThrow(() => ss.remove('appSetting'))
    assert.doesNotThrow(() => ss.clear())
  }
  finally {
    if (originalWindow === undefined)
      delete (globalThis as { window?: unknown }).window
    else
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow })
  }
})
