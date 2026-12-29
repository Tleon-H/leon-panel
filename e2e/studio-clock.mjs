// Called with the disposable SQLite instance and isolated browser from studio-concurrency.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'

export async function exerciseClock({ page, db, origin, record }) {
  const api = origin + '/api/system/moduleConfig/save'
  const name = 'module-leonStudioConfig'
  const id = key => page.getByTestId(key)
  const memo = id('desktop-widgets').locator('textarea').first()
  const title = id('studio-widget-title').last().locator('input')
  const greeting = page.locator('[data-section=layout] input[maxlength="80"]')
  const read = () => JSON.parse(db.prepare('SELECT value_json FROM module_config WHERE user_id=1 AND name=?').get(name).value_json)
  const app = async (label) => {
    if (!await page.locator('.leon-starter-nav-item').first().isVisible())
      await id('home-open-settings').click()
    await page.locator('.leon-starter-nav-item').filter({ hasText: label }).click()
  }
  const layout = async () => {
    await app('外观与布局')
    await id('appearance-layout').click()
  }
  const close = async () => {
    await page.keyboard.press('Escape')
    await id('appearance-common').waitFor({ state: 'detached' })
  }
  const reset = async () => {
    db.prepare('DELETE FROM module_config WHERE user_id=1 AND name=?').run(name)
    db.prepare('INSERT INTO module_config(user_id,name,value_json) VALUES(1,?,?)').run(name, JSON.stringify({
      effects: { enhancedClock: true, clockGreeting: 'Before', extra: null },
      widgets: ['one', 'two'].map(id => ({ id, type: 'memo', enabled: true, title: id, content: 'Old' })),
    }))
    await page.reload()
    await memo.waitFor()
  }
  const trace = []
  const targetNames = body => body.studioTargets.map(t => t.section + '.' + t.field).sort()
  page.on('request', (request) => {
    if (request.url() === api)
      trace.push(request.postDataJSON())
  })
  const saved = async (action, code = 0) => {
    const [res] = await Promise.all([page.waitForResponse(api), action()])
    assert.equal((await res.json()).code, code)
    return res.request().postDataJSON()
  }
  const offline = async (action) => {
    await page.route(api, route => route.abort('internetdisconnected'), { times: 1 })
    await Promise.all([page.waitForEvent('requestfailed', r => r.url() === api), action()])
  }
  const hold = async (action) => {
    const ready = Promise.withResolvers()
    const release = Promise.withResolvers()
    await page.route(api, async (route) => {
      const response = await route.fetch()
      ready.resolve((await response.json()).code)
      await release.promise
      await route.fulfill({ response })
    }, { times: 1 })
    await action()
    assert.equal(await ready.promise, 0)
    return async () => {
      const res = page.waitForResponse(api)
      release.resolve()
      assert.equal((await (await res).json()).code, 0)
    }
  }
  const failed = async () => {
    await wait(200)
    const home = await id('desktop-widget-retry').isVisible()
    const settings = await id('studio-save-retry').isVisible()
    assert.equal(home, settings)
    return settings
  }
  const edit = () => memo.fill('Saved memo')
  const type = () => greeting.fill('After')
  for (const kind of ['rejected', 'offline', 'control']) {
    await reset()
    if (kind === 'offline') {
      await offline(edit)
    }
    else {
      db.exec("CREATE TRIGGER reject_memo BEFORE UPDATE ON module_config BEGIN SELECT RAISE(ABORT,'test'); END")
      await saved(edit, 1200)
      db.exec('DROP TRIGGER reject_memo')
    }
    const release = await hold(() => id('desktop-widget-retry').click())
    assert.equal(read().widgets[0].content, 'Saved memo')
    if (kind === 'control')
      await release()
    await layout()
    const change = kind === 'rejected' ? () => id('layout-greeting').click() : type
    const next = page.waitForResponse(r => r.url() === api && targetNames(r.request().postDataJSON()).some(s => s.startsWith('effects.')))
    await change()
    if (kind !== 'control') {
      await wait(550)
      await release()
    }
    assert.equal((await (await next).json()).code, 0)
    const stale = await failed()
    assert.equal(read().effects.enhancedClock, kind !== 'rejected')
    assert.equal(read().effects.clockGreeting, kind === 'rejected' ? 'Before' : 'After')
    await app('网络与小组件')
    await title.fill('Do not save')
    await layout()
    await offline(kind === 'rejected' ? () => id('layout-greeting').click() : () => greeting.fill('Retry clock'))
    const request = await saved(() => id('studio-save-retry').click())
    const targets = targetNames(request)
    const row = read()
    const remaining = await failed()
    await page.reload()
    assert.equal(await memo.inputValue(), 'Saved memo')
    await app('网络与小组件')
    const reloaded = await title.inputValue()
    console.log(kind, { stale, targets, remaining, title: row.widgets[1].title, reloaded })
    record('clock after memo retry ' + kind, !stale && !remaining && targets.length === 1
      && targets[0] === (kind === 'rejected' ? 'effects.enhancedClock' : 'effects.clockGreeting')
      && row.widgets[1].title === 'two' && reloaded === 'two'
      && row.effects.enhancedClock && row.effects.clockGreeting === (kind === 'rejected' ? 'Before' : 'Retry clock'))
  }

  // Reverse the order and reject just one of the two operations.
  for (const fault of ['none', 'clock', 'memo']) {
    await reset()
    await layout()
    await offline(type)
    await id('studio-save-retry').waitFor()
    if (fault === 'clock') {
      await offline(() => id('studio-save-retry').click())
      await close()
      const body = await saved(edit)
      assert.deepEqual(targetNames(body), ['widgets.content'])
      assert.equal(read().effects.clockGreeting, 'Before')
      await layout()
      assert.equal(await failed(), true)
      assert.deepEqual(targetNames(await saved(() => id('studio-save-retry').click())), ['effects.clockGreeting'])
    }
    else {
      const release = await hold(() => id('studio-save-retry').click())
      await close()
      await edit()
      await wait(600)
      assert.equal(read().effects.clockGreeting, 'After')
      assert.equal(read().widgets[0].content, 'Old')
      if (fault === 'memo')
        db.exec("CREATE TRIGGER reject_memo BEFORE UPDATE ON module_config BEGIN SELECT RAISE(ABORT,'test'); END")
      const done = page.waitForResponse(r => r.url() === api && targetNames(r.request().postDataJSON()).includes('widgets.content'))
      await release()
      assert.equal((await (await done).json()).code, fault === 'memo' ? 1200 : 0)
      await app('网络与小组件')
      assert.equal(await failed(), fault === 'memo')
      if (fault === 'memo') {
        db.exec('DROP TRIGGER reject_memo')
        await title.fill('Unsubmitted')
        const body = await saved(() => id('studio-save-retry').click())
        assert.deepEqual(targetNames(body), ['widgets.content'])
        assert.equal(await title.inputValue(), 'Unsubmitted')
      }
    }
    assert.equal(await failed(), false)
    assert.equal(read().widgets[1].title, 'two')
    assert.equal(read().widgets[0].content, 'Saved memo')
    assert.equal(read().effects.clockGreeting, 'After')
    await page.reload()
    assert.equal(await memo.inputValue(), 'Saved memo')
    await layout()
    assert.equal(await greeting.inputValue(), 'After')
    record('memo after clock retry, failure ' + fault, true)
  }
  await reset()
  await offline(edit)
  await id('desktop-widget-retry').waitFor()
  await app('网络与小组件')
  await title.fill('Draft only')
  await layout()
  await offline(type)
  const widgets = await saved(() => id('studio-save-retry').click())
  assert.deepEqual(targetNames(widgets), ['widgets.content'])
  assert.equal(await failed(), true)
  assert.equal(read().effects.clockGreeting, 'Before')
  assert.equal(read().widgets[1].title, 'two')
  const clock = await saved(() => id('studio-save-retry').click())
  assert.deepEqual(targetNames(clock), ['effects.clockGreeting'])
  assert.equal(await failed(), false)
  await page.reload()
  assert.equal(await memo.inputValue(), 'Saved memo')
  await layout()
  assert.equal(await greeting.inputValue(), 'After')
  await app('网络与小组件')
  assert.equal(await title.inputValue(), 'two')
  record('both failures, scoped retries keep unrelated manual title out', true)

  await reset()
  await layout()
  const start = trace.length
  const release = await hold(type)
  await greeting.fill('Interim')
  await greeting.fill('Last')
  await wait(550)
  const next = page.waitForResponse(r => r.url() === api && r.request().postDataJSON().value.effects.clockGreeting === 'Last')
  await release()
  assert.equal((await (await next).json()).code, 0)
  assert.equal(trace.length - start, 2)
  assert.equal(read().effects.clockGreeting, 'Last')
  assert.equal(await failed(), false)
  await page.reload()
  await layout()
  assert.equal(await greeting.inputValue(), 'Last')
  record('rapid typing during clock acknowledgement', true)
}
