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
  title: 'Example', id: 1, itemIconGroupId: 1, icon: { text: 'E', itemType: 1 },
  url: 'https://app.example.test/default', lanUrl: 'https://app.lan.test/lan', openMethod: 3,
}
const admin = { id: 7, username: 'sample-a', role: 1, token: 'fixture-a' }
const member = { id: 8, username: 'sample-b', role: 2, token: 'fixture-b' }
const envelope = data => JSON.stringify({ data, expire: null })
const auth = (user, remember = true) => envelope({ token: user.token, userInfo: user, visitMode: 0, remember })
const modeKey = 'leon.network.mode.7'
const switcher = page => page.getByTestId('network-switch')

async function state(page, mode, status = 'manual') {
  await page.locator(`[data-testid="network-switch"][data-mode="${mode}"][data-status="${status}"]`).waitFor()
}

async function choose(page, mode) {
  await switcher(page).click()
  await page.getByTestId('network-mode-' + mode).click()
  await switcher(page).click()
  await state(page, mode, mode === 'auto' ? 'verified' : 'manual')
}

async function fixture(browser, scenario) {
  const isolated = scenario === 'temporary'
  const immediate = scenario.endsWith('-click')
  const shared = isolated ? member : admin
  const context = await browser.newContext({
    locale: 'zh-CN', serviceWorkers: 'block',
    storageState: { cookies: [], origins: [{ origin, localStorage: [
      { name: 'AUTH_TOKEN', value: auth(shared) },
      { name: 'LEON_ACCOUNT_SESSIONS', value: envelope([admin, member]) },
      { name: modeKey, value: envelope(scenario === 'clear' ? 'lan' : 'auto') },
    ] }] },
  })
  context.setDefaultTimeout(6000)
  const a = await context.newPage()
  const b = await context.newPage()
  if (isolated)
    await a.addInitScript(value => sessionStorage.setItem('AUTH_TOKEN', value), auth(admin, false))
  // Model a queued storage notification. Synchronous clicks and async continuations
  // must still check what the browser actually stores.
  if (immediate || ['clear', 'policy', 'probe', 'auth', 'settings'].includes(scenario))
    await a.addInitScript(() => window.addEventListener('storage', e => e.stopImmediatePropagation(), true))

  let reads = 0
  let probes = 0
  let saves = 0
  const opens = []
  const errors = []
  const heldURL = { policy: origin + policy, probe: endpoint, auth: origin + authInfo }[scenario]
  let release
  const barrier = new Promise(resolve => { release = resolve })
  for (const page of [a, b])
    page.on('pageerror', error => errors.push(error.message.replace(/fixture-[ab]|sample-[ab]|\S+:\/\/\S+/gi, '[fixture]').slice(0, 120)))

  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const first = request.frame().page() === a
    if (first && url.href === endpoint)
      probes++
    if (first && url.pathname === policy)
      reads++
    if (url.pathname === '/api/system/network/save')
      saves++
    if (first && url.href === heldURL)
      await barrier
    if (url.href === endpoint) {
      return route.fulfill({ status: 204, headers: {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Expose-Headers': 'X-Leon-Network',
        'X-Leon-Network': marker,
      } })
    }
    if (url.href === card.url || url.href === card.lanUrl) {
      opens.push(url.href === card.url ? 'default' : 'lan')
      return route.fulfill({ contentType: 'text/html', body: '<title>Fixture</title>' })
    }
    if (url.origin !== origin) {
      errors.push('unexpected origin')
      return route.abort()
    }
    if (url.pathname.startsWith('/api/')) {
      const session = [admin, member].find(item => request.headers().token === item.token)
      const user = session ?? { id: 7, role: 1, name: 'Public' }
      const data = {
        [authInfo]: { visitMode: session ? 0 : 1, user },
        [policy]: { trustedOrigin: '', endpoint, marker },
        '/api/logout': { revoked: true },
        '/api/panel/userConfig/get': { panel: { searchBoxShow: false } },
        '/api/panel/itemIconGroup/getList': { list: [{ id: 1, userId: user.id, title: 'Group', items: [{ ...card, userId: user.id }] }] },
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
    const pending = heldURL && a.waitForRequest(heldURL)
    await a.goto(origin)
    if (pending) {
      await pending
    }
    else if (scenario === 'clear') {
      await state(a, 'lan')
    }
    else {
      await state(a, 'auto', 'verified')
    }

    if (scenario === 'switch') {
      await choose(b, 'lan')
      await state(a, 'lan')
      await choose(a, 'auto')
      await state(b, 'auto', 'verified')
    }
    const initial = [reads, probes]
    if (scenario.startsWith('switch')) {
      await b.getByTestId('home-open-settings').click()
      await b.locator('.leon-starter-nav-item').filter({ hasText: '切换账号' }).click()
      await Promise.all([
        b.waitForEvent('domcontentloaded'),
        b.locator('.account-session:not(.active)').click(),
      ])
      await state(b, 'default')
    }
    else if (scenario.startsWith('logout')) {
      await b.getByTestId('home-open-settings').click()
      await b.getByText('退出登录', { exact: true }).click()
      await Promise.all([
        b.waitForEvent('domcontentloaded'),
        b.locator('.n-dialog').getByText('确定', { exact: true }).click(),
      ])
      if (!immediate) {
        await b.locator('.leon-card-item').first().waitFor()
        await switcher(b).click()
        await b.getByTestId('network-mode-lan').waitFor()
        assert.equal(await b.getByTestId('network-mode-auto').count(), 0)
        await b.getByTestId('network-mode-lan').click()
        await state(b, 'lan')
      }
    }
    else if (scenario === 'clear') {
      await b.evaluate(() => localStorage.clear())
      await a.waitForFunction(() => !localStorage.getItem('AUTH_TOKEN'))
      await open('default')
    }
    else if (isolated) {
      await b.evaluate(() => localStorage.removeItem('AUTH_TOKEN'))
      await a.bringToFront()
      const checked = a.waitForResponse(endpoint)
      await a.evaluate(() => window.dispatchEvent(new Event('online')))
      await checked
      await state(a, 'auto', 'verified')
      await open('lan')
      assert.deepEqual(errors, [])
      console.log('temporary session preserved, LAN opened once')
      return
    }
    else {
      if (scenario === 'settings') {
        await a.getByTestId('home-open-settings').click()
        await a.locator('.leon-starter-nav-item').filter({ hasText: '桌面与布局' }).click()
        await a.getByText('网络', { exact: true }).click()
        await a.getByTestId('network-save').waitFor()
      }
      await b.evaluate(value => localStorage.setItem('AUTH_TOKEN', value), auth(member))
      // Separate renderer processes can observe the write at different times.
      // Deliver the delayed response only once A can read the new identity.
      await a.waitForFunction(value => localStorage.getItem('AUTH_TOKEN') === value, auth(member))
      if (scenario === 'settings') {
        await a.getByTestId('network-save').click()
        await a.getByTestId('network-policy').waitFor({ state: 'detached' })
        await a.keyboard.press('Escape')
      }
      if (heldURL) {
        const received = a.waitForResponse(heldURL)
        release()
        await received
        if (scenario === 'auth') {
          await a.locator('.leon-card-item').first().waitFor()
          assert.equal(await b.evaluate(value => localStorage.getItem('AUTH_TOKEN') === value, auth(member)), true)
        }
      }
    }

    if (immediate) {
      // A is still verified and storage events are withheld. Click before
      // bringing the tab forward or dispatching any lifecycle/network event.
      await a.waitForFunction(value => localStorage.getItem('AUTH_TOKEN') !== value, auth(admin))
      await state(a, 'auto', 'verified')
      await open('default')
    }
    await state(a, 'default')
    if (scenario.startsWith('switch') || scenario.startsWith('logout') || scenario === 'clear')
      assert.deepEqual([reads, probes], initial, 'stale session caused an immediate request')
    const before = [reads, probes]
    await a.bringToFront()
    await a.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('pageshow'))
      window.dispatchEvent(new Event('online'))
    })
    if (!immediate && scenario !== 'clear')
      await open('default')
    await state(a, 'default')
    assert.deepEqual([reads, probes], before, 'stale page rechecked')
    if (scenario === 'policy' || scenario === 'auth')
      assert.equal(probes, 0)
    assert.equal(saves, 0)
    assert.deepEqual(errors, [])
    console.log(scenario, 'default/manual, 0 extra policy reads, 0 extra probes, 1 default open')
  }
  catch (error) {
    console.error(scenario, { reads, probes, opens, saves })
    throw error
  }
  finally {
    release()
    await context.close()
  }
}

for (const name of process.argv.length > 2 ? process.argv.slice(2) : ['firefox', 'chromium', 'webkit']) {
  const browser = await playwright[name].launch()
  console.log(name, browser.version())
  try {
    for (const scenario of ['switch', 'logout', 'switch-click', 'logout-click', 'clear', 'policy', 'probe', 'auth', 'settings', 'temporary'])
      await fixture(browser, scenario)
  }
  finally {
    await browser.close()
  }
}
