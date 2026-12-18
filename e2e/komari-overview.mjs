// Serve only the built UI and synthetic responses in a fresh Chrome profile.
// No listener, panel instance, login, Komari endpoint or external assets required.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { extname } from 'node:path'

const puppeteer = createRequire(import.meta.url)('puppeteer-core')
const { CHROME_PATH, SHOT_DIR } = process.env
assert.ok(CHROME_PATH && SHOT_DIR)
await mkdir(SHOT_DIR, { recursive: true })
const browser = await puppeteer.launch({ executablePath: CHROME_PATH, headless: true, pipe: true })
const base = 'http://127.0.0.1:19081'
const apiPrefix = (process.env.VITE_GLOB_API_URL || '/api').replace(/\/+$/, '')
const pill = '.komari-anchor .pill'
const rows = '.komari-anchor article'
const card = '[data-group-id] [role="link"]'
const longTitle = '联合验收日常办公服务'
const mime = { '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.html': 'text/html' }

const groups = ['常用服务', '开发工具'].map((title, group) => ({
  title,
  id: group + 1,
  userId: 1,
  iconStyle: 0,
  items: (group
    ? [['代码仓库', 'code-2', '项目与版本管理'], ['应用中心', 'boxes', '服务与容器'], ['数据中心', 'database', '数据与备份'], ['运行监控', 'activity', '资源与告警']]
    : [['云盘', 'cloud', '文件存储与同步'], ['知识库', 'book-open', '文档与笔记'], ['日历', 'calendar', '日程与提醒'], ['书签', 'bookmark', '常用站点']])
    .map(([name, icon, description], i) => ({
      id: group * 4 + i + 1,
      itemIconGroupId: group + 1,
      userId: 1,
      title: name,
      description,
      url: 'https://example.test/',
      icon: { itemType: 3, text: `lucide:${icon}`, backgroundColor: ['#2769ad', '#14796f', '#b34156', '#805aba'][i] },
    })),
}))

function fixture() {
  const stamp = delta => new Date(Date.now() + delta).toISOString()
  const nodes = Array.from({ length: 12 }, (_, i) => ({
    name: ['Atlas', 'Coral', 'Echo', 'Cedar', 'Aurora', 'Fern', 'Harbor', 'Iris', 'Lime', 'Maple', 'Nova', 'Reef'][i],
    online: i === 2 ? null : i !== 0,
    reported: i === 2 ? null : stamp(-1000 * (i + 12)),
    expires: i === 2 ? null : stamp(86400000 * (i === 1 ? -2 : i === 3 ? 5 : 32 + i)),
    expiry: i === 1 ? 'expired' : i === 3 ? 'soon' : '',
    autoRenew: i === 4,
    cpu: i === 2 ? null : 13 + 7 * i,
    memory: i === 2 ? null : 29 + 4 * i,
    disk: i === 2 ? null : 55 - 3 * i,
    load: i === 2 ? null : 0.12 * (i + 1),
    in: i === 2 ? null : i * 25951,
    out: i === 2 ? null : i * 4093,
  }))
  return { url: 'https://example.test', updated: stamp(0), unavailable: false, nodes }
}

