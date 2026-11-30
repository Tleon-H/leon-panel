import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { rememberAccount, sanitizeAccountSession } from '../account/sessions.ts'
import {
  AUTH_STORAGE_KEY,
  type StorageLike,
  buildLoginPayload,
  classifyLogoutTokenResponse,
  readStoredAuthState,
  removeStoredAuthState,
  shouldPersistAccountSession,
  writeStoredAuthState,
} from './sessionStorage.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')

function source(path: string): string {
  return readFileSync(join(root, path), 'utf8')
}

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null
    },
    setItem(key: string, value: string) {
      data.set(key, value)
    },
    removeItem(key: string) {
      data.delete(key)
    },
  }
}

test('remembered login writes AUTH_TOKEN to localStorage and clears this tab sessionStorage', () => {
  const local = memoryStorage()
  const session = memoryStorage()
  session.setItem(AUTH_STORAGE_KEY, JSON.stringify({ data: { token: 'stale-temp', remember: false }, expire: null }))

  writeStoredAuthState({
    token: 'remembered-token',
    userInfo: { id: 1, username: 'admin@leon.local', name: 'Admin', role: 1 },
    visitMode: 0,
    remember: true,
  }, { local, session })

  assert.equal(session.getItem(AUTH_STORAGE_KEY), null)
  assert.ok(local.getItem(AUTH_STORAGE_KEY)?.includes('remembered-token'))

  // Simulate closing and reopening the browser (sessionStorage cleared, localStorage kept).
  const reopenedSession = memoryStorage()
  const restored = readStoredAuthState({ local, session: reopenedSession })
  assert.deepEqual(restored, {
    token: 'remembered-token',
    userInfo: { id: 1, username: 'admin@leon.local', name: 'Admin', role: 1 },
    visitMode: 0,
    remember: true,
  })
})

test('temporary login and temporary clear in Tab 2 stay isolated and preserve Tab 1 remembered localStorage session', () => {
  const sharedLocal = memoryStorage()
  const tab1Session = memoryStorage()
  const tab2Session = memoryStorage()

  // Tab 1 signs in as Alice with remember=true (stored in shared localStorage).
  writeStoredAuthState({
    token: 'rm_alice_token',
    userInfo: { id: 1, username: 'alice@leon.local', name: 'Alice', role: 1 },
    visitMode: 0,
    remember: true,
  }, { local: sharedLocal, session: tab1Session })

  // Tab 2 signs in temporarily as Bob with remember=false (isolated to tab2Session).
  writeStoredAuthState({
    token: 'ep_bob_token',
    userInfo: { id: 2, username: 'bob@leon.local', name: 'Bob', role: 2 },
    visitMode: 0,
    remember: false,
  }, { local: sharedLocal, session: tab2Session })

  // Tab 1 refresh still sees Alice's remembered session; Tab 2 refresh sees Bob's temporary session.
  const tab1Loaded = readStoredAuthState({ local: sharedLocal, session: tab1Session })
  assert.equal(tab1Loaded?.token, 'rm_alice_token')
  assert.equal(tab1Loaded?.remember, true)

  const tab2Loaded = readStoredAuthState({ local: sharedLocal, session: tab2Session })
  assert.equal(tab2Loaded?.token, 'ep_bob_token')
  assert.equal(tab2Loaded?.remember, false)

  // Clearing Tab 2's temporary session (scope='session') leaves Tab 1's shared localStorage intact!
  removeStoredAuthState({ local: sharedLocal, session: tab2Session }, 'session')
  assert.equal(tab2Session.getItem(AUTH_STORAGE_KEY), null)
  const tab1AfterTab2Clear = readStoredAuthState({ local: sharedLocal, session: tab1Session })
  assert.equal(tab1AfterTab2Clear?.token, 'rm_alice_token')
  assert.equal(tab1AfterTab2Clear?.remember, true)
})

test('non-remembered login on a fresh browser does not survive closing the browser', () => {
  const local = memoryStorage()
  const session = memoryStorage()

  writeStoredAuthState({
    token: 'session-only-token',
    userInfo: { id: 2, username: 'guest@leon.local', name: 'Guest', role: 2 },
    visitMode: 0,
    remember: false,
  }, { local, session })

  assert.equal(local.getItem(AUTH_STORAGE_KEY), null)
  assert.ok(session.getItem(AUTH_STORAGE_KEY)?.includes('session-only-token'))

  const closedSession = memoryStorage()
  assert.equal(readStoredAuthState({ local, session: closedSession }), null)
})

test('legacy localStorage AUTH_TOKEN without remember flag loads as remembered', () => {
  const local = memoryStorage()
  const session = memoryStorage()
  local.setItem(AUTH_STORAGE_KEY, JSON.stringify({
    data: {
      token: 'v041-token',
      userInfo: { id: 1, username: 'admin@leon.local', name: 'Admin', role: 1 },
      visitMode: 0,
    },
    expire: null,
  }))

  const loaded = readStoredAuthState({ local, session })
  assert.equal(loaded?.token, 'v041-token')
  assert.equal(loaded?.remember, true)
})

