// Run after the production build with Playwright on NODE_PATH.
// CHROME_PATH and SHOT_DIR are optional. All page data is synthetic.
// No server, persistent browser context, real panel, probe or navigation.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const { CHROME_PATH, SHOT_DIR } = process.env
const root = resolve('dist')
assert.ok(existsSync(resolve(root, 'index.html')))
if (SHOT_DIR)
  mkdirSync(SHOT_DIR, { recursive: true })
const origin = 'https://panel.example.test'
const secondOrigin = 'https://other-panel.example.test'
const sizes = [[360, 800], [390, 844], [768, 740], [1081, 890], [1440, 900]]
const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
})
const input = '.search-container input'
const cards = '.leon-card-item'
const pill = '.komari-anchor .pill'
const toggle = '.leon-starter-collapse-btn'
const modeKey = 'leon.network.mode.7'
// Userinfo, path, query and fragment contain only test sentinels.
const sampleLink = new URL('https://public-a.example.test:8443/hiddenpath?fixturekey=samplequery#privatehash')
sampleLink.username = 'marker-left'
sampleLink.password = 'marker-right'
const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
const shot = (page, name) => SHOT_DIR && page.screenshot({ path: resolve(SHOT_DIR, `${name}.png`), animations: 'disabled' })
const focused = el => el.evaluate(node => node === document.activeElement)
const assertFocus = async (el) => {
  assert.ok(await focused(el), `Expected focus at ${el}`)
}
const byId = (page, id) => page.getByTestId(id)

async function assertSilentCard(page, card) {
  assert.equal(await card.getAttribute('data-destination'), null)
  assert.equal(await card.getAttribute('title'), null)
  assert.equal(await card.locator('[title], svg title').count(), 0)
  assert.equal(await card.evaluate(el => getComputedStyle(el, '::after').content), 'none')
  assert.equal(await page.locator('.n-tooltip:visible, [role="tooltip"]:visible').count(), 0)
}

function multiGroups(iconStyle) {
  const make = (id, group, title, subdomain) => ({
    id,
    itemIconGroupId: group,
    description: id === 502 ? '' : 'Shared',
    title,
    userId: 7,
    openMethod: 2,
    icon: { text: title[0], itemType: 1, backgroundColor: '#227299' },
    url: `https://public-${subdomain}.example.test/`,
    lanUrl: `https://office-${subdomain}.example.test/`,
  })
  return [
    { id: 41, userId: 7, title: '第一组', iconStyle, items: [make(101, 41, 'North', 'n'), make(102, 41, 'South', 's')] },
    { id: 87, userId: 7, title: '第二组', iconStyle, items: [make(501, 87, 'Choice A', 'a'), make(502, 87, 'Hidden', 'h'), make(503, 87, 'Choice B', 'b')] },
  ]
}

async function setup(width, height, scope = 'owner', { glass = false, widgets = false, large = false, panel = {}, reduceMotion = false } = {}) {
  const groups = scope === 'filtered-groups' ? multiGroups(width === 390 ? 1 : 0) : ['hold', 'engine-escape'].includes(scope) ? multiGroups(0) : null
  if (scope === 'hold') {
    groups[1].iconStyle = 1
    groups[1].items.push({ ...groups[1].items[0], id: 504, title: 'Choice C' })
    groups[0].items[0].icon = { itemType: 3, text: 'lucide:folder-open' }
  }
  const checkHints = scope === 'card-hints'
  const guest = scope === 'guest' || scope === 'public'
  const unavailable = scope === 'mixed' || scope === 'unavailable'
  const user = { id: 7, role: guest ? 2 : 1, name: 'Example', username: 'fixture-user' }
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: width <= 390,
    hasTouch: width <= 390,
    serviceWorkers: 'block',
    locale: 'zh-CN',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(4500)
  const state = { errors: [], blocked: [], policy: 'origin', reads: 0, gate: Promise.withResolvers() }
  state.reloads = []
  state.saves = []
  state.layouts = []
  page.on('pageerror', error => state.errors.push(error.message))
  const cdp = await context.newCDPSession(page)
  const ax = async () => (await cdp.send('Accessibility.getFullAXTree')).nodes
    .filter(node => !node.ignored && node.role.value === 'button')
    .map(node => node.name?.value)
  await context.addInitScript(({ user, guest, large }) => {
    if (!localStorage.getItem('appSetting')) {
      const save = (key, data) => localStorage.setItem(key, JSON.stringify({ data, expire: null }))
      save('appSetting', { language: 'zh-CN', theme: 'light' })
      if (large)
        localStorage.setItem('appSetting.textSize', 'large')
      save('AUTH_TOKEN', { token: guest ? null : 'fixture-session', userInfo: user, visitMode: guest ? 1 : 0, remember: true })
    }
    // Record only hostname and disposition. Do not create tabs or contact a target.
    window.attempts = []
    window.open = (url, target) => {
      window.attempts.push([new URL(url).hostname, target])
      return null
    }
  }, { user, guest, large })
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin && url.origin !== secondOrigin) {
      state.blocked.push(url.hostname)
      return route.abort()
    }
    if (!url.pathname.startsWith('/api/')) {
      const path = resolve(root, url.pathname === '/' ? 'index.html' : url.pathname.slice(1))
      return (path.startsWith(root + sep) && existsSync(path)) ? route.fulfill({ path }) : route.fulfill({ status: 404 })
    }
    let data = null
    if (url.pathname === '/api/user/getAuthInfo') {
      if (unavailable)
        return route.fulfill({ status: 503, json: { code: 1200 } })
      data = { user, visitMode: guest ? 1 : 0 }
    }
    // Even explicit external searches in this scenario are only window.open
    // calls to a fictitious engine, recorded by the stub above.
    if (scope !== 'clear' && url.pathname === '/api/system/moduleConfig/getByName' && request.postData()?.includes('deskModuleSearchBox')) {
      data = {
        newWindowOpen: scope === 'search-controls',
        currentId: 'custom-safe',
        engines: [{ id: 'custom-safe', title: '模拟引擎', url: 'https://search.example.test/?q=%s' }],
      }
    }
    if (url.pathname === '/api/panel/userConfig/get') {
      data = { panel: { layoutMode: checkHints ? 'dock' : 'standard', systemMonitorShow: !groups && !checkHints, searchBoxShow: true, searchBoxSearchIcon: true } }
      if (glass)
        Object.assign(data.panel, { cardSurface: 'midnight-prism', marginTop: 6 })
      Object.assign(data.panel, panel)
    }
    if (reduceMotion && url.pathname === '/api/system/moduleConfig/getByName' && request.postData()?.includes('leonStudioConfig'))
      data = { effects: { reduceMotion: true } }
    if (widgets && url.pathname === '/api/system/moduleConfig/getByName' && request.postData()?.includes('leonStudioConfig'))
      data = { widgets: ['todo', 'memo'].map(type => ({ id: type, type, title: type, enabled: true, colSpan: 1 })) }
    if (url.pathname === '/api/system/moduleConfig/getByName' && request.postData()?.includes('systemMonitor'))
      data = { list: ['cpu', 'memory', 'disk'].map(monitorType => ({ monitorType, extendParam: { path: '/' } })) }
    if (url.pathname === '/api/system/monitor/getCpuState')
      data = { usages: [scope === 'clear' ? 100 : 27] }
    if (url.pathname === '/api/system/monitor/getMemonyState')
      data = { total: 32 * 2 ** 30, used: 13 * 2 ** 30, usedPercent: scope === 'clear' ? 75 : 41 }
    if (url.pathname === '/api/system/monitor/getDiskStateByPath')
      data = { mountpoint: scope === 'clear' ? '/mount/long-volume-name-for-testing-with-no-breaks' : '/', free: 392 * 2 ** 30, used: 120 * 2 ** 30, usedPercent: scope === 'clear' ? 90 : 23 }
    if (url.pathname === '/api/system/komari/overview') {
      assert.equal(guest, false)
      const nodes = [{
        name: 'Sample node',
        online: true,
        reported: new Date().toISOString(),
        cpu: 33,
        disk: 37,
        memory: 52,
        load: 0.25,
        in: 1572864,
        out: 65536,
        expires: null,
        expiry: '',
        autoRenew: false,
      }]
      data = { accountId: user.id, overview: { nodes, url: 'https://example.test', updated: new Date().toISOString() } }
    }
    if (url.pathname === '/api/system/network/get') {
      state.reads++
      if (state.policy === 'hold')
        await state.gate.promise
      data = { trustedOrigin: url.origin, endpoint: '', marker: '' }
      if (state.policy === 'error')
        return route.fulfill({ json: { code: 1 } })
    }
    if (groups && url.pathname === '/api/panel/itemIconGroup/getList')
      return route.fulfill({ json: { code: 0, data: { list: groups } } })
    if (groups && url.pathname === '/api/panel/itemIcon/getListByGroupId') {
      const { itemIconGroupId } = request.postDataJSON()
      state.reloads.push(itemIconGroupId)
      const list = groups.find(group => group.id === itemIconGroupId).items
      return route.fulfill({ json: { code: 0, data: { list } } })
    }
    if (groups && url.pathname === '/api/panel/itemIcon/saveSort') {
      const saved = request.postDataJSON()
      state.saves.push(saved)
      const group = groups.find(group => group.id === saved.itemIconGroupId)
      group.items = saved.sortItems.map(({ id }) => group.items.find(item => item.id === id))
    }
    if (groups && url.pathname === '/api/panel/itemIconGroup/saveDesktopLayout') {
      const saved = request.postDataJSON()
      state.layouts.push(saved)
      if (scope === 'engine-escape')
        groups.sort((a, b) => saved.groups.findIndex(g => g.id === a.id) - saved.groups.findIndex(g => g.id === b.id))
      if (scope === 'hold') {
        for (const group of groups)
          group.items = saved.groups.find(g => g.id === group.id).items.map(item => ({ ...item, userId: user.id, itemIconGroupId: group.id }))
      }
    }
    if (url.pathname === '/api/panel/itemIcon/getListByGroupId')
      data = { list: [{ id: 90, itemIconGroupId: 1, userId: 99, title: 'Foreign', url: 'https://foreign.example.test/', openMethod: 2 }] }

    if (url.pathname === '/api/panel/itemIconGroup/getList') {
      const items = Array.from({ length: 9 }, (_, i) => ({
        id: i + 1,
        userId: (i === 0 && ['mixed', 'foreign'].includes(scope)) ? 99 : user.id,
        itemIconGroupId: (i === 0 && scope === 'wrong-group') ? 2 : 1,
        openMethod: 2,
        title: ['Sample card', 'Single', 'Twin', 'Notes', 'Vault', 'Cache', 'Logs', 'Media', 'Books'][i],
        description: '示例服务',
        icon: { text: String(i + 1), itemType: 1, backgroundColor: '#227299' },
        url: i ? `https://app-${i}.test/` : sampleLink.href,
        lanUrl: (scope === 'guest' || i === 1) ? '' : i === 2 ? 'https://app-2.test/' : i ? `https://node-${i}.test/` : 'https://office-a.example.test/internalpath?key=lanquery#lanhash',
      }))
      if (scope === 'clear') {
        items[0].icon.backgroundColor = 'transparent'
        items[1].icon.backgroundColor = '#ffffff'
      }
      if (checkHints) {
        items[0].title = '示例卡片名称'.repeat(12)
        items[0].description = '长描述'.repeat(30)
        items[0].icon = { itemType: 2, src: '/missing-fixture.png' }
      }
      data = { list: [{ id: 1, title: '示例应用', iconStyle: checkHints && width === 390 ? 1 : 0, userId: user.id, items }] }
    }
    return route.fulfill({ json: { code: 0, msg: 'OK', data } })
  })
  await page.goto(origin)
  if (['mixed', 'foreign', 'wrong-group'].includes(scope))
    await byId(page, 'home-list-error').waitFor()
  else
    await page.locator(cards).first().waitFor()
  if (scope === 'owner') {
    await page.locator(pill).waitFor()
    await page.locator('.leon-monitor-progress-value').filter({ hasText: '13.0' }).waitFor()
  }
  await frame(page)
  return { context, page, state, ax, width, height }
}

