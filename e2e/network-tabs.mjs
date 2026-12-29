// Build first. Run with Playwright and its Firefox, Chromium and WebKit engines.
// Two independent pages share real origin storage. No request leaves the fixture.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'

const playwright = createRequire(import.meta.url)('playwright')
const root = resolve('dist')
assert.ok(existsSync(resolve(root, 'index.html')))
const origin = 'https://panel.example.test'
const endpoint = 'https://check.lan.test/id'
const marker = 'sample_network_123'
const policy = '/api/system/network/get'
const authInfo = '/api/user/getAuthInfo'
const card = {
  title: 'Admin private',
  id: 1,
  itemIconGroupId: 1,
  icon: { text: 'E', itemType: 1 },
  url: 'https://app.example.test/default',
  lanUrl: 'https://app.lan.test/lan',
  openMethod: 3,
}
const listPath = '/api/panel/itemIconGroup/getList'
const logoutPath = '/api/logout'
const updatePath = '/api/user/updateInfo'
const admin = { id: 7, name: 'Admin', username: 'sample-a', role: 1, token: 'fixture-a' }
const member = { id: 8, name: 'Member', username: 'sample-b', role: 2, token: 'fixture-b' }
const envelope = data => JSON.stringify({ data, expire: null })
const auth = (user, remember = true) => envelope({ token: user.token, userInfo: user, visitMode: 0, remember })
const modeKey = 'leon.network.mode.7'
const switcher = page => page.getByTestId('network-switch')

async function state(page, mode, status = 'manual') {
  await page.locator(`[data-testid="network-switch"][data-mode="${mode}"][data-status="${status}"]`).waitFor()
}

async function choose(page, mode) {
  await switcher(page).click()
  await page.getByTestId(`network-mode-${mode}`).click()
  await switcher(page).click()
  await state(page, mode, mode === 'auto' ? 'verified' : 'manual')
}

const restricted = page => page.getByRole('link', { name: card.title })
const pane = page => page.locator('.leon-starter-pane')
const saveProfile = page => pane(page).getByText('保存', { exact: true })

async function settings(page) {
  await page.getByTestId('home-open-settings').click()
  await page.locator('.leon-starter-nav-item').filter({ hasText: '网络与小组件' }).click()
  await page.getByText('网络', { exact: true }).click()
  await page.getByTestId('network-save').waitFor()
}

async function editProfile(page) {
  await page.getByTestId('home-open-settings').click()
  await page.locator('.leon-starter-nav-item').filter({ hasText: '我的信息' }).click()
  await pane(page).getByText('编辑', { exact: true }).click()
  await pane(page).locator('input:not([readonly])').first().fill('Changed')
}

// A guarded pointerdown removes the target before pointerup. Use one physical
// click so an automation retry cannot hit the new refresh control instead.
async function clickOnce(page, target) {
  await target.scrollIntoViewIfNeeded()
  const point = await target.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    if (!element.contains(document.elementFromPoint(x, y)))
      throw new Error('Stale action is not under the pointer')
    return { x, y }
  })
  await page.mouse.click(point.x, point.y)
}

async function logout(page) {
  await page.getByTestId('home-open-settings').click()
  await page.locator('.leon-starter-nav-item').filter({ hasText: '我的信息' }).click()
  await page.getByText('退出登录', { exact: true }).click()
  await page.locator('.n-dialog').getByText('确定', { exact: true }).click()
}

async function switchAccount(page) {
  await page.getByTestId('home-open-settings').click()
  await page.locator('.leon-starter-nav-item').filter({ hasText: '切换账号' }).click()
  await page.locator('.account-session:not(.active)').click()
}

function assertCurrentUser(page, id) {
  return page.waitForFunction((id) => {
    const auth = JSON.parse(localStorage.getItem('AUTH_TOKEN'))?.data
    return id ? (auth?.userInfo?.id === id && auth.visitMode === 0) : (!auth?.token && auth?.visitMode === 1)
  }, id)
}