test('removeStoredAuthState clears according to scope and corrupt/expired envelopes are dropped', () => {
  const local = memoryStorage()
  const session = memoryStorage()
  local.setItem(AUTH_STORAGE_KEY, 'not-json')
  session.setItem(AUTH_STORAGE_KEY, JSON.stringify({ data: { token: 'expired' }, expire: 100 }))

  assert.equal(readStoredAuthState({ local, session }, 200), null)
  assert.equal(local.getItem(AUTH_STORAGE_KEY), null)
  assert.equal(session.getItem(AUTH_STORAGE_KEY), null)

  local.setItem(AUTH_STORAGE_KEY, 'a')
  session.setItem(AUTH_STORAGE_KEY, 'b')
  removeStoredAuthState({ local, session }, 'all')
  assert.equal(local.getItem(AUTH_STORAGE_KEY), null)
  assert.equal(session.getItem(AUTH_STORAGE_KEY), null)
})

test('classifyLogoutTokenResponse treats 0/1000/1001 on HTTP 2xx as revoked and rejects failures', () => {
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: 0 }), { revoked: true, message: undefined })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: 1001, msg: 'Login expired' }), { revoked: true, message: 'Login expired' })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: 1000 }), { revoked: true, message: undefined })

  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: 1200, msg: 'db error' }), { revoked: false, message: 'db error' })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: -1, msg: 'cache error' }), { revoked: false, message: 'cache error' })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: undefined }), { revoked: false, message: undefined })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: false, code: 0 }), { revoked: false, message: undefined })
})

test('login payload and multi-account persistence honor remember flag without storing passwords', () => {
  const remembered = buildLoginPayload({ username: 'admin@leon.local', password: 'secret', remember: true })
  assert.deepEqual(remembered, { username: 'admin@leon.local', password: 'secret', remember: true })
  assert.equal(shouldPersistAccountSession(remembered.remember), true)

  const sessionOnly = buildLoginPayload({ username: 'admin@leon.local', password: 'secret', remember: false })
  assert.deepEqual(sessionOnly, { username: 'admin@leon.local', password: 'secret', remember: false })
  assert.equal(shouldPersistAccountSession(sessionOnly.remember), false)

  const list = rememberAccount([], {
    id: 1,
    username: 'admin@leon.local',
    name: 'Admin',
    role: 1,
    token: 'tok-remembered',
    password: 'secret',
  })
  assert.equal(list.length, 1)
  assert.equal(sanitizeAccountSession(list[0])?.token, 'tok-remembered')
  assert.equal(JSON.stringify(list).includes('secret'), false)
})

test('login view, auth store, account switcher, api, and locales wire Remember Login and logout checks properly', () => {
  const loginView = source('src/views/login/index.vue')
  assert.match(loginView, /NCheckbox/)
  assert.match(loginView, /v-model:checked="form\.remember"/)
  assert.match(loginView, /\$t\('login\.rememberLogin'\)/)
  assert.match(loginView, /buildLoginPayload\(form\.value\)/)
  assert.match(loginView, /shouldPersistAccountSession\(payload\.remember\)/)
  assert.match(loginView, /authStore\.setToken\(res\.data\.token, payload\.remember\)/)
  assert.match(loginView, /authStore\.setToken\(session\.token, true\)/)

  const accountSwitch = source('src/components/apps/AccountSwitch/index.vue')
  assert.match(accountSwitch, /shouldPersistAccountSession\(authStore\.remember\)/)
  assert.match(accountSwitch, /remember: true/)
  assert.match(accountSwitch, /const result = await logoutToken\(session\.token\)/)
  assert.match(accountSwitch, /if \(!result\.revoked\)/)
  assert.match(accountSwitch, /apps\.accountSwitch\.forgetFailed/)

  const apiIndex = source('src/api/index.ts')
  assert.match(apiIndex, /classifyLogoutTokenResponse/)

  const authHelper = source('src/store/modules/auth/helper.ts')
  assert.match(authHelper, /readStoredAuthState/)
  assert.match(authHelper, /writeStoredAuthState/)
  assert.match(authHelper, /removeStoredAuthState\(undefined, remember \? 'all' : 'session'\)/)

  const zh = JSON.parse(source('src/locales/zh-CN.json')) as { login?: { rememberLogin?: string }; apps?: { accountSwitch?: { forgetFailed?: string } } }
  const en = JSON.parse(source('src/locales/en-US.json')) as { login?: { rememberLogin?: string }; apps?: { accountSwitch?: { forgetFailed?: string } } }
  assert.ok((zh.login?.rememberLogin?.length ?? 0) > 0)
  assert.ok((en.login?.rememberLogin?.length ?? 0) > 0)
  assert.ok((zh.apps?.accountSwitch?.forgetFailed?.length ?? 0) > 0)
  assert.ok((en.apps?.accountSwitch?.forgetFailed?.length ?? 0) > 0)
})