async function close({ page, state, context }) {
  assert.deepEqual(state.errors, [])
  assert.deepEqual(state.blocked, [])
  assert.equal(new URL(page.url()).origin, origin)
  await context.close()
}

async function cardHints(width) {
  const fixture = await setup(width, 670, 'card-hints')
  const { page } = fixture
  const first = page.locator(cards).first()
  const dock = page.locator('.leon-dock-item').first()
  for (const card of [first, dock]) {
    const fallback = card.locator('.n-avatar')
    await fallback.hover()
    await page.waitForTimeout(800)
    await assertSilentCard(page, card)
    assert.equal(await card.getAttribute('aria-label'), '示例卡片名称'.repeat(12))
    assert.match(await card.getAttribute('aria-description'), /public-a\.example\.test/)
  }
  const text = first.locator(width === 390 ? '.app-icon-small-title' : '.n-ellipsis')
  assert.equal(await text.count(), width === 390 ? 1 : 2)
  for (const el of await text.all()) {
    await el.hover()
    await page.waitForTimeout(800)
    await assertSilentCard(page, first)
  }
  if (width === 390) {
    await first.tap()
    await dock.tap()
    assert.deepEqual(await page.evaluate(() => window.attempts.splice(0)), Array(2).fill(['public-a.example.test', '_blank']))
    await assertSilentCard(page, first)
    await assertSilentCard(page, dock)
  }
  await close(fixture)
}

// Clip cards to the actual scrollport. A scrolled-out card can have a bounding
// box underneath the toolbar but must not be visible or hit-testable there.
async function layout({ page, width }) {
  const samples = []
  const scroll = page.locator('.lp-home-scroll')
  for (const fraction of [0, 0.5, 1]) {
    await scroll.evaluate((node, f) => {
      node.scrollTop = f * (node.scrollHeight - node.clientHeight)
    }, fraction)
    await frame(page)
    const geometry = await scroll.evaluate((node) => {
      const rect = el => el.getBoundingClientRect()
      const viewport = rect(node)
      const tools = [...document.querySelectorAll('.fixed-element button, [data-testid="home-back-top"]')].filter(el => rect(el).width)
      const bar = rect(document.querySelector('.fixed-element'))
      const back = document.querySelector('[data-testid="home-back-top"]')
      const links = [...document.querySelectorAll('.leon-card-item')]
      const ram = document.querySelector('[title="RAM"].leon-monitor-progress-label')
      const hits = []
      const overlap = []
      const points = []
      for (const [i, link] of links.entries()) {
        const box = rect(link)
        const top = Math.max(viewport.top, box.top)
        const bottom = Math.min(viewport.bottom, box.bottom)
        if (bottom <= top)
          continue
        for (const tool of tools) {
          const b = rect(tool)
          const w = Math.min(box.right, b.right) - Math.max(box.left, b.left)
          const h = Math.min(bottom, b.bottom) - Math.max(top, b.top)
          if (w > 0 && h > 0) {
            const [hit] = document.elementsFromPoint(Math.max(box.left, b.left) + w / 2, Math.max(top, b.top) + h / 2)
            overlap.push([i + 1, tool.dataset.testid, Math.round(w), Math.round(h), tool.contains(hit)])
          }
        }
        if (bottom - top > 6) {
          const x = box.right - 9
          const y = (top + bottom) / 2
          hits.push(link.contains(document.elementsFromPoint(x, y)[0]))
          points.push({ i, x, y })
        }
      }
      const toolHits = tools.map((el) => {
        const b = rect(el)
        return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))
      })
      return {
        scroll: node.scrollTop,
        right: innerWidth - bar.right,
        bottom: innerHeight - bar.bottom,
        back: back && [innerWidth - rect(back).right, innerHeight - rect(back).bottom],
        vertical: bar.height > bar.width && tools.slice(0, 3).every(el => rect(el).left === rect(tools[0]).left),
        visible: hits.length,
        overlap,
        points,
        ram: [ram.clientWidth, ram.scrollWidth],
        tools: toolHits.length,
        overflow: Math.max(document.documentElement.scrollWidth - innerWidth, node.scrollWidth - node.clientWidth),
        correct: hits.every(Boolean) && toolHits.every(Boolean),
      }
    })
    const { points, ...record } = geometry
    samples.push(record)
    await shot(page, `${width}-scroll-${fraction}`)
    assert.deepEqual(record.overlap, [])
    assert.equal(record.vertical, true)
    assert.equal(record.right, 10)
    assert.equal(record.bottom, 50)
    assert.deepEqual(record.back, record.scroll >= 180 ? [10, 10] : null)
    assert.equal(record.overflow, 0)
    assert.ok(record.ram[0] >= record.ram[1])
    assert.ok(record.correct && record.tools >= 3 && record.visible)
    for (const { i, x, y } of points) {
      await page.mouse.click(x, y)
      assert.deepEqual(await page.evaluate(() => window.attempts.splice(0)), [[i ? `app-${i}.test` : 'public-a.example.test', '_blank']])
    }
    await page.mouse.move(0, 0)
    const globe = byId(page, 'network-switch')
    if (width < 640)
      await globe.tap()
    else
      await globe.click()
    await byId(page, 'network-mode-auto').waitFor()
    await page.keyboard.press('Escape')
    await assertFocus(globe)
    await byId(page, 'home-toggle-edit-mode').click()
    await byId(page, 'desktop-edit-bar').waitFor()
    await byId(page, 'desktop-edit-cancel').click()
    await byId(page, 'desktop-edit-bar').waitFor({ state: 'hidden' })
    await byId(page, 'home-open-settings').click()
    const closeButton = page.getByRole('button', { name: '关闭', exact: true })
    await closeButton.click()
    await closeButton.waitFor({ state: 'hidden' })
  }
  if (samples.at(-1).scroll >= 180) {
    await scroll.evaluate(node => { node.scrollTop = 179 })
    await frame(page)
    assert.equal(await byId(page, 'home-back-top').count(), 0)
    const back = byId(page, 'home-back-top')
    for (const reducedMotion of ['no-preference', 'reduce']) {
      await page.emulateMedia({ reducedMotion })
      await scroll.evaluate(node => { node.scrollTop = 180 })
      await back.waitFor()
      await scroll.evaluate((node) => {
        window.returnSteps = []
        function record() {
          window.returnSteps.push(node.scrollTop)
          if (node.scrollTop === 0)
            node.removeEventListener('scroll', record)
        }
        node.addEventListener('scroll', record)
      })
      if (reducedMotion === 'reduce')
        await back.press('Enter')
      else
        await back.click()
      await page.waitForFunction(() => window.returnSteps.at(-1) === 0)
      assert.equal(await scroll.evaluate(node => node.scrollTop), 0)
      assert.equal(await back.count(), 0)
      assert.equal(await page.evaluate(() => window.returnSteps.some(y => y > 0 && y < 180)), reducedMotion === 'no-preference')
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  await scroll.evaluate((node) => {
    node.scrollTop = 0
  })
  console.log(width, 'grid', JSON.stringify(samples))
}

async function moduleClearance(width, height, widgets = false, panel = {}) {
  const fixture = await setup(width, height, 'owner', { glass: true, widgets, large: width === 320 && height === 320, panel })
  const { page } = fixture
  const monitor = '.system-monitor .icon-info-box > div'
  assert.equal(await page.locator(monitor).count(), 3)
  const selectors = [monitor, '.leon-group-header', '.leon-group-action-btn', '.search-box-btn-search', pill, cards]
  if (widgets) {
    await page.locator('.leon-widget-card textarea').waitFor()
    await page.locator('.leon-todo-add-btn').waitFor()
    selectors.push('.leon-widget-card', '.leon-widget-card textarea', '.leon-todo-add-btn')
  }
  const scroll = page.locator('.lp-home-scroll')
  for (const top of [0, 179, 180, 350, 720]) {
    await scroll.evaluate((el, y) => { el.scrollTop = y }, top)
    await frame(page)
    const blocked = await scroll.evaluate((el, selector) => {
      const port = el.getBoundingClientRect()
      const bars = [...document.querySelectorAll('.fixed-element, .home-back-top')].map(n => n.getBoundingClientRect())
      return [...el.querySelectorAll(selector)].filter(n => {
        const r = n.getBoundingClientRect()
        return bars.some(b => Math.min(port.right, b.right, r.right) > Math.max(port.left, b.left, r.left)
          && Math.min(port.bottom, b.bottom, r.bottom) > Math.max(port.top, b.top, r.top))
      }).map(n => n.className)
    }, selectors.join(','))
    assert.deepEqual(blocked, [], `${width}×${height} scroll ${top}`)
  }
  await close(fixture)
}

async function reducedMotionMenu() {
  const fixture = await setup(390, 844, 'owner', { reduceMotion: true })
  const { page } = fixture
  await page.locator('.leon-fx-reduce-motion').waitFor()
  await byId(page, 'home-toggle-edit-mode').tap()
  await byId(page, 'desktop-edit-bar').waitFor()
  const globe = byId(page, 'network-switch')
  await globe.tap()
  const menu = page.locator('#home-network-options')
  await menu.waitFor()
  assert.ok(await menu.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
  }))
  for (const mode of ['lan', 'default']) {
    await byId(page, `network-mode-${mode}`).tap()
    assert.equal(await globe.getAttribute('data-mode'), mode)
  }
  await page.keyboard.press('Escape')
  await assertFocus(globe)
  await byId(page, 'desktop-edit-cancel').tap()
  assert.deepEqual(await page.evaluate(() => window.attempts), [])
  await close(fixture)
}

