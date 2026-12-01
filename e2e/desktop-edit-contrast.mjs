// 在临时测试实例上运行。需 BASE_URL、E2E_USERNAME、E2E_PASSWORD，可指定 CHROME_PATH。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { BASE_URL, E2E_USERNAME, E2E_PASSWORD, CHROME_PATH } = process.env
assert.ok(BASE_URL && E2E_USERNAME && E2E_PASSWORD, '需要 BASE_URL、E2E_USERNAME、E2E_PASSWORD')
const puppeteer = createRequire(import.meta.url)('puppeteer-core')
const base = BASE_URL.replace(/\/$/, '')
const wallpaper = `${base}/desktop-edit-white.svg`
const group = '[data-group-id="1"]'
const button = `${group} [data-testid="desktop-edit-group-style"]`

function luminance(rgb) {
  const linear = rgb.map(channel => channel / 255).map(value =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  )
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

function contrast(first, second) {
  const [dark, light] = [luminance(first), luminance(second)].sort((a, b) => a - b)
  return (light + 0.05) / (dark + 0.05)
}

async function screenshotPixels(page, points) {
  const screenshot = await page.screenshot({ encoding: 'base64' })
  return page.evaluate(async (png, samples) => {
    const image = new Image()
    image.src = `data:image/png;base64,${png}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    return samples.map(([x, y]) => Array.from(context.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3)))
  }, screenshot, points)
}

async function verifyButton(page, mode, label, state) {
  const sample = await page.$eval(button, async (el, state) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished))
    const css = getComputedStyle(el)
    const rect = el.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const points = [[x, rect.top + rect.height / 2]]
    if (state === 'focus')
      points.push(...[1, 2, 3, 4, 5].map(offset => [x, rect.top + offset]))
    return {
      points,
      ink: css.color,
      hover: el.matches(':hover'),
      focus: el.matches(':focus-visible'),
      outline: css.outlineStyle,
      inlineColor: el.style.color,
    }
  }, state)
  assert.equal(sample.hover, state === 'hover')
  assert.equal(sample.focus, state === 'focus')

  // Hide glyphs only during sampling, preserving the rendered background and focus ring.
  await page.$eval(button, (el) => {
    el.style.color = 'transparent'
  })
  try {
    const [background, ...edge] = await screenshotPixels(page, sample.points)
    const ratio = contrast(sample.ink.match(/\d+/g).slice(0, 3).map(Number), background)
    console.log(`${mode} · ${label} · ${state} · ${ratio.toFixed(2)}:1`)
    assert.ok(ratio >= 4.5, `${mode} ${label} ${state} text contrast is ${ratio.toFixed(2)}:1`)
    if (state === 'focus') {
      assert.notEqual(sample.outline, 'none')
      assert.ok(edge.some(pixel => contrast(pixel, background) >= 3), 'Focus ring blends into the button')
    }
  }
  finally {
    await page.$eval(button, (el, color) => {
      el.style.color = color
    }, sample.inlineColor)
  }
}

async function verifyStates(page, mode, style, label) {
  await page.waitForSelector(`${group}[data-group-style="${style}"] .${style === 0 ? 'app-icon-info' : 'app-icon-small'}`)
  assert.equal(await page.$eval(button, el => el.textContent.trim()), label)
  await page.mouse.move(4, 4)
  await page.$eval(button, el => el.blur())
  await verifyButton(page, mode, label, 'default')
  await page.hover(button)
  await verifyButton(page, mode, label, 'hover')
  await page.mouse.move(4, 4)
  await page.focus(button)
  await page.keyboard.press('Tab')
  await page.keyboard.down('Shift')
  await page.keyboard.press('Tab')
  await page.keyboard.up('Shift')
  await verifyButton(page, mode, label, 'focus')
}

const browser = await puppeteer.launch({
  executablePath: CHROME_PATH || '/usr/local/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=en-US'],
  defaultViewport: { width: 1280, height: 900, deviceScaleFactor: 1 },
})

try {
  const page = await browser.newPage()
  await page.setRequestInterception(true)
  page.on('request', async (request) => {
    const url = request.url()
    if (url === wallpaper)
      return request.respond({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#fff"/></svg>' })
    if (url === `${base}/api/panel/userConfig/get`) {
      const panel = { backgroundImageSrc: wallpaper, backgroundBlur: 0, backgroundMaskNumber: 0, cardSurface: 'alabaster-paper', iconStyle: 0, maxWidth: 1200, maxWidthUnit: 'px' }
      return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 0, data: { panel } }) })
    }
    if (url === `${base}/api/panel/itemIconGroup/getList`) {
      const userId = await page.evaluate(() => JSON.parse(localStorage.getItem('AUTH_TOKEN'))?.data?.userInfo?.id)
      const item = { id: 1, userId, itemIconGroupId: 1, title: 'Fixture card', url: base, icon: { itemType: 1, text: 'F' } }
      const list = [{ id: 1, userId, title: 'Contrast fixture', iconStyle: 0, items: [item] }]
      return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 0, data: { list } }) })
    }
    return request.continue()
  })
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('appSetting', JSON.stringify({ data: { theme: 'auto', language: 'en-US', siderCollapsed: false }, expire: null }))
  })
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }])
  await page.goto(`${base}/#/login`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('input[placeholder="Username"]')
  await page.type('input[placeholder="Username"]', E2E_USERNAME)
  await page.type('input[placeholder="Password"]', E2E_PASSWORD)
  await page.click('.login-submit')
  await page.waitForSelector(`${group} .app-icon-info`)
  await page.waitForFunction(url => document.querySelector('.wallpaper')?.style.backgroundImage.includes(url), {}, wallpaper)
  await page.evaluate(async (url) => {
    const wallpaperImage = new Image()
    wallpaperImage.src = url
    await wallpaperImage.decode()
  }, wallpaper)
  await page.click('[data-testid="home-toggle-edit-mode"]')

  for (const mode of ['light', 'dark']) {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: mode }])
    await page.waitForFunction(mode => document.querySelector('.sun-main')?.dataset.themeMode === mode, {}, mode)
    assert.deepEqual(await screenshotPixels(page, [[4, 4]]), [[255, 255, 255]])
    await verifyStates(page, mode, 0, 'Detail icon')
    await page.click(button)
    await verifyStates(page, mode, 1, 'Small icon')
    await page.keyboard.press('Space')
    await page.waitForSelector(`${group}[data-group-style="0"] .app-icon-info`)
    assert.equal(await page.$eval(button, el => el.textContent.trim()), 'Detail icon')
  }

  await page.click('[data-testid="desktop-edit-cancel"]')
  await page.waitForFunction(() => document.querySelector('.sun-main')?.dataset.desktopEdit === 'false')
}
finally {
  await browser.close()
}
