// Run on a disposable test instance. Mock the panel and list, then cancel all drafts.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'

const { BASE_URL, E2E_USERNAME, E2E_PASSWORD, CHROME_PATH } = process.env
assert.ok(BASE_URL && E2E_USERNAME && E2E_PASSWORD && CHROME_PATH)
const puppeteer = createRequire(import.meta.url)('puppeteer-core')
const base = BASE_URL.replace(/\/$/, '')
const cards = '.leon-card-item:not(.sortable-fallback)'
const edit = '[data-desktop-edit="true"]'
const toggle = '[data-testid="home-toggle-edit-mode"]'
const cancel = '[data-testid="desktop-edit-cancel"]'
const search = '.search-box input'

async function slots(page) {
  return page.$$eval(cards, elements => elements.map((el) => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return { title: el.getAttribute('aria-label'), x: x + width / 2, y: y + height / 2 }
  }))
}

async function drag(page, index) {
  const before = await slots(page)
  const from = before[index]
  const to = before[index + 1]
  const finger = await page.touchscreen.touchStart(from.x, from.y)
  await page.waitForSelector(edit)
  assert.deepEqual(await slots(page), before, 'Entering edit mode shifted the grid')
  await finger.move(from.x + 20, from.y)
  await page.waitForSelector('.sortable-fallback')
  await finger.move(to.x, to.y)
  await page.waitForFunction((selector, index, title) => {
    return document.querySelectorAll(selector)[index + 1]?.getAttribute('aria-label') === title
  }, {}, cards, index, from.title)
  const offset = await page.$eval('.sortable-fallback', (el, target) => {
    const r = el.getBoundingClientRect()
    return Math.hypot(r.x + r.width / 2 - target.x, r.y + r.height / 2 - target.y)
  }, to)
  assert.ok(offset < 3, `Drag copy missed the touch by ${offset}px`)
  await finger.end()
  await page.waitForSelector(cancel)
  const after = await slots(page)
  assert.deepEqual(after.slice(index, index + 2).map(s => s.title), [to.title, from.title])
  assert.equal(await page.$('[data-testid="edit-item-title-input"]'), null)
  await page.click(cancel)
  await page.waitForSelector(edit, { hidden: true })
  await page.waitForFunction(selector =>
    [...document.querySelectorAll(selector)].every(el => getComputedStyle(el).transform === 'none'), {}, cards)
  assert.deepEqual(await slots(page), before, 'Cancel did not restore the original grid')
}

async function shortDrag(page, distance, alreadyEditing, escape) {
  const before = await slots(page)
  if (alreadyEditing)
    await page.tap(toggle)
  const { x, y } = before[3]
  const finger = await page.touchscreen.touchStart(x, y)
  await page.waitForSelector(edit)
  await finger.move(x + distance, y)
  await page.waitForSelector('.sortable-fallback')
  if (escape) {
    await page.keyboard.press('Escape')
    await page.waitForSelector(edit, { hidden: true })
  }
  await finger.end()
  await page.waitForSelector('.sortable-fallback', { hidden: true })
  if (escape) {
    await page.tap(toggle)
    await page.waitForSelector(edit)
  }
  assert.equal(await page.$('.leon-edit-mode-badge, .n-modal'), null)
  await page.tap(cancel)
  await page.waitForSelector(edit, { hidden: true })
  assert.deepEqual(await slots(page), before)
}

async function filteredHold(page) {
  const before = await slots(page)
  await page.type(search, 'B1')
  await page.waitForFunction(selector => document.querySelectorAll(selector).length === 1, {}, cards)
  const [result] = await slots(page)
  const finger = await page.touchscreen.touchStart(result.x, result.y)
  await pause(720)
  await finger.end()
  await pause(150)
  assert.equal(await page.$(`${edit}, .n-modal, .sortable-fallback`), null)
  assert.deepEqual(await slots(page), [result])
  await page.touchscreen.tap(result.x, result.y)
  await page.waitForSelector('#windowIframeId')
  assert.equal(await page.$eval('#windowIframeId', el => el.src), `${base}/sample/B1`)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.n-modal', { hidden: true })
  await page.click('[data-group-id="2"] .group-buttons button:last-child')
  await page.waitForSelector('[data-group-id="2"] .leon-group-save')
  assert.equal(await page.$eval(search, el => el.disabled && !el.value), true)
  assert.equal(await page.$eval(toggle, el => el.disabled), true)
  assert.deepEqual(await slots(page), before)
  await page.click('[data-group-id="2"] .group-buttons button:last-child')
  await page.waitForSelector('.leon-group-save', { hidden: true })
}

const browser = await puppeteer.launch({
  executablePath: CHROME_PATH,
  headless: true,
  defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true },
})
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  await page.setRequestInterception(true)
  page.on('request', async (request) => {
    if (request.url() === `${base}/api/panel/userConfig/get`) {
      const panel = { searchBoxShow: true, searchBoxSearchIcon: true }
      return request.respond({ contentType: 'application/json', body: JSON.stringify({ code: 0, data: { panel } }) })
    }
    if (request.url().startsWith(`${base}/sample/`))
      return request.respond({ contentType: 'text/html', body: '<p>Sample</p>' })
    const singleGroup = request.url() === `${base}/api/panel/itemIcon/getListByGroupId`
    if (!singleGroup && request.url() !== `${base}/api/panel/itemIconGroup/getList`)
      return request.continue()
    const userId = await page.evaluate(() => JSON.parse(localStorage.getItem('AUTH_TOKEN'))?.data?.userInfo?.id)
    const list = [0, 1].map((iconStyle, i) => ({
      id: i + 1,
      userId,
      iconStyle,
      title: `Group ${i}`,
      items: ['A', 'B'].map((text, j) => ({
        id: 2 * i + j + 1,
        userId,
        itemIconGroupId: i + 1,
        title: text + i,
        url: `${base}/sample/${text}${i}`,
        openMethod: 3,
        icon: { itemType: 1, text },
      })),
    }))
    const data = { list: singleGroup ? list[1].items : list }
    return request.respond({ contentType: 'application/json', body: JSON.stringify({ code: 0, data }) })
  })
  await page.goto(`${base}/#/login`)
  await page.waitForSelector('input[autocomplete="username"]')
  await page.type('input[autocomplete="username"]', E2E_USERNAME)
  await page.type('input[autocomplete="current-password"]', E2E_PASSWORD)
  await page.click('.login-submit')
  await page.waitForSelector('.icon-small-box .leon-card-item')
  await page.waitForNetworkIdle()
  await filteredHold(page)
  for (const distance of [21, 23]) {
    for (const editing of [false, true]) {
      for (const escape of [false, true])
        await shortDrag(page, distance, editing, escape)
    }
  }
  console.log('Filtered hold and all eight short drag releases passed')
  for (const value of ['no-preference', 'reduce']) {
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value }])
    await drag(page, 0)
    await drag(page, 2)
    console.log(`Detail and small icon drag passed (${value})`)
  }
}
finally {
  await browser.close()
}