async function overview({ page, width, height }) {
  const control = page.locator(pill)
  const field = page.locator(input)
  for (const method of ['mouse', 'slash']) {
    const before = await control.boundingBox()
    if (method === 'mouse')
      await field.click()
    else
      await page.keyboard.press('/')
    await assertFocus(field)
    assert.match(await field.getAttribute('placeholder'), /回车打开/)
    const after = await control.boundingBox()
    const x = after.x + after.width / 2
    const y = after.y + after.height / 2
    if (method === 'slash' && width < 640)
      await page.touchscreen.tap(x, y)
    else
      await page.mouse.click(x, y)
    await frame(page)
    const open = await control.getAttribute('aria-expanded') === 'true'
    console.log(width, 'VPS', method, JSON.stringify({ before, after, open }))
    assert.deepEqual(after, before)
    assert.ok(open && after.height >= 28 && after.height <= 30)
    const dialog = page.locator('.komari-anchor dialog[open]')
    await dialog.getByText('Sample node').waitFor()
    assert.deepEqual(await dialog.locator('.traffic span').allInnerTexts(), ['↓ 1.5 MiB/s', '↑ 64 KiB/s'])
    assert.doesNotMatch(await dialog.innerText(), /undefined|NaN/)
    const box = await dialog.boundingBox()
    assert.equal(Math.abs(box.y + box.height - height) < 1, width <= 820)
    if (method === 'mouse')
      await shot(page, `${width}-overview`)
    await page.keyboard.press('Escape')
    await page.locator('.komari-anchor dialog').waitFor({ state: 'detached' })
    await assertFocus(control)
    assert.equal(await field.getAttribute('placeholder'), '请输入搜索内容')
    assert.deepEqual(await control.boundingBox(), before)
  }
}

async function networkKeys({ page, width }) {
  const globe = byId(page, 'network-switch')
  const key = key => page.keyboard.press(key)
  const panel = page.locator('#home-network-options')
  const mode = item => byId(page, `network-mode-${item}`)
  const stored = () => page.evaluate(key => localStorage.getItem(key), modeKey)
  assert.equal(await stored(), null)
  await globe.click()
  await assertFocus(globe)
  await key('Escape')
  await assertFocus(globe)
  assert.equal(await globe.getAttribute('aria-expanded'), 'false')
  assert.equal(await panel.count(), 0)
  await key('Enter')
  assert.equal(await globe.getAttribute('aria-expanded'), 'true')
  await shot(page, `${width}-network`)
  for (const item of ['auto', 'lan', 'default']) {
    await key('Tab')
    await assertFocus(mode(item))
  }
  await key('Tab')
  await assertFocus(byId(page, 'home-toggle-edit-mode'))
  assert.equal(await panel.count(), 0)
  await key('Shift+Tab')
  await key('Enter')
  await key('Tab')
  await assertFocus(mode('auto'))
  await key('Escape')
  await assertFocus(globe)
  assert.equal(await panel.count(), 0)
  assert.equal(await stored(), null)
  await globe.click()
  await key('Shift+Tab')
  assert.equal(await panel.count(), 0)
  await globe.click()
  await page.mouse.click(5, 5)
  assert.equal(await panel.count(), 0)
  console.log(width, 'Escape x2, forward/reverse Tab, outside click, preference unchanged')
}

async function search({ page, width, state, ax }) {
  const field = page.locator(input)
  const results = page.locator(cards)
  const globe = byId(page, 'network-switch')
  const attempts = () => page.evaluate(() => window.attempts.splice(0))
  const name = await page.locator('.search-box-btn-search').getAttribute('aria-label')
  const lang = await page.locator('html').getAttribute('lang')
  const names = await ax()
  assert.ok(names.includes(name))
  console.log(width, 'search AX', name, lang)
  assert.equal(name, '搜索')
  assert.equal(lang, 'zh-CN')
  for (const [term, label] of [['public-a', '默认主机名'], ['OFFICE-A', '内网主机名'], ['SiNGlE', '标题'], ['app-2.test', '默认主机名 / 内网主机名']]) {
    await field.fill(term)
    const count = await results.count()
    assert.equal(count, 1, term)
    assert.ok((await results.innerText()).includes(`命中 ${label}`))
    if (term === 'OFFICE-A') {
      assert.ok((await ax()).includes('清空搜索'))
      await shot(page, `${width}-search`)
      await field.press('Enter')
      assert.deepEqual(await attempts(), [['public-a.example.test', '_blank']])
      assert.equal(await globe.getAttribute('data-mode'), 'default')
    }
  }
  for (const term of ['marker-left', 'marker-right', 'hiddenpath', 'samplequery', 'privatehash', 'internalpath', 'lanquery', 'lanhash']) {
    await field.fill(term)
    assert.equal(await results.count(), 0)
  }
  for (const dot of ['。', '．', '｡']) {
    await field.fill(`office-a${dot}example${dot}test`)
    assert.equal(await results.count(), 1)
    const term = `missing${dot}test`
    await field.fill(term)
    assert.match(await byId(page, 'external-search').innerText(), /search\.example\.test/)
    await field.press('Enter')
    await page.locator('.search-box-btn-search').click()
    assert.equal(await field.inputValue(), term)
    assert.deepEqual(await attempts(), [])
  }
  console.log(width, 'IDNA separators U+3002, U+FF0E, U+FF61 matched local hosts and guarded both actions')
  await field.fill('missing.example.test:8080')
  const option = byId(page, 'local-only')
  assert.match(await byId(page, 'external-search').innerText(), /search\.example\.test/)
  await shot(page, `${width}-miss`)
  await field.press('Enter')
  await page.locator('.search-box-btn-search').click()
  assert.equal(await field.inputValue(), 'missing.example.test:8080')
  await option.check()
  assert.equal(await byId(page, 'external-search').count(), 0)
  for (const term of ['unknown', '192.0.2.10', '[2001:db8::2]', 'node.example.test']) {
    await field.fill(term)
    await field.press('Enter')
    await page.locator('.search-box-btn-search').click()
    assert.equal(await field.inputValue(), term)
  }
  await option.uncheck()
  assert.deepEqual(await attempts(), [])
  assert.deepEqual(state.blocked, [])
  assert.equal(state.reads, 0)
  console.log(width, 'title, dual hosts, same-host dedup, hidden components, local only, zero external attempts')
  await field.press('Escape')
  assert.equal(await results.count(), 9)
}

