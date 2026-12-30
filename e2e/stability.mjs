// Production build, synthetic accounts only. Run with Playwright on NODE_PATH.
// No request, including icons, navigation or account changes, reaches a server.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
})
const root = resolve('dist')
const origin = 'https://panel.example.test'
const user = { id: 7, role: 1, name: 'Example', username: 'sample' }
const otherUser = { id: 8, name: 'Second', username: 'other', role: 2, token: 'fixture-b' }
const studio = 'module-leonStudioConfig'
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const widgets = count => Array.from({ length: count }, (_, i) => ({
  type: 'memo', id: 'memo-' + i, title: 'Note ' + i, content: 'Draft ' + i, enabled: true, colSpan: 1,
}))
const panel = {
  maxWidth: '87', maxWidthUnit: '%', marginX: 0, marginTop: 7, marginBottom: 12, layoutMode: 'compact',
  logoText: 'Example', footerHtml: '', clockShowSecond: false, searchBoxShow: true, searchBoxSearchIcon: false,
  systemMonitorShow: false, systemMonitorShowTitle: true, systemMonitorPublicVisitModeShow: false,
  netModeChangeButtonShow: false, iconTextInfoHideDescription: true, iconTextIconHideTitle: true,
  extra: { list: [false, 0, '', null] }, customZero: 0, customNull: null,
}
const originalStudio = count => ({
  widgets: widgets(count),
  effects: { clockGreeting: 'Hello', enhancedClock: true, gridOverlay: true, reduceMotion: true, hardShadowHover: false },
  modular: { fontPreset: 'studio-mono', custom: null }, extra: 0,
})
async function run(name, fn, count = 1, read = '') {
  if (process.argv.length > 2 && !process.argv.slice(2).includes(name))
    return
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 }, locale: 'zh-CN', serviceWorkers: 'block',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(4000)
  const errors = []
  const requests = []
  const state = {
    panel: { ...panel, backgroundImageSrc: '/custom-wall.svg', cardSurface: 'ocean-glass' },
    config: originalStudio(count), read, fail: '', requests, held: Promise.withResolvers(), foreignWrites: 0,
  }
  if (name.startsWith('scope-session-'))
    Object.assign(state.panel, { iconStyle: 1, iconTextInfoHideDescription: false, iconMonochrome: true })
  page.on('pageerror', error => errors.push(error.name))
  await context.addInitScript((user) => {
    const put = (key, data) => localStorage.setItem(key, JSON.stringify({ data, expire: null }))
    if (!localStorage.getItem('AUTH_TOKEN')) {
      put('AUTH_TOKEN', { token: 'fixture-a', userInfo: user, visitMode: 0, remember: true })
      put('appSetting', { language: 'zh-CN', theme: 'light' })
      put('leon.network.mode.7', 'lan')
    }
  }, user)
  await context.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin)
      return route.abort()
    const path = url.pathname
    if (!path.startsWith('/api/')) {
      const file = resolve(root, path === '/' ? 'index.html' : path.slice(1))
      return file.startsWith(root + sep) && existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 })
    }
    const body = req.postDataJSON() || {}
    const reply = data => route.fulfill({ json: { code: 0, msg: 'OK', data } })
    const fault = async (kind) => {
      if (kind === 'offline' || kind === 'timeout')
        return route.abort(kind === 'offline' ? 'internetdisconnected' : 'timedout')
      if (kind === 'http')
        return route.fulfill({ status: 503, json: { code: 0 } })
      if (kind === 'invalid')
        return reply({ widgets: 'bad' })
      if (kind === 'missing')
        return route.fulfill({ json: { code: 0 } })
      return route.fulfill({ json: { code: -1, msg: 'Rejected' } })
    }
    const second = req.headers().token === otherUser.token
    if (path === '/api/login')
      return reply(otherUser)
    if (path.endsWith('/getAuthInfo'))
      return reply({ user: second ? otherUser : user, visitMode: 0 })
    if (path.endsWith('/itemIconGroup/getList'))
      return reply({ list: [1, 2].map(id => ({ id, userId: second ? 8 : 7, title: 'Group ' + id, items: [] })) })
    if (path.endsWith('/userConfig/get'))
      return reply({ panel: state.panel })
    if (path.endsWith('/moduleConfig/getByName') && body.name === studio) {
      if (second)
        return reply(originalStudio(2))
      if (state.read === 'hold') {
        await state.held.promise
        return reply(originalStudio(3))
      }
      return state.read ? fault(state.read) : reply(state.config)
    }
    if (path.endsWith('/save') || path.endsWith('/set') || path.endsWith('/saveDesktopLayout') || path.endsWith('/edit')) {
      if (second)
        state.foreignWrites++
      requests.push(body)
      if (state.fail === 'hold')
        await state.held.promise
      else if (state.fail)
        return fault(state.fail)
      if (body.panel) {
        state.panel = body.panel
        return reply({ panel: state.panel })
      }
      if (body.name === studio) {
        state.config = body.value
        return reply({ value: state.config })
      }
      if (body.studioConfig)
        state.config = body.studioConfig
    }
    return reply(null)
  })
  const id = testId => page.getByTestId(testId)
  const open = async (app = '外观与布局', section = 'layout') => {
    if (!await page.locator('.leon-starter-nav-item').first().isVisible())
      await id('home-open-settings').click()
    await page.locator('.leon-starter-nav-item').filter({ hasText: app }).click()
    if (app === '外观与布局')
      await id('appearance-' + section).click()
  }
  const picker = async () => {
    await open('网络与小组件')
    await page.getByText('桌面小组件', { exact: true }).first().click()
    await id('visual-widget-picker').waitFor()
  }
  const save = () => id('desktop-edit-save').click()
  const noSuccess = async () => {
    assert.equal(await page.locator('.n-message--success-type').count(), 0)
    assert.doesNotMatch(await page.locator('body').innerText(), /保存成功|桌面布局已保存|已重置所列样式/)
  }
  try {
    await page.goto(origin)
    await id('home-open-settings').waitFor()
    await fn({ page, context, state, requests, open, picker, id, save, noSuccess })
    assert.deepEqual(errors, [])
    assert.equal(state.foreignWrites, 0)
    console.log('PASS', name)
  }
  catch (error) {
    console.error('FAIL', name)
    throw error
  }
  finally {
    state.held.resolve()
    await context.close()
  }
}

