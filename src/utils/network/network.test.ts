import assert from 'node:assert/strict'
import test from 'node:test'
import { storedSessionMatches as networkSessionMatches } from '../auth/homeSession.ts'
import { AUTH_STORAGE_KEY, AUTH_TAB_LOGGED_OUT_KEY, removeStoredAuthState, writeStoredAuthState } from '../auth/sessionStorage.ts'
import { resolveContextMenuChoice, resolvePrimaryItemOpen } from '../panel/contextMenu.ts'
import { createNetworkSelector, parseNetworkConfig, recheckMs } from './detection.ts'
import { migrateNetworkMode, modeKey, readMode } from './preference.ts'

const policy = { trustedOrigin: 'https://panel.lan.test:8443', endpoint: 'https://check.lan.test/id', marker: 'sample_network_123' }
const panel = 'https://panel.example.test'
const card = { url: 'https://app.example.test/', lanUrl: 'https://app.lan.test/', openMethod: 2 }
const response = {
  status: 204,
  redirected: false,
  type: 'cors',
  url: policy.endpoint,
  headers: new Headers({ 'X-Leon-Network': policy.marker }),
}

function storage() {
  const values = new Map()
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  }
}

const remembered = { token: 'fixture-session', userInfo: { id: 7, role: 1 }, visitMode: 0, remember: true }

test('a network confirmation is bound to the effective session, identity, role and visit mode', () => {
  const pair = { local: storage(), session: storage() }
  writeStoredAuthState(remembered, pair)
  assert.equal(networkSessionMatches(remembered, pair), true)
  for (const change of [
    { token: 'rotated' }, { token: null }, { visitMode: 1 }, { remember: false },
    { userInfo: { id: 8, role: 1 } }, { userInfo: { id: 7, role: 2 } }, { userInfo: null },
  ]) {
    writeStoredAuthState({ ...remembered, ...change }, pair)
    assert.equal(networkSessionMatches(remembered, pair), false)
  }
  removeStoredAuthState(pair)
  assert.equal(networkSessionMatches(remembered, pair), false)
  pair.local.setItem(AUTH_STORAGE_KEY, 'bad envelope')
  assert.equal(networkSessionMatches(remembered, pair), false)
  pair.local.getItem = () => {
    throw new Error('storage disabled')
  }
  assert.equal(networkSessionMatches(remembered, pair), false)
})

test('temporary login and explicit tab logout take precedence over the shared session', () => {
  const pair = { local: storage(), session: storage() }
  const isolated = { ...remembered, token: 'local-to-tab', remember: false }
  writeStoredAuthState(remembered, pair)
  writeStoredAuthState(isolated, pair)
  assert.equal(networkSessionMatches(isolated, pair), true)
  assert.equal(networkSessionMatches(remembered, pair), false)
  removeStoredAuthState(pair, 'local')
  assert.equal(networkSessionMatches(isolated, pair), true)
  writeStoredAuthState(remembered, { local: pair.local })
  removeStoredAuthState(pair, 'session')
  assert.equal(pair.session.getItem(AUTH_TAB_LOGGED_OUT_KEY), '1')
  assert.equal(networkSessionMatches(remembered, pair), false)
  assert.equal(networkSessionMatches(isolated, pair), false)
  assert.equal(networkSessionMatches({ ...remembered, token: null, visitMode: 1 }, pair), true)
})

function setup(overrides = {}) {
  const statuses = []
  const displayed = []
  const calls = []
  let lookups = 0
  const selector = createNetworkSelector({
    origin: panel,
    secure: true,
    sessionCurrent: () => true,
    loadConfig: async () => {
      lookups++
      return policy
    },
    request: async (url, options) => {
      calls.push({ url, options })
      return response
    },
    ...overrides,
    publish(value, lan) {
      statuses.push(value)
      displayed.push(lan)
    },
  })
  return { ...selector, calls, lookups: () => lookups, status: () => statuses.at(-1), lan: () => displayed.at(-1) }
}