async function addresses({ page, width, state }) {
  const globe = byId(page, 'network-switch')
  const first = page.locator(cards).first()
  const second = page.locator(cards).nth(1)
  const stored = () => page.evaluate(key => localStorage.getItem(key), modeKey)
  const pick = async (value) => {
    await globe.click()
    await byId(page, `network-mode-${value}`).click()
    await globe.click()
    assert.equal(await globe.getAttribute('data-mode'), value)
  }
  const open = async (el, host) => {
    await el.click()
    assert.deepEqual(await page.evaluate(() => window.attempts.splice(0)), [[host, '_blank']])
  }
  const expectTarget = async (card, type, host) => {
    assert.ok((await card.getAttribute('aria-description')).includes(`${type}\n${host}`))
    await assertSilentCard(page, card)
  }
  const wan = 'public-a.example.test'
  const lan = 'office-a.example.test'
  const menu = page.locator('.leon-current-address')
  assert.equal(await stored(), null)
  assert.equal(state.reads, 0)
  await expectTarget(first, '默认地址', wan)
  await first.click({ button: 'right' })
  await page.locator('.n-dropdown-menu').first().waitFor()
  assert.match(await globe.getAttribute('title'), /固定默认/)
  assert.ok((await menu.innerText()).includes(`默认地址\n${wan}`))
  assert.match(await page.locator('.n-dropdown-menu').first().innerText(), /office-a\.example\.test/)
  assert.doesNotMatch(await page.locator('body').innerHTML(), /marker-left|marker-right|hiddenpath|samplequery|privatehash|internalpath|lanquery|lanhash/)
  await shot(page, `${width}-menu`)
  await page.mouse.click(5, 5)
  await menu.waitFor({ state: 'hidden' })
  await open(first, wan)
  await pick('lan')
  await expectTarget(first, '内网地址', lan)
  await expectTarget(second, '默认地址', 'app-1.test')
  assert.equal(state.reads, 0)
  await open(second, 'app-1.test')
  await open(first, lan)
  await pick('default')
  const preference = await stored()
  // Move directly to LAN on entry, before a scale animation could retarget the pointer.
  await first.click({ button: 'right' })
  await page.getByText('内网地址', { exact: true }).hover()
  await open(page.getByText('新标签页打开', { exact: true }), lan)
  assert.equal(await stored(), preference)
  await open(first, wan)
  state.policy = 'hold'
  await pick('auto')
  await page.locator('[data-status="checking"]').waitFor()
  assert.match(await globe.getAttribute('title'), /识别中.*默认/)
  await expectTarget(first, '默认地址', wan)
  await open(first, wan)
  await shot(page, `${width}-checking`)
  state.policy = 'error'
  state.gate.resolve()
  await page.locator('[data-status="unavailable"]').waitFor()
  assert.match(await globe.getAttribute('title'), /回退默认/)
  await open(first, wan)
  state.policy = 'origin'
  await globe.click()
  await byId(page, 'network-retry').click()
  await page.locator('[data-status="origin"]').waitFor()
  await globe.click()
  assert.match(await globe.getAttribute('title'), /自动.*当前内网/)
  await expectTarget(first, '内网地址', lan)
  await open(first, lan)
  await first.hover()
  await page.waitForTimeout(800)
  await assertSilentCard(page, first)
  await page.mouse.move(0, 0)
  await second.focus()
  await page.keyboard.press('Shift+Tab')
  await assertFocus(first)
  await assertSilentCard(page, first)
  assert.notEqual(await first.evaluate(el => getComputedStyle(el).outlineStyle), 'none')
  await shot(page, `${width}-target`)
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.attempts.splice(0)), [[lan, '_blank']])
  assert.equal(JSON.parse(await stored()).data, 'auto')
  const reads = state.reads
  await page.goto(secondOrigin)
  await first.waitFor()
  assert.equal(await stored(), null)
  assert.equal(await globe.getAttribute('data-mode'), 'default')
  assert.equal(state.reads, reads)
  await open(first, wan)
  await page.goto(origin)
  await page.locator('[data-status="origin"]').waitFor()
  assert.equal(JSON.parse(await stored()).data, 'auto')
  console.log(width, 'fresh second origin, fixed, single, checking, fallback, trusted origin, keyboard and one-shot override')
}

async function settings({ page, ax, width }) {
  const control = page.locator(toggle)
  const settings = byId(page, 'home-open-settings')
  await settings.click()
  await control.waitFor()
  await byId(page, 'text-size-standard').waitFor()
  assert.equal(await page.locator('.leon-starter-active-label').innerText(), '外观与布局')
  if (width < 640)
    await control.click()
  await page.locator('.leon-starter-nav-item').filter({ hasText: '我的信息' }).click()
  await page.locator('.leon-starter-pane .n-select').first().waitFor()
  const names = await ax()
  assert.ok(names.includes('关闭'))
  if (width < 640) {
    for (const label of ['切换账号', '网络与小组件', '我的信息'])
      assert.ok(!names.includes(label))
    const closeButton = page.getByRole('button', { name: '关闭', exact: true })
    await control.focus()
    await page.keyboard.press('Tab')
    await assertFocus(closeButton)
    await page.keyboard.press('Tab')
    const editButton = page.getByRole('button', { name: '编辑', exact: true })
    await assertFocus(editButton)
    await page.keyboard.press('Shift+Tab')
    await assertFocus(closeButton)
    await page.keyboard.press('Tab')
    await assertFocus(editButton)
    await page.keyboard.press('Enter')
    assert.equal(await page.locator('.leon-starter-active-label').innerText(), '我的信息')
    await closeButton.focus()
    await page.keyboard.press('Shift+Tab')
    await assertFocus(control)
    await page.keyboard.press('Enter')
    const firstNav = page.locator('.leon-starter-nav-item').first()
    await firstNav.waitFor()
    assert.ok((await ax()).includes('切换账号'))
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await assertFocus(firstNav)
    assert.equal((await ax()).includes('取消'), false)
    await shot(page, `${width}-expanded`)
    await page.keyboard.press('Enter')
    await assertFocus(control)
    assert.equal(await control.getAttribute('aria-expanded'), 'false')
    await control.click()
    await control.click()
    await assertFocus(control)
    assert.ok(!(await ax()).includes('切换账号'))
    await shot(page, `${width}-collapsed`)
  }
  else {
    assert.ok(names.includes('切换账号'))
    await control.click()
    await assertFocus(control)
    assert.ok(!(await ax()).includes('切换账号'))
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await assertFocus(page.getByRole('button', { name: '编辑', exact: true }))
    await page.keyboard.press('Shift+Tab')
    await assertFocus(page.getByRole('button', { name: '关闭', exact: true }))
    await page.keyboard.press('Shift+Tab')
    await assertFocus(control)
    await page.keyboard.press('Enter')
    assert.ok((await ax()).includes('切换账号'))
  }
  console.log(width, 'visible focus in both directions and navigation restored')
  if (width === 390 || width === 1081) {
    if (width < 640) {
      await control.click()
      await page.locator('.leon-starter-nav-item').filter({ hasText: '我的信息' }).click()
    }
    await page.locator('.leon-starter-pane .n-select').first().click()
    await page.getByText('English', { exact: true }).click()
    await page.locator('html[lang="en-US"] .search-container input').waitFor()
    assert.ok((await ax()).includes('Search'))
    await settings.click()
    await page.getByRole('button', { name: 'Close', exact: true }).waitFor()
    assert.ok((await ax()).includes('Close'))
    if (width < 640)
      assert.ok(!(await ax()).includes('Switch account'))
    await shot(page, `${width}-english`)
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    console.log(width, 'en-US, Search and Close in AX after settings language change')
  }
}

async function dragCard(page, from, to) {
  // Allow the preceding 260 ms Sortable transition to finish before sampling.
  await page.waitForTimeout(300)
  const source = await from.boundingBox()
  const target = await to.boundingBox()
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
  await page.mouse.down()
  await page.mouse.move(source.x + source.width / 2 + 10, source.y + source.height / 2, { steps: 3 })
  await frame(page)
  const x = target.x + target.width * 0.82
  const y = target.y + target.height * 0.6
  // CDP can dispatch every step across two slots in a few milliseconds.
  // Finish the gesture after Sortable's 30 ms suppression of adjacent moves.
  await page.mouse.move(x - 1, y, { steps: 16 })
  await page.waitForTimeout(95)
  await page.mouse.move(x, y)
  await frame(page)
  await page.mouse.up()
  await frame(page)
}