try {
  await run('appearance-local', async ({ page, requests, id }) => {
    await id('home-open-settings').click()
    await id('text-size-standard').waitFor()
    const panelBefore = await page.evaluate(() => localStorage.getItem('panelStorage'))
    for (const section of ['themes', 'layout', 'cards', 'wallpaper', 'effects', 'common']) {
      await id('appearance-' + section).click()
      assert.equal(await id('appearance-' + section).getAttribute('aria-pressed'), 'true')
      assert.equal(await id('layout-mode-select').count(), section === 'common' ? 1 : 0)
      assert.equal(await id('modular-font-rounded-ui').count(), section === 'effects' ? 1 : 0)
      assert.equal(await page.locator('[data-testid^=preset-apply-]').count(), section === 'themes' ? 13 : 0)
    }
    for (const size of ['standard', 'larger', 'large']) {
      await id('text-size-' + size).press('Space')
      assert.equal(await id('text-size-' + size).getAttribute('aria-pressed'), 'true')
      assert.equal(await page.evaluate(() => localStorage.getItem('appSetting.textSize')), size)
    }
    await id('color-mode').selectOption('schedule')
    assert.match(await id('theme-schedule-hint').innerText(), /06:00.*18:00/)
    await page.keyboard.press('Escape')
    await wait(700)
    assert.equal(await page.evaluate(() => localStorage.getItem('panelStorage')), panelBefore)
    assert.equal(requests.length, 0)
    await page.reload()
    await id('home-open-settings').click()
    assert.equal(await id('color-mode').inputValue(), 'schedule')
    assert.equal(await id('text-size-large').getAttribute('aria-pressed'), 'true')
    assert.equal(requests.length, 0)
  })
  await run('picker-focus', async ({ page, requests, id, state }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await id('home-open-settings').click()
    await id('appearance-cards').click()
    const background = page.locator('[data-color=cardBackgroundColor]')
    const popup = page.locator('.n-color-picker-panel')
    const focused = element => element.evaluate(el => document.activeElement === el)
    const original = structuredClone(state.config)
    await page.locator('[data-section=card] .n-button').click()
    for (let i = 0; i < 3; i++)
      await page.keyboard.press('Tab')
    assert.ok(await focused(background))
    await page.keyboard.press('Enter')
    await popup.waitFor()
    await wait(300)
    for (const [index, label] of ['R', 'G', 'B', 'A'].entries()) {
      if (index)
        await page.keyboard.press('Tab')
      const input = popup.getByPlaceholder(label, { exact: true })
      assert.ok(await focused(input))
      assert.ok(await input.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      }))
    }
    await page.keyboard.press('Space')
    await page.keyboard.press('Shift+Tab')
    assert.ok(await focused(popup.getByPlaceholder('B', { exact: true })))
    await page.keyboard.press('Escape')
    await popup.waitFor({ state: 'detached' })
    assert.ok(await focused(background))
    for (const [name, key] of [['cardBackgroundColor', 'Shift+Tab'], ['cardAccentColor', 'Tab'], ['iconTextColor', 'Escape']]) {
      const trigger = page.locator('[data-color=' + name + ']')
      await trigger.press('Enter')
      await popup.waitFor()
      assert.ok(await focused(popup.locator('input').first()))
      await page.keyboard.press(key)
      await popup.waitFor({ state: 'detached' })
      assert.ok(await focused(trigger))
    }
    await wait(650)
    assert.equal(requests.length, 0)
    assert.deepEqual(state.config, original)
    await page.reload()
    await id('home-open-settings').click()
    await id('appearance-cards').click()
    assert.equal(await id('modular-shape-circle').getAttribute('aria-pressed'), 'false')
  })
  await run('wallpaper-tone', async ({ page, id, requests }) => {
    await id('home-open-settings').click()
    await id('appearance-wallpaper').click()
    assert.equal(await id('wallpaper-tone-dark').getAttribute('aria-pressed'), 'true')
    await id('appearance-common').click()
    await id('color-mode').selectOption('dark')
    await id('appearance-wallpaper').click()
    assert.equal(await id('wallpaper-tone-dark').getAttribute('aria-pressed'), 'true')
    assert.equal(requests.length, 0)
    await page.getByText('URL', { exact: true }).click()
    const url = id('wallpaper-url-input').locator('input')
    await url.fill('/assets/wallpapers/tahoe-daylight.svg')
    assert.equal(await id('wallpaper-tone-light').count(), 0)
    await url.fill('')
    assert.equal(await id('wallpaper-tone-dark').count(), 0)
  })
  await run('preview', async ({ page, id, requests, open, state }) => {
    const storage = () => page.evaluate(() => [localStorage.getItem('panelStorage'), localStorage.getItem('leon.network.mode.7')])
    await open('外观与布局', 'themes')
    await id('preset-preview-tahoe-daylight').waitFor()
    const before = await storage()
    const original = structuredClone(state.panel)
    await id('preset-preview-tahoe-daylight').click()
    await id('preview-switch-ocean-glass').click()
    await id('preview-scope-wallpaper').click()
    await id('preview-back-settings').click()
    await id('appearance-wallpaper').click()
    await id('wallpaper-tone-light').waitFor()
    await page.evaluate(async () => {
      document.querySelector('[data-testid=wallpaper-tone-light]').click()
      document.querySelector('[data-testid=appearance-themes]').click()
      await Promise.resolve()
      document.querySelector('[data-testid=preset-preview-tahoe-daylight]').click()
    })
    await wait(800)
    await id('preview-back-settings').click()
    await id('appearance-wallpaper').click()
    await id('wallpaper-tone-light').waitFor()
    assert.ok(await id('wallpaper-tone-light').evaluate(node => node.classList.contains('is-active')))
    await id('appearance-themes').click()
    await id('preset-preview-tahoe-daylight').click()
    await page.keyboard.press('Escape')
    await wait(800)
    assert.deepEqual(await storage(), before)
    assert.deepEqual(state.panel, original)
    assert.equal(requests.length, 0)
    await open('外观与布局', 'themes')
    await id('preset-preview-tahoe-daylight').click()
    await id('appearance-preview-bar').waitFor()
    await page.close()
    await wait(600)
    assert.equal(requests.length, 0)
  })
  await run('clear-glass', async ({ page, id, requests, open, state }) => {
    const original = structuredClone(state.panel)
    const lenses = page.locator('.sun-main filter[id^=leon-lens-]')
    await open('外观与布局', 'themes')
    assert.equal(await id('preset-scope-iconStyle').getAttribute('aria-checked'), 'false')
    await id('preset-preview-clear-glass').click()
    assert.equal(await id('preview-scope-iconStyle').getAttribute('aria-checked'), 'false')
    await id('preview-scope-iconStyle').click()
    await lenses.first().waitFor({ state: 'attached' })
    assert.match(await page.locator('.wallpaper').evaluate(node => node.style.background), /custom-wall/)
    await id('preview-switch-midnight-prism').click()
    assert.equal(await lenses.count(), 0)
    await id('preview-cancel').click()
    assert.deepEqual(state.panel, original)
    assert.equal(requests.length, 0)
    await open('外观与布局', 'themes')
    assert.equal(await id('preset-scope-iconStyle').getAttribute('aria-checked'), 'false')
    await id('clear-use-wallpaper').click()
    await id('preset-preview-clear-glass').click()
    await id('preview-back-settings').click()
    await id('appearance-themes').click()
    assert.equal(await id('clear-use-wallpaper').getAttribute('aria-checked'), 'true')
    await Promise.all([
      page.waitForResponse(res => res.url().includes('/userConfig/') && res.request().method() === 'POST'),
      id('preset-apply-clear-glass').click(),
    ])
    assert.ok(requests.at(-1).panelFields.every(field => !field.startsWith('icon')))
    assert.equal(state.panel.cardSurface, 'clear-glass')
    assert.equal(state.panel.backgroundImageSrc, '/assets/wallpapers/clear-light.webp')
    assert.equal(state.panel.layoutMode, original.layoutMode)
    await id('style-undo-btn').click()
    await wait(700)
    assert.equal(state.panel.cardSurface, original.cardSurface)
    assert.equal(state.panel.backgroundImageSrc, original.backgroundImageSrc)
    assert.equal(await lenses.count(), 0)
    await page.reload()
    await id('home-open-settings').waitFor()
    assert.equal(await page.locator('.leon-clear').count(), 0)
  })
  for (const scenario of ['icons', 'sorting', 'wallpaper-off']) {
    await run(`scope-session-${scenario}`, async ({ page, id, requests, open, state }) => {
      const checked = name => id(name).getAttribute('aria-checked')
      const sort = page.locator('.item-list .group-buttons [aria-pressed]').first()
      if (scenario === 'sorting')
        await sort.click()
      await open('外观与布局', 'themes')
      if (scenario !== 'icons')
        await id('clear-use-wallpaper').click()
      await id('preset-preview-clear-glass').click()
      await id('appearance-themes').waitFor({ state: 'detached' })
      if (scenario === 'sorting') {
        await id('preview-cancel').click()
        assert.equal(await sort.getAttribute('aria-pressed'), 'true')
        await sort.click()
      }
      else {
        if (scenario === 'icons') {
          await id('preview-scope-iconStyle').click()
        }
        else {
          await id('preview-switch-midnight-prism').click()
          await id('preview-scope-wallpaper').click()
        }
        await id('preview-back-settings').click()
        await id('appearance-themes').click()
        if (scenario === 'icons') {
          assert.equal(await checked('preset-scope-iconStyle'), 'true')
          await id('preset-scope-iconStyle').click()
        }
        else {
          assert.equal(await checked('preset-scope-wallpaper'), 'false')
          assert.equal(await checked('clear-use-wallpaper'), 'false')
        }
        await page.locator('.n-modal button[aria-label="关闭"]').first().click()
        await id('appearance-themes').waitFor({ state: 'detached' })
      }
      await open('外观与布局', 'themes')
      assert.equal(await checked('preset-scope-iconStyle'), 'false')
      assert.equal(await checked('clear-use-wallpaper'), 'false')
      assert.deepEqual(requests, [])
      await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/userConfig/set')),
        id('preset-apply-clear-glass').click(),
      ])
      assert.equal(requests.length, 1)
      assert.ok(requests[0].panelFields.every(key => key.startsWith('card')))
      assert.equal(state.panel.iconStyle, 1)
      assert.equal(state.panel.backgroundImageSrc, '/custom-wall.svg')
    })
  }
  await run('preview-apply', async ({ id, requests, open, state, noSuccess }) => {
    await open('外观与布局', 'themes')
    await id('preset-preview-tahoe-daylight').click()
    state.fail = 'offline'
    await id('preview-apply').click()
    await wait(700)
    await noSuccess()
    assert.ok(await id('appearance-preview-bar').isVisible())
    state.fail = ''
    await id('preview-apply').click()
    await id('appearance-preview-bar').waitFor({ state: 'hidden' })
    assert.equal(requests.length, 2)
    assert.deepEqual(requests[0], requests[1])
    assert.equal(state.panel.cardSurface, 'tahoe-daylight')
  })
  await run('reset', async ({ page, open, state, requests, id }) => {
    const prev = structuredClone(state.config)
    await open('外观与布局', 'themes')
    await id('modular-reset-btn').click()
    await page.locator('.n-popconfirm .n-button').last().click()
    await page.getByText('已重置所列样式', { exact: true }).waitFor()
    await wait(650)
    assert.equal(requests.length, 2)
    for (const [key, value] of Object.entries(panel))
      assert.deepEqual(state.panel[key], value, key)
    assert.equal(state.panel.cardSurface, 'midnight-prism')
    assert.equal(state.config.modular.fontPreset, 'modern-sans')
    assert.equal(state.config.modular.custom, null)
    assert.deepEqual(state.config.widgets, prev.widgets)
    assert.deepEqual(state.config.effects, prev.effects)
    assert.equal(state.config.extra, 0)
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('leon.network.mode.7')).data), 'lan')
  }, 13)
  await run('reset-drafts', async ({ page, open, picker, state, requests, id, noSuccess }) => {
    await open()
    const logo = page.locator('[data-section=layout] input[maxlength="20"]').first()
    state.fail = 'business'
    await logo.fill('Local draft')
    await id('panel-config-save-retry').waitFor()
    await picker()
    const title = id('studio-widget-title').last().locator('input')
    await title.fill('Do not submit')
    await open('外观与布局', 'themes')
    await id('modular-reset-btn').click()
    await page.locator('.n-popconfirm .n-button').last().click()
    await id('studio-save-error').waitFor()
    await noSuccess()
    assert.equal(requests.length, 3)
    assert.equal(requests[1].panel.logoText, panel.logoText)
    assert.deepEqual(requests[2].value.widgets, widgets(13))
    state.fail = ''
    await id('studio-save-retry').click()
    await id('studio-save-error').waitFor({ state: 'hidden' })
    await id('panel-config-save-retry').click()
    await wait(700)
    assert.equal(state.panel.logoText, panel.logoText)
    assert.equal(state.panel.cardSurface, 'midnight-prism')
    assert.deepEqual(state.config.widgets, widgets(13))
    await id('style-undo-btn').click()
    await wait(650)
    assert.equal(state.panel.logoText, panel.logoText)
    assert.equal(state.panel.cardSurface, 'ocean-glass')
    assert.deepEqual(state.config.widgets, widgets(13))
    await open()
    assert.equal(await logo.inputValue(), 'Local draft')
    await picker()
    assert.equal(await title.inputValue(), 'Do not submit')
  }, 13)
  await run('autosave', async ({ page, id, state, open, noSuccess, requests }) => {
    await open()
    const logo = page.locator('[data-section=layout] input[maxlength="20"]').first()
    state.fail = 'business'
    await logo.fill('Retry label')
    await id('panel-config-save-retry').waitFor()
    await noSuccess()
    await open('网络与小组件')
    await open('外观与布局', 'themes')
    await id('panel-config-save-retry').waitFor()
    await open()
    assert.equal(await logo.inputValue(), 'Retry label')
    state.fail = ''
    await id('panel-config-save-retry').click()
    await id('panel-config-save-error').waitFor({ state: 'hidden' })
    assert.equal(state.panel.logoText, 'Retry label')
    state.fail = 'hold'
    await logo.fill('First')
    await wait(650)
    await logo.fill('Last')
    await wait(650)
    assert.equal(requests.length, 3)
    state.held.resolve()
    await wait(400)
    assert.equal(state.panel.logoText, 'Last')
    assert.equal(requests.length, 4)
  })
  await run('studio-save', async ({ page, id, state, open, picker, requests, noSuccess }) => {
    await picker()
    state.fail = 'http'
    await id('studio-widget-title').last().locator('input').fill('Keep title')
    await id('studio-widget-save').click()
    await id('studio-save-retry').waitFor()
    await noSuccess()
    await open('外观与布局', 'themes')
    state.fail = ''
    await id('studio-save-retry').click()
    await id('studio-save-error').waitFor({ state: 'hidden' })
    assert.equal(state.config.widgets[12].title, 'Keep title')
    state.fail = 'hold'
    await id('appearance-effects').click()
    await id('modular-font-geometric-tech').click()
    await wait(150)
    await id('modular-font-rounded-ui').click()
    await wait(150)
    assert.equal(requests.length, 3)
    state.held.resolve()
    await wait(600)
    assert.equal(state.config.modular.fontPreset, 'rounded-ui')
    assert.equal(state.config.widgets.length, 13)
    await page.reload()
    await id('desktop-widgets').waitFor()
    assert.equal(await id('desktop-widgets').locator('textarea').count(), 13)
  }, 13)
  for (const scenario of ['same-page', 'two-tabs', 'late-read', 'late-write', 'late-clock']) {
    await run(scenario, async ({ context, page, id, state, requests, open }) => {
      const same = scenario === 'same-page' || scenario === 'late-read'
      const target = same ? page : await context.newPage()
      if (!same)
        await target.goto(origin)
      if (same)
        await open('切换账号')
      else {
        await target.getByTestId('home-open-settings').click()
        await target.locator('.leon-starter-nav-item').filter({ hasText: '切换账号' }).click()
      }
      await target.getByTestId('account-switch-username').locator('input').fill('other')
      await target.getByTestId('account-switch-password').locator('input').fill('fixture')
      if (scenario === 'two-tabs')
        await id('desktop-widgets').locator('textarea').first().fill('Private')
      if (scenario === 'late-clock') {
        state.fail = 'hold'
        await id('desktop-widgets').locator('textarea').first().fill('Old account')
        await wait(650)
        await open('外观与布局', 'layout')
        await id('layout-greeting').click()
        assert.equal(requests.length, 1)
      }
      if (scenario === 'late-write') {
        state.fail = 'hold'
        await open('外观与布局', 'themes')
        await id('appearance-effects').click()
        await id('modular-font-rounded-ui').click()
        await wait(150)
        await id('modular-font-studio-mono').click()
      }
      await Promise.all([
        target.waitForEvent('domcontentloaded'),
        target.getByTestId('account-switch-add').click(),
      ])
      state.held.resolve()
      await target.getByTestId('desktop-widgets').waitFor()
      await wait(700)
      assert.equal(await target.getByTestId('desktop-widgets').locator('textarea').count(), 2)
      assert.equal(requests.length, ['late-write', 'late-clock'].includes(scenario) ? 1 : 0)
      if (!same)
        assert.equal(await id('desktop-widgets').count(), 0)
    }, 13, scenario === 'late-read' ? 'hold' : '')
  }
  await run('group', async ({ page, open, state, requests, noSuccess }) => {
    await open('分组管理')
    await page.locator('.leon-starter-pane').getByRole('button', { name: '添加', exact: true }).click()
    const field = page.locator('.n-modal input[maxlength="20"]').last()
    await field.fill('Keep group')
    state.fail = 'business'
    const submit = () => page.locator('.n-modal').last().locator('.n-button--success-type').last().click()
    await submit()
    await wait(500)
    await noSuccess()
    assert.equal(await field.inputValue(), 'Keep group')
    state.fail = ''
    await submit()
    await field.waitFor({ state: 'hidden' })
    assert.equal(requests.length, 2)
    assert.deepEqual(requests[0], requests[1])
  })
  await run('engine', async ({ page, state, requests, noSuccess }) => {
    await page.locator('.search-box-btn-engine').click()
    const fields = page.locator('.engine-form input')
    await fields.first().fill('Local test')
    await fields.last().fill('https://search.example.test/?q=%s')
    state.fail = 'business'
    await page.locator('.engine-form .is-primary').click()
    await wait(300)
    await noSuccess()
    assert.equal(await fields.first().inputValue(), 'Local test')
    state.fail = ''
    await page.locator('.engine-form .is-primary').click()
    await wait(300)
    assert.equal(await fields.first().inputValue(), '')
    assert.equal(requests.length, 2)
  })
  await run('desktop', async ({ page, id, state, requests, noSuccess, save }) => {
    await id('home-toggle-edit-mode').click()
    await id('desktop-edit-group-down').first().click()
    await id('desktop-widget-span').first().click()
    for (const failure of ['business', 'offline', 'http', 'timeout']) {
      state.fail = failure
      await save()
      await page.waitForFunction(() => !document.querySelector('[data-testid=desktop-edit-save]')?.disabled)
      await noSuccess()
      assert.ok(await id('desktop-edit-bar').isVisible())
      assert.deepEqual(requests.at(-1).groups.map(row => row.id), [2, 1])
      assert.equal(requests.at(-1).studioConfig.widgets[0].colSpan, 2)
    }
    state.fail = 'hold'
    await save()
    assert.ok(await id('desktop-edit-bar').isVisible())
    assert.ok(await id('desktop-edit-cancel').isDisabled())
    state.held.resolve()
    await id('desktop-edit-bar').waitFor({ state: 'hidden' })
    assert.equal(requests.length, 5)
    assert.equal(state.config.widgets.length, 13)
  }, 13)
  await run('limit', async ({ page, id, requests, picker, state }) => {
    await picker()
    await id('widget-picker-memo').click()
    await wait(400)
    assert.equal(state.config.widgets.length, 12)
    assert.ok(await id('widget-picker-clock').isDisabled())
    assert.match(await id('studio-widget-limit').innerText(), /12/)
    await id('widget-picker-clock').evaluate(button => button.click())
    await wait(650)
    assert.equal(requests.length, 1)
    await page.reload()
    await id('desktop-widgets').locator('textarea').last().waitFor()
    assert.equal(await id('desktop-widgets').locator('textarea').count(), 12)
  }, 11)
  await run('legacy', async ({ page, id, requests, picker, state }) => {
    const memo = page.locator('[data-testid=desktop-widgets] textarea')
    await memo.last().waitFor()
    assert.equal(await memo.count(), 13)
    await memo.last().fill('Changed')
    await id('home-toggle-edit-mode').click()
    await id('desktop-widget-delete').last().click()
    await wait(800)
    assert.equal(state.config.widgets.length, 13)
    assert.equal(state.config.widgets[12].content, 'Changed')
    await id('desktop-edit-group-down').first().click()
    await id('desktop-edit-cancel').click()
    assert.equal(await memo.count(), 13)
    assert.equal(await page.locator('[data-group-id]').first().getAttribute('data-group-id'), '1')
    assert.equal(requests.length, 1)
    await picker()
    await id('studio-widget-title').last().locator('input').fill('Changed title')
    await id('studio-widget-save').click()
    await wait(500)
    assert.equal(state.config.widgets[12].title, 'Changed title')
    assert.equal(state.config.widgets[12].content, 'Changed')
    await page.reload()
    await memo.last().waitFor()
    assert.equal(await memo.count(), 13)
    assert.equal(await memo.last().inputValue(), 'Changed')
  }, 13)
  for (const reason of ['offline', 'http', 'business', 'invalid', 'missing']) {
    await run('load-' + reason, async ({ id, requests, picker, state, noSuccess }) => {
      await picker()
      assert.ok(await id('widget-picker-memo').isDisabled())
      await id('widget-picker-memo').evaluate(button => button.click())
      await noSuccess()
      assert.equal(requests.length, 0)
      state.read = ''
      await id('studio-load-retry').click()
      await id('studio-widget-limit').waitFor()
      assert.equal(await id('studio-widget-title').count(), 13)
      assert.equal(requests.length, 0)
    }, 13, reason)
  }
}
finally {
  await browser.close()
}
