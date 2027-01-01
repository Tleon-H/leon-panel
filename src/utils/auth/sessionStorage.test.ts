import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { forgetAccount, rememberAccount, sanitizeAccountSession } from '../account/sessions.ts'
import { loginRetrySeconds, validNewPasswordLength } from './password.ts'
import { beginHomeSession, homeSessionCurrent } from './homeSession.ts'
import {
  AUTH_STORAGE_KEY,
  AUTH_TAB_LOGGED_OUT_KEY,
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

test('a stale home cancels existing work and cannot reactivate or erase a new shared login', () => {
  const pair = { local: memoryStorage(), session: memoryStorage() }
  const old = { token: 'first', userInfo: { id: 7, role: 1 }, remember: true, visitMode: 0 }
  const member = { ...old, token: 'second', userInfo: { id: 8, role: 2 } }
  for (const change of [member, { ...old, token: 'renewed' }, { ...old, userInfo: member.userInfo }, null]) {
    writeStoredAuthState(old, pair)
    const events: string[] = []
    const view = beginHomeSession(old, () => events.push('locked'), pair)
    view.signal.addEventListener('abort', () => events.push('abort'))
    assert.equal(view.current(), true)
    if (change)
      writeStoredAuthState(change, pair)
    else
      removeStoredAuthState(pair)
    assert.equal(view.current(), false)
    assert.deepEqual(readStoredAuthState(pair), change)
    view.dispose()
    writeStoredAuthState(old, pair)
    assert.equal(homeSessionCurrent(), false)
    assert.deepEqual(events, ['abort', 'locked'])
  }
})

test('an intentional local change invalidates old responses without blocking the next login', () => {
  const pair = { local: memoryStorage(), session: memoryStorage() }
  const auth = { token: 'first', userInfo: { id: 1, role: 1 }, remember: true, visitMode: 0 }
  writeStoredAuthState(auth, pair)
  const view = beginHomeSession(auth, () => assert.fail('local transition locked'), pair)
  writeStoredAuthState({ ...auth, userInfo: { ...auth.userInfo, name: 'Changed' } }, pair)
  assert.equal(view.current(), true)
  auth.token = 'next'
  writeStoredAuthState(auth, pair)
  assert.equal(view.current(), false)
  assert.equal(view.signal.aborted, true)
  view.dispose()
  assert.equal(homeSessionCurrent(), true)
  assert.equal(view.current(), false)
})

test('temporary and explicitly signed-out tabs ignore shared login changes', () => {
  const pair = { local: memoryStorage(), session: memoryStorage() }
  const temp = { token: 'temporary', userInfo: { id: 8, role: 2 }, remember: false, visitMode: 0 }
  const shared = { token: 'shared', userInfo: { id: 7, role: 1 }, remember: true, visitMode: 0 }
  writeStoredAuthState(temp, pair)
  const view = beginHomeSession(temp, () => assert.fail('shared login replaced temporary session'), pair)
  writeStoredAuthState(shared, { local: pair.local })
  assert.equal(view.current(), true)
  removeStoredAuthState(pair, 'local')
  assert.equal(view.current(), true)
  view.dispose()
  removeStoredAuthState(pair, 'session')
  const guest = { token: null, userInfo: null, remember: true, visitMode: 1 }
  const signedOut = beginHomeSession(guest, () => assert.fail('explicit logout ignored'), pair)
  writeStoredAuthState(shared, { local: pair.local })
  assert.equal(signedOut.current(), true)
  writeStoredAuthState(guest, pair)
  assert.deepEqual(readStoredAuthState({ local: pair.local }), shared)
  signedOut.dispose()
})

test('remembered login writes AUTH_TOKEN to localStorage and clears this tab sessionStorage', () => {
  const local = memoryStorage()
  const session = memoryStorage()
  session.setItem(AUTH_STORAGE_KEY, JSON.stringify({ data: { token: 'stale-temp', remember: false }, expire: null }))
  session.setItem(AUTH_TAB_LOGGED_OUT_KEY, '1')

  writeStoredAuthState({
    token: 'remembered-token',
    userInfo: { id: 1, username: 'admin@leon.local', name: 'Admin', role: 1 },
    visitMode: 0,
    remember: true,
  }, { local, session })

  assert.equal(session.getItem(AUTH_STORAGE_KEY), null)
  assert.equal(session.getItem(AUTH_TAB_LOGGED_OUT_KEY), null)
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

test('temporary login and logout in Tab 2 stay isolated: Tab 2 stays logged out on refresh while Tab 1 stays remembered', () => {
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

  // Tab 2 explicitly logs out of its temporary session (scope='session'):
  // 1) Tab 1's shared localStorage remembered session stays intact!
  // 2) Refreshing Tab 2 stays logged out (does NOT auto-rehydrate Tab 1's localStorage account)!
  removeStoredAuthState({ local: sharedLocal, session: tab2Session }, 'session')
  assert.equal(tab2Session.getItem(AUTH_STORAGE_KEY), null)
  assert.equal(tab2Session.getItem(AUTH_TAB_LOGGED_OUT_KEY), '1')
  assert.equal(readStoredAuthState({ local: sharedLocal, session: tab2Session }), null)

  // Public-mode visitMode updates while Tab 2 has token=null must not clobber shared localStorage or clear Tab 2's marker.
  writeStoredAuthState({
    token: null,
    userInfo: null,
    visitMode: 1,
    remember: true,
  }, { local: sharedLocal, session: tab2Session })
  assert.equal(readStoredAuthState({ local: sharedLocal, session: tab2Session }), null)

  const tab1AfterTab2Logout = readStoredAuthState({ local: sharedLocal, session: tab1Session })
  assert.equal(tab1AfterTab2Logout?.token, 'rm_alice_token')
  assert.equal(tab1AfterTab2Logout?.remember, true)

  // Subsequent login or account switch in Tab 2 clears the tab-logged-out marker cleanly.
  writeStoredAuthState({
    token: 'ep_carol_token',
    userInfo: { id: 3, username: 'carol@leon.local', name: 'Carol', role: 2 },
    visitMode: 0,
    remember: false,
  }, { local: sharedLocal, session: tab2Session })
  assert.equal(tab2Session.getItem(AUTH_TAB_LOGGED_OUT_KEY), null)
  assert.equal(readStoredAuthState({ local: sharedLocal, session: tab2Session })?.token, 'ep_carol_token')
  assert.equal(readStoredAuthState({ local: sharedLocal, session: tab1Session })?.token, 'rm_alice_token')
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
  session.setItem(AUTH_TAB_LOGGED_OUT_KEY, '1')
  removeStoredAuthState({ local, session }, 'all')
  assert.equal(local.getItem(AUTH_STORAGE_KEY), null)
  assert.equal(session.getItem(AUTH_STORAGE_KEY), null)
  assert.equal(session.getItem(AUTH_TAB_LOGGED_OUT_KEY), null)
})

test('logout confirmation requires HTTP success, code zero and a boolean revocation acknowledgement', () => {
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: 0, revoked: true }), { revoked: true, message: undefined })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: 0, msg: 'OK' }), { revoked: false, message: undefined })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: 0, revoked: 'true' }), { revoked: false, message: undefined })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: 1001, msg: 'Login expired' }), { revoked: false, message: undefined })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: 1000 }), { revoked: false, message: undefined })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: 1200, msg: 'db error' }), { revoked: false, message: 'db error' })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: -1, msg: 'Failed to revoke session from cache' }), { revoked: false, message: 'Failed to revoke session from cache' })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: true, code: undefined }), { revoked: false, message: undefined })
  assert.deepEqual(classifyLogoutTokenResponse({ ok: false, code: 0, revoked: true }), { revoked: false, message: undefined })
})