async function editToolbar(width) {
  const fixture = await setup(width, 800, 'filtered-groups')
  const { page, state } = fixture
  const bar = byId(page, 'desktop-edit-bar')
  const positions = () => page.locator(cards).evaluateAll(nodes => nodes.map(node => {
    const { x, y, width, height } = node.getBoundingClientRect()
    return [x, y, width, height]
  }))
  const check = async () => {
    await frame(page)
    const buttons = bar.getByRole('button')
    assert.equal(await buttons.count(), 4)
    for (const button of await buttons.all()) {
      assert.ok(await button.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
          && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      }), width + ' ' + await button.innerText())
      await button.click({ trial: true })
    }
  }
  const before = await positions()
  await byId(page, 'home-toggle-edit-mode').click()
  await check()
  assert.deepEqual(await positions(), before)
  await byId(page, 'desktop-edit-group-up').last().click()
  await bar.locator('.leon-edit-mode-badge').waitFor()
  await check()
  await byId(page, 'desktop-edit-cancel').click()
  await bar.waitFor({ state: 'hidden' })
  assert.deepEqual(await positions(), before)
  assert.equal(state.layouts.length, 0)
  await close(fixture)
  console.log(width, 'all edit actions reachable before and after changes, no grid shift PASS')
}

async function filteredGroups(width, height) {
  const fixture = await setup(width, height, 'filtered-groups')
  const { page, state } = fixture
  const group = id => page.locator(`[data-group-id="${id}"]`)
  const sort = id => group(id).getByRole('button', { name: '排序', exact: true })
  const list = group(87).locator(cards)
  const card = list.filter({ hasText: 'Choice A' })
  const field = page.locator(input)
  const attempts = () => page.evaluate(() => window.attempts.splice(0))
  const order = id => group(id).locator(cards).evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')))
  const original = ['Choice A', 'Hidden', 'Choice B']
  const reversed = ['Choice B', 'Hidden', 'Choice A']
  const assertSort = async (id, active) => {
    assert.equal(await sort(id).getAttribute('aria-pressed'), String(active))
    assert.equal(await sort(id).evaluate(el => el.classList.contains('is-active')), active)
    assert.equal(await group(id).getByText('保存排序', { exact: true }).isVisible(), active)
  }
  const pressSort = async (id) => {
    await group(id).hover()
    await sort(id).click()
    await frame(page)
  }
  const checkAction = async (action, edit, host) => {
    await action()
    if (edit) {
      assert.deepEqual(await attempts(), [])
      const title = byId(page, 'edit-item-title-input').locator('input')
      assert.equal(await title.inputValue(), 'Choice A')
      await page.keyboard.press('Escape')
      await title.waitFor({ state: 'hidden' })
    }
    else {
      assert.deepEqual(await attempts(), [[host, '_blank']])
      assert.equal(await page.getByRole('dialog').count(), 0)
    }
  }
  const checkCard = async (edit, host, filtered) => {
    await assertSort(87, edit)
    assert.equal(await card.locator('.app-icon').evaluate(el => el.classList.contains('cursor-move')), edit)
    await card.hover()
    await assertSilentCard(page, card)
    // Only one quick sort can be active. Tab skips the disabled sort button.
    if (await sort(87).isDisabled())
      await group(87).locator('.group-buttons button').first().focus()
    else
      await sort(87).focus()
    await page.keyboard.press('Tab')
    await assertFocus(card)
    const description = await card.getAttribute('aria-description')
    if (edit) {
      assert.match(description, /修改项目/)
      assert.doesNotMatch(description, /example\.test/)
    }
    else {
      assert.ok(description.includes(host))
    }
    await assertSilentCard(page, card)
    if (filtered)
      await shot(page, `${width}-groups-${edit ? 'sort' : 'open'}-${(await field.inputValue())}`)
    await card.click({ button: 'right' })
    await frame(page)
    const menu = page.locator('.leon-current-address')
    if (edit)
      assert.equal(await page.locator('.n-dropdown-menu').count(), 0)
    else
      assert.ok((await menu.innerText()).includes(host))
    await page.mouse.click(3, 3)
    await checkAction(() => card.click(), edit, host)
    await checkAction(() => card.press('Enter'), edit, host)
    if (filtered) {
      await checkAction(() => field.press('Enter'), edit, host)
      await checkAction(() => page.locator('.search-box-btn-search').click(), edit, host)
    }
  }

  const wan = 'public-a.example.test'
  const lan = 'office-a.example.test'
  assert.equal(await group(87).getAttribute('data-group-style'), width === 390 ? '1' : '0')
  await pressSort(87)
  await checkCard(true, wan, false)
  for (const term of ['office-a', 'public-a']) {
    await field.fill(term)
    assert.equal(await group(41).count(), 0)
    assert.equal(await list.count(), 1)
    await checkCard(true, wan, true)
  }
  await Promise.all([
    page.waitForResponse(`${origin}/api/panel/itemIcon/getListByGroupId`),
    pressSort(87),
  ])
  assert.deepEqual(state.reloads, [87])
  await field.press('Escape')
  await assertSort(87, false)
  await assertSort(41, false)
  assert.deepEqual(await order(87), original)

  await pressSort(41)
  assert.equal(await sort(87).isDisabled(), true)
  assert.equal(await byId(page, 'home-toggle-edit-mode').isDisabled(), true)
  await checkCard(false, wan, false)
  await field.fill('Shared')
  await dragCard(page, group(41).locator(cards).last(), list.first())
  assert.deepEqual(await order(41), ['North', 'South'])
  assert.deepEqual(await order(87), ['Choice A', 'Choice B'])
  assert.equal(state.saves.length + state.layouts.length, 0)
  await field.focus()
  await field.press('ArrowDown')
  await field.press('ArrowDown')
  assert.ok(await card.evaluate(el => el.classList.contains('leon-search-hit')))
  await checkAction(() => field.press('Enter'), false, wan)
  await field.fill('office-a')
  await checkCard(false, wan, true)
  await byId(page, 'network-switch').click()
  await byId(page, 'network-mode-lan').click()
  await byId(page, 'network-switch').click()
  await field.fill('public-a')
  await checkCard(false, lan, true)
  await field.press('Escape')
  await pressSort(41)
  assert.deepEqual(state.reloads, [87, 41])

  // Entering sort from a filtered result restores and locks the full model.
  await field.fill('Choice')
  await pressSort(87)
  assert.equal(await field.inputValue(), '')
  assert.equal(await field.isDisabled(), true)
  assert.deepEqual(await order(87), original)
  assert.deepEqual(await order(41), ['North', 'South'])
  await pressSort(87)
  assert.equal(await field.isDisabled(), false)
  assert.equal(state.saves.length + state.layouts.length, 0)

  // Sorting first, then filtering permits a same-group drag in visible slots.
  await pressSort(87)
  await assertSort(87, true)
  await field.fill('Choice')
  await checkAction(() => page.locator('.search-box-btn-search').click(), true)
  await dragCard(page, list.first(), list.last())
  assert.deepEqual(await order(87), ['Choice B', 'Choice A'])
  await field.press('Escape')
  await assertSort(41, false)
  await assertSort(87, true)
  assert.deepEqual(await order(87), reversed)
  assert.deepEqual(await order(41), ['North', 'South'])
  await shot(page, `${width}-groups-merged`)
  await field.fill('Choice')
  await Promise.all([
    page.waitForResponse(`${origin}/api/panel/itemIcon/saveSort`),
    group(87).getByText('保存排序', { exact: true }).click(),
  ])
  await frame(page)
  await assertSort(87, false)
  assert.deepEqual(state.saves, [{
    itemIconGroupId: 87,
    sortItems: [503, 502, 501].map((id, index) => ({ id, sort: index + 1 })),
  }])
  await field.press('Escape')
  await assertSort(41, false)
  await assertSort(87, false)
  assert.deepEqual(await order(87), reversed)
  assert.deepEqual(state.reloads, [87, 41, 87])
  console.log(width, 'opposite group states, both hosts, all actions, cancel, filtered drag and complete save')

  // Global editing always clears search before moving cards across groups.
  await field.fill('Choice')
  await byId(page, 'home-toggle-edit-mode').click()
  assert.equal(await field.inputValue(), '')
  assert.equal(await field.isDisabled(), true)
  assert.equal(await group(41).count(), 1)
  assert.equal(await group(41).getByTestId('desktop-edit-group-up').isDisabled(), true)
  assert.equal(await group(87).getByTestId('desktop-edit-group-up').isEnabled(), true)
  assert.deepEqual(await order(41), ['North', 'South'])
  assert.deepEqual(await order(87), reversed)
  assert.equal(await byId(page, 'desktop-edit-bar').isVisible(), true)
  await dragCard(page, group(41).locator(cards).last(), list.first())
  assert.deepEqual(await order(41), ['North'])
  assert.ok((await order(87)).includes('South'))
  await byId(page, 'desktop-edit-cancel').click()
  assert.deepEqual(await order(87), reversed)
  assert.deepEqual(await order(41), ['North', 'South'])
  assert.equal(state.layouts.length, 0)

  await field.fill('Choice')
  await byId(page, 'home-toggle-edit-mode').click()
  assert.equal(await field.isDisabled(), true)
  await dragCard(page, list.first(), list.last())
  assert.deepEqual(await order(87), ['Hidden', 'Choice A', 'Choice B'])
  await dragCard(page, list.first(), list.nth(1))
  assert.deepEqual(await order(87), original)
  await Promise.all([
    page.waitForResponse(`${origin}/api/panel/itemIconGroup/saveDesktopLayout`),
    byId(page, 'desktop-edit-save').click(),
  ])
  assert.equal(state.layouts.length, 1)
  const layout = state.layouts[0]
  assert.deepEqual(layout.groups.map(g => [g.id, g.items.map(item => item.id)]), [[41, [101, 102]], [87, [501, 502, 503]]])
  assert.deepEqual(layout.deletedItemIds, [])
  assert.deepEqual(layout.deletedGroupIds, [])
  assert.deepEqual(await attempts(), [])
  await close(fixture)
  console.log(width, 'cross-group move after clear, rollback, complete draft payload PASS')
}