test('legacy 0 and 1 map to fixed modes, scoped by account and separate from guest', () => {
  const storage = new Map()
  migrateNetworkMode(storage, { networkMode: 0, ownerUserId: 8 }, 7)
  migrateNetworkMode(storage, { networkMode: 1 }, 7)
  migrateNetworkMode(storage, { networkMode: 0, ownerUserId: null }, 7)
  assert.equal(storage.get(modeKey(8)), 'lan')
  assert.equal(storage.get(modeKey(7)), 'default')
  assert.equal(storage.get(modeKey(null)), 'lan')
  storage.set(modeKey(7), 'auto')
  migrateNetworkMode(storage, { networkMode: 0, ownerUserId: 7 }, 7)
  assert.equal(readMode(storage.get(modeKey(7)), 7), 'auto')
  assert.equal(readMode('auto', null), 'default')
  for (const raw of ['0', null, 'verified', true, 2, {}, undefined])
    assert.equal(readMode(raw, 7), 'default')
})

test('fixed modes and guests never read policy or request a witness', async () => {
  const selector = setup()
  await selector.refresh('lan', true)
  assert.equal(selector.preferLan(), true)
  await selector.refresh('default', true)
  assert.equal(selector.preferLan(), false)
  await selector.refresh('auto', false)
  assert.equal(selector.preferLan(), false)
  assert.equal(selector.lookups(), 0)
  assert.equal(selector.calls.length, 0)
})

test('home matches a canonical origin exactly, never by prefix, host alone, port or scheme', async () => {
  const config = { trustedOrigin: `${policy.trustedOrigin.toUpperCase()}/`, endpoint: '', marker: '' }
  for (const origin of [policy.trustedOrigin, 'https://panel.lan.test', 'http://panel.lan.test:8443', 'https://panel.lan.test.other.test:8443']) {
    const selector = setup({ origin, loadConfig: async () => config })
    await selector.refresh('auto', true)
    assert.equal(selector.preferLan(), origin === policy.trustedOrigin)
    assert.equal(selector.calls.length, 0)
  }
  const home = setup({ origin: policy.trustedOrigin })
  await home.refresh('auto', true)
  assert.equal(home.status(), 'origin')
  assert.equal(home.calls.length, 0)
})

test('VPN with exact CORS marker makes one credential-free check, even across many opens', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 })
  const selector = setup()
  await selector.refresh('auto', true)
  assert.equal(selector.status(), 'verified')
  const { url, options } = selector.calls[0]
  assert.equal(url, policy.endpoint)
  assert.deepEqual(options, {
    method: 'GET',
    mode: 'cors',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: options.signal,
  })
  for (const method of [1, 2, 3]) {
    const choice = resolvePrimaryItemOpen({ ...card, openMethod: method }, selector.preferLan())
    assert.deepEqual(choice, { href: card.lanUrl, kind: 'lan', method })
    assert.equal(resolveContextMenuChoice(card, `open:url:${method}`).href, card.url)
    assert.equal(resolvePrimaryItemOpen({ ...card, lanUrl: '' }, selector.preferLan()).href, card.url)
  }
  assert.equal(selector.calls.length, 1)
  t.mock.timers.tick(recheckMs)
  assert.equal(selector.preferLan(), false)
  assert.equal(resolveContextMenuChoice(card, 'open:lan:2').href, card.lanUrl)
})

test('expiry invalidates the displayed route and primary click together with throttled timers', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 })
  for (const origin of [policy.trustedOrigin, panel]) {
    const selector = setup({ origin })
    await selector.refresh('auto', true)
    assert.equal(selector.status(), origin === panel ? 'verified' : 'origin')
    t.mock.timers.tick(recheckMs - 1)
    selector.expire()
    assert.equal(selector.lan(), true)
    assert.equal(selector.preferLan(), true)
    t.mock.timers.tick(1)
    // Either rendering first or a click before the next paint must revoke LAN.
    if (origin === panel)
      selector.expire()
    assert.equal(selector.preferLan(), false)
    assert.equal(selector.status(), 'expired')
    assert.equal(selector.lan(), false)
    t.mock.timers.setTime(10_000)
    assert.equal(selector.preferLan(), false)
    assert.equal(selector.lookups(), 1)
    await selector.refresh('lan', true)
    t.mock.timers.tick(recheckMs + 1)
    selector.expire()
    assert.equal(selector.preferLan(), true)
    assert.equal(selector.lan(), true)
    assert.equal(selector.status(), 'manual')
  }
})