async function setup(width, theme, role = 1, layoutMode) {
  const page = await browser.newPage()
  const mobile = width < 641
  const user = { id: 1, role, name: 'Demo' }
  const state = { overview: fixture(), calls: 0, gate: Promise.withResolvers() }
  page.setDefaultTimeout(8000)
  page.on('pageerror', (error) => {
    throw error
  })
  await page.setViewport({ width, height: mobile ? 844 : 900, isMobile: mobile, hasTouch: mobile })
  await page.evaluateOnNewDocument((user, theme) => {
    const store = (key, data) => localStorage.setItem(key, JSON.stringify({ data, expire: null }))
    store('appSetting', { theme, language: 'zh-CN' })
    store('AUTH_TOKEN', { token: user.role ? 'demo-session' : null, userInfo: user, visitMode: user.role ? 0 : 1, remember: true })
    // Control the 20-second polling clock without sleeping or changing production code.
    const schedule = window.setTimeout
    window.setTimeout = (fn, delay, ...args) => {
      if (delay === 20000)
        window.pollOnce = fn
      return schedule(fn, delay, ...args)
    }
  }, user, theme)
  await page.setRequestInterception(true)
  page.on('request', async (request) => {
    const url = new URL(request.url())
    if (url.origin !== base)
      return request.abort()
    if (!url.pathname.startsWith(`${apiPrefix}/`)) {
      const file = url.pathname === '/' ? '/index.html' : url.pathname
      const body = await readFile(`dist${file}`).catch(() => null)
      return body ? request.respond({ body, contentType: mime[extname(file)] }) : request.respond({ status: 404 })
    }
    const path = url.pathname.slice(apiPrefix.length)
    let data = null
    if (path === '/user/getAuthInfo')
      data = { user, visitMode: role ? 0 : 1 }
    if (layoutMode && path === '/panel/userConfig/get')
      data = { panel: { layoutMode, backgroundImageSrc: '', cardSurface: 'default', searchBoxShow: true } }
    if (path === '/panel/itemIconGroup/getList') {
      const list = layoutMode ? [{ ...groups[0], title: longTitle }, ...groups.slice(1)] : groups
      data = { list, count: list.length }
    }
    if (path === '/system/komari/overview') {
      state.calls++
      assert.equal(role, 1)
      assert.equal(request.method(), 'POST')
      assert.equal(request.headers().token, 'demo-session')
      state.started?.resolve()
      await state.gate.promise
      if (state.overview)
        data = url.searchParams.get('enabledOnly') === '1' ? { accountId: 1 } : { accountId: 1, overview: state.overview }
    }
    return request.respond({ contentType: 'application/json', body: JSON.stringify({ code: 0, data }) })
  })
  await page.goto(base, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector(card)
  await page.waitForSelector(`html.${theme}`)
  if (layoutMode)
    await page.waitForSelector(`.leon-layout-${layoutMode}.leon-card-surface-default [data-group-title="${longTitle}"]`)
  return { page, state }
}

async function positions(page) {
  return page.$$eval(card, cards => cards.map((element) => {
    const { x, y, width, height } = element.getBoundingClientRect()
    return [x, y, width, height]
  }))
}

async function checkLongTitle(page) {
  const geometry = await page.$eval(pill, (el) => {
    const rect = el.getBoundingClientRect()
    const title = document.querySelector('.group-title')
    const box = title.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(title)
    const left = Math.max(rect.left, box.left)
    const right = Math.min(rect.right, box.right)
    // Probe the top edge inside the horizontal overlap, not just the title centre.
    const x = left < right ? (left + right) / 2 : box.left + box.width / 2
    const controls = ['.search-box input', '.group-title', '.leon-group-count', '.group-buttons button', '.fixed-element button']
    return {
      lineGap: range.getBoundingClientRect().top - rect.bottom,
      countGap: document.querySelector('.leon-group-count').getBoundingClientRect().top - rect.bottom,
      actionsGap: document.querySelector('.group-buttons').getBoundingClientRect().top - rect.bottom,
      topHit: title.contains(document.elementFromPoint(x, box.top + 1)),
      blocked: controls.filter((selector) => {
        const control = document.querySelector(selector)
        const b = control.getBoundingClientRect()
        return b.left < 0 || b.right > innerWidth || !control.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))
      }),
    }
  })
  assert.ok(geometry.lineGap >= 0 && geometry.countGap >= 0 && geometry.actionsGap >= 0, JSON.stringify(geometry))
  assert.equal(geometry.topHit, true)
  assert.deepEqual(geometry.blocked, [])
}

