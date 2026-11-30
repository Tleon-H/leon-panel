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

test('remembered login writes AUTH_TOKEN to localStorage and clears sessionStorage', () => {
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

test('non-remembered login writes AUTH_TOKEN to sessionStorage and clears localStorage', () => {
  const local = memoryStorage()
  const session = memoryStorage()
  local.setItem(AUTH_STORAGE_KEY, JSON.stringify({ data: { token: 'old-local', remember: true }, expire: null }))

  writeStoredAuthState({
    token: 'session-only-token',
    userInfo: { id: 2, username: 'guest@leon.local', name: 'Guest', role: 2 },
    visitMode: 0,
    remember: false,
  }, { local, session })

  assert.equal(local.getItem(AUTH_STORAGE_KEY), null)
  assert.ok(session.getItem(AUTH_STORAGE_KEY)?.includes('session-only-token'))

  const active = readStoredAuthState({ local, session })
  assert.equal(active?.token, 'session-only-token')
  assert.equal(active?.remember, false)

  // Closing the browser clears sessionStorage, so no session remains.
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

test('removeStoredAuthState clears both localStorage and sessionStorage and corrupt data is dropped', () => {
  const local = memoryStorage()
  const session = memoryStorage()
  local.setItem(AUTH_STORAGE_KEY, 'not-json')
  session.setItem(AUTH_STORAGE_KEY, JSON.stringify({ data: { token: 'expired' }, expire: 100 }))

  assert.equal(readStoredAuthState({ local, session }, 200), null)
  assert.equal(local.getItem(AUTH_STORAGE_KEY), null)
  assert.equal(session.getItem(AUTH_STORAGE_KEY), null)

  local.setItem(AUTH_STORAGE_KEY, 'a')
  session.setItem(AUTH_STORAGE_KEY, 'b')
  removeStoredAuthState({ local, session })
  assert.equal(local.getItem(AUTH_STORAGE_KEY), null)
  assert.equal(session.getItem(AUTH_STORAGE_KEY), null)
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

test('login view, auth store, account switcher, and locales wire Remember Login properly', () => {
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

  const authHelper = source('src/store/modules/auth/helper.ts')
  assert.match(authHelper, /readStoredAuthState/)
  assert.match(authHelper, /writeStoredAuthState/)
  assert.match(authHelper, /removeStoredAuthState/)

  const zh = JSON.parse(source('src/locales/zh-CN.json')) as { login?: { rememberLogin?: string } }
  const en = JSON.parse(source('src/locales/en-US.json')) as { login?: { rememberLogin?: string } }
  assert.equal(typeof zh.login?.rememberLogin, 'string')
  assert.equal(typeof en.login?.rememberLogin, 'string')
  assert.ok((zh.login?.rememberLogin?.length ?? 0) > 0)
  assert.ok((en.login?.rememberLogin?.length ?? 0) > 0)
})