async function expiration() {
  const fixture = await setup(1081, 890)
  const { page, state } = fixture
  const globe = byId(page, 'network-switch')
  const first = page.locator(cards).first()
  const menu = page.locator('.leon-current-address')
  const attempts = () => page.evaluate(() => window.attempts.splice(0))
  const jump = () => page.evaluate(() => {
    // Advance the wall clock alone. The 60s recheck must not have fired.
    const now = Date.now
    Date.now = () => now() + 61000
  })
  await globe.click()
  await byId(page, 'network-mode-auto').click()
  await page.locator('[data-status="origin"]').waitFor()
  await globe.click()
  assert.match(await first.getAttribute('aria-description'), /office-a/)
  await jump()
  await frame(page)
  assert.equal(state.reads, 1)
  assert.equal(await globe.getAttribute('data-status'), 'expired')
  assert.match(await globe.getAttribute('title'), /回退默认/)
  assert.match(await globe.getAttribute('aria-label'), /已过期/)
  await first.hover()
  await assertSilentCard(page, first)
  await first.focus()
  assert.match(await first.getAttribute('aria-description'), /默认地址\s+public-a/)
  await first.click({ button: 'right' })
  assert.match(await menu.innerText(), /回退默认.*默认地址\s+public-a/)
  await shot(page, 'expired')
  await page.mouse.click(3, 3)
  await first.click()
  assert.deepEqual(await attempts(), [['public-a.example.test', '_blank']])

  // Restore while validation is blocked. The previous positive result stays invalid.
  state.policy = 'hold'
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  await page.locator('[data-status="checking"]').waitFor()
  assert.match(await first.getAttribute('aria-description'), /public-a/)
  state.gate.resolve()
  await page.locator('[data-status="origin"]').waitFor()
  await first.click({ button: 'right' })
  assert.match(await menu.innerText(), /内网地址\s+office-a/)
  await jump()
  await frame(page)
  assert.match(await menu.innerText(), /默认地址\s+public-a/)
  assert.equal(state.reads, 2)
  await page.mouse.click(3, 3)
  await first.press('Enter')
  assert.deepEqual(await attempts(), [['public-a.example.test', '_blank']])

  await page.locator('[data-group-id] [aria-label="排序"]').click()
  const single = page.locator(cards).nth(1)
  await single.hover()
  await assertSilentCard(page, single)
  assert.doesNotMatch(await single.getAttribute('aria-description'), /app-1/)
  await shot(page, 'sorting')
  await single.click()
  await page.getByRole('dialog').waitFor()
  assert.deepEqual(await attempts(), [])
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await Promise.all([
    page.waitForResponse(`${origin}/api/panel/itemIcon/getListByGroupId`),
    page.locator('[data-group-id] [aria-label="排序"]').click(),
  ])
  await frame(page)
  assert.equal(await page.locator(cards).count(), 9)
  assert.doesNotMatch(await page.locator('body').innerHTML(), /foreign\.example\.test/)
  await close(fixture)
  console.log('clock +61s before timer, hover, focus, open menu expiry, click, Enter, pageshow, edit-only sorting and foreign group refresh rejected PASS')
}

async function searchControls() {
  const fixture = await setup(1081, 890, 'search-controls')
  const { page } = fixture
  const field = page.locator(input)
  const local = byId(page, 'local-only')
  const external = byId(page, 'external-search')
  const disabled = byId(page, 'local-search-disabled')
  const options = page.locator('.search-options')
  const attempts = () => page.evaluate(() => window.attempts.splice(0))
  const action = button => button ? page.locator('.search-box-btn-search').click() : field.press('Enter')
  const change = async (enabled) => {
    await byId(page, 'home-open-settings').click()
    await byId(page, 'appearance-layout').click()
    const sw = page.locator('.leon-toggle-row').filter({ hasText: '允许搜索栏搜索项目' }).getByRole('switch')
    await sw.click()
    assert.equal(await sw.getAttribute('aria-checked'), String(enabled))
    await page.getByRole('button', { name: '关闭', exact: true }).click()
    await page.locator(toggle).waitFor({ state: 'hidden' })
    assert.equal(await local.isVisible(), true)
    assert.equal(await local.isChecked(), true)
    assert.equal(await disabled.isVisible(), !enabled)
    assert.deepEqual(await attempts(), [])
  }
  await field.fill('unknown')
  await local.check()
  await change(false)
  for (const term of ['unknown', 'missing.example.test', 'missing．test', 'missing｡test']) {
    await field.fill(term)
    assert.match(await disabled.innerText(), /本地项目搜索已停用.*取消勾选/)
    assert.equal(await external.count(), 0)
    await action(false)
    await action(true)
    assert.equal(await field.inputValue(), term)
    assert.deepEqual(await attempts(), [])
  }
  await shot(page, 'disabled-local')
  await field.fill('office-a')
  assert.equal(await page.locator(cards).count(), 9)
  await change(true)
  assert.equal(await page.locator(cards).count(), 1)
  await change(false)
  await local.uncheck()
  assert.deepEqual(await attempts(), [])
  for (const button of [false, true]) {
    await field.fill('unknown')
    assert.match(await options.innerText(), /search\.example\.test/)
    await action(button)
    assert.deepEqual(await attempts(), [['search.example.test', '_blank']])
    await field.fill('missing｡test')
    assert.match(await external.innerText(), /search\.example\.test/)
    await action(button)
    assert.deepEqual(await attempts(), [])
  }
  await shot(page, 'disabled-engine')
  await external.click()
  assert.deepEqual(await attempts(), [['search.example.test', '_blank']])
  await close(fixture)
  console.log('local-only survives off/on/off; cancellation and ordinary Enter/button plus explicit address confirmation recorded by stub only PASS')
}

async function permissions(scope) {
  const fixture = await setup(390, 844, scope)
  const { page, state } = fixture
  const field = page.locator(input)
  const first = page.locator(cards).first()
  const guest = scope === 'guest' || scope === 'public'
  const allowed = guest || scope === 'unavailable'
  assert.equal(await page.locator(cards).count(), allowed ? 9 : 0)
  if (guest) {
    await byId(page, 'network-switch').click()
    assert.equal(await byId(page, 'network-mode-auto').count(), 0)
    if (scope === 'public')
      await byId(page, 'network-mode-lan').click()
    await page.keyboard.press('Escape')
    await first.click({ button: 'right' })
    await page.locator('.leon-current-address').waitFor()
    assert.equal(await page.getByText('内网地址', { exact: true }).count(), scope === 'public' ? 1 : 0)
    await page.mouse.click(5, 5)
  }
  if (scope === 'public' || scope === 'unavailable') {
    await field.fill('office-a.example.test')
    assert.equal(await page.locator(cards).count(), 1)
    assert.match(await first.innerText(), /命中 内网主机名/)
    await shot(page, scope)
    await field.press('Enter')
    const host = scope === 'public' ? 'office-a.example.test' : 'public-a.example.test'
    assert.deepEqual(await page.evaluate(() => window.attempts), [[host, '_blank']])
  }
  else {
    assert.doesNotMatch(await page.locator('body').innerHTML(), /office-a/)
    if (!allowed)
      assert.doesNotMatch(await page.locator('body').innerHTML(), /public-a/)
    if (scope === 'mixed')
      await shot(page, scope)
    for (const term of ['office-a.example.test', ...(allowed ? [] : ['public-a.example.test'])]) {
      await field.fill(term)
      await page.keyboard.press('Enter')
      assert.equal(await page.locator(cards).count(), 0)
      assert.deepEqual(await page.evaluate(() => window.attempts), [])
    }
  }
  if (scope === 'mixed' || scope === 'unavailable')
    assert.equal(await page.evaluate(() => localStorage.getItem('leon.home.snapshot')), null)
  assert.equal(state.reads, 0)
  await close(fixture)
  console.log('visibility', scope, allowed ? 'authorized list preserved' : 'inconsistent list rejected', 'PASS')
}