async function capture(width, theme, layoutMode) {
  const mobile = width < 641
  const { page, state } = await setup(width, theme, 1, layoutMode)
  const before = await positions(page)
  assert.equal(before.length, 8)
  assert.equal(await page.$(pill), null)
  state.gate.resolve()
  await page.waitForSelector(pill)
  assert.deepEqual(await positions(page), before)
  const dimensions = await page.$eval(pill, (el) => {
    const rect = el.getBoundingClientRect()
    const search = document.querySelector('.search-box').getBoundingClientRect()
    const group = document.querySelector('.group-title').getBoundingClientRect()
    return { height: rect.height, room: el.clientWidth - el.scrollWidth, top: rect.top - search.bottom, bottom: group.top - rect.bottom }
  })
  const name = `${mobile ? 'mobile' : 'desktop'}-${theme}${layoutMode ? `-long-${layoutMode}` : ''}`
  console.log(name, dimensions, 'first card', before[0])
  assert.ok(dimensions.height >= 28 && dimensions.height <= 32 && dimensions.top >= 0 && dimensions.bottom >= 0 && dimensions.room >= 0)
  assert.match(await page.$eval(pill, el => el.innerText), /10\/12/)
  if (layoutMode) {
    assert.equal(await page.$$eval(`${pill} .flag`, flags => flags.length), 3)
    await checkLongTitle(page)
  }
  await page.screenshot({ path: `${SHOT_DIR}/${name}-collapsed.png` })
  if (mobile) {
    await page.tap(pill)
  }
  else if (theme === 'light') {
    await page.click(pill)
  }
  else {
    await page.focus(pill)
    await page.keyboard.press('Enter')
  }
  await page.waitForSelector('dialog[open]')
  assert.equal((await page.$$(rows)).length, 12)
  assert.deepEqual(await positions(page), before)
  assert.ok(await page.$eval('.komari-anchor .rows', el => el.scrollWidth <= el.clientWidth))
  assert.equal(await page.$eval('.komari-anchor a', el => el.rel), 'noopener noreferrer')
  await page.screenshot({ path: `${SHOT_DIR}/${name}-expanded.png` })
  await page.keyboard.press('Escape')
  await page.waitForSelector('dialog[open]', { hidden: true })
  await page.click(pill)
  await page.click('.komari-anchor footer button')
  await page.waitForSelector('.komari-anchor .restore')
  assert.deepEqual(await positions(page), before)
  if (layoutMode)
    await checkLongTitle(page)
  state.overview.nodes = state.overview.nodes.slice(4)
  await page.click(pill)
  await page.waitForSelector('.komari-anchor .pill:not(.restore)')
  assert.deepEqual(await positions(page), before)
  const clean = await page.$eval(pill, el => el.textContent.trim())
  assert.match(clean, /8\/8 在线/)
  assert.doesNotMatch(clean, /异常|临期|过期/)
  await page.close()
}

async function lifecycle() {
  const { page, state } = await setup(390, 'light')
  state.overview = { ...fixture(), nodes: [], unavailable: true, updated: null }
  state.gate.resolve()
  await page.waitForSelector(pill)
  const label = () => page.$eval(pill, el => el.innerText)
  const tick = () => page.evaluate(() => window.pollOnce())
  assert.match(await label(), /未知/)
  state.overview = { ...fixture(), nodes: [] }
  await tick()
  assert.match(await label(), /暂无节点/)
  state.overview.nodes = fixture().nodes.slice(4, 5)
  await tick()
  assert.match(await label(), /1\/1/)
  state.overview = { ...fixture(), nodes: [], unavailable: true }
  await tick()
  assert.match(await label(), /未知/)
  await page.click(pill)
  assert.match(await page.$eval('dialog footer', el => el.innerText), /上次更新 \d/)
  assert.doesNotMatch(await page.$eval('dialog', el => el.innerText), /离线/)
  state.overview = fixture()
  await tick()
  await page.waitForSelector(rows)
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('Atlas')), false)

  const other = await browser.newPage()
  await page.waitForFunction(() => document.hidden, { polling: 50 })
  assert.equal(await page.$(rows), null)
  const calls = state.calls
  await tick()
  assert.equal(state.calls, calls)
  await page.bringToFront()
  await page.waitForSelector(pill)
  await other.close()

  // Replace the remembered account while a background response is outstanding.
  await page.click(pill)
  state.gate = Promise.withResolvers()
  state.started = Promise.withResolvers()
  const done = tick()
  await Promise.race([state.started.promise, done.then(() => assert.fail('missing delayed request'))])
  await page.evaluate(() => {
    const key = 'AUTH_TOKEN'
    const next = JSON.parse(localStorage.getItem(key))
    next.data.userInfo.id = 2
    next.data.token = 'other-demo-session'
    localStorage.setItem(key, JSON.stringify(next))
    window.dispatchEvent(new StorageEvent('storage', { key }))
  })
  state.gate.resolve()
  await done
  assert.equal(await page.$(pill), null)
  assert.equal(await page.$(rows), null)
  await page.close()
}

try {
  for (const width of [1440, 390]) {
    for (const theme of ['light', 'dark']) {
      await capture(width, theme)
      await capture(width, theme, 'standard')
      await capture(width, theme, 'compact')
    }
  }
  for (const role of [0, 2]) {
    const { page, state } = await setup(390, 'dark', role)
    assert.equal(state.calls, 0)
    assert.equal(await page.$(pill), null)
    await page.close()
  }
  await lifecycle()
  console.log('PASS layout, keyboard, pointer, touch, polling, recovery, role and account isolation')
}
finally {
  await browser.close()
}
