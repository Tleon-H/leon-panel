// Run after build with Playwright. All assets and API calls stay in this fixture.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'

const playwright = createRequire(import.meta.url)('playwright')
const root = resolve('dist')
const origin = 'https://panel.example.test'
const user = { id: 7, name: 'Example', username: 'example', role: 1 }
const items = [1, 2, 3].map(id => ({
  id,
  userId: user.id,
  itemIconGroupId: 1,
  title: `Example ${id}`,
  icon: { itemType: 1, text: 'E' },
  url: 'https://app.example.test/',
}))
const savePath = '/api/system/network/save'
const entry = (name, data) => ({ name, value: JSON.stringify({ data, expire: null }) })

async function exercise(browser, width, theme) {
  const mobile = width === 390
  const context = await browser.newContext({
    viewport: { width, height: mobile ? 844 : 720 },
    hasTouch: mobile,
    isMobile: mobile && browser.browserType().name() !== 'firefox',
    locale: 'zh-CN',
    serviceWorkers: 'block',
    storageState: {
      cookies: [],
      origins: [{
        origin,
        localStorage: [
          entry('appSetting', { theme, language: 'zh-CN' }),
          entry('AUTH_TOKEN', { token: 'fixture', userInfo: user, visitMode: 0, remember: true }),
          entry('leon.network.mode.7', 'auto'),
        ],
      }],
    },
  })
  const page = await context.newPage()
  page.setDefaultTimeout(7500)
  const errors = []
  const saves = []
  const samples = []
  const positions = {}
  let policy = { trustedOrigin: origin, endpoint: '', marker: '' }
  page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      errors.push('Unexpected external request')
      return route.abort()
    }
    if (!url.pathname.startsWith('/api/')) {
      const file = resolve(root, url.pathname === '/' ? 'index.html' : url.pathname.slice(1))
      return (file.startsWith(root + sep) && existsSync(file)) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 })
    }
    if (url.pathname === savePath) {
      policy = route.request().postDataJSON()
      saves.push(policy)
    }
    const data = {
      '/api/user/getAuthInfo': { user, visitMode: 0 },
      '/api/system/network/get': policy,
      '/api/panel/userConfig/get': { panel: { searchBoxShow: false } },
      '/api/panel/itemIconGroup/getList': { list: [{ id: 1, userId: user.id, title: 'Examples', items }] },
    }[url.pathname] ?? null
    return route.fulfill({ json: { code: 0, msg: 'OK', data } })
  })

  const press = target => mobile ? target.tap() : target.click()
  const pane = page.locator('.leon-starter-pane')
  const tab = name => press(pane.locator('.n-tabs-tab').filter({ hasText: name }))
  const cards = () => page.locator('.leon-card-item').evaluateAll(nodes => nodes.map((node) => {
    const { x, y, width, height } = node.getBoundingClientRect()
    return [x, y, width, height]
  }))
  async function app(name) {
    if (mobile)
      await press(page.locator('.leon-starter-collapse-btn'))
    await press(page.locator('.leon-starter-nav-item').filter({ hasText: name }))
  }
  async function measure(name) {
    // On narrow screens the app menu occupies the entire pane until collapsed.
    if (mobile)
      await page.locator('.leon-starter-layout .n-layout-sider').waitFor({ state: 'hidden' })
    samples.push(await pane.evaluate((el, name) => ({
      name,
      width: el.clientWidth,
      gutter: el.offsetWidth - el.clientWidth,
      overflow: el.scrollWidth - el.clientWidth,
      extraHeight: el.scrollHeight - el.clientHeight,
      mode: getComputedStyle(el).overflowY,
      tabs: el.querySelector('.n-tabs-nav-scroll-wrapper')?.clientWidth,
      card: el.querySelector('[data-testid="network-policy"]')?.offsetWidth,
      top: el.scrollTop,
      outside: document.documentElement.scrollWidth - innerWidth,
    }), name))
  }

  try {
    await page.goto(origin)
    await page.locator(`html.${theme} [data-testid="network-switch"][data-status="origin"]`).waitFor()
    await page.locator('.leon-card-item').first().waitFor()
    positions.before = await cards()
    assert.equal(positions.before.length, 3)
    await press(page.getByTestId('home-open-settings'))
    await app('我的信息')
    await pane.getByText('编辑', { exact: true }).waitFor()
    await measure('profile')
    await app('外观与布局')
    await page.getByTestId('layout-mode-select').waitFor()
    await measure('layout')
    await press(page.getByTestId('appearance-layout'))
    await page.getByTestId('layout-logo').waitFor()
    await measure('page')
    await app('网络与小组件')
    await page.getByTestId('visual-widget-picker').waitFor()
    await measure('initial-widgets')
    await tab('网络')
    const save = page.getByTestId('network-save')
    await save.waitFor()
    await measure('network')
    const trustedOrigin = 'https://panel.lan.test:8443'
    await page.getByTestId('network-origin').locator('input').fill(trustedOrigin)
    await Promise.all([page.waitForResponse(origin + savePath), press(save)])
    await page.locator('[data-testid="network-switch"][data-status="unconfigured"]').waitFor()
    await measure('saved')
    positions.during = await cards()
    await tab('桌面小组件')
    await page.getByTestId('visual-widget-picker').waitFor()
    await measure('widgets')
    await tab('网络')
    await save.waitFor()
    assert.equal(await page.getByTestId('network-origin').locator('input').inputValue(), trustedOrigin)
    await measure('reopen')
    await app('我的信息')
    await pane.getByText('编辑', { exact: true }).waitFor()
    await measure('profile-again')
    await page.keyboard.press('Escape')
    await pane.waitFor({ state: 'detached' })
    positions.after = await cards()
    assert.deepEqual(positions.during, positions.before)
    assert.deepEqual(positions.after, positions.before)
    assert.deepEqual(saves, [{ trustedOrigin, endpoint: '', marker: '' }])
    assert.deepEqual(errors, [])
    const studio = samples.filter(sample => sample.tabs !== undefined)
    assert.equal(studio.length, 5)
    assert.ok(studio.some(sample => sample.extraHeight > 0))
    assert.ok(studio.some(sample => sample.extraHeight === 0))
    assert.ok(studio.find(sample => sample.name === 'saved').top > 0)
    const policyCards = studio.filter(sample => sample.card !== undefined)
    assert.equal(policyCards.length, 3)
    assert.equal(new Set(policyCards.map(sample => sample.card)).size, 1)
    for (const sample of studio) {
      assert.equal(sample.width, studio[0].width)
      assert.equal(sample.gutter, studio[0].gutter)
      assert.equal(sample.tabs, studio[0].tabs)
    }
    for (const sample of samples) {
      assert.equal(sample.overflow, 0)
      assert.equal(sample.outside, 0)
      if (sample.name.startsWith('profile'))
        assert.equal(sample.mode, 'auto')
    }
    assert.equal(samples[0].width, samples.at(-1).width)
  }
  finally {
    console.log(browser.browserType().name(), width, theme, JSON.stringify({ samples, positions, saves: saves.length, errors }))
    await context.close()
  }
}

const failures = []
for (const name of process.argv.length > 2 ? process.argv.slice(2) : ['webkit', 'chromium', 'firefox']) {
  const browser = await playwright[name].launch()
  try {
    for (const width of [1280, 390]) {
      for (const theme of ['light', 'dark']) {
        try {
          await exercise(browser, width, theme)
        }
        catch (error) {
          failures.push(new Error(`${name} ${width} ${theme}`, { cause: error }))
        }
      }
    }
  }
  finally {
    await browser.close()
  }
}
if (failures.length)
  throw new AggregateError(failures, 'Network settings layout regressions')