test('ordinary logout and account removal preserve remembered state until the new server confirms revocation', () => {
  const local = memoryStorage()
  const session = memoryStorage()
  writeStoredAuthState({
    token: 'rm_admin',
    userInfo: { id: 1, username: 'admin@leon.local', name: 'Admin', role: 1 },
    visitMode: 0,
    remember: true,
  }, { local, session })

  const attemptUserInfoLogout = (resp: { code: number; msg?: string; revoked?: boolean }) => {
    const result = classifyLogoutTokenResponse({ ok: true, ...resp })
    if (!result.revoked)
      return { cleared: false, error: result.message || 'logoutFailed' }
    removeStoredAuthState({ local, session }, 'all')
    return { cleared: true, error: null }
  }

  const failedOrdinary = attemptUserInfoLogout({ code: -1, msg: 'Failed to revoke session from cache' })
  assert.equal(failedOrdinary.cleared, false)
  assert.equal(failedOrdinary.error, 'Failed to revoke session from cache')
  assert.equal(attemptUserInfoLogout({ code: 0, msg: 'OK' }).cleared, false)
  assert.equal(attemptUserInfoLogout({ code: 1001, msg: 'Login expired' }).cleared, false)
  assert.equal(readStoredAuthState({ local, session })?.token, 'rm_admin')

  const retriedOrdinary = attemptUserInfoLogout({ code: 0, revoked: true })
  assert.equal(retriedOrdinary.cleared, true)
  assert.equal(readStoredAuthState({ local, session }), null)

  let savedList = rememberAccount([], { id: 1, username: 'admin@leon.local', name: 'Admin', role: 1, token: 'rm_admin' })
  const attemptAccountSwitchForget = (id: number, resp: { code: number; msg?: string; revoked?: boolean }) => {
    const result = classifyLogoutTokenResponse({ ok: true, ...resp })
    if (!result.revoked)
      return { forgotten: false, error: result.message || 'forgetFailed' }
    savedList = forgetAccount(savedList, id)
    return { forgotten: true, error: null }
  }

  const failedSwitch = attemptAccountSwitchForget(1, { code: -1, msg: 'cache error' })
  assert.equal(failedSwitch.forgotten, false)
  assert.equal(attemptAccountSwitchForget(1, { code: 0, msg: 'OK' }).forgotten, false)
  assert.equal(attemptAccountSwitchForget(1, { code: 1001, msg: 'Login expired' }).forgotten, false)
  assert.equal(savedList.length, 1)

  const retriedSwitch = attemptAccountSwitchForget(1, { code: 0, revoked: true })
  assert.equal(retriedSwitch.forgotten, true)
  assert.equal(savedList.length, 0)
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

test('login view, auth store, UserInfo, AccountSwitch, api, and locales wire Remember Login and logout checks properly', () => {
  const loginView = source('src/views/login/index.vue')
  assert.match(loginView, /NCheckbox/)
  assert.match(loginView, /v-model:checked="form\.remember"/)
  assert.match(loginView, /\$t\('login\.rememberLogin'\)/)
  assert.match(loginView, /buildLoginPayload\(form\.value\)/)
  assert.match(loginView, /shouldPersistAccountSession\(payload\.remember\)/)
  assert.match(loginView, /authStore\.setToken\(res\.data\.token, payload\.remember\)/)
  assert.match(loginView, /authStore\.setToken\(session\.token, true\)/)

  const userInfo = source('src/components/apps/UserInfo/index.vue')
  assert.match(userInfo, /const result = await logoutToken\(token\)/)
  assert.match(userInfo, /if \(!result\.revoked\)/)
  assert.match(userInfo, /settingUserInfo\.logoutFailed/)
  const logoutFn = userInfo.slice(userInfo.indexOf('async function logoutApi()'), userInfo.indexOf('function handleSaveInfo()'))
  assert.ok(logoutFn.indexOf('if (!result.revoked)') > 0)
  assert.ok(logoutFn.indexOf('if (!result.revoked)') < logoutFn.indexOf('authStore.removeToken()'))
  assert.ok(logoutFn.indexOf('if (!result.revoked)') < logoutFn.indexOf('logoutSuccess'))

  const accountSwitch = source('src/components/apps/AccountSwitch/index.vue')
  assert.match(accountSwitch, /shouldPersistAccountSession\(authStore\.remember\)/)
  assert.match(accountSwitch, /remember: true/)
  assert.match(accountSwitch, /const result = await logoutToken\(session\.token\)/)
  assert.match(accountSwitch, /if \(!result\.revoked\)/)
  assert.match(accountSwitch, /apps\.accountSwitch\.forgetFailed/)

  const apiIndex = source('src/api/index.ts')
  assert.match(apiIndex, /classifyLogoutTokenResponse/)
  assert.match(apiIndex, /revoked: body\?\.data\?\.revoked/)

  const authHelper = source('src/store/modules/auth/helper.ts')
  assert.match(authHelper, /readStoredAuthState/)
  assert.match(authHelper, /writeStoredAuthState/)
  assert.match(authHelper, /removeStoredAuthState\(undefined, remember \? 'all' : 'session'\)/)

  const zh = JSON.parse(source('src/locales/zh-CN.json')) as {
    login?: { rememberLogin?: string }
    apps?: { accountSwitch?: { forgetFailed?: string } }
    settingUserInfo?: { logoutFailed?: string }
  }
  const en = JSON.parse(source('src/locales/en-US.json')) as {
    login?: { rememberLogin?: string }
    apps?: { accountSwitch?: { forgetFailed?: string } }
    settingUserInfo?: { logoutFailed?: string }
  }
  assert.ok((zh.login?.rememberLogin?.length ?? 0) > 0)
  assert.ok((en.login?.rememberLogin?.length ?? 0) > 0)
  assert.ok((zh.apps?.accountSwitch?.forgetFailed?.length ?? 0) > 0)
  assert.ok((en.apps?.accountSwitch?.forgetFailed?.length ?? 0) > 0)
  assert.ok((zh.settingUserInfo?.logoutFailed?.length ?? 0) > 0)
  assert.ok((en.settingUserInfo?.logoutFailed?.length ?? 0) > 0)
})

test('new password length counts code points, existing passwords remain unrestricted in forms', () => {
  assert.equal(validNewPasswordLength('🍋'.repeat(14)), false)
  assert.equal(validNewPasswordLength('🍋'.repeat(15)), true)
  assert.equal(validNewPasswordLength(' 长'.repeat(64)), true)
  assert.equal(validNewPasswordLength('长'.repeat(129)), false)
  for (const form of ['src/views/login/index.vue', 'src/components/apps/UserInfo/index.vue', 'src/components/apps/Users/EditUser/index.vue']) {
    const template = source(form)
    assert.doesNotMatch(template, /maxlength="20"[^>]*type="password"/)
    assert.match(template, /autocomplete: 'new-password'/)
    assert.match(template, /validNewPasswordLength/)
  }
  assert.equal(loginRetrySeconds('2'), 2)
  assert.equal(loginRetrySeconds('60'), 60)
  for (const header of ['0', '-1', '2.1', 'unknown', undefined, 61])
    assert.equal(loginRetrySeconds(header), null)
})
