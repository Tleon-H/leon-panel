// Runs against the isolated Go/SQLite bundle started by studio-concurrency.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'

export async function exerciseOffline({ page, origin, db, record }) {
  const name = 'module-leonStudioConfig'
  const save = origin + '/api/system/moduleConfig/save'
  const get = origin + '/api/system/moduleConfig/getByName'
  const id = key => page.getByTestId(key)
  const add = id('todo-add-input')
  const retry = id('desktop-widget-retry')
  const labels = page.locator('.leon-todo-text')
  const titles = id('studio-widget-title').locator('input')
  const cards = page.locator('.leon-studio-root .n-card').filter({ has: id('studio-widget-title') })
  const read = () => JSON.parse(db.prepare('SELECT value_json FROM module_config WHERE user_id=1 AND name=?').get(name).value_json)
  const initial = {
    widgets: [
      { id: 't', type: 'todo', title: 'List', enabled: true, colSpan: 1, todoItems: [] },
      ...['a', 'b'].map(id => ({ id, type: 'memo', title: id, content: id, colSpan: 1, enabled: true })),
    ],
    effects: { clockGreeting: 'Hello', enhancedClock: true },
    legacy: [false, null, 0],
  }
  const trace = []
  const observe = (request) => {
    if ([save, get].includes(request.url()) && request.postDataJSON()?.name === name)
      trace.push(request.url() === get ? 'read' : 'write')
  }
  page.on('request', observe)
  const editor = async () => {
    await id('home-open-settings').click()
    await page.locator('.leon-starter-nav-item').filter({ hasText: '网络与小组件' }).click()
    await titles.nth(2).waitFor()
  }
  const reset = async () => {
    db.prepare('DELETE FROM module_config WHERE user_id=1 AND name=?').run(name)
    db.prepare('INSERT INTO module_config(user_id,name,value_json) VALUES(1,?,?)').run(name, JSON.stringify(initial))
    await page.reload()
    await add.waitFor()
    trace.length = 0
  }
  const addItem = async (text) => {
    await add.fill(text)
    await add.press('Enter')
  }
  const fail = async (url, action, native = false) => {
    if (!native)
      await page.route(url, route => route.abort('internetdisconnected'), { times: 1 })
    await Promise.all([page.waitForEvent('requestfailed', r => r.url() === url), action()])
    await retry.waitFor()
    await wait(100)
  }
  const recover = async (inEditor = false) => {
    const expected = [...trace, 'read', 'write']
    const [res] = await Promise.all([page.waitForResponse(save), (inEditor ? id('studio-save-retry') : retry).click()])
    const body = res.request().postDataJSON()
    const ack = await res.json()
    assert.equal(ack.code, 0)
    await retry.waitFor({ state: 'hidden' })
    assert.equal(await id('studio-save-retry').count(), 0)
    assert.deepEqual(trace, expected)
    assert.deepEqual(ack.data.value, body.value)
    assert.deepEqual(read(), body.value)
    const targets = body.studioTargets.map(t => t.widgetId + '.' + t.field).sort()
    console.log('recovered', JSON.stringify({ trace, targets, deleted: body.deletedWidgetIds, rows: body.value.widgets.map(w =>
      [w.id, w.title, w.colSpan, w.enabled, w.todoItems?.map(t => t.text) ?? w.content]) }))
    return { targets, body }
  }

  for (const mode of ['single', 'native', 'intercept', 'many', 'empty']) {
    await reset()
    const native = mode === 'native'
    if (native)
      await page.context().setOffline(true)
    try {
      await fail(save, () => addItem('Apple'), native)
      if (mode !== 'single')
        await fail(get, () => addItem('Pear'), native)
      if (mode === 'many' || mode === 'empty') {
        await fail(get, () => id('todo-item-toggle').nth(1).click())
        await fail(get, () => page.locator('.leon-todo-del').first().click())
        if (mode === 'empty')
          await fail(get, () => page.locator('.leon-todo-del').first().click())
      }
    }
    finally {
      if (native)
        await page.context().setOffline(false)
    }
    assert.deepEqual(read(), initial)
    const expected = { single: ['Apple'], native: ['Apple', 'Pear'], intercept: ['Apple', 'Pear'], many: ['Pear'], empty: [] }[mode]
    assert.deepEqual(await labels.allTextContents(), expected)
    const { targets, body } = await recover()
    assert.deepEqual(targets, ['t.todoItems'])
    assert.deepEqual(body.value.widgets[0].todoItems.map(t => t.text), expected)
    assert.equal(body.value.widgets[0].todoItems.filter(t => t.done).length, mode === 'many' ? 1 : 0)
    await page.reload()
    await add.waitFor()
    assert.deepEqual(await labels.allTextContents(), expected)
    record('offline todos ' + mode, true)
  }

  for (const first of ['title', 'width']) {
    await reset()
    await editor()
    const width = () => cards.nth(2).getByRole('button', { name: '1x', exact: true }).click()
    const submit = () => id('studio-widget-save').click()
    if (first === 'title')
      await titles.nth(1).fill('First title')
    else
      await width()
    await fail(save, submit)
    await titles.nth(1).fill('Latest title')
    if (first === 'title')
      await width()
    await cards.nth(2).getByRole('switch').click()
    await fail(get, submit)
    await titles.nth(2).fill('Manual draft')
    const { targets, body } = await recover(true)
    assert.deepEqual(targets, ['a.title', 'b.colSpan', 'b.enabled'])
    assert.equal(body.value.widgets[2].enabled, false)
    assert.equal(body.value.widgets[2].colSpan, 2)
    assert.equal(body.value.widgets[2].title, 'b')
    assert.equal(await titles.nth(2).inputValue(), 'Manual draft')
    await page.reload()
    await editor()
    assert.equal(await titles.nth(1).inputValue(), 'Latest title')
    assert.equal(await titles.nth(2).inputValue(), 'b')
    assert.equal(await cards.nth(2).getByRole('switch').getAttribute('aria-checked'), 'false')
    assert.ok(await cards.nth(2).getByRole('button', { name: '2x', exact: true }).isVisible())
    record('manual cross-widget fields, first ' + first, true)
  }

  await reset()
  await editor()
  await titles.nth(2).fill('Not submitted')
  await page.keyboard.press('Escape')
  await page.locator('.leon-starter-pane').waitFor({ state: 'detached' })
  await fail(save, () => addItem('Apple'))
  // A successful re-read followed by a second failed write must not
  // discard the first failed field or publish the manual title.
  await fail(save, () => id('desktop-widgets').locator('textarea').first().fill('Updated memo'))
  await fail(get, () => addItem('Pear'))
  assert.deepEqual(trace, ['write', 'read', 'write', 'read'])
  const combined = await recover()
  assert.deepEqual(combined.targets, ['a.content', 't.todoItems'])
  assert.equal(read().widgets[2].title, 'b')
  await page.reload()
  await add.waitFor()
  assert.deepEqual(await labels.allTextContents(), ['Apple', 'Pear'])
  assert.equal(await id('desktop-widgets').locator('textarea').first().inputValue(), 'Updated memo')
  record('successful read between failures, unrelated manual title stays local', true)

  for (const landed of [false, true]) {
    await reset()
    await editor()
    if (landed) {
      await page.route(save, async (route) => {
        assert.equal((await (await route.fetch()).json()).code, 0)
        await route.abort('connectionreset')
      }, { times: 1 })
      await Promise.all([page.waitForEvent('requestfailed', r => r.url() === save), id('widget-picker-memo').click()])
      await retry.waitFor()
    }
    else {
      await fail(save, () => id('widget-picker-memo').click())
    }
    assert.equal(read().widgets.length, landed ? 4 : 3)
    await titles.last().fill('Added')
    await fail(get, () => id('studio-widget-save').click())
    await fail(get, () => cards.last().getByRole('button', { name: '↑', exact: true }).click())
    await fail(get, async () => {
      await cards.last().getByRole('button', { name: '删除', exact: true }).click()
      await page.locator('.n-popconfirm .n-button').last().click()
    })
    await titles.nth(1).fill('Unsubmitted')
    const { body } = await recover(true)
    assert.deepEqual(body.deletedWidgetIds, ['b'])
    assert.equal(body.studioBase.widgets.length, landed ? 4 : 3)
    assert.deepEqual(body.value.widgets.map(w => w.title), ['List', 'a', 'Added'])
    await page.reload()
    await editor()
    assert.deepEqual(await titles.evaluateAll(nodes => nodes.map(n => n.value)), ['List', 'a', 'Added'])
    record('offline insert, rename, reorder and delete, first write landed ' + landed, true)
  }
  for (const operation of ['field', 'order', 'read-back order', 'read-back insert', 'read-back delete']) {
    await reset()
    const structure = operation !== 'field'
    const landed = operation.startsWith('read-back')
    if (structure)
      await editor()
    const action = async () => {
      if (!structure)
        return addItem('Apple')
      if (operation.endsWith('insert'))
        return id('widget-picker-memo').click()
      if (operation.endsWith('delete')) {
        await cards.last().getByRole('button', { name: '删除', exact: true }).click()
        return page.locator('.n-popconfirm .n-button').last().click()
      }
      await cards.last().getByRole('button', { name: '↑', exact: true }).click()
    }
    if (landed) {
      await page.route(save, async (route) => {
        assert.equal((await (await route.fetch()).json()).code, 0)
        await route.abort('connectionreset')
      }, { times: 1 })
      await fail(save, action, true)
    }
    else {
      await fail(save, action)
    }
    const stored = read()
    assert.equal(JSON.stringify(stored.widgets.map(w => w.id)) !== JSON.stringify(initial.widgets.map(w => w.id)), landed)
    await page.route(save, r => r.fulfill({ json: { code: 0, data: { value: initial } } }), { times: 1 })
    const button = structure ? id('studio-save-retry') : retry
    const [incorrect] = await Promise.all([page.waitForResponse(save), button.click()])
    await wait(300)
    assert.deepEqual(trace, ['write', 'read', 'write'])
    assert.ok(await button.isVisible())
    assert.deepEqual(read(), stored)
    assert.equal(await page.getByText('保存成功', { exact: true }).count(), 0)
    const [correct] = await Promise.all([page.waitForResponse(save), button.click()])
    await retry.waitFor({ state: 'hidden' })
    assert.equal((await correct.json()).code, 0)
    assert.deepEqual(incorrect.request().postDataJSON(), correct.request().postDataJSON())
    assert.deepEqual(read(), correct.request().postDataJSON().value)
    assert.deepEqual(trace, ['write', 'read', 'write', 'write'])
    await page.reload()
    await add.waitFor()
    if (structure)
      assert.deepEqual(await page.locator('[data-widget-id]').evaluateAll(nodes => nodes.map(el => el.dataset.widgetId)), read().widgets.map(w => w.id))
    else
      assert.deepEqual(await labels.allTextContents(), ['Apple'])
    record('mismatched success remains retryable ' + operation, true)
  }
  await reset()
  await fail(save, () => addItem('Apple'))
  await fail(get, () => addItem('Pear'))
  await fail(get, () => retry.click())
  await fail(get, () => retry.click())
  const repeated = await recover()
  assert.deepEqual(repeated.body.value.widgets[0].todoItems.map(t => t.text), ['Apple', 'Pear'])
  assert.deepEqual(repeated.targets, ['t.todoItems'])
  await page.reload()
  await add.waitFor()
  assert.deepEqual(await labels.allTextContents(), ['Apple', 'Pear'])
  record('repeated offline retry preserves both submitted todos', true)

  await reset()
  await editor()
  await titles.nth(2).fill('Do not submit')
  await page.keyboard.press('Escape')
  await page.locator('.leon-starter-pane').waitFor({ state: 'detached' })
  await id('home-toggle-edit-mode').click()
  await id('desktop-widget-span').first().click()
  const [layout] = await Promise.all([
    page.waitForResponse(origin + '/api/panel/itemIconGroup/saveDesktopLayout'),
    id('desktop-edit-save').click(),
  ])
  assert.equal((await layout.json()).code, 0)
  assert.deepEqual(layout.request().postDataJSON().studioTargets, [{ section: 'widgets', field: 'colSpan', widgetId: 't' }])
  assert.equal(read().widgets[0].colSpan, 2)
  assert.equal(read().widgets[2].title, 'b')
  await page.reload()
  await editor()
  assert.equal(await titles.nth(2).inputValue(), 'b')
  record('desktop resize excludes unsubmitted title', true)

  const legacy = { themePreset: 'bauhaus-grid', extra: [null, false, 0] }
  db.prepare('UPDATE module_config SET value_json=? WHERE user_id=1 AND name=?').run(JSON.stringify(legacy), name)
  await page.reload()
  await id('home-open-settings').click()
  await page.locator('.leon-starter-nav-item').filter({ hasText: '网络与小组件' }).click()
  await id('widget-picker-memo').waitFor()
  trace.length = 0
  const retryLegacy = id('studio-save-retry')
  await page.route(save, route => route.abort('internetdisconnected'), { times: 1 })
  await id('widget-picker-memo').click()
  await retryLegacy.waitFor()
  await page.route(get, route => route.abort('internetdisconnected'), { times: 1 })
  await page.getByRole('button', { name: '删除', exact: true }).last().click()
  await Promise.all([
    page.waitForEvent('requestfailed', r => r.url() === get),
    page.locator('.n-popconfirm .n-button').last().click(),
  ])
  await titles.first().waitFor({ state: 'detached' })
  const [response] = await Promise.all([page.waitForResponse(save), retryLegacy.click()])
  assert.equal((await response.json()).code, 0)
  await retryLegacy.waitFor({ state: 'hidden' })
  assert.deepEqual(trace, ['write', 'read', 'read', 'write'])
  assert.deepEqual(read(), legacy)
  record('offline add then delete preserves a theme without widgets', true)

  const longLabel = '文'.repeat(60) + '终'
  const dates = Array.from({ length: 9 }, (_, i) => ({
    id: 'c' + i, label: i ? 'Entry ' + i : longLabel, targetDate: '2027-01-01', extra: [false, null, i],
  }))
  const todos = Array.from({ length: 31 }, (_, i) => ({
    id: 't' + i, text: i === 1 ? '文'.repeat(141) : 'Task ' + i, done: false, extra: 'keep',
  }))
  const archived = { widgets: [
    { id: 'todo', type: 'todo', title: 'List', todoItems: todos },
    { id: 'dates', type: 'countdown', title: 'Dates', countdownEntries: dates },
  ] }
  const rawRow = () => db.prepare('SELECT value_json FROM module_config WHERE user_id=1 AND name=?').get(name).value_json
  const raw = JSON.stringify(archived).slice(0, -1) + ',"other":9007199254740993}'
  db.prepare('UPDATE module_config SET value_json=? WHERE user_id=1 AND name=?').run(raw, name)
  const check = async (action) => {
    const [res] = await Promise.all([page.waitForResponse(save), action()])
    assert.equal((await res.json()).code, 0)
    assert.deepEqual(res.request().postDataJSON().value.widgets, archived.widgets)
    assert.deepEqual(read().widgets, archived.widgets)
    assert.match(rawRow(), /"other":9007199254740993\b/)
    assert.equal(await retryLegacy.count(), 0)
  }
  await page.reload()
  await add.waitFor()
  assert.equal(await labels.count(), 31)
  todos[0].done = true
  await check(() => id('todo-item-toggle').first().click())
  const openEntries = async () => {
    await page.reload()
    await id('home-open-settings').click()
    await page.locator('.leon-starter-nav-item').filter({ hasText: '网络与小组件' }).click()
    const fields = page.getByPlaceholder(/项目名称/)
    await fields.first().waitFor()
    assert.equal(await fields.first().inputValue(), longLabel)
    assert.equal(await fields.count(), dates.length)
    return fields
  }
  const fields = await openEntries()
  dates[1].label = 'Only this entry'
  await fields.nth(1).fill(dates[1].label)
  await check(() => id('studio-widget-save').click())
  await openEntries()
  todos.shift()
  await check(() => page.getByRole('button', { name: '清理已完成' }).click())
  dates.splice(1, 1)
  await check(() => page.getByRole('button', { name: '×', exact: true }).nth(1).click())
  await openEntries()
  record('oversized legacy lists, text and extensions survive toggling, editing, clearing and deletion', true)

  // These extensions round to the same Number in the browser. Check SQLite
  // text directly, including a second edit without reloading the page.
  for (const operation of ['delete', 'clear', 'countdown']) {
    const todo = operation !== 'countdown'
    const key = todo ? 'todoItems' : 'countdownEntries'
    const prefix = todo ? 'todo' : 'cd'
    const entries = ['first', 'second', 'third'].map((label, i) => ({
      ...(todo ? { text: label, done: operation === 'clear' && !i } : { label }),
      ...(operation === 'clear' && !i ? { id: 'first' } : {}),
      extra: i === 1 ? 'precise' : 9007199254740992,
    }))
    const seed = JSON.stringify({ widgets: [{ id: 'w', type: todo ? 'todo' : 'countdown', [key]: entries }] })
      .replace('"precise"', '9007199254740993')
    db.prepare('UPDATE module_config SET value_json=? WHERE user_id=1 AND name=?').run(seed, name)
    await page.reload()
    if (operation !== 'delete') {
      await id('home-open-settings').click()
      await page.locator('.leon-starter-nav-item').filter({ hasText: '网络与小组件' }).click()
    }
    const submit = async (action) => {
      const [result] = await Promise.all([page.waitForResponse(save), action()])
      assert.equal((await result.json()).code, 0)
      assert.deepEqual(read().widgets[0][key].map(row => row.id), [prefix + '-2', prefix + '-3'])
      assert.deepEqual(rawRow().match(/900719925474099\d/g), ['9007199254740993', '9007199254740992'])
      await wait(100)
      assert.equal(await retry.count() + await retryLegacy.count(), 0)
    }
    if (operation === 'clear') {
      await submit(() => page.getByRole('button', { name: '清理已完成' }).click())
      await page.keyboard.press('Escape')
      await page.locator('.leon-starter-pane').waitFor({ state: 'detached' })
    }
    else if (todo) {
      await submit(() => page.locator('.leon-todo-del').first().click())
    }
    else {
      await submit(() => page.getByRole('button', { name: '×', exact: true }).first().click())
    }
    if (todo) {
      await submit(() => id('todo-item-toggle').first().click())
      assert.equal(read().widgets[0][key][0].done, true)
    }
    else {
      await page.getByPlaceholder(/项目名称/).first().fill('Changed')
      await submit(() => id('studio-widget-save').click())
      assert.equal(read().widgets[0][key][0].label, 'Changed')
    }
    record('anonymous children retain identity after ' + operation + ' and a second edit', true)
  }
  const duplicate = JSON.stringify({ widgets: [{
    id: 'w', type: 'todo', todoItems: [{ id: 'same', text: 'One' }, { id: 'same', text: 'Two' }],
  }] })
  db.prepare('UPDATE module_config SET value_json=? WHERE user_id=1 AND name=?').run(duplicate, name)
  await page.reload()
  await add.waitFor()
  trace.length = 0
  await id('todo-item-toggle').first().click()
  await page.getByText(/重复或无效的条目/).first().waitFor()
  assert.deepEqual(trace, [])
  assert.equal(rawRow(), duplicate)
  record('ambiguous child edit blocked before dispatch, warning visible', true)
  page.off('request', observe)
}