test('outside, denied, TLS/CORS and nonmatching or opaque responses fail closed', async () => {
  for (const override of [
    { status: 200 }, { status: 401 }, { status: 500 }, { type: 'opaque' }, { type: 'opaqueredirect' },
    { redirected: true }, { url: panel }, { headers: new Headers() },
    { headers: new Headers({ 'X-Leon-Network': `${policy.marker}x` }) },
  ]) {
    const selector = setup({ request: async () => ({ ...response, ...override }) })
    await selector.refresh('auto', true)
    assert.equal(selector.status(), 'mismatch')
    assert.equal(selector.preferLan(), false)
  }
  for (const error of [new DOMException('denied', 'NotAllowedError'), new TypeError('Failed to fetch')]) {
    const selector = setup({ request: () => Promise.reject(error) })
    await selector.refresh('auto', true)
    assert.equal(selector.status(), 'unavailable')
    assert.equal(selector.preferLan(), false)
  }
})

test('reject missing policy, credentials, invalid origin paths, insecure or same public endpoint', async () => {
  for (const cfg of [
    null, {}, { ...policy, marker: 'short' }, { ...policy, trustedOrigin: `${panel}/app` },
    { ...policy, trustedOrigin: `${panel}/..` }, { ...policy, endpoint: 'http://check.test' },
    { ...policy, endpoint: 'https://user:password@check.test' }, { ...policy, endpoint: 'https://check.test/?foo' },
    { ...policy, endpoint: 'https://check.test/#hash' }, { ...policy, endpoint: '' },
  ])
    assert.equal(parseNetworkConfig(cfg), null)

  for (const overrides of [
    { secure: false }, { loadConfig: async () => null },
    { loadConfig: async () => ({ trustedOrigin: '', endpoint: '', marker: '' }) },
    { loadConfig: async () => ({ ...policy, endpoint: `${panel}/id` }) },
    { loadConfig: async () => ({ ...policy, endpoint: `${panel}.:8443/id` }) },
  ]) {
    const selector = setup(overrides)
    await selector.refresh('auto', true)
    assert.equal(selector.calls.length, 0)
    assert.equal(selector.preferLan(), false)
  }
})

test('network change invalidates immediately, pending clicks use default and stale success cannot win', async () => {
  let finish
  let attempt = 0
  const selector = setup({
    request: async () => {
      if (++attempt === 1)
        return response
      if (attempt === 2)
        return new Promise((resolve) => { finish = resolve })
      throw new TypeError('outside')
    },
  })
  await selector.refresh('auto', true)
  assert.equal(selector.preferLan(), true)
  const pending = selector.refresh('auto', true)
  assert.equal(selector.preferLan(), false)
  assert.equal(resolvePrimaryItemOpen(card, selector.preferLan()).href, card.url)
  await Promise.resolve()
  await selector.refresh('auto', true)
  finish(response)
  await pending
  assert.equal(selector.status(), 'unavailable')
  assert.equal(selector.preferLan(), false)
})

test('switching account or mode aborts the old config lookup before it can contact a host', async () => {
  let finish
  const selector = setup({
    loadConfig: () => new Promise((resolve) => {
      finish = resolve
    }),
  })
  const pending = selector.refresh('auto', true)
  selector.reset('default')
  finish(policy)
  await pending
  assert.equal(selector.calls.length, 0)
  assert.equal(selector.preferLan(), false)
})

test('timeout aborts and ignores even a late, successful response', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let finish
  let signal
  const selector = setup({
    request: (url, options) => {
      signal = options.signal
      return new Promise((resolve) => {
        finish = resolve
      })
    },
  })
  const pending = selector.refresh('auto', true)
  await Promise.resolve()
  t.mock.timers.tick(4000)
  assert.equal(signal.aborted, true)
  finish(response)
  await pending
  assert.equal(selector.status(), 'timeout')
  assert.equal(selector.preferLan(), false)
})

test('sleep cannot extend a check when the timeout callback is throttled', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 })
  const selector = setup({
    request: async () => {
      t.mock.timers.tick(5000)
      return response
    },
  })
  await selector.refresh('auto', true)
  assert.equal(selector.status(), 'timeout')
  assert.equal(selector.preferLan(), false)
})

test('switching accounts or choosing a fixed address cancels an outstanding probe', async () => {
  for (const mode of ['default', 'lan']) {
    let finish
    let signal
    const selector = setup({
      request: (url, options) => {
        signal = options.signal
        return new Promise((resolve) => {
          finish = resolve
        })
      },
    })
    const pending = selector.refresh('auto', true)
    await Promise.resolve()
    selector.reset(mode)
    assert.equal(signal.aborted, true)
    finish(response)
    await pending
    assert.equal(selector.status(), 'manual')
    assert.equal(selector.preferLan(), mode === 'lan')
  }
})
