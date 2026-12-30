// Run after build, with Playwright available via NODE_PATH. All origins,
// assets, APIs and document navigations are intercepted. No listening server.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'

const { chromium, webkit, devices } = createRequire(import.meta.url)('playwright')
const root = resolve('dist')
assert.ok(existsSync(resolve(root, 'index.html')), 'Build the web client first')
const panel = 'https://panel.example.test'
const endpoint = 'https://check.lan.test/id'
const marker = 'sample_network_123'
const wan = 'https://app.example.test'
const lan = 'https://app.lan.test'

async function exercise(browser, mobile) {
  const context = await browser.newContext({
    ...(mobile ? devices['iPhone 13'] : {}),
    locale: 'zh-CN',
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(6500)
  const errors = []
  const checks = []
  const navigations = []
  let policy = { trustedOrigin: 'https://panel.lan.test', endpoint, marker }
  let answer = 'ok'
  let policyReads = 0
  let hold
  let user = { id: 7, role: 1, name: 'Demo', username: 'demo' }
  let guest = false
  page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.href === endpoint) {
      checks.push(await request.allHeaders())
      if (answer === 'denied')
        return route.abort('accessdenied')
      if (answer === 'hold')
        await new Promise(resolve => { hold = resolve })
      return route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': panel,
          'Access-Control-Expose-Headers': 'X-Leon-Network',
          'X-Leon-Network': answer === 'wrong' ? 'unexpected_marker' : marker,
        },
      })
    }
    if (url.origin === wan || url.origin === lan) {
      navigations.push(url.href)
      return route.fulfill({ contentType: 'text/html', body: '<title>Sample app</title>' })
    }
    if (url.origin !== panel) {
      errors.push('Unexpected origin ' + url.origin)
      return route.abort()
    }
    if (url.pathname.startsWith('/api/')) {
      let data = null
      if (url.pathname === '/api/user/getAuthInfo')
        data = { user, visitMode: guest ? 1 : 0 }
      if (url.pathname === '/api/panel/userConfig/get')
        data = { panel: { layoutMode: 'dock', searchBoxShow: false } }
      if (url.pathname === '/api/system/network/get') {
        policyReads++
        data = policy
      }
      if (url.pathname === '/api/system/network/save')
        policy = request.postDataJSON()
      if (url.pathname === '/api/panel/itemIconGroup/getList') {
        const items = ['Tab', 'Single', 'Frame', 'Here'].map((title, i) => ({
          title, id: i + 1, userId: user.id, itemIconGroupId: 1, sort: i,
          icon: { text: title[0], itemType: 1 }, openMethod: [2, 2, 3, 1][i],
          url: wan + '/' + title, lanUrl: i === 1 ? '' : lan + '/' + title,
        }))
        data = { list: [{ id: 1, userId: user.id, title: 'Examples', items }] }
      }
      return route.fulfill({ json: { code: 0, msg: 'OK', data } })
    }
    const path = resolve(root, url.pathname === '/' ? 'index.html' : url.pathname.slice(1))
    if (!path.startsWith(root + sep) || !existsSync(path))
      return route.fulfill({ status: 404, body: '' })
    return route.fulfill({ path })
  })

  await page.addInitScript(() => {
    if (location.origin !== 'https://panel.example.test' || localStorage.getItem('seeded'))
      return
    const save = (name, data) => localStorage.setItem(name, JSON.stringify({ data, expire: null }))
    save('AUTH_TOKEN', { token: 'mock-session', userInfo: { id: 7 }, visitMode: 0, remember: true })
    save('panelStorage', { ownerUserId: 7, networkMode: 0 })
    localStorage.setItem('seeded', 'yes')
  })

  const globe = page.getByTestId('network-switch')
  const card = title => page.locator('.leon-card-item[aria-label="' + title + '"]')
  const status = value => page.locator('[data-testid="network-switch"][data-status="' + value + '"]').waitFor()
  const mode = value => page.locator('[data-testid="network-switch"][data-mode="' + value + '"]').waitFor()
  const press = target => mobile ? target.tap() : target.click()
  const popup = async (open, url) => {
    const before = navigations.length
    const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 6500 }), open()])
    await tab.waitForURL(url)
    assert.equal(await tab.evaluate(() => window.opener), null)
    await tab.close()
    assert.deepEqual(navigations.slice(before), [url])
  }
  const choose = async (value) => {
    await press(globe)
    await press(page.getByTestId('network-mode-' + value))
    await mode(value)
    await press(globe)
  }
  try {
    await page.goto(panel)
    await mode('lan')
    await card('Tab').waitFor()
    assert.equal(policyReads, 0)
    assert.equal(checks.length, 0)
    await popup(() => press(card('Single')), wan + '/Single')
    await choose('auto')
    await status('verified')
    assert.equal(checks.length, 1)
    for (const header of ['cookie', 'referer', 'token', 'authorization'])
      assert.equal(checks[0][header], undefined, header)

    await popup(() => press(card('Tab')), lan + '/Tab')
    if (!mobile) {
      await popup(() => card('Tab').press('Enter'), lan + '/Tab')
      const dockCard = page.locator('.leon-dock-item[aria-label="Tab"]')
      assert.equal(await dockCard.getAttribute('title'), null)
      assert.match(await dockCard.getAttribute('aria-description'), /app\.lan\.test/)
      await popup(() => dockCard.click(), lan + '/Tab')
      await card('Tab').click({ button: 'right' })
      await page.getByText('默认地址', { exact: true }).hover()
      await popup(() => page.getByText('新标签页打开', { exact: true }).click(), wan + '/Tab')
    }

    answer = 'wrong'
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await status('mismatch')
    await popup(() => press(card('Tab')), wan + '/Tab')
    answer = 'denied'
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await status('unavailable')
    answer = 'hold'
    const pending = page.waitForRequest(endpoint)
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
    await pending
    await status('checking')
    await popup(() => press(card('Tab')), wan + '/Tab')
    await choose('default')
    hold()
    await status('manual')
    await popup(() => press(card('Tab')), wan + '/Tab')

    if (!mobile) {
      await page.getByTestId('home-open-settings').click()
      await page.locator('.leon-starter-nav-item').filter({ hasText: '网络与小组件' }).click()
      await page.getByText('网络', { exact: true }).click()
      const originField = page.getByTestId('network-origin').locator('input')
      await originField.fill(panel)
      await page.getByTestId('network-save').click()
      await page.getByRole('dialog').getByTestId('network-mode-auto').click()
      await status('origin')
      assert.equal(policy.trustedOrigin, panel)
      const previous = checks.length
      await page.reload()
      await status('origin')
      assert.equal(checks.length, previous)
      await card('Frame').click()
      await page.locator('#windowIframeId[src="' + lan + '/Frame"]').waitFor()
      await page.reload()
      await status('origin')
    }
    await choose('lan')
    await press(card('Here'))
    await page.waitForURL(lan + '/Here')

    user = { id: 8, role: 2, name: 'Member', username: 'member' }
    const before = checks.length
    await page.goto(panel)
    await card('Tab').waitFor()
    await mode('default')
    await popup(() => press(card('Tab')), wan + '/Tab')
    guest = true
    user.id = 7
    await page.evaluate(() => localStorage.setItem('leon.network.mode.7', JSON.stringify({ data: 'auto', expire: null })))
    const reads = policyReads
    await page.reload()
    await card('Tab').waitFor()
    await press(globe)
    await page.getByTestId('network-mode-lan').waitFor()
    assert.equal(await page.getByTestId('network-mode-auto').count(), 0)
    assert.equal(policyReads, reads)
    assert.equal(checks.length, before)
    assert.deepEqual(errors, [])
    console.log(browser.browserType().name(), browser.version(), mobile ? 'mobile' : 'desktop', 'PASS')
  }
  catch (error) {
    console.error({ errors, checks: checks.length, navigations, policyReads, status: await globe.getAttribute('data-status', { timeout: 500 }).catch(() => null) })
    throw error
  }
  finally {
    hold?.()
    await context.close()
  }
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    await exercise(browser, false)
    await exercise(browser, true)
  }
  finally {
    await browser.close()
  }
}
