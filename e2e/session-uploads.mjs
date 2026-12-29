// Build first. Playwright intercepts all requests, including images and uploads.
// The two tabs use real browser storage, file inputs and the built-in account UI.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'

const playwright = createRequire(import.meta.url)('playwright')
const root = resolve('dist')
const origin = 'https://panel.example.test'
const upload = '/api/file/uploadImg'
const savePanel = '/api/panel/userConfig/set'
const saveItem = '/api/panel/itemIcon/edit'
const imageUrl = '/uploads/example.png'
const picture = {
  name: 'example.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
}
const admin = { id: 7, name: 'Example', username: 'example-a', token: 'fixture-a', role: 1 }
const member = { id: 8, name: 'Member', username: 'example-b', token: 'fixture-b', role: 2 }
const envelope = data => JSON.stringify({ data, expire: null })
const login = (user, remember = true) => envelope({ token: user.token, userInfo: user, visitMode: 0, remember })

async function changeAccount(page, logout) {
  await page.getByTestId('home-open-settings').click()
  if (logout) {
    await page.locator('.leon-starter-nav-item').filter({ hasText: '我的信息' }).click()
    await page.getByText('退出登录', { exact: true }).click()
    await page.locator('.n-dialog').getByText('确定', { exact: true }).click()
  }
  else {
    await page.locator('.leon-starter-nav-item').filter({ hasText: '切换账号' }).click()
    await page.locator('.account-session:not(.active)').click()
  }
  await page.getByRole('link', { name: logout ? 'Public' : member.name, exact: true }).waitFor()
}

async function editor(page, icon) {
  if (icon) {
    await page.locator('[data-group-id]').first().hover()
    await page.locator('.group-buttons button[title="添加"]').first().click()
    await page.getByTestId('edit-item-title-input').locator('input').fill('Example card')
    await page.getByTestId('edit-item-url-input').locator('input').fill('https://app.example.test')
    return page.getByText('本地上传', { exact: true })
  }
  await page.getByTestId('home-open-settings').click()
  await page.locator('.leon-starter-nav-item').filter({ hasText: '外观与布局' }).click()
  await page.getByTestId('appearance-wallpaper').click()
  await page.locator('[data-section="wallpaper"]').getByText('URL', { exact: true }).click()
  return page.getByTestId('upload-wallpaper-btn')
}

