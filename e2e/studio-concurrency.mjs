// Use only the unpacked, loopback-only macOS test bundle. Never connect to an
// existing service. Run with Node 22.13+ and Playwright on NODE_PATH.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { exerciseClock } from './studio-clock.mjs'
import { exerciseOffline } from './studio-offline.mjs'
import { exerciseRetryQueue } from './studio-retry.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
assert.ok(process.env.STUDIO_TEST_BUNDLE, 'Set STUDIO_TEST_BUNDLE to the unpacked test bundle')
const bundle = resolve(process.env.STUDIO_TEST_BUNDLE)
mkdirSync('verification.local', { recursive: true })
const tmp = mkdtempSync(resolve('verification.local/studio-e2e-'))
const results = []
const record = (name, ok) => {
  results.push({ name, ok })
  console.log(ok ? 'PASS' : 'FAIL', name)
}
const modulePath = '/api/system/moduleConfig/save'
const layoutPath = '/api/panel/itemIconGroup/saveDesktopLayout'
const moduleName = 'module-leonStudioConfig'
const id = (page, testId) => page.getByTestId(testId)
const memos = page => id(page, 'desktop-widgets').locator('textarea')
const submit = async (page, path, action) => {
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === path),
    action(),
  ])
  return (await response.json()).code
}
const app = async (page, name) => {
  if (!await page.locator('.leon-starter-nav-item').first().isVisible())
    await id(page, 'home-open-settings').click()
  await page.locator('.leon-starter-nav-item').filter({ hasText: name }).click()
}
const font = async (page, value = 'rounded-ui') => {
  await app(page, '外观与布局')
  await id(page, 'appearance-effects').click()
  return submit(page, modulePath, () => id(page, 'modular-font-' + value).click())
}
const editor = async (page) => {
  await app(page, '网络与小组件')
  await page.getByText('桌面小组件', { exact: true }).first().click()
  await id(page, 'widget-picker-memo').waitFor()
}
const width = async (page) => {
  await id(page, 'home-toggle-edit-mode').click()
  await id(page, 'desktop-widget-span').first().click()
  return submit(page, layoutPath, () => id(page, 'desktop-edit-save').click())
}

