// Use a real, isolated bundle. Hold the response only after SQLite has
// accepted or rejected a write, then click the still-visible older retry.
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'

export async function exerciseRetryQueue({ page, db, origin, record, password }) {
  const api = origin + '/api/system/moduleConfig/save'
  const name = 'module-leonStudioConfig'
  const id = key => page.getByTestId(key)
  const retry = id('desktop-widget-retry')
  const memos = id('desktop-widgets').locator('textarea')
  const read = () => JSON.parse(db.prepare('SELECT value_json FROM module_config WHERE user_id=1 AND name=?').get(name).value_json)
  const rows = value => value.widgets.map(w => [w.id, w.title, w.content])
  const shown = () => page.locator('[data-widget-id]').evaluateAll(nodes => nodes.map(el =>
    [el.dataset.widgetId, el.querySelector('.leon-widget-title').textContent, el.querySelector('textarea').value]))
  const reject = () => db.exec("CREATE TRIGGER reject_retry BEFORE UPDATE ON module_config BEGIN SELECT RAISE(ABORT,'test'); END")
  const restore = () => db.exec('DROP TRIGGER reject_retry')
  const trace = []
  const requests = (r) => {
    if (r.url() === api)
      trace.push(r.postDataJSON())
  }
  page.on('request', requests)
  const initial = {
    effects: { clockGreeting: 'Old', enhancedClock: true, legacy: null },
    widgets: ['A', 'B'].map((id, i) => ({ id, type: 'memo', title: id, content: 'Old' + i, enabled: true })),
  }
  async function reset() {
    db.prepare('DELETE FROM module_config WHERE user_id=1 AND name=?').run(name)
    db.prepare('INSERT INTO module_config(user_id,name,value_json) VALUES(1,?,?)').run(name, JSON.stringify(initial))
    await page.reload()
    await memos.nth(1).waitFor()
    trace.length = 0
  }
  async function editor() {
    await id('home-open-settings').click()
    await page.locator('.leon-starter-nav-item').filter({ hasText: '网络与小组件' }).click()
    await id('widget-picker-memo').waitFor()
  }
  async function close() {
    await page.keyboard.press('Escape')
    await page.locator('.leon-starter-pane').waitFor({ state: 'detached' })
  }
  async function failA(offline) {
    if (offline)
      await page.route(api, route => route.abort('internetdisconnected'), { times: 1 })
    else
      reject()
    const first = offline ? page.waitForEvent('requestfailed', r => r.url() === api) : page.waitForResponse(api)
    await memos.first().fill('Saved A')
    const response = await first
    if (!offline) {
      assert.equal((await response.json()).code, 1200)
      restore()
    }
    await retry.waitFor()
    assert.deepEqual(read(), initial)
    assert.deepEqual(trace[0].studioTargets, [{ section: 'widgets', widgetId: 'A', field: 'content' }])
  }
  async function change(kind) {
    if (kind === 'retry')
      return retry.click()
    if (kind === 'body')
      return memos.nth(1).fill('Saved B')
    await editor()
    if (kind === 'title') {
      await id('studio-widget-title').last().locator('input').fill('Title B')
      await id('studio-widget-save').click()
    }
    if (kind === 'order')
      await page.getByRole('button', { name: '↓', exact: true }).first().click()
    if (kind === 'add')
      await id('widget-picker-memo').click()
    if (kind === 'delete') {
      await page.getByRole('button', { name: '删除', exact: true }).last().click()
      await page.locator('.n-popconfirm .n-button').last().click()
    }
    await close()
  }
  async function hold(action, code) {
    const ready = Promise.withResolvers()
    const release = Promise.withResolvers()
    await page.route(api, async (route) => {
      const response = await route.fetch()
      ready.resolve((await response.json()).code)
      await release.promise
      await route.fulfill({ response }).catch(() => {})
    }, { times: 1 })
    await action()
    assert.equal(await ready.promise, code)
    return async (switched = false) => {
      const delivered = switched ? undefined : page.waitForResponse(api)
      release.resolve()
      if (delivered)
        assert.equal((await (await delivered).json()).code, code)
      await wait(550)
    }
  }
  for (const [kind, offline, clicks, code] of [
    ['body', false, 0, 0],
    ['body', false, 1, 0],
    ['body', true, 2, 0],
    ['title', false, 1, 0],
    ['order', false, 1, 0],
    ['add', false, 1, 0],
    ['delete', false, 1, 0],
    ['body', false, 2, 1200],
    ['add', false, 1, 1200],
    ['retry', false, 2, 0],
    ['retry', false, 2, 1200],
    ['title', false, 1, 1200],
    ['order', false, 1, 1200],
    ['delete', false, 1, 1200],
  ]) {
    const label = [kind, offline ? 'offline' : 'SQLite', clicks, code].join(' ')
    await reset()
    await failA(offline)
    if (code)
      reject()
    const release = await hold(() => change(kind), code)
    if (code)
      restore()
    assert.equal(trace.length, 2)
    const submitted = trace[1]
    assert.deepEqual(submitted.studioBase, initial)
    assert.deepEqual(submitted.deletedWidgetIds, kind === 'delete' ? ['B'] : [])
    const targets = [{ section: 'widgets', widgetId: 'A', field: 'content' }]
    if (kind === 'body' || kind === 'title')
      targets.push({ section: 'widgets', widgetId: 'B', field: kind === 'body' ? 'content' : 'title' })
    assert.deepEqual(submitted.studioTargets, targets)
    assert.equal(submitted.value.widgets.find(w => w.id === 'A').content, 'Saved A')
    if (kind === 'order')
      assert.deepEqual(submitted.value.widgets.map(w => w.id), ['B', 'A'])
    if (kind === 'add')
      assert.equal(submitted.value.widgets.length, 3)
    if (kind === 'delete')
      assert.equal(submitted.value.widgets.length, 1)
    if (kind === 'body')
      assert.equal(submitted.value.widgets[1].content, 'Saved B')
    if (kind === 'title')
      assert.equal(submitted.value.widgets[1].title, 'Title B')
    assert.deepEqual(read(), code ? initial : submitted.value)
    for (let i = 0; i < clicks; i++)
      await retry.click()
    assert.equal(trace.length, 2)
    await release()
    const count = trace.length
    const after = read()
    const visible = await retry.isVisible()
    if (code)
      assert.equal(await page.getByText('保存成功', { exact: true }).count(), 0)
    const live = await shown()
    const extra = trace.slice(2).map(r => ({ base: rows(r.studioBase), sent: rows(r.value), deleted: r.deletedWidgetIds, targets: r.studioTargets }))
    if (code && visible) {
      const [res] = await Promise.all([page.waitForResponse(api), retry.click()])
      assert.equal((await res.json()).code, 0)
      await retry.waitFor({ state: 'hidden' })
      assert.deepEqual(trace.at(-1), submitted)
    }
    const saved = read()
    await page.reload()
    await memos.nth(saved.widgets.length - 1).waitFor()
    const reloaded = await shown()
    console.log(JSON.stringify({ label, count, extra, visible, live, db: rows(after), reloaded }))
    record('queued retry ' + label, count === 2 && visible === Boolean(code)
      && trace.length === (code ? 3 : 2) && !await retry.isVisible()
      && isDeepStrictEqual(after, code ? initial : submitted.value)
      && isDeepStrictEqual(saved, submitted.value) && isDeepStrictEqual(live, rows(saved))
      && isDeepStrictEqual(reloaded, live))
  }
  // An independent write can advance the base without confirming memo A.
  // A newly failed style must not get included in an earlier retry either.
  for (const code of [0, 1200]) {
    await reset()
    await failA(false)
    await editor()
    await id('studio-widget-title').last().locator('input').fill('Manual title')
    await page.locator('.leon-starter-nav-item').filter({ hasText: '外观与布局' }).click()
    await id('appearance-effects').click()
    if (code)
      reject()
    const release = await hold(() => id('modular-font-rounded-ui').click(), code)
    if (code)
      restore()
    await close()
    await retry.click()
    const latest = read()
    await release()
    assert.equal(trace.length, 3)
    const body = trace[2]
    assert.deepEqual(body.studioBase, latest)
    assert.deepEqual(body.deletedWidgetIds, [])
    assert.deepEqual(body.studioTargets, trace[0].studioTargets)
    assert.deepEqual(body.value, { ...latest, widgets: trace[0].value.widgets })
    assert.deepEqual(read(), body.value)
    assert.equal(await retry.isVisible(), Boolean(code))
    if (code) {
      const [res] = await Promise.all([page.waitForResponse(api), retry.click()])
      assert.equal((await res.json()).code, 0)
      assert.deepEqual(trace[3].studioTargets, [{ section: 'modular', field: 'fontPreset' }])
      await retry.waitFor({ state: 'hidden' })
    }
    await editor()
    assert.equal(await id('studio-widget-title').last().locator('input').inputValue(), 'Manual title')
    await page.reload()
    assert.equal(await memos.first().inputValue(), 'Saved A')
    assert.equal(read().widgets[1].title, 'B')
    assert.equal(read().modular.fontPreset, 'rounded-ui')
    record('live memo retry queued behind font ' + code, true)
  }

  // Change accounts with a retry waiting behind a committed but delayed write.
  await reset()
  await failA(true)
  const release = await hold(() => change('body'), 0)
  await retry.click()
  db.exec("INSERT INTO user(id, username, name, password, status, role, token) SELECT 1002, 'queue-fixture', 'Fixture', password, status, 2, '' FROM user WHERE id=1")
  db.prepare('INSERT INTO module_config(user_id,name,value_json) VALUES(1002,?,?)').run(name, JSON.stringify(initial))
  const other = await page.context().newPage()
  await other.goto(origin)
  await other.getByTestId('home-open-settings').click()
  await other.locator('.leon-starter-nav-item').filter({ hasText: '切换账号' }).click()
  await other.getByTestId('account-switch-username').locator('input').fill('queue-fixture')
  await other.getByTestId('account-switch-password').locator('input').fill(password)
  await Promise.all([other.waitForEvent('domcontentloaded'), other.getByTestId('account-switch-add').click()])
  await id('home-session-locked').waitFor()
  await release(true)
  assert.equal(trace.length, 2)
  assert.deepEqual(read(), trace[1].value)
  await other.reload()
  assert.equal(await other.getByTestId('desktop-widgets').locator('textarea').nth(1).inputValue(), 'Old1')
  assert.equal(await other.getByTestId('desktop-widget-retry').count(), 0)
  assert.deepEqual(JSON.parse(db.prepare('SELECT value_json FROM module_config WHERE user_id=1002 AND name=?').get(name).value_json), initial)
  await other.close()
  record('account switch invalidates queued retry', true)
  page.off('request', requests)
}