// Compare the same layout in both materials. Keep the baseline responsive.
async function clearGeometry(width, height, layoutMode, large = false) {
  const boxes = []
  for (const cardSurface of ['midnight-prism', 'clear-glass']) {
    const fixture = await setup(width, height, 'geometry', {
      large, widgets: layoutMode === 'compact', panel: { cardSurface, layoutMode, marginTop: 6 },
    })
    const { page } = fixture
    await page.locator(pill).waitFor()
    await page.locator('.item-card-info').first().waitFor()
    if (layoutMode === 'compact')
      await page.locator('.leon-widget-card').first().waitFor()
    await frame(page)
    boxes.push(await page.evaluate(() => {
      const selectors = [
        '.leon-home-header', '.logo', '.clock', '.search-container', '.komari-anchor .pill',
        '.leon-widget-card', '.item-list .leon-group-header', '.group-buttons', '.item-list .icon-info-box',
        '.app-icon-info', '.app-icon-info-icon', '.app-icon-info-text-box-title', '.app-icon-info-text-box-description',
        '.system-monitor .icon-info-box', '.item-card-info', '.fixed-element', '.leon-control-btn', '.leon-dock-bar',
      ]
      return selectors.map((selector) => {
        const el = document.querySelector(selector)
        if (!el)
          return null
        const { x, y, width, height } = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return [selector, x, y, width, height, style.fontSize, style.gap, style.gridTemplateColumns]
      })
    }))
    await close(fixture)
  }
  assert.deepEqual(boxes[1], boxes[0])
}

async function engineEscape() {
  const fixture = await setup(1440, 900, 'engine-escape', {
    panel: { cardSurface: 'clear-glass', searchBoxSearchIcon: true },
  })
  const { page, state } = fixture
  const trigger = page.locator('.search-box-btn-engine')
  const menu = page.locator('.leon-search-popover')
  const ids = () => page.locator('.item-list').evaluateAll(nodes => nodes.map(el => el.dataset.groupId))
  const dismiss = async () => {
    await trigger.press('Enter')
    await menu.waitFor()
    await menu.locator('.engine-pick').first().focus()
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    await assertFocus(trigger)
    assert.equal(state.layouts.length, 0)
  }
  await dismiss()
  await byId(page, 'home-open-settings').click()
  await byId(page, 'appearance-themes').click()
  await byId(page, 'preset-preview-clear-glass').click()
  await byId(page, 'appearance-themes').waitFor({ state: 'detached' })
  await dismiss()
  assert.ok(await byId(page, 'appearance-preview-bar').isVisible())
  await page.keyboard.press('Escape')
  await byId(page, 'appearance-preview-bar').waitFor({ state: 'detached' })

  await byId(page, 'home-toggle-edit-mode').click()
  await byId(page, 'desktop-edit-group-down').first().press('Enter')
  await frame(page)
  assert.deepEqual(await ids(), ['87', '41'])
  await dismiss()
  assert.ok(await byId(page, 'desktop-edit-bar').isVisible())
  assert.deepEqual(await ids(), ['87', '41'])
  await Promise.all([
    page.waitForResponse(origin + '/api/panel/itemIconGroup/saveDesktopLayout'),
    byId(page, 'desktop-edit-save').press('Enter'),
  ])
  assert.equal(state.layouts.length, 1)
  assert.deepEqual(state.layouts[0].groups.map(g => g.id), [87, 41])
  await page.reload()
  await page.locator('.item-list').first().waitFor()
  assert.deepEqual(await ids(), ['87', '41'])
  await close(fixture)
}

async function clearEngineMenu(width, height, long = false) {
  const fixture = await setup(width, height, 'clear', {
    large: long,
    panel: {
      cardSurface: 'clear-glass', layoutMode: 'dock', marginTop: 6, clockShowSecond: long,
      logoText: long ? 'Leon Panel · 常用服务与媒体中心 / verylongunbrokenidentifier20261230' : 'Leon Panel',
    },
  })
  const { page } = fixture
  await page.locator(pill).waitFor()
  await page.locator('.clear-usage').first().waitFor()
  const trigger = page.locator('.search-box-btn-engine')
  await page.locator(input).focus()
  await trigger.click()
  await page.locator('.leon-search-popover').waitFor()
  await frame(page)
  const down = page.locator('.engine-row').nth(1).locator('.engine-icon-btn').nth(1)
  const titles = page.locator('.engine-title')
  const original = await titles.allTextContents()
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/system/moduleConfig/save'),
    down.click(),
  ])
  assert.equal((await response.json()).code, 0)
  await frame(page)
  assert.equal((await titles.allTextContents())[2], original[1])
  for (const y of [0, 180, 500]) {
    await page.locator('.lp-home-scroll').evaluate((el, top) => { el.scrollTop = top }, y)
    await frame(page)
    assert.ok(await page.evaluate(() => {
      const tools = [...document.querySelectorAll('.fixed-element,.home-back-top')].map(n => n.getBoundingClientRect())
      return [...document.querySelectorAll('.search-container,.leon-search-popover,.komari-anchor .pill,.item-card-info,.app-icon-info')].every((el) => {
        const r = el.getBoundingClientRect()
        return tools.every(t => r.right <= t.left || r.bottom <= t.top || r.top >= t.bottom)
      })
    }))
  }
  await page.keyboard.press('Escape')
  await page.locator('.leon-search-popover').waitFor({ state: 'detached' })
  await assertFocus(trigger)
  await close(fixture)
}

async function holdAcrossGroups(width, large = true) {
  const fixture = await setup(width, 844, 'hold', { large, panel: { cardSurface: 'clear-glass', marginTop: 6 } })
  const { page, context, state } = fixture
  const client = await context.newCDPSession(page)
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  const slots = () => page.locator('.leon-card-item:not(.sortable-fallback)').evaluateAll(nodes => nodes.map((el) => {
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), title: el.ariaLabel }
  }))
  const touch = (type, point) => client.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point.x, y: point.y, id: 1 }] : [] })
  const targetGrid = page.locator('[data-group-id="87"] .icon-small-box')
  const target = page.locator('[data-group-id="87"] [aria-label="North"]')
  for (const save of [false, true]) {
    const initial = await slots()
    const [from, , to] = initial
    const slot = await targetGrid.locator(cards).first().boundingBox()
    await touch('touchStart', from)
    await page.locator('.leon-card-hold').waitFor()
    await frame(page)
    assert.deepEqual(await slots(), initial)
    await touch('touchMove', { x: from.x + 20, y: from.y })
    await page.locator('.sortable-fallback').waitFor()
    await page.waitForTimeout(110)
    const drop = save ? to : { x: Math.round(slot.x) + 5, y: to.y }
    await touch('touchMove', drop)
    await page.waitForTimeout(410)
    const placeholder = await targetGrid.locator('.leon-drag-ghost').boundingBox()
    assert.ok(placeholder.height <= slot.height + 1)
    await touch('touchEnd')
    await page.locator('.sortable-fallback').waitFor({ state: 'detached' })
    await target.waitFor()
    assert.equal(await page.locator('.leon-drag-source').count(), 0)
    if (!save) {
      assert.equal(await targetGrid.locator(cards).first().getAttribute('aria-label'), 'North')
      await page.keyboard.press('Escape')
      await byId(page, 'desktop-edit-bar').waitFor({ state: 'detached' })
      await page.waitForFunction(() => [...document.querySelectorAll('.leon-card-item')].every(el => getComputedStyle(el).transform === 'none'))
      assert.deepEqual(await slots(), initial)
      assert.equal(state.layouts.length, 0)
    }
  }
  await Promise.all([
    page.waitForResponse(origin + '/api/panel/itemIconGroup/saveDesktopLayout'),
    byId(page, 'desktop-edit-save').press('Enter'),
  ])
  assert.equal(state.layouts.length, 1)
  assert.ok(state.layouts[0].groups[1].items.some(i => i.id === 101))
  await page.reload()
  await target.waitFor()
  await close(fixture)
}

