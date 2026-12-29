// Run on a disposable test instance. Only the list is mocked, and all drafts are cancelled.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { BASE_URL, E2E_USERNAME, E2E_PASSWORD, CHROME_PATH } = process.env
assert.ok(BASE_URL && E2E_USERNAME && E2E_PASSWORD && CHROME_PATH)
const puppeteer = createRequire(import.meta.url)('puppeteer-core')
const base = BASE_URL.replace(/\/$/, '')
const cards = '.leon-card-item:not(.sortable-fallback)'
const edit = '[data-desktop-edit="true"]'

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
  await page.waitForSelector('[data-testid="desktop-edit-cancel"]')
  const after = await slots(page)
  assert.deepEqual(after.slice(index, index + 2).map(s => s.title), [to.title, from.title])
  assert.equal(await page.$('[data-testid="edit-item-title-input"]'), null)
  await page.click('[data-testid="desktop-edit-cancel"]')
  await page.waitForSelector(edit, { hidden: true })
  await page.waitForFunction(selector =>
    [...document.querySelectorAll(selector)].every(el => getComputedStyle(el).transform === 'none'), {}, cards)
  assert.deepEqual(await slots(page), before, 'Cancel did not restore the original grid')
}

const browser = await puppeteer.launch({
  executablePath: CHROME_PATH,
  headless: true,
  defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true },
})
try {
  const page = await browser.newPage()
  await page.setRequestInterception(true)
  page.on('request', async (request) => {
    if (request.url() !== `${base}/api/panel/itemIconGroup/getList`)
      return request.continue()
    const userId = await page.evaluate(() => JSON.parse(localStorage.getItem('AUTH_TOKEN'))?.data?.userInfo?.id)
    const list = [0, 1].map((iconStyle, i) => ({
      id: i + 1,
      userId,
      iconStyle,
      title: `Group ${i}`,
      items: ['A', 'B'].map((text, j) => ({
        id: 2 * i + j + 1, userId, itemIconGroupId: i + 1, title: text + i, url: base, icon: { itemType: 1, text },
      })),
    }))
    return request.respond({ contentType: 'application/json', body: JSON.stringify({ code: 0, data: { list } }) })
  })
  await page.goto(`${base}/#/login`)
  await page.waitForSelector('input[autocomplete="username"]')
  await page.type('input[autocomplete="username"]', E2E_USERNAME)
  await page.type('input[autocomplete="current-password"]', E2E_PASSWORD)
  await page.click('.login-submit')
  await page.waitForSelector('.icon-small-box .leon-card-item')
  await page.waitForNetworkIdle()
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