async function fixture(browser, scenario) {
  const tempA = scenario === 'temporary' || scenario === 'both-temporary'
  const tempB = scenario === 'other-temporary' || scenario === 'both-temporary'
  const isolated = tempA || tempB
  const immediate = scenario.endsWith('-click') || scenario === 'clear'
  const signedOut = scenario.startsWith('logout') && scenario !== 'logout-late'
  const shared = scenario === 'temporary' ? member : admin
  const context = await browser.newContext({
    locale: 'zh-CN',
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 720 },
    storageState: {
      cookies: [],
      origins: [{
        origin,
        localStorage: [
          { name: 'AUTH_TOKEN', value: auth(shared) },
          { name: 'LEON_ACCOUNT_SESSIONS', value: envelope([admin, member]) },
          { name: modeKey, value: envelope(scenario === 'clear' ? 'lan' : 'auto') },
        ],
      }],
    },
  })
  context.setDefaultTimeout(7500)
  const a = await context.newPage()
  const b = await context.newPage()
  if (tempA)
    await a.addInitScript(value => sessionStorage.setItem('AUTH_TOKEN', value), auth(admin, false))
  if (tempB) {
    await b.addInitScript((value) => {
      if (!sessionStorage.getItem('AUTH_TAB_LOGGED_OUT'))
        sessionStorage.setItem('AUTH_TOKEN', value)
    }, auth(member, false))
  }
  const heldURL = {
    'policy': origin + policy,
    'probe': endpoint,
    'auth': origin + authInfo,
    'list': origin + listPath,
    'expired': origin + listPath,
    'abort': origin + listPath,
    'logout-late': origin + logoutPath,
    'profile-late': origin + authInfo,
  }[scenario]
  // Deliberately withhold storage events in the renderer to test each fallback
  // independently. Other cases exercise real, unmodified browser delivery.
  if (immediate || scenario.endsWith('-close') || ['restore', 'settings', 'autosave'].includes(scenario) || (heldURL && scenario !== 'abort'))
    await a.addInitScript(() => window.addEventListener('storage', e => e.stopImmediatePropagation(), true))

  const traffic = []
  const opens = []
  const errors = []
  const profiles = new Map([[admin.id, admin.name], [member.id, member.name]])
  let holding = !!heldURL && !scenario.endsWith('-late')
  let release
  const barrier = new Promise((resolve) => {
    release = resolve
  })
  a.on('request', (request) => {
    const url = new URL(request.url())
    if (url.href === endpoint || url.pathname.startsWith('/api/'))
      traffic.push(url.href === endpoint ? 'probe' : url.pathname)
  })
  for (const page of [a, b])
    page.on('pageerror', error => errors.push(error.message.replace(/fixture-[ab]|sample-[ab]|\S+:\/\/\S+/gi, '[fixture]').slice(0, 120)))

  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const first = request.frame().page() === a
    if (first && holding && url.href === heldURL) {
      await barrier
      if (scenario === 'expired')
        return route.fulfill({ json: { code: 1001, data: null } })
    }
    if (url.href === endpoint) {
      return route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Expose-Headers': 'X-Leon-Network',
          'X-Leon-Network': marker,
        },
      })
    }
    if (url.origin === new URL(card.url).origin || url.origin === new URL(card.lanUrl).origin) {
      opens.push(url.pathname)
      return route.fulfill({ contentType: 'text/html', body: '<title>Fixture</title>' })
    }
    if (url.origin !== origin) {
      errors.push('unexpected origin')
      return route.abort()
    }
    if (url.pathname.startsWith('/api/')) {
      const session = [admin, member].find(item => request.headers().token === item.token)
      if (url.pathname === updatePath)
        profiles.set(session?.id, request.postDataJSON().name)
      const user = session ? { ...session, name: profiles.get(session.id) } : { id: 7, role: 1, name: 'Public' }
      const title = session === admin ? card.title : session === member ? 'Member card' : 'Public card'
      const item = session === admin ? card : { ...card, title, url: `${card.url}/other`, lanUrl: `${card.lanUrl}/other` }
      const data = {
        [authInfo]: { visitMode: session ? 0 : 1, user },
        [policy]: { trustedOrigin: '', endpoint, marker },
        [logoutPath]: { revoked: true },
        '/api/system/komari/overview': session === admin ? { accountId: admin.id, overview: { nodes: [], updated: null, url: '' } } : null,
        '/api/panel/userConfig/get': { panel: { searchBoxShow: true, searchBoxSearchIcon: true } },
        [listPath]: { list: [{ id: 1, userId: user.id, title: `${title} group`, items: [{ ...item, userId: user.id }] }] },
      }[url.pathname] ?? null
      return route.fulfill({ json: { code: 0, msg: 'OK', data } })
    }
    const path = resolve(root, url.pathname === '/' ? 'index.html' : url.pathname.slice(1))
    if (!path.startsWith(root + sep) || !existsSync(path))
      return route.fulfill({ status: 404, body: '' })
    return route.fulfill({ path })
  })

  async function open(expected) {
    await a.locator('.leon-card-item .app-icon').first().click()
    await a.locator('#windowIframeId').waitFor()
    assert.deepEqual(opens, [expected])
  }

  try {
    await b.goto(origin)
    if (!isolated)
      await state(b, scenario === 'clear' ? 'lan' : 'auto', scenario === 'clear' ? 'manual' : 'verified')
    const pending = holding && a.waitForRequest(heldURL)
    const ready = a.waitForResponse(res => res.url().endsWith('/system/moduleConfig/getByName')
      && res.request().postDataJSON().name === 'module-leonStudioCustomCode')
    await a.goto(origin)
    await ready
    if (pending)
      await pending
    if (!['auth', 'policy', 'probe'].includes(scenario))
      await state(a, scenario === 'clear' ? 'lan' : 'auto', scenario === 'clear' ? 'manual' : 'verified')
    if (!holding)
      await restricted(a).waitFor()

    if (scenario === 'switch') {
      await a.locator('.komari-anchor .pill').waitFor()
      await choose(b, 'lan')
      await state(a, 'lan')
      await choose(a, 'auto')
      await state(b, 'auto', 'verified')
      await b.evaluate(value => localStorage.setItem('appSetting', value), envelope({ theme: 'dark', language: 'zh-CN' }))
      await a.locator('html.dark').waitFor()
      await a.locator('.search-box input').fill('Admin')
      await a.locator('.leon-search-hit').waitFor()
    }
    if (scenario.includes('settings') || scenario.endsWith('-close') || scenario === 'control')
      await settings(a)
    if (scenario.includes('profile'))
      await editProfile(a)
    if (scenario === 'profile-valid') {
      await saveProfile(a).click()
      await pane(a).getByText('编辑', { exact: true }).waitFor()
      assert.equal((await pane(a).innerText()).split(/\s+/).includes('Changed'), true)
      await b.waitForFunction(() => JSON.parse(localStorage.getItem('AUTH_TOKEN')).data.userInfo.name === 'Changed')
      await state(b, 'auto', 'verified')
      await restricted(b).waitFor()
      assert.equal(profiles.get(admin.id), 'Changed')
      assert.equal(profiles.get(member.id), member.name)
      assert.deepEqual(errors, [])
      console.log('profile-valid: current profile saved, second tab still active')
      return
    }
    if (scenario === 'autosave') {
      await a.getByTestId('home-open-settings').click()
      await a.getByTestId('appearance-layout').click()
      const toggle = a.getByTestId('layout-seconds')
      await toggle.click()
      assert.equal(await toggle.getAttribute('aria-checked'), 'true')
    }

    if (scenario === 'control') {
      const refreshed = a.waitForResponse(origin + listPath)
      await a.keyboard.press('Escape')
      await refreshed
      await pane(a).waitFor({ state: 'detached' })
      await choose(a, 'default')
      await state(b, 'default')
      await open('/default')
      assert.deepEqual(errors, [])
      console.log('control: valid settings close, same-account sync, 1 default open')
      return
    }

    if (scenario.endsWith('-late')) {
      holding = true
      const sent = a.waitForRequest(heldURL)
      if (scenario === 'logout-late')
        await logout(a)
      else
        await saveProfile(a).click()
      await sent
    }

    const before = traffic.length
    const failed = scenario === 'abort' && a.waitForEvent('requestfailed', req => req.url() === heldURL)
    if (scenario === 'clear') {
      await b.evaluate(() => localStorage.clear())
      await a.waitForFunction(() => !localStorage.getItem('AUTH_TOKEN'))
    }
    else if (scenario === 'autosave') {
      // Queue a real debounced save, then replace the login before it fires.
      // Without storage events it must be stopped at request dispatch.
      await b.evaluate(value => localStorage.setItem('AUTH_TOKEN', value), auth(member))
    }
    else {
      const nextCard = (signedOut || isolated) ? 'Public card' : 'Member card'
      const loaded = b.waitForEvent('domcontentloaded')
      if (signedOut || isolated)
        await logout(b)
      else
        await switchAccount(b)
      await loaded
      await b.getByRole('link', { name: nextCard }).waitFor()
      await state(b, 'default')
      assert.equal(await restricted(b).count(), 0)
      await assertCurrentUser(a, tempB ? admin.id : (signedOut || isolated) ? null : member.id)
      if (signedOut) {
        await switcher(b).click()
        await b.getByTestId('network-mode-lan').waitFor()
        assert.equal(await b.getByTestId('network-mode-auto').count(), 0)
        await b.getByTestId('network-mode-lan').click()
        await state(b, 'lan')
      }
    }
    if (isolated) {
      if (tempB) {
        await b.reload()
        await b.getByRole('link', { name: 'Public card' }).waitFor()
        assert.equal(await b.evaluate(() => sessionStorage.getItem('AUTH_TAB_LOGGED_OUT')), '1')
        await assertCurrentUser(a, admin.id)
      }
      await a.bringToFront()
      const checked = a.waitForResponse(endpoint)
      await a.evaluate(() => window.dispatchEvent(new Event('online')))
      await checked
      await state(a, 'auto', 'verified')
      await open('/lan')
      assert.deepEqual(errors, [])
      console.log(scenario, 'temporary session isolated, LAN opened once')
      return
    }

    if (heldURL) {
      const settled = failed || a.waitForResponse(heldURL)
      release()
      await settled
    }
    if (immediate) {
      // Actual click before any restore/online event. The old view is still visible.
      await state(a, scenario === 'clear' ? 'lan' : 'auto', scenario === 'clear' ? 'manual' : 'verified')
      if (scenario.includes('profile'))
        await clickOnce(a, saveProfile(a))
      else
        await clickOnce(a, restricted(a).locator('.app-icon'))
    }
    if (scenario.endsWith('-close'))
      await a.keyboard.press('Escape')
    if (scenario === 'settings')
      await clickOnce(a, a.getByTestId('network-save'))
    if (scenario === 'restore')
      await a.evaluate(() => window.dispatchEvent(new Event('pageshow')))

    await a.getByTestId('home-session-locked').waitFor()
    await a.bringToFront()
    await a.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      document.dispatchEvent(new Event('resume'))
      window.dispatchEvent(new Event('pageshow'))
      window.dispatchEvent(new Event('online'))
    })
    await a.keyboard.press('Escape')
    assert.equal(await a.locator('.leon-card-item, [data-group-id], .search-box, .n-modal, .n-dialog, #windowIframeId, .komari-anchor, .n-message').count(), 0)
    assert.equal(await a.getByText('Admin private group', { exact: true }).count(), 0)
    assert.equal(await switcher(a).count(), 0)
    assert.deepEqual(traffic.slice(before), [], 'old page sent requests')
    assert.deepEqual(opens, [], 'old page opened a private address')
    if (scenario === 'policy' || scenario === 'auth')
      assert.equal(traffic.includes('probe'), false)
    assert.equal(traffic.includes('/api/system/network/save'), false)
    assert.equal(profiles.get(admin.id), scenario === 'profile-late' ? 'Changed' : admin.name)
    assert.equal(profiles.get(member.id), member.name)
    if (scenario !== 'clear') {
      await assertCurrentUser(b, signedOut ? null : member.id)
      if (scenario === 'switch' || scenario === 'logout' || scenario.includes('profile') || scenario === 'logout-late') {
        const title = signedOut ? 'Public card' : 'Member card'
        const order = scenario.endsWith('-profile') ? [b, a] : [a, b]
        for (const page of order) {
          if (page === a)
            await a.getByTestId('home-session-refresh').click()
          else
            await b.reload()
          await page.getByRole('link', { name: title }).waitFor()
          assert.equal(await restricted(page).count(), 0)
          await assertCurrentUser(page, signedOut ? null : member.id)
          await state(page, signedOut ? 'lan' : 'default')
        }
        await open(signedOut ? '/lan/other' : '/default/other')
      }
    }
    assert.deepEqual(errors, [])
    console.log(scenario, 'locked, no stale requests or navigation')
  }
  catch (error) {
    console.error(scenario, { traffic, opens, errors })
    throw error
  }
  finally {
    release()
    await context.close()
  }
}

const scenarios = [
  'control', 'switch', 'logout', 'switch-click', 'logout-click', 'clear', 'restore',
  'switch-settings', 'logout-settings', 'switch-close', 'logout-close', 'settings',
  'autosave', 'other-temporary', 'both-temporary',
  'profile-valid', 'switch-profile', 'logout-profile', 'switch-profile-click', 'logout-profile-click', 'profile-late', 'logout-late',
  'policy', 'probe', 'auth', 'list', 'expired', 'abort', 'temporary',
]
const failures = []
for (const name of process.argv.length > 2 ? process.argv.slice(2) : ['firefox', 'chromium', 'webkit']) {
  const browser = await playwright[name].launch()
  console.log(name, browser.version())
  try {
    for (const scenario of scenarios) {
      try {
        await fixture(browser, scenario)
      }
      catch (error) {
        failures.push(new Error(`${name} ${scenario}`, { cause: error }))
      }
    }
  }
  finally {
    await browser.close()
  }
}
if (failures.length)
  throw new AggregateError(failures, 'Two-tab session regressions')