async function clearGlass(width, height) {
  const fixture = await setup(width, height, 'clear', {
    large: width <= 375,
    panel: {
      cardSurface: 'clear-glass', backgroundImageSrc: '/assets/wallpapers/tahoe-daylight.svg',
      wallpaperTone: 'light', backgroundMaskNumber: 0.8, backgroundBlur: 0, iconBadgeStyle: 'default',
    },
  })
  const { page, context } = fixture
  const cdp = await context.newCDPSession(page)
  await page.locator('[data-meter=cpu] .clear-usage').filter({ hasText: '100%' }).waitFor()
  for (const kind of ['memory', 'disk']) {
    const trigger = page.locator(`[data-meter=${kind}] .clear-usage`)
    const detail = page.locator('.clear-capacity')
    const before = await trigger.boundingBox()
    const originalCard = await page.locator(cards).first().boundingBox()
    if (width <= 390)
      await trigger.tap()
    else
      await trigger.press('Enter')
    await detail.waitFor()
    assert.match(await detail.innerText(), kind === 'memory' ? /13.0 GB/ : /long-volume-name/)
    assert.ok(await detail.evaluate((box) => {
      const fits = node => node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1
      const tool = document.querySelector('.fixed-element').getBoundingClientRect()
      const avoidTools = (node) => {
        const r = node.getBoundingClientRect()
        return r.bottom <= tool.top || r.right <= tool.left
      }
      const button = document.querySelector('.clear-usage[aria-expanded=true]')
      return fits(box) && [...box.querySelectorAll('span')].every(fits)
        && [...document.querySelectorAll('.system-monitor .item-card-info, .clear-capacity')].every(avoidTools)
        && box.getBoundingClientRect().top > button.getBoundingClientRect().bottom
    }))
    await page.keyboard.press('Escape')
    await detail.waitFor({ state: 'hidden' })
    assert.deepEqual(await trigger.boundingBox(), before)
    assert.deepEqual(await page.locator(cards).first().boundingBox(), originalCard)
  }
  // Opening capacity details must not swallow the next app tap.
  await page.locator('[data-meter=disk] .clear-usage').click()
  const firstCard = page.locator(cards).first()
  if (width <= 390)
    await firstCard.tap()
  else
    await firstCard.click()
  await page.locator('.clear-capacity').waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.attempts.length), 1)
  const maps = page.locator('.sun-main filter[id^=leon-lens-]')
  await maps.first().waitFor({ state: 'attached' })
  assert.ok(await maps.count() <= 12)
  await page.locator(pill).click()
  await page.locator('.komari-anchor dialog').waitFor()
  await page.keyboard.press('Escape')
  await page.locator(input).fill('Twin')
  assert.equal(await page.locator(cards).count(), 1)
  await page.locator(input).fill('')
  await byId(page, 'network-switch').click()
  await byId(page, 'network-mode-lan').click()
  await page.mouse.move(0, 0)
  for (const [name, value] of [['prefers-reduced-transparency', 'reduce'], ['prefers-contrast', 'more']]) {
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name, value }] })
    await page.locator('.leon-clear-solid').waitFor()
    await page.locator(input).focus()
    await page.locator('.search-box-btn-engine').click()
    await page.locator('.leon-search-popover').waitFor()
    await page.waitForTimeout(250)
    assert.equal(await maps.count(), 0)
    const ratios = await page.evaluate(() => {
      function luminance(rgb) {
        const values = rgb.match(/[0-9.]+/g).map(Number).map(x => x / 255)
        return values.slice(0, 3).reduce((l, v, i) => l + [0.2126, 0.7152, 0.0722][i]
          * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), 0)
      }
      function contrast(ink, background) {
        const a = luminance(ink)
        const b = luminance(background)
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      }
      const ratios = []
      for (const [selector, foreground] of [
        ['.search-container', 'input'], ['.leon-search-popover', '.engine-title'],
        ['.leon-floating-dock', '.leon-control-btn'], ['.app-icon-info', '.app-icon-info-text-box-title'],
        ['.app-icon-info', '.n-avatar'], ['.item-card-info', '.clear-usage'], ['.item-card-info', '.n-progress-graph-line-fill'],
      ]) {
        for (const node of document.querySelectorAll(selector)) {
          const target = node.querySelector(foreground)
          if (!target)
            continue
          const background = getComputedStyle(node).backgroundColor
          const style = getComputedStyle(target)
          ratios.push([foreground, contrast(foreground.includes('line-fill') ? style.backgroundColor : style.color, background)])
          if (foreground === 'input')
            ratios.push(['placeholder', contrast(getComputedStyle(target, '::placeholder').color, background)])
        }
      }
      return ratios
    })
    assert.ok(ratios.length >= 25)
    for (const [selector, ratio] of ratios)
      assert.ok(ratio >= (selector.includes('line-fill') ? 3 : 4.5), `${width} ${name} ${selector}: ${ratio}`)
    await page.locator('.search-box-btn-engine').click()
    await page.locator(input).blur()
    await shot(page, `clear-${width}-${name}`)
  }
  for (const scheme of ['light', 'dark']) {
    await cdp.send('Emulation.setEmulatedMedia', { features: [
      { name: 'forced-colors', value: 'active' },
      { name: 'prefers-color-scheme', value: scheme },
    ] })
    await page.locator('.leon-clear-solid').waitFor()
    await page.waitForFunction(() => {
      const rails = [...document.querySelectorAll('.system-monitor .n-progress-graph-line-rail')]
      return rails.length === 3 && rails.every((rail) => {
        const track = getComputedStyle(rail)
        const fill = getComputedStyle(rail.querySelector('.n-progress-graph-line-fill'))
        return track.outlineStyle === 'solid' && track.backgroundColor !== fill.backgroundColor
          && track.outlineColor === fill.backgroundColor && parseFloat(fill.width) > 0
      })
    })
    await shot(page, `clear-${width}-forced-${scheme}`)
  }
  await cdp.send('Emulation.setEmulatedMedia', { features: [] })
  await maps.first().waitFor({ state: 'attached' })
  const card = page.locator('.app-icon-info:not(.leon-card-custom-bg)').first()
  await card.scrollIntoViewIfNeeded()
  await card.locator(':scope > .leon-clear-optics').waitFor({ state: 'attached' })
  const optics = await card.evaluate((host) => {
    const layer = host.querySelector(':scope > .leon-clear-optics')
    return {
      host: getComputedStyle(host).backdropFilter,
      before: getComputedStyle(layer, '::before').backdropFilter,
      after: getComputedStyle(layer, '::after').backdropFilter,
      pointer: getComputedStyle(layer).pointerEvents,
    }
  })
  assert.equal(optics.host, 'none')
  assert.match(optics.before, /url\(.*#leon-lens-card-/)
  assert.doesNotMatch(optics.before, /blur\(/)
  assert.equal(optics.after.match(/blur\(/g)?.length, 1)
  assert.equal(optics.pointer, 'none')
  assert.equal(await page.locator('.leon-card-custom-bg > .leon-clear-optics').count(), 0)
  await byId(page, 'home-toggle-edit-mode').click()
  await byId(page, 'desktop-edit-bar').waitFor()
  await card.locator('.leon-clear-optics').waitFor({ state: 'detached' })
  assert.equal(await card.evaluate(el => getComputedStyle(el).backdropFilter), 'none')
  await byId(page, 'desktop-edit-cancel').click()
  await card.scrollIntoViewIfNeeded()
  await card.locator('.leon-clear-optics').waitFor({ state: 'attached' })

  // SVG unavailable: one ordinary blur, with no empty optical layer.
  await context.addInitScript(() => { window.SVGFEDisplacementMapElement = undefined })
  await page.reload()
  await page.locator('.leon-clear:not(.leon-clear-solid)').waitFor()
  await card.waitFor()
  assert.equal(await maps.count(), 0)
  assert.equal(await page.locator('.leon-clear-optics').count(), 0)
  assert.equal(await card.evaluate(el => getComputedStyle(el).backdropFilter.match(/blur\(/g)?.length), 1)

  await context.addInitScript(() => {
    const supports = CSS.supports.bind(CSS)
    CSS.supports = (...args) => !args[0].includes('backdrop-filter') && supports(...args)
  })
  await page.reload()
  await page.locator('.leon-clear-solid').waitFor()
  await card.waitFor()
  assert.equal(await maps.count(), 0)
  assert.equal(await page.locator('.leon-clear-optics').count(), 0)
  assert.equal(await card.evaluate(el => getComputedStyle(el).backdropFilter), 'none')
  await close(fixture)
  console.log(width, 'Clear optics, capacity, search, VPS, network, contrast and solid fallback PASS')
}

try {
  console.log('Chromium', browser.version())
  await engineEscape()
  console.log('Engine Escape, preview, edit draft, keyboard save and reload PASS')
  await clearGeometry(1440, 900, 'standard')
  await clearGeometry(390, 844, 'compact', true)
  await clearGeometry(469, 844, 'dock')
  for (const [width, height] of [[390, 844], [469, 844], [360, 380], [360, 381]])
    await clearEngineMenu(width, height)
  await clearEngineMenu(360, 381, true)
  await holdAcrossGroups(390, false)
  for (const width of [360, 390, 469])
    await holdAcrossGroups(width)
  console.log('Clear geometry, search list and mixed group drag, cancel, save and reload PASS')
  await clearGlass(1440, 900)
  await clearGlass(390, 844)
  await clearGlass(360, 800)
  await clearGlass(360, 740)
  await clearGlass(375, 667)
  await cardHints(469)
  await cardHints(390)
  await moduleClearance(469, 390)
  await moduleClearance(700, 360)
  await moduleClearance(469, 390, true)
  await moduleClearance(469, 780, true)
  await moduleClearance(320, 320, true)
  await moduleClearance(320, 680, false, { layoutMode: 'compact', marginX: 100 })
  await moduleClearance(469, 390, false, { marginTop: 50 })
  await reducedMotionMenu()
  for (const [width, height] of sizes) {
    const fixture = await setup(width, height)
    await layout(fixture)
    await overview(fixture)
    await networkKeys(fixture)
    await search(fixture)
    await addresses(fixture)
    await settings(fixture)
    await close(fixture)
  }
  await filteredGroups(1081, 890)
  await filteredGroups(390, 844)
  await editToolbar(641)
  await editToolbar(768)
  await expiration()
  await searchControls()
  for (const scope of ['guest', 'public', 'foreign', 'wrong-group', 'mixed', 'unavailable'])
    await permissions(scope)
  console.log('PASS 5 viewports, 2 multi-group layouts, 2 interaction regressions and 6 owner/visibility cases, zero external requests')
}
finally {
  await browser.close()
}