let db, server, browser, origin
try {
  for (const file of ['leon-panel', 'start.command'])
    copyFileSync(join(bundle, file), join(tmp, file))
  cpSync(join(bundle, 'web'), join(tmp, 'web'), { recursive: true })
  server = spawn('./start.command', [], { cwd: tmp, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, stdio: ['ignore', 'pipe', 'ignore'] })
  const lines = createInterface({ input: server.stdout })
  for await (const line of lines) {
    if (/^http:\/\/127\.0\.0\.1:\d+\/$/.test(line)) {
      origin = line.slice(0, -1)
      break
    }
  }
  server.stdout.resume()
  assert.ok(origin)
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await fetch(origin + '/api/about', { method: 'POST', redirect: 'error' }).then(r => r.ok).catch(() => false))
      break
    await wait(100)
  }
  const dirs = readdirSync(tmp).filter(name => name.startsWith('test-data.'))
  assert.equal(dirs.length, 1)
  db = new DatabaseSync(join(tmp, dirs[0], 'database/database.db'))
  db.exec('PRAGMA busy_timeout=3000')
  const read = () => JSON.parse(db.prepare('SELECT value_json FROM module_config WHERE user_id=1 AND name=?').get(moduleName).value_json)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM module_config').get().count, 0)
  const seed = (count) => {
    db.prepare('DELETE FROM module_config WHERE user_id=1 AND name=?').run(moduleName)
    const widgets = Array.from({ length: count }, (_, i) => ({
      id: 'w' + i, type: 'memo', enabled: true, colSpan: 1, title: 'Note ' + i, content: 'old',
    }))
    db.prepare('INSERT INTO module_config(user_id,name,value_json) VALUES(1,?,?)').run(moduleName, JSON.stringify({ widgets }))
  }
  const password = randomBytes(24).toString('hex')
  const setupDir = join(tmp, dirs[0], 'conf/admin-setup')
  const files = readdirSync(setupDir)
  assert.equal(files.length, 1)
  const code = readFileSync(join(setupDir, files[0]), 'utf8').split('\n')[0]
  const enrolled = await fetch(origin + '/api/login', {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin@leon.local', password: code, newPassword: password }),
  })
  assert.equal((await enrolled.json()).code, 0)
  browser = await chromium.launchPersistentContext(join(tmp, 'profile'), {
    downloadsPath: join(tmp, 'downloads'),
    viewport: { width: 1440, height: 900 }, locale: 'zh-CN', serviceWorkers: 'block',
    executablePath: process.env.CHROME_PATH,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  })
  const context = browser
  context.setDefaultTimeout(6500)
  const errors = []
  context.on('weberror', event => errors.push(event.error().name))
  await context.addInitScript((origin) => {
    if (location.origin === origin)
      localStorage.setItem('appSetting', JSON.stringify({ data: { language: 'zh-CN' }, expire: null }))
  }, origin)
  let fail = '', gate, rendezvous
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin)
      return route.abort()
    if (rendezvous && [modulePath, layoutPath].includes(url.pathname)) {
      const barrier = rendezvous
      if (++barrier.count === 2) {
        rendezvous = undefined
        barrier.release.resolve()
      }
      await barrier.release.promise
    }
    if (url.pathname === modulePath) {
      if (fail === 'offline')
        return route.abort('internetdisconnected')
      if (fail === 'held') {
        gate.seen.resolve()
        await gate.release.promise
        return route.fulfill({ json: { code: -1, msg: 'Rejected' } })
      }
    }
    // Only the loopback origin reaches this point. Let Playwright finish
    // requests not intercepted by the fault injection, including cancellations
    // during reloads while page-level routes are being removed.
    return route.fallback()
  })
  const a = await context.newPage()
  await a.goto(origin + '/#/login')
  await a.getByPlaceholder('账号').fill('admin@leon.local')
  await a.getByPlaceholder('密码').fill(password)
  await a.locator('.login-submit').click()
  await id(a, 'home-open-settings').waitFor()
  const b = await context.newPage()
  const reload = async (page) => {
    if (page.url() === 'about:blank')
      await page.goto(origin)
    else
      await page.reload()
    await memos(page).last().waitFor()
  }
  for (const count of [13, 12]) {
    for (const kind of ['font', 'layout']) {
      seed(count)
      await Promise.all([reload(a), reload(b)])
      const changed = await submit(a, modulePath, () => memos(a).last().fill('by A'))
      assert.equal(changed, 0)
      assert.equal(read().widgets.at(-1).content, 'by A')
      const code = await (kind === 'font' ? font(b) : width(b))
      const row = read()
      const applied = kind === 'font' ? row.modular?.fontPreset === 'rounded-ui' : row.widgets[0].colSpan === 2
      if (kind === 'font') {
        assert.equal(await font(b, 'geometric-tech'), 0)
        assert.equal(read().widgets.at(-1).content, 'by A')
      }
      await reload(b)
      record(count + ' two tabs, ' + kind, code === 0 && applied && row.widgets.at(-1).content === 'by A'
        && await memos(b).last().inputValue() === 'by A')
    }
  }
  for (const kind of ['trigger', 'held', 'offline', 'title']) {
    const count = ['offline', 'title'].includes(kind) ? 1 : 13
    seed(count)
    await reload(a)
    const typed = kind === 'title'
    const field = typed ? 'title' : 'content'
    const edit = async () => {
      if (!typed)
        return memos(a).last().fill('kept')
      await editor(a)
      await id(a, 'studio-widget-title').last().locator('input').fill('kept')
      await id(a, 'studio-widget-save').click()
    }
    if (kind === 'trigger') {
      db.exec("CREATE TRIGGER reject_memo BEFORE UPDATE ON module_config WHEN NEW.name='module-leonStudioConfig' BEGIN SELECT RAISE(ABORT,'test'); END")
      assert.equal(await submit(a, modulePath, edit), 1200)
      db.exec('DROP TRIGGER reject_memo')
    }
    else if (kind === 'held') {
      gate = { seen: Promise.withResolvers(), release: Promise.withResolvers() }
      fail = 'held'
      await edit()
      await gate.seen.promise
    }
    else {
      fail = 'offline'
      await edit()
    }
    if (kind !== 'held')
      await id(a, typed ? 'studio-save-retry' : 'desktop-widget-retry').waitFor()
    await app(a, '外观与布局')
    await id(a, 'appearance-effects').click()
    const choice = id(a, 'modular-font-rounded-ui')
    if (kind === 'held') {
      await choice.click()
      await wait(150)
      const next = a.waitForResponse(r => r.url().endsWith(modulePath) && r.request().postDataJSON().value.modular?.fontPreset === 'rounded-ui')
      fail = ''
      gate.release.resolve()
      assert.equal((await (await next).json()).code, 0)
    }
    else if (kind === 'trigger') {
      assert.equal(await submit(a, modulePath, () => choice.click()), 0)
    }
    else {
      const failed = a.waitForEvent('requestfailed', r => r.url().endsWith(modulePath))
      await choice.click()
      await failed
      fail = ''
    }
    await wait(250)
    await app(a, '外观与布局')
    await id(a, 'appearance-common').click()
    await id(a, 'layout-mode-select').waitFor()
    const retry = id(a, 'studio-save-retry')
    const available = await retry.isVisible()
    if (available) {
      if (kind === 'trigger') {
        await a.getByRole('button', { name: '关闭', exact: true }).first().click()
        await id(a, 'home-toggle-edit-mode').click()
        await id(a, 'desktop-widget-delete').last().click()
        await id(a, 'desktop-edit-cancel').click()
        assert.equal(await memos(a).last().inputValue(), 'kept')
        await id(a, 'desktop-widget-retry').waitFor()
        await app(a, '网络与小组件')
      }
      if (typed) {
        await editor(a)
        await id(a, 'studio-widget-title').last().locator('input').fill('newest')
      }
      assert.equal(await submit(a, modulePath, () => retry.click()), 0)
      await retry.waitFor({ state: 'hidden' })
    }
    await wait(250)
    const saved = read()
    await reload(a)
    if (typed)
      await editor(a)
    const shown = typed ? await id(a, 'studio-widget-title').last().locator('input').inputValue() : await memos(a).last().inputValue()
    const expected = typed ? 'newest' : 'kept'
    record('retry ' + kind, available && saved.widgets.at(-1)[field] === expected && shown === expected && saved.modular?.fontPreset === 'rounded-ui')
  }
  seed(13)
  await Promise.all([reload(a), reload(b)])
  assert.equal(await submit(a, modulePath, () => memos(a).last().fill('winner')), 0)
  assert.equal(await submit(b, modulePath, () => memos(b).last().fill('conflict')), 1203)
  await b.getByRole('alert').filter({ hasText: '已保留' }).first().waitFor()
  assert.equal(await submit(b, modulePath, () => id(b, 'desktop-widget-retry').click()), 1203)
  assert.equal(await memos(b).last().inputValue(), 'conflict')
  assert.equal(await font(b), 0)
  await id(b, 'studio-save-retry').waitFor()
  assert.equal(read().widgets.at(-1).content, 'winner')
  await reload(b)
  record('same field conflict and repeat retry', await memos(b).last().inputValue() === 'winner')

  seed(12)
  await Promise.all([reload(a), reload(b)])
  // Release both actual HTTP requests together after both tabs serialize.
  rendezvous = { count: 0, release: Promise.withResolvers() }
  const [writeA, writeB] = await Promise.all([
    submit(a, modulePath, () => memos(a).last().fill('racing')),
    width(b),
  ])
  for (const code of [writeA, writeB])
    assert.ok(code === 0 || code === 1200)
  if (writeA !== 0)
    assert.equal(await submit(a, modulePath, () => id(a, 'desktop-widget-retry').click()), 0)
  if (writeB !== 0)
    assert.equal(await submit(b, layoutPath, () => id(b, 'desktop-edit-save').click()), 0)
  await reload(b)
  const current = read()
  record('module and layout writers, then reload', current.widgets[0].colSpan === 2
    && current.widgets.at(-1).content === 'racing' && await memos(b).last().inputValue() === 'racing')
  seed(13)
  await Promise.all([reload(a), reload(b)])
  assert.equal(await submit(a, modulePath, () => memos(a).last().fill('saved before deletion')), 0)
  await id(b, 'home-toggle-edit-mode').click()
  await id(b, 'desktop-widget-delete').last().click()
  assert.equal(await submit(b, layoutPath, () => id(b, 'desktop-edit-save').click()), 1203)
  assert.ok(await id(b, 'desktop-edit-bar').isVisible())
  await id(b, 'desktop-edit-cancel').click()
  await reload(b)
  record('concurrent delete rejected, desktop draft cancellable',
    read().widgets.length === 13 && await memos(b).last().inputValue() === 'saved before deletion')

  db.prepare('DELETE FROM module_config WHERE user_id=1 AND name=?').run(moduleName)
  await Promise.all([a.reload(), b.reload()])
  await Promise.all([editor(a), editor(b)])
  assert.equal(await submit(a, modulePath, () => id(a, 'widget-picker-memo').click()), 0)
  assert.equal(await submit(b, modulePath, () => id(b, 'widget-picker-clock').click()), 1203)
  assert.equal(await submit(b, modulePath, () => id(b, 'studio-save-retry').click()), 1203)
  await reload(b)
  record('empty baseline, stale initialization and retry rejected',
    read().widgets.length === 1 && read().widgets[0].type === 'memo')
  const panelPath = '/api/panel/userConfig/set'
  const panel = () => JSON.parse(db.prepare('SELECT panel_json FROM user_config WHERE user_id=1').get()?.panel_json ?? '{}')
  const reinit = async (mode) => {
    db.exec('DELETE FROM user_config WHERE user_id=1')
    db.prepare('DELETE FROM module_config WHERE user_id=1 AND name=?').run(moduleName)
    if (mode === 'seed') {
      db.prepare('INSERT INTO user_config(user_id,panel_json,search_engine_json) VALUES(1,?,?)').run(JSON.stringify({
        maxWidth: 1200, maxWidthUnit: 'px', logoText: 'seed', footerHtml: '', custom: [null, 0, false], cardSurface: 'ocean-glass',
      }), '{}')
      db.prepare('INSERT INTO module_config(user_id,name,value_json) VALUES(1,?,?)').run(moduleName, JSON.stringify({
        widgets: [{ id: 'memo', type: 'memo', title: 'NOTE', content: 'old', enabled: true, colSpan: 1 }],
        modular: { fontPreset: 'modern-sans' },
      }))
    }
    else {
      await a.reload()
      await editor(a)
      assert.equal(await submit(a, modulePath, () => id(a, 'widget-picker-memo').click()), 0)
    }
    await Promise.all([reload(a), reload(b)])
    assert.equal(read().widgets[0].title, 'NOTE')
  }
  const reset = async (page) => {
    await app(page, '外观与布局')
    await id(page, 'modular-reset-btn').click()
    const [one, two] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith(panelPath)),
      page.waitForResponse(r => r.url().endsWith(modulePath)),
      page.locator('.n-popconfirm .n-button').last().click(),
    ])
    await wait(250)
    return [(await one.json()).code, (await two.json()).code, await page.getByText('已重置所列样式', { exact: true }).isVisible()]
  }
  const layout = page => page.locator('[data-section=layout]')
  const logo = page => layout(page).locator('input[maxlength="20"]').first()
  const pageWidth = page => layout(page).getByPlaceholder('1200')
  const footer = page => layout(page).locator('textarea').last()
  const title = page => id(page, 'studio-widget-title').first().locator('input')
  const setTitle = async (page, text, retry = false) => {
    await title(page).fill(text)
    return submit(page, modulePath, () => id(page, retry ? 'studio-save-retry' : 'studio-widget-save').click())
  }
  for (const mode of ['seed', 'empty']) {
    await reinit(mode)
    await app(a, '外观与布局')
    await id(a, 'appearance-layout').click()
    await app(b, '外观与布局')
    await id(b, 'modular-reset-btn').waitFor()
    const changed = await submit(a, panelPath, async () => {
      await pageWidth(a).fill('1350')
      await logo(a).fill('A logo')
      await footer(a).fill('A footer')
    })
    assert.equal(changed, 0)
    await wait(650)
    assert.equal(panel().maxWidth, 1350)
    assert.equal(panel().logoText, 'A logo')
    assert.equal(panel().footerHtml, 'A footer')
    let writes = 0
    const countWrites = r => { if ([modulePath, panelPath].includes(new URL(r.url()).pathname)) writes++ }
    b.on('request', countWrites)
    await id(b, 'modular-reset-btn').click()
    await b.locator('.n-popconfirm .n-button').first().click()
    await wait(600)
    assert.equal(writes, 0)
    const first = await reset(b)
    await wait(600)
    assert.equal(writes, 2)
    b.off('request', countWrites)
    const saved = panel()
    await app(b, '外观与布局')
    await id(b, 'appearance-layout').click()
    assert.deepEqual(first, [0, 0, true])
    assert.equal(saved.maxWidth, 1350)
    assert.equal(saved.logoText, 'A logo')
    assert.equal(saved.footerHtml, 'A footer')
    if (mode === 'seed')
      assert.deepEqual(saved.custom, [null, 0, false])
    assert.equal(await pageWidth(b).inputValue(), '1350')
    assert.equal(await logo(b).inputValue(), 'A logo')
    assert.equal(await footer(b).inputValue(), 'A footer')
    record(mode + ' stale reset adopts the latest layout', true)
    // Tone only applies to custom images. Establish one before testing
    // the same stale-tab, unmount and autosave boundary.
    await id(b, 'appearance-wallpaper').click()
    await b.getByText('URL', { exact: true }).click()
    assert.equal(await submit(b, panelPath, () => id(b, 'wallpaper-url-input').locator('input').fill('/favicon.svg')), 0)
    // Change another field after B has loaded, then force the Style page's
    // pending debounce to flush on unmount. It must send only its own edit.
    assert.equal(await submit(a, panelPath, () => logo(a).fill('Latest logo')), 0)
    await app(b, '外观与布局')
    await id(b, 'appearance-wallpaper').click()
    const unmounted = await submit(b, panelPath, async () => {
      await id(b, 'wallpaper-tone-light').click()
      await app(b, '网络与小组件')
    })
    assert.equal(unmounted, 0)
    await wait(650)
    await reload(b)
    await app(b, '外观与布局')
    await id(b, 'appearance-layout').click()
    record(mode + ' cancel and unmount preserve concurrent edit after reload', panel().logoText === 'Latest logo'
      && panel().wallpaperTone === 'light' && await logo(b).inputValue() === 'Latest logo'
      && await pageWidth(b).inputValue() === '1350' && await footer(b).inputValue() === 'A footer')
    await reinit(mode)
    assert.equal(await font(a), 0)
    const second = await reset(b)
    assert.deepEqual(second, [0, 1203, false])
    await id(b, 'studio-save-retry').waitFor()
    assert.equal(await submit(b, modulePath, () => id(b, 'studio-save-retry').click()), 1203)
    await id(b, 'appearance-effects').click()
    assert.equal(await submit(b, modulePath, () => id(b, 'modular-cursor-minimal-arrow').click()), 1203)
    assert.ok(await id(b, 'studio-save-retry').isVisible())
    assert.notEqual(read().modular.cursorPreset, 'minimal-arrow')
    await reload(b)
    await app(b, '外观与布局')
    await id(b, 'appearance-effects').click()
    await id(b, 'modular-font-rounded-ui').waitFor()
    record(mode + ' stale explicit default cannot falsely confirm', read().modular.fontPreset === 'rounded-ui'
      && await id(b, 'modular-font-rounded-ui').evaluate(el => el.classList.contains('is-active')))
    await reinit(mode)
    await Promise.all([editor(a), editor(b)])
    assert.equal(await setTitle(a, 'A title'), 0)
    assert.equal(await setTitle(b, 'B title'), 1203)
    const retry = await setTitle(b, 'NOTE', true)
    await wait(220)
    const success = await b.getByText('保存成功', { exact: true }).isVisible()
    const visible = await id(b, 'studio-save-retry').isVisible()
    assert.equal(retry, 1203)
    assert.ok(!success && visible)
    assert.equal(await title(b).inputValue(), 'NOTE')
    assert.equal(await font(b, 'geometric-tech'), 0)
    await id(b, 'studio-save-retry').waitFor()
    await editor(b)
    assert.equal(await submit(b, modulePath, () => id(b, 'studio-save-retry').click()), 1203)
    assert.equal(await setTitle(b, 'A title', true), 0)
    await id(b, 'studio-save-retry').waitFor({ state: 'hidden' })
    await reload(b)
    await editor(b)
    record(mode + ' restored baseline after conflict remains unconfirmed', read().widgets[0].title === 'A title'
      && await title(b).inputValue() === 'A title')
  }
  for (const failed of ['panel', 'studio']) {
    await reinit('seed')
    await app(a, '外观与布局')
    await id(a, 'appearance-layout').click()
    await app(b, '外观与布局')
    const table = failed === 'panel' ? 'user_config' : 'module_config'
    db.exec("CREATE TRIGGER reject_reset BEFORE UPDATE ON " + table + " BEGIN SELECT RAISE(ABORT, 'test'); END")
    const response = await reset(b)
    db.exec('DROP TRIGGER reject_reset')
    assert.deepEqual(response, failed === 'panel' ? [1200, 0, false] : [0, 1200, false])
    assert.equal(await submit(a, panelPath, () => footer(a).fill('Latest footer')), 0)
    const retry = failed === 'panel' ? 'panel-config-save-retry' : 'studio-save-retry'
    assert.equal(await submit(b, failed === 'panel' ? panelPath : modulePath, () => id(b, retry).click()), 0)
    await id(b, retry).waitFor({ state: 'hidden' })
    await reload(b)
    await app(b, '外观与布局')
    await id(b, 'appearance-layout').click()
    record(failed + ' one-sided reset failure, retry and reload', panel().cardSurface === 'midnight-prism'
      && read().modular.fontPreset === 'modern-sans' && await footer(b).inputValue() === 'Latest footer')
  }
  const switches = value => [value.iconTextInfoHideDescription, value.iconTextIconHideTitle]
  const visibleSwitch = page => page.locator('[data-section="common"] label .n-switch').first()
  const isOn = async page => (await visibleSwitch(page).getAttribute('aria-checked')) === 'true'
  const undoMessage = a.getByText('已撤销上一步样式修改', { exact: true })
  const setPanel = value => db.prepare('UPDATE user_config SET panel_json=? WHERE user_id=1').run(JSON.stringify(value))
  const requests = []
  a.on('request', req => {
    if (req.url().endsWith(panelPath) || req.url().endsWith(modulePath))
      requests.push(req.postDataJSON())
  })
  await reinit('empty')
  await app(a, '外观与布局')
  assert.equal(await submit(a, panelPath, () => visibleSwitch(a).click()), 0)
  assert.deepEqual(switches(panel()), [true, false])
  await id(a, 'appearance-themes').click()
  await id(a, 'preset-scope-iconStyle').click()
  await id(a, 'preset-scope-wallpaper').click()
  await id(a, 'preset-scope-cardStyle').click()
  assert.equal(await submit(a, panelPath, () => id(a, 'preset-apply-midnight-prism').click()), 0)
  assert.deepEqual(switches(panel()), [false, false])
  // The title switch and view were explicitly selected but did not change.
  // An independent edit to them must survive this tab's icon-only undo.
  await reload(b)
  await app(b, '外观与布局')
  assert.equal(await submit(b, panelPath, () => id(b, 'icon-view-small').click()), 0)
  assert.equal(await submit(b, panelPath, () => visibleSwitch(b).click()), 0)
  const writeCount = requests.length
  assert.equal(await submit(a, panelPath, () => id(a, 'style-undo-btn').click()), 0)
  await undoMessage.waitFor()
  assert.equal(requests.length, writeCount + 1)
  assert.deepEqual(requests.at(-1).panelFields.sort(), ['iconMonochrome', 'iconTextInfoHideDescription'])
  assert.equal(requests.at(-1).stylesOnly, false)
  assert.deepEqual(requests.at(-1).panel, { iconTextInfoHideDescription: true })
  assert.deepEqual(requests.at(-1).panelBase, { iconTextInfoHideDescription: false, iconMonochrome: false })
  assert.deepEqual(switches(panel()), [true, true])
  assert.equal('iconMonochrome' in panel(), false)
  await id(a, 'appearance-common').click()
  assert.ok(await isOn(a))
  await reload(a)
  await app(a, '外观与布局')
  assert.ok(await isOn(a))
  assert.equal(await submit(a, panelPath, () => id(a, 'icon-view-info').click()), 0)
  record('midnight icon-only undo restores description, concurrent title and view preserved', await isOn(a))

  for (const scope of ['all', 'wallpaper-icons', 'conflict']) {
    await reinit('seed')
    const original = { ...panel(), iconTextInfoHideDescription: true, iconTextIconHideTitle: true }
    setPanel(original)
    await reload(a)
    await app(a, '外观与布局')
    await id(a, 'appearance-themes').click()
    const beforePreview = requests.length
    await id(a, 'preset-preview-tahoe-daylight').click()
    await id(a, 'preview-cancel').click()
    await wait(600)
    assert.equal(requests.length, beforePreview)
    assert.deepEqual(panel(), original)
    await app(a, '外观与布局')
    await id(a, 'appearance-themes').click()
    await id(a, 'preset-scope-iconStyle').click()
    if (scope === 'wallpaper-icons')
      await id(a, 'preset-scope-cardStyle').click()
    assert.equal(await submit(a, panelPath, () => id(a, 'preset-apply-tahoe-daylight').click()), 0)
    const applied = panel()
    assert.deepEqual(switches(applied), [false, false])
    assert.equal(applied.cardSurface, scope === 'wallpaper-icons' ? original.cardSurface : 'tahoe-daylight')
    const undoFields = Object.keys(applied).filter(key => JSON.stringify(applied[key]) !== JSON.stringify(original[key])).sort()
    if (scope === 'conflict') {
      await reload(b)
      await app(b, '外观与布局')
      await id(b, 'appearance-cards').click()
      assert.equal(await submit(b, panelPath, () => b.locator('.leon-color-dot[title="#ff4f00"]').click()), 0)
    }
    if (scope === 'wallpaper-icons')
      db.exec("CREATE TRIGGER reject_undo BEFORE UPDATE ON user_config BEGIN SELECT RAISE(ABORT, 'test'); END")
    const code = await submit(a, panelPath, () => id(a, 'style-undo-btn').click())
    const patch = requests.at(-1)
    assert.deepEqual(patch.panelFields.slice().sort(), undoFields)
    if (scope !== 'all') {
      assert.equal(code, scope === 'conflict' ? 1203 : 1200)
      await id(a, 'panel-config-save-retry').waitFor()
      assert.ok(!await undoMessage.isVisible())
      assert.deepEqual(switches(panel()), [false, false])
      if (scope === 'conflict') {
        assert.equal(panel().cardAccentColor, '#ff4f00')
        assert.equal(await submit(a, panelPath, () => id(a, 'panel-config-save-retry').click()), 1203)
        assert.equal(await submit(b, panelPath, () => b.locator('.leon-color-dot[title="#0071e3"]').click()), 0)
      }
      else {
        db.exec('DROP TRIGGER reject_undo')
      }
      assert.equal(await submit(a, panelPath, () => id(a, 'panel-config-save-retry').click()), 0)
      await id(a, 'panel-config-save-retry').waitFor({ state: 'hidden' })
      assert.deepEqual(requests.at(-1), patch)
    }
    else {
      assert.equal(code, 0)
      await undoMessage.waitFor()
    }
    assert.deepEqual(panel(), original)
    await id(a, 'appearance-common').click()
    assert.ok(await isOn(a))
    await reload(a)
    await app(a, '外观与布局')
    assert.ok(await isOn(a))
    if (scope === 'all') {
      const before = requests.length
      assert.deepEqual(await reset(a), [0, 0, true])
      assert.deepEqual(switches(panel()), [true, true])
      assert.equal(await submit(a, panelPath, () => id(a, 'style-undo-btn').click()), 0)
      await undoMessage.waitFor()
      const actions = requests.slice(before)
      assert.equal(actions.length, 4)
      for (const change of [actions[0], actions[2]]) {
        assert.ok(change.stylesOnly)
        assert.equal(change.panelFields.length, 14)
        assert.ok(!change.panelFields.some(key => key.includes('Hide')))
      }
      assert.equal(actions[1].studioTargets.length, 5)
      assert.deepEqual(switches(panel()), [true, true])
      await reload(a)
      await app(a, '外观与布局')
      record('reset and its undo stay limited to appearance fields', await isOn(a))
    }
    assert.equal(await submit(a, panelPath, () => id(a, 'icon-view-small').click()), 0)
    record('Tahoe preview cancel and preset undo ' + scope, await isOn(a))
  }

  // A later autosave must carry the unconfirmed raw undo until it is
  // acknowledged. Rendering defaults must not replace absent or null keys.
  await reinit('seed')
  const sparse = { ...panel(), backgroundImageSrc: '/favicon.svg', iconBadgeStyle: null, iconTextInfoHideDescription: true }
  setPanel(sparse)
  const getModule = origin + '/api/system/moduleConfig/getByName'
  await a.route(getModule, route => route.request().postDataJSON().name === moduleName
    ? route.fulfill({ json: { code: 1200 } })
    : route.continue())
  await a.reload()
  await app(a, '外观与布局')
  await id(a, 'studio-load-error').waitFor()
  await id(a, 'appearance-themes').click()
  await id(a, 'preset-scope-iconStyle').click()
  await id(a, 'preset-scope-wallpaper').click()
  await id(a, 'preset-scope-cardStyle').click()
  assert.equal(await submit(a, panelPath, () => id(a, 'preset-apply-midnight-prism').click()), 0)
  await a.route(origin + panelPath, route => route.fulfill({ json: { code: 0, data: { panel: panel() } } }), { times: 1 })
  await id(a, 'style-undo-btn').click()
  await id(a, 'panel-config-save-retry').waitFor()
  assert.ok(!await undoMessage.isVisible())
  assert.equal(panel().iconTextInfoHideDescription, false)
  await id(a, 'appearance-wallpaper').click()
  assert.equal(await submit(a, panelPath, () => id(a, 'wallpaper-tone-light').click()), 0)
  await id(a, 'panel-config-save-retry').waitFor({ state: 'hidden' })
  assert.deepEqual(panel(), { ...sparse, wallpaperTone: 'light' })
  await a.unroute(getModule)
  await reload(a)
  await app(a, '外观与布局')
  record('unavailable Studio, mismatched undo response and later autosave preserve raw fields', await isOn(a))

  for (const mode of ['missing', 'duplicate']) {
    seed(14)
    const old = read()
    if (mode === 'missing')
      delete old.widgets[13].id
    else
      old.widgets[13].id = old.widgets[0].id
    db.prepare('UPDATE module_config SET value_json=? WHERE name=?').run(JSON.stringify(old), moduleName)
    await Promise.all([reload(a), reload(b)])
    await Promise.all([editor(a), editor(b)])
    const lastTitle = page => id(page, 'studio-widget-title').last().locator('input')
    const unchanged = async (page) => {
      await lastTitle(page).fill('intermediate')
      await lastTitle(page).fill(old.widgets[13].title)
      return submit(page, modulePath, () => id(page, 'studio-widget-save').click())
    }
    assert.equal(await unchanged(a), 0)
    await a.getByText('保存成功', { exact: true }).waitFor()
    assert.ok(!await id(a, 'studio-save-retry').isVisible())
    assert.deepEqual(read(), old)
    await lastTitle(a).fill('updated elsewhere')
    assert.equal(await submit(a, modulePath, () => id(a, 'studio-widget-save').click()), 0)
    assert.equal(await unchanged(b), 1203)
    await id(b, 'studio-save-retry').waitFor()
    assert.equal(await submit(b, modulePath, () => id(b, 'studio-save-retry').click()), 1203)
    await reload(b)
    await editor(b)
    record('legacy ' + mode + ' ID accepts original text and rejects real concurrent change',
      read().widgets.length === 14 && await lastTitle(b).inputValue() === 'updated elsewhere')
  }
  await exerciseClock({ page: a, db, origin, record })
  await exerciseOffline({ page: a, db, origin, record })
  await exerciseRetryQueue({ page: a, db, origin, record, password })
  console.log('Page errors', errors.length)
  assert.deepEqual(errors, [])
  assert.deepEqual(results.filter(item => !item.ok).map(item => item.name), [])
}
finally {
  await browser?.close()
  db?.close()
  if (server?.pid && server.exitCode === null && !server.signalCode) {
    const stopped = once(server, 'exit')
    server.kill('SIGINT')
    await stopped
  }
  if (origin) {
    const res = await fetch(origin + '/api/about', { method: 'POST', redirect: 'error' }).catch(() => null)
    assert.equal(res, null)
  }
  rmSync(tmp, { recursive: true, force: true })
  assert(!existsSync(tmp))
}
