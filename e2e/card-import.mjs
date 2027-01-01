// Run against dist by default. BASE_URL must be a disposable, fresh local
// instance. The second batch is rejected, then a committed response is lost.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const { BASE_URL, CHROME_PATH } = process.env
if (BASE_URL)
  assert.match(BASE_URL, /^http:\/\/127\.0\.0\.1:\d+$/)
const origin = BASE_URL || 'https://panel.example.test'
const root = resolve(process.env.DIST_DIR || 'dist')
const prefix = randomUUID().slice(0, 8)
const user = { id: 7, username: 'fixture', name: 'Example', role: 1 }
const stored = [{ id: 1, userId: user.id, title: 'APP', items: [] }]
const groupsPath = '/api/panel/itemIconGroup/getList'
const batches = []
let created = 0
let nextId = 1
const groups = [51, 2].map((count, group) => ({
  title: `${prefix}-${group}`,
  sort: group,
  children: Array.from({ length: count }, (_, i) => ({
    title: `Example ${i}`,
    sort: i,
    url: `https://example.test/${i}`,
    lanUrl: '',
    openMethod: 1,
    icon: { itemType: 1, text: 'A' },
    description: '',
  })),
}))
const config = { version: 1, appName: 'Leon-Panel-Config', exportTime: '', appVersion: '0.7.0', icons: groups }
config.md5 = createHash('md5').update(JSON.stringify(config)).digest('hex')

const work = mkdtempSync(resolve(tmpdir(), 'card-import-'))
let context
try {
  context = await chromium.launchPersistentContext(resolve(work, 'profile'), {
    executablePath: CHROME_PATH,
    downloadsPath: resolve(work, 'downloads'),
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    serviceWorkers: 'block', locale: 'zh-CN',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', error => errors.push(error.name))
  await context.addInitScript(({ user, mock }) => {
    const save = (key, data) => localStorage.setItem(key, JSON.stringify({ data, expire: null }))
    save('appSetting', { language: 'zh-CN', theme: 'light' })
    if (mock)
      save('AUTH_TOKEN', { token: 'fixture', userInfo: user, visitMode: 0, remember: true })
  }, { user, mock: !BASE_URL })
  await context.route('**/*', async (route) => {
    const request = route.request()
    const { origin: target, pathname } = new URL(request.url())
    if (origin !== target)
      return route.abort()
    if (!pathname.startsWith('/api/')) {
      if (BASE_URL)
        return route.continue()
      const path = resolve(root, pathname === '/' ? 'index.html' : pathname.slice(1))
      return (path.startsWith(root + sep) && existsSync(path)) ? route.fulfill({ path }) : route.fulfill({ status: 404 })
    }
    let data = null
    if (pathname.endsWith('/itemIconGroup/edit')) {
      created++
      if (!BASE_URL) {
        data = { ...request.postDataJSON(), id: stored.length + 1, userId: user.id, items: [] }
        stored.push(data)
      }
    }
    if (pathname.endsWith('/itemIcon/addMultiple')) {
      const rows = request.postDataJSON()
      batches.push(rows.length)
      if (batches.length === 2)
        return route.fulfill({ json: { code: -1, msg: 'Synthetic failure' } })
      if (!BASE_URL) {
        data = rows.map(row => ({ ...row, id: nextId++, userId: user.id }))
        stored.find(group => group.id === rows[0].itemIconGroupId).items.push(...data)
      }
      if (batches.length === 4) {
        if (BASE_URL)
          assert.equal((await (await route.fetch({ maxRedirects: 0 })).json()).code, 0)
        return route.abort('connectionreset')
      }
    }
    if (BASE_URL)
      return route.continue()
    if (pathname === groupsPath)
      data = { list: stored }
    if (pathname.endsWith('/itemIcon/getListByGroupId'))
      data = { list: stored.find(group => group.id === request.postDataJSON().itemIconGroupId).items }
    if (pathname === '/api/user/getAuthInfo')
      data = { user, visitMode: 0 }
    if (pathname === '/api/panel/userConfig/get')
      data = { panel: { layoutMode: 'standard', systemMonitorShow: false } }
    if (pathname === '/api/about')
      data = { versionName: '0.7.9', versionCode: 1 }
    return route.fulfill({ json: { code: 0, msg: 'OK', data } })
  })

  if (BASE_URL) {
    await page.goto(`${origin}/#/login`)
    await page.getByPlaceholder('账号').fill(process.env.E2E_USERNAME || 'admin@leon.local')
    assert.ok(process.env.E2E_PASSWORD, 'Set the synthetic E2E_PASSWORD')
    await page.getByPlaceholder('密码').fill(process.env.E2E_PASSWORD)
    await page.locator('.login-submit').click()
  }
  else {
    await page.goto(origin)
  }
  await page.getByTestId('home-open-settings').click()
  await page.locator('.leon-starter-nav-item').filter({ hasText: '导出导入' }).click()
  const selectFile = () => page.locator('.leon-starter-pane input[type=file]').setInputFiles({
    name: 'test.leon-panel.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  })
  await selectFile()
  await page.getByRole('button', { name: '继续', exact: true }).click()
  await page.waitForFunction(() => document.body.innerText.includes('刷新页面')
    || document.querySelector('[data-testid="card-import-status"]'))
  assert.equal(await page.getByText(/操作成功.*刷新页面/).count(), 0)
  const status = page.getByTestId('card-import-status')
  assert.match(await status.innerText(), /已确认 50，失败 1，待核实 0，未执行 2/)
  assert.equal(created, 1)
  await page.keyboard.press('Escape')
  await status.waitFor({ state: 'hidden' })
  await selectFile()
  assert.match(await status.innerText(), /已确认 50，失败 1，待核实 0，未执行 2/)
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await status.filter({ hasText: '待核实 2' }).waitFor()
  assert.match(await status.innerText(), /已确认 51，失败 0，待核实 2，未执行 0/)
  assert.equal(await page.getByText(/操作成功.*刷新页面/).count(), 0)
  await page.getByRole('button', { name: '核对并继续' }).click()
  await page.getByText(/操作成功.*刷新页面/).waitFor()
  assert.deepEqual(batches, [50, 1, 1, 2])
  assert.equal(created, 2)
  const reload = page.waitForResponse(origin + groupsPath)
  await page.reload()
  const saved = (await (await reload).json()).data.list.filter(group => group.title.startsWith(prefix))
  assert.equal(saved.length, 2)
  for (const group of groups) {
    const result = saved.find(row => row.title === group.title)
    assert.deepEqual(result.items.map(item => item.title), group.children.map(item => item.title))
  }
  assert.deepEqual(errors, [])
  console.log(BASE_URL ? 'Local server' : 'Simulated API', '2 groups, 53 saved cards after retry and lost response, no duplicates')
}
finally {
  await context?.close()
  rmSync(work, { recursive: true, force: true })
  assert(!existsSync(work))
}
