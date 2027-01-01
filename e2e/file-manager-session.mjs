// Use the built UI and real tab storage. All requests, including images, are local fixtures.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = resolve('dist')
const origin = 'https://panel.example.test'
const admin = { id: 7, role: 1, name: 'Owner', username: 'owner', token: randomUUID() }
const member = { id: 8, role: 2, name: 'Member', username: 'member', token: randomUUID() }
const file = { id: 4, fileName: 'owner.png', src: '/uploads/owner.png', category: 'icon' }
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

async function exercise(scenario) {
  const work = mkdtempSync(join(tmpdir(), 'leon-files-session-'))
  const release = Promise.withResolvers()
  let context
  try {
    context = await chromium.launchPersistentContext(join(work, 'profile'), {
      executablePath: process.env.CHROME_PATH,
      downloadsPath: join(work, 'downloads'),
      acceptDownloads: false,
      serviceWorkers: 'block',
      locale: 'zh-CN',
      args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
    })
    context.setDefaultTimeout(7000)
    const errors = []
    context.on('weberror', event => errors.push(event.error().name))
    await context.addInitScript(({ origin, admin }) => {
      if (location.origin !== origin || localStorage.getItem('AUTH_TOKEN'))
        return
      localStorage.setItem('appSetting', JSON.stringify({ data: { language: 'zh-CN' }, expire: null }))
      localStorage.setItem('AUTH_TOKEN', JSON.stringify({
        data: { token: admin.token, remember: true, userInfo: admin, visitMode: 0 }, expire: null,
      }))
    }, { origin, admin })
    const a = await context.newPage()
    const b = await context.newPage()
    let reads = 0
    a.on('request', (request) => {
      if (request.url() === origin + '/api/file/getList')
        reads++
    })
    await context.route('**/*', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin)
        return route.abort()
      const path = url.pathname
      if (!path.startsWith('/api/')) {
        const resource = resolve(root, path === '/' ? 'index.html' : path.slice(1))
        return resource.startsWith(root + sep) && existsSync(resource) ? route.fulfill({ path: resource }) : route.fulfill({ status: 404 })
      }
      const user = req.headers().token === member.token ? member : admin
      if (path === '/api/file/media')
        return route.fulfill({ contentType: 'image/png', body: image })
      if (path === '/api/file/getList') {
        const oldTab = req.frame().page() === a
        if (oldTab && req.postDataJSON().keyword === 'held' && ['pending', 'unmount', 'superseded'].includes(scenario))
          await release.promise
        if (scenario === 'failure' && oldTab && req.postDataJSON().keyword === 'held')
          return route.fulfill({ json: { code: -1, msg: 'unavailable' } })
        const keyword = req.postDataJSON().keyword
        const list = user === admin ? [{ ...file, fileName: keyword ? `${keyword}.png` : file.fileName }] : []
        return route.fulfill({ json: { code: 0, data: { list, count: list.length } } })
      }
      const data = {
        '/api/user/getAuthInfo': { visitMode: 0, user },
        '/api/panel/userConfig/get': { panel: {} },
        '/api/panel/itemIconGroup/getList': { list: [{ id: 1, userId: user.id, title: 'APP', items: [] }] },
        '/api/login': member,
      }[path] ?? null
      return route.fulfill({ json: { code: 0, data } })
    })
    const app = async (page, name) => {
      await page.getByTestId('home-open-settings').click()
      await page.locator('.leon-starter-nav-item').filter({ hasText: name }).click()
    }
    await Promise.all([a.goto(origin), b.goto(origin)])
    await app(a, '上传文件管理')
    const preview = a.locator('[data-filename="owner.png"] img')
    await preview.waitFor()
    await app(b, '切换账号')
    const secret = b.getByTestId('account-switch-password').locator('input')
    await b.getByTestId('account-switch-username').locator('input').fill(member.username)
    await secret.fill(randomUUID())
    const search = a.getByTestId('file-name-search').locator('input')
    if (scenario !== 'loaded') {
      if (scenario === 'debounce') {
        await search.fill('held')
      }
      else {
        const requested = a.waitForRequest(r => r.url().endsWith('/file/getList') && r.postDataJSON().keyword === 'held')
        await search.fill('held')
        await requested
      }
    }
    if (scenario === 'failure')
      await a.getByText('操作失败', { exact: true }).waitFor()
    if (scenario === 'unmount')
      await a.locator('.leon-starter-nav-item').filter({ hasText: '我的信息' }).click()
    if (scenario === 'superseded') {
      await search.fill('new')
      await a.locator('[data-filename="new.png"]').waitFor()
      const stale = a.waitForResponse(r => r.url().endsWith('/file/getList') && r.request().postDataJSON().keyword === 'held')
      release.resolve()
      await stale
      await a.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.equal(await a.locator('[data-filename="held.png"]').count(), 0)
      assert.equal(await a.locator('[data-filename="new.png"]').count(), 1)
    }
    const count = reads
    await b.getByTestId('account-switch-add').click()
    await a.getByTestId('home-session-locked').waitFor()
    release.resolve()
    await app(b, '上传文件管理')
    await b.getByTestId('file-name-search').waitFor()
    // Let the 250 ms search debounce and any queued response handlers finish.
    await a.waitForTimeout(400)
    assert.equal(reads, count)
    assert.equal(await a.locator('[data-filename]').count(), 0)
    assert.equal(await b.locator('[data-filename]').count(), 0)
    assert.equal(await b.evaluate(() => JSON.parse(localStorage.getItem('AUTH_TOKEN')).data.userInfo.id), member.id)
    assert.deepEqual(errors, [])
    console.log('PASS', scenario)
  }
  finally {
    release.resolve()
    await context?.close()
    rmSync(work, { recursive: true, force: true })
    assert(!existsSync(work))
  }
}

for (const scenario of ['loaded', 'pending', 'debounce', 'unmount', 'superseded', 'failure'])
  await exercise(scenario)