async function fixture(browser, category, scenario) {
  const icon = category === 'icon'
  const temporary = scenario === 'temporary'
  const initial = scenario === 'member' ? member : admin
  const logout = scenario.endsWith('logout')
  const delayed = scenario.startsWith('delayed') || scenario.startsWith('late') || scenario === 'before-save'
  const inflight = scenario.startsWith('abort') || scenario.startsWith('late') || scenario === 'unmount'
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    locale: 'zh-CN',
    serviceWorkers: 'block',
    storageState: {
      cookies: [],
      origins: [{
        origin,
        localStorage: [
          { name: 'AUTH_TOKEN', value: login(initial) },
          { name: 'LEON_ACCOUNT_SESSIONS', value: envelope([admin, member]) },
        ],
      }],
    },
  })
  context.setDefaultTimeout(7000)
  const a = await context.newPage()
  const b = await context.newPage()
  if (temporary)
    await a.addInitScript(value => sessionStorage.setItem('AUTH_TOKEN', value), login(admin, false))
  if (delayed)
    await a.addInitScript(() => window.addEventListener('storage', event => event.stopImmediatePropagation(), true))

  const writes = []
  const errors = []
  const uploads = []
  const attempts = []
  a.on('request', (request) => {
    if (request.url() === origin + upload)
      attempts.push(request.method())
  })
  const gate = Promise.withResolvers()
  const accepted = Promise.withResolvers()
  let previews = 0
  const valid = ['valid', 'member', 'cancel', 'retry', 'temporary'].includes(scenario)
  for (const page of [a, b])
    page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (url.origin !== origin) {
      errors.push('unexpected origin')
      return route.abort()
    }
    if (path === imageUrl) {
      previews++
      return route.fulfill({ contentType: 'image/png', body: picture.buffer })
    }
    if (!path.startsWith('/api/')) {
      const file = resolve(root, path === '/' ? 'index.html' : path.slice(1))
      return (file.startsWith(root + sep) && existsSync(file)) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 })
    }
    const owner = [admin, member].find(user => user.token === request.headers().token)
    const user = owner ?? { id: 7, role: 1, name: 'Public' }
    if (path === upload) {
      const headers = request.headers()
      const form = await new Response(request.postDataBuffer(), { headers }).formData()
      uploads.push({
        original: owner === initial && headers.authorization === `Bearer ${initial.token}` && request.frame().page() === a,
        category: form.get('category'),
        file: form.get('imgfile')?.name,
      })
      accepted.resolve()
      if (inflight)
        await gate.promise
      if (scenario === 'late-error' || (scenario === 'retry' && uploads.length === 1))
        return route.fulfill({ status: 500, body: 'Fixture upload failed' })
      return route.fulfill({ json: { code: 0, data: { imageUrl } } })
    }
    if (path === savePanel || path === saveItem) {
      const data = request.postDataJSON()
      writes.push({
        path,
        original: owner === initial && request.frame().page() === a,
        src: path === savePanel ? data.panel?.backgroundImageSrc : data.icon?.src,
      })
    }
    else if (!['/api/logout', '/api/user/getAuthInfo', '/api/system/komari/overview', '/api/system/moduleConfig/getByName', '/api/panel/userConfig/get', '/api/panel/itemIconGroup/getList', '/api/panel/itemIcon/getListByGroupId'].includes(path)) {
      errors.push(`unexpected API ${path}`)
    }

    const item = { id: 1, userId: user.id, itemIconGroupId: 1, title: user.name, icon: { itemType: 1, text: 'E' }, url: 'https://app.example.test/' }
    const data = {
      '/api/user/getAuthInfo': { visitMode: owner ? 0 : 1, user },
      '/api/logout': { revoked: true },
      '/api/panel/userConfig/get': { panel: { searchBoxShow: false } },
      '/api/panel/itemIconGroup/getList': { list: [{ id: 1, userId: user.id, title: 'Group', items: [item] }] },
      '/api/panel/itemIcon/getListByGroupId': { list: [item] },
      [saveItem]: item,
    }[path] ?? null
    return route.fulfill({ json: { code: 0, msg: 'OK', data } })
  })

  try {
    for (const page of [b, a]) {
      await page.goto(origin)
      await page.getByRole('link', { name: initial.name, exact: true }).waitFor()
    }
    const trigger = await editor(a, icon)
    const input = await a.getByTestId(icon ? 'icon-src-input' : 'wallpaper-url-input').locator('input').elementHandle()
    const originalValue = await input.inputValue()
    const locked = a.getByTestId('home-session-locked')
    const choose = async () => {
      const [picker] = await Promise.all([a.waitForEvent('filechooser'), trigger.click()])
      return picker
    }
    const picker = await choose()
    const target = origin + upload
    const first = { original: true, category, file: picture.name }
    if (scenario === 'cancel') {
      await picker.setFiles([])
      assert.equal(await input.inputValue(), originalValue)
      assert.deepEqual(uploads, [])
    }
    if (scenario === 'retry') {
      await picker.setFiles(picture)
      await a.getByText('上传失败', { exact: true }).waitFor()
      assert.equal(await input.inputValue(), originalValue)
      assert.deepEqual(writes, [])
    }
    if (valid) {
      if (temporary)
        await changeAccount(b, false)
      const saved = a.waitForResponse(origin + (icon ? saveItem : savePanel))
      const next = ['cancel', 'retry'].includes(scenario) ? await choose() : picker
      await next.setFiles(picture)
      await a.waitForFunction(({ input, imageUrl }) => input.value === imageUrl, { input, imageUrl })
      if (icon)
        await a.getByTestId('edit-item-save-btn').click()
      await saved
      assert.deepEqual(uploads, scenario === 'retry' ? [first, first] : [first])
      assert.deepEqual(writes, [{ path: icon ? saveItem : savePanel, original: true, src: imageUrl }])
      assert.equal(await locked.count(), 0)
    }
    else {
      const failed = (scenario.startsWith('abort') || scenario === 'unmount') && a.waitForEvent('requestfailed', request => request.url() === target)
      if (inflight || scenario === 'before-save') {
        await Promise.all([a.waitForRequest(target), picker.setFiles(picture)])
        await accepted.promise
        assert.deepEqual(uploads, [first])
        if (scenario === 'before-save')
          await a.waitForFunction(({ input, imageUrl }) => input.value === imageUrl, { input, imageUrl })
      }

      if (scenario === 'unmount') {
        await a.keyboard.press('Escape')
        await trigger.waitFor({ state: 'detached' })
        gate.resolve()
        await failed
        assert.equal(await locked.count(), 0)
      }
      else {
        if (scenario === 'before-save')
          await b.evaluate(value => localStorage.setItem('AUTH_TOKEN', value), login(member))
        else
          await changeAccount(b, logout)
        await a.waitForFunction((signout) => {
          const stored = JSON.parse(localStorage.getItem('AUTH_TOKEN'))?.data
          return signout ? (!stored?.token && stored?.visitMode === 1) : stored?.userInfo?.id === 8
        }, logout)
        if (delayed)
          assert.equal(await locked.count(), 0)
        else
          await locked.waitFor()

        if (inflight) {
          const settled = failed || a.waitForResponse(target)
          gate.resolve()
          await settled
        }
        else if (scenario === 'before-save') {
          if (icon)
            await a.getByTestId('edit-item-save-btn').evaluate(el => el.click())
        }
        else {
          await picker.setFiles(picture)
        }
        // A late response must invalidate the editor before any further UI event.
        await locked.waitFor()
        assert.equal(await trigger.count(), 0)
        assert.equal(await a.locator('.n-message').count(), 0)
        assert.equal(await b.evaluate((signout) => {
          const stored = JSON.parse(localStorage.getItem('AUTH_TOKEN'))?.data
          return signout ? !stored?.token : stored?.userInfo?.id === 8
        }, logout), true)
      }
      if (scenario !== 'before-save') {
        assert.equal(await input.evaluate(el => el.value), originalValue)
        assert.equal(await b.evaluate(url => localStorage.getItem('panelStorage')?.includes(url) ?? false, imageUrl), false)
        assert.equal(previews, 0)
      }
      assert.deepEqual(uploads, (inflight || scenario === 'before-save') ? [first] : [])
      assert.deepEqual(writes, [])
    }
    assert.deepEqual(attempts, uploads.map(() => 'POST'))
    assert.deepEqual(errors, [])
    console.log(category, scenario, 'PASS', uploads.length, 'uploads', writes.length, 'saves')
  }
  catch (error) {
    console.error(category, scenario, { uploads: uploads.length, saves: writes.length, previews, errors })
    throw error
  }
  finally {
    gate.resolve()
    await context.close()
  }
}

const scenarios = [
  'valid', 'member', 'cancel', 'retry', 'temporary', 'unmount',
  'switch', 'logout', 'delayed-switch', 'delayed-logout',
  'abort-switch', 'abort-logout', 'late-switch', 'late-logout', 'late-error', 'before-save',
]
for (const name of process.argv.length > 2 ? process.argv.slice(2) : ['chromium', 'webkit', 'firefox']) {
  const browser = await playwright[name].launch()
  console.log(name, browser.version())
  try {
    for (const category of ['wallpaper', 'icon']) {
      for (const scenario of scenarios)
        await fixture(browser, category, scenario)
    }
  }
  finally {
    await browser.close()
  }
}
