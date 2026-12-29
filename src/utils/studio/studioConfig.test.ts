import assert from 'node:assert/strict'
import test from 'node:test'
import { isBundledLocalIcon } from '../icon/localIcons.ts'
import { type StudioFailures, type WidgetAttempt, confirmsStudioTargets, createStudioRetries, createStudioSnapshot, createStudioWriter, readCustomCodeResponse, readStudioResponse, retryWidgets, settleStudioDraft, studioPayload, studioRetryScope } from './studioCloud.ts'
import { MAX_CUSTOM_SNIPPETS, MAX_SNIPPET_LENGTH, MAX_SNIPPET_NAME_LENGTH } from './customCode.ts'
import { defaultModularStyleConfig } from './modularStyle.ts'
import {
  MAX_DESKTOP_WIDGETS,
  WIDGET_CATALOG,
  canAddDesktopWidget,
  computeCountdownDays,
  createDesktopWidget,
  defaultStudioConfig,
  normalizeIsoDate,
  normalizeStudioConfig,
  sanitizeWidgetUrl,
} from './studioConfig.ts'

test('empty or legacy null studio config normalizes cleanly with zero invasive effects', () => {
  const cfg = normalizeStudioConfig(null)
  assert.deepEqual(cfg, defaultStudioConfig())
  assert.equal(cfg.effects.gridOverlay, false)
  assert.equal(cfg.effects.reduceMotion, false)
  assert.equal(cfg.effects.enhancedClock, false)
  assert.equal(cfg.widgets.length, 0)
})

test('sanitizeWidgetUrl permits http, https, and relative paths while rejecting dangerous protocols', () => {
  assert.equal(sanitizeWidgetUrl('https://status.example.com/embed'), 'https://status.example.com/embed')
  assert.equal(sanitizeWidgetUrl('http://192.168.1.10:3001/status'), 'http://192.168.1.10:3001/status')
  assert.equal(sanitizeWidgetUrl('/custom/widget.html'), '/custom/widget.html')
  assert.equal(sanitizeWidgetUrl('javascript:alert(1)'), '')
  assert.equal(sanitizeWidgetUrl('data:text/html,<script>alert(1)</script>'), '')
  assert.equal(sanitizeWidgetUrl('//evil.example.com/x'), '')
  assert.equal(sanitizeWidgetUrl('   '), '')
})

test('normalizeStudioConfig validates widget types, deduplicates ids, clamps iframe heights, and drops unsafe URLs', () => {
  const memo = createDesktopWidget('memo', 1)
  const iframe = createDesktopWidget('iframe', 2)
  const clock = createDesktopWidget('clock', 3)
  const normalized = normalizeStudioConfig({
    effects: {
      gridOverlay: true,
      hardShadowHover: false,
      reduceMotion: true,
      enhancedClock: true,
      clockGreeting: 'HomeLab Ready',
    },
    widgets: [
      { ...memo, content: 'Backup at 02:00' },
      { ...memo, content: 'Duplicate id should be dropped' },
      { ...iframe, url: 'javascript:alert(1)', height: 9999 },
      { ...clock, colSpan: 2, showSeconds: false },
      { id: 'bad', type: 'script', title: 'Invalid' },
    ],
  })

  assert.equal(normalized.effects.gridOverlay, true)
  assert.equal(normalized.effects.hardShadowHover, false)
  assert.equal(normalized.effects.enhancedClock, true)
  assert.equal(normalized.effects.clockGreeting, 'HomeLab Ready')
  assert.equal(normalized.widgets.length, 3)
  assert.equal(normalized.widgets[0].content, 'Backup at 02:00')
  assert.equal(normalized.widgets[1].url, '')
  assert.equal(normalized.widgets[1].height, 720)
  assert.equal(normalized.widgets[2].colSpan, 2)
  assert.equal(normalized.widgets[2].showSeconds, false)
})

test('todo and countdown widgets normalize cleanly, validate dates, compute day deltas, and stay compatible with legacy widgets', () => {
  const fixedNow = new Date(2026, 10, 24) // 2026-11-24
  assert.equal(normalizeIsoDate('2026-12-31'), '2026-12-31')
  assert.equal(normalizeIsoDate('2026-02-31'), '')
  assert.equal(normalizeIsoDate('not-a-date'), '')

  assert.equal(computeCountdownDays('2026-11-24', fixedNow), 0)
  assert.equal(computeCountdownDays('2026-12-04', fixedNow), 10)
  assert.equal(computeCountdownDays('2026-11-20', fixedNow), -4)
  assert.equal(computeCountdownDays('bad', fixedNow), null)

  const todo = createDesktopWidget('todo', 10, fixedNow)
  const countdown = createDesktopWidget('countdown', 20, fixedNow)
  const legacyClock = createDesktopWidget('clock', 30, fixedNow)

  assert.equal(todo.type, 'todo')
  assert.ok((todo.todoItems?.length || 0) >= 1)
  assert.equal(countdown.type, 'countdown')
  assert.equal(countdown.countdownEntries?.[0]?.targetDate, '2026-12-24')

  const normalized = normalizeStudioConfig({
    widgets: [
      legacyClock,
      {
        ...todo,
        todoItems: [
          { id: 'a', text: 'Check backups', done: true },
          { id: 'a', text: 'Duplicate id dropped', done: false },
          { id: 'b', text: '   ', done: false },
          { id: 'c', text: 'Renew TLS cert', done: false },
        ],
      },
      {
        ...countdown,
        countdownEntries: [
          { id: 'd1', label: 'Domain .dev', targetDate: '2026-12-01' },
          { id: 'd2', label: 'Invalid date kept empty', targetDate: '2026-99-99' },
          { id: 'd3', label: '', targetDate: '' },
          { id: 'd4', label: null, targetDate: 'invalid' },
        ],
      },
    ],
  })

  assert.equal(normalized.widgets.length, 3)
  assert.equal(normalized.widgets[0].type, 'clock')
  assert.deepEqual(normalized.widgets[1].todoItems, [
    { id: 'a', text: 'Check backups', done: true },
    { id: 'c', text: 'Renew TLS cert', done: false },
  ])
  assert.deepEqual(normalized.widgets[2].countdownEntries, [
    { id: 'd1', label: 'Domain .dev', targetDate: '2026-12-01' },
    { id: 'd2', label: 'Invalid date kept empty', targetDate: '' },
    { id: 'd3', label: '', targetDate: '' },
  ])

  // Visual widget catalog exposes exactly the 5 supported widgets and every icon is bundled locally
  assert.deepEqual(WIDGET_CATALOG.map(c => c.type), ['todo', 'countdown', 'clock', 'memo', 'iframe'])
  for (const entry of WIDGET_CATALOG)
    assert.equal(isBundledLocalIcon(entry.icon), true, `widget icon ${entry.icon} must be bundled`)
})

test('loading or resaving a legacy account does not trim its 13th widget, memo or title', () => {
  const widgets = Array.from({ length: 14 }, (_, i) => ({
    ...createDesktopWidget('memo', i),
    title: 'old'.repeat(25),
    content: String(i).repeat(4096),
    localColor: i,
  }))
  const loaded = normalizeStudioConfig({ widgets })
  assert.equal(loaded.widgets.length, 14)
  assert.deepEqual(normalizeStudioConfig(loaded).widgets, widgets)
})

test('editing one legacy entry preserves long text, surplus rows and unknown fields on other entries', () => {
  const long = '文'.repeat(60) + '终'
  const countdownEntries = Array.from({ length: 9 }, (_, i) => ({
    id: 'c'.repeat(64) + i, label: i ? 'Entry ' + i : long, targetDate: '2027-01-01', extra: [false, null, i],
  }))
  const todoItems = Array.from({ length: 31 }, (_, i) => ({
    id: 't' + i, text: i ? ' 文'.repeat(141) : 'Item', done: false, extra: { i },
  }))
  const raw = { widgets: [
    { id: 'a', type: 'countdown', countdownEntries },
    { id: 'b', type: 'todo', todoItems },
    { id: 'c', type: 'clock', subtitle: long.repeat(2) },
  ] }
  const loaded = readStudioResponse({ code: 0, data: raw })!
  const [dates, todos, clock] = loaded.widgets
  assert.equal(dates.countdownEntries![0].label, long)
  assert.equal(clock.subtitle, long.repeat(2))
  assert.deepEqual(dates.countdownEntries, countdownEntries)
  assert.deepEqual(todos.todoItems, todoItems)
  dates.countdownEntries![1].label = ''
  todos.todoItems![0].done = true
  const expected = structuredClone(raw)
  expected.widgets[0].countdownEntries![1].label = ''
  expected.widgets[1].todoItems![0].done = true
  assert.deepEqual(studioPayload(raw, loaded, false), expected)
  const refreshed = readStudioResponse({ code: 0, data: expected })!
  assert.equal(refreshed.widgets[0].countdownEntries![1].label, '')
  refreshed.widgets[0].countdownEntries!.splice(1, 1)
  refreshed.widgets[1].todoItems = refreshed.widgets[1].todoItems!.filter(item => !item.done)
  expected.widgets[0].countdownEntries!.splice(1, 1)
  expected.widgets[1].todoItems!.shift()
  assert.deepEqual(studioPayload(raw, refreshed, false), expected)
})

test('sparse entries retain their raw defaults when a sibling is edited', () => {
  const raw = { widgets: [
    { id: 'a', type: 'countdown', countdownEntries: [
      { id: 'first', label: 'Date', targetDate: 'invalid', custom: null },
      { id: 'second', label: 'Later' },
    ] },
    { id: 'b', type: 'todo', todoItems: [{ id: 'one', text: 'First' }, { id: 'two', text: 'Second' }] },
  ] }
  const loaded = readStudioResponse({ code: 0, data: raw })!
  loaded.widgets[0].countdownEntries![1].label = 'Last'
  loaded.widgets[1].todoItems![1].done = true
  const expected = structuredClone(raw)
  expected.widgets[0].countdownEntries![1].label = 'Last'
  Object.assign(expected.widgets[1].todoItems![1], { done: true })
  assert.deepEqual(studioPayload(raw, loaded, false), expected)
})

test('an ambiguous list cannot silently lose a duplicate when edited, or block an independent clock save', async () => {
  const raw = { widgets: [{ id: 'a', type: 'todo', todoItems: [{ id: 'one', text: 'First' }, { id: 'one', text: 'Second' }] }] }
  const config = readStudioResponse({ code: 0, data: raw })!
  config.widgets[0].todoItems![0].done = true
  assert.throws(() => studioPayload(raw, config, false), /Ambiguous/)
  const blocked = await createStudioWriter().enqueue(() => true, async () => {
    studioPayload(raw, config, false)
    return ok
  })
  assert.equal(blocked.code, -2)
  config.effects.clockGreeting = 'Hello'
  const commit = createStudioSnapshot(raw)
  const result = await commit(() => true, async () => null, async (_, value) => {
    assert.deepEqual(value, { ...raw, effects: { clockGreeting: 'Hello' } })
    return ok
  }, config, false, 'clock')
  assert.equal(result.code, 0)
})

test('deleting anonymous rows commits their original IDs, verifies the echo and permits the next edit', async () => {
  for (const kind of ['todo', 'countdown'] as const) {
    const todo = kind === 'todo'
    const field = todo ? 'todoItems' : 'countdownEntries'
    const entries = ['A', 'B', 'C'].map((text, i) => todo
      ? { text, done: i === 0, extra: i }
      : { label: text, extra: i })
    const raw = { widgets: [{ id: 'w', type: kind, [field]: entries }] }
    const config = readStudioResponse({ code: 0, data: raw })!
    const widget = config.widgets[0]
    if (todo)
      widget.todoItems = widget.todoItems!.filter(item => !item.done)
    else
      widget.countdownEntries!.shift()
    const commit = createStudioSnapshot(raw)
    for (const second of [false, true]) {
      if (second) {
        if (todo)
          widget.todoItems![0].done = true
        else
          widget.countdownEntries![0].label = 'Changed'
      }
      const result = await commit(() => true, async () => null, async (_, value, base, targets, attempt) => {
        const rows = (value.widgets as Record<string, { id: string; extra: number }[]>[])[0][field]
        assert.deepEqual(rows.map(row => [row.id, row.extra]), [[todo ? 'todo-2' : 'cd-2', 1], [todo ? 'todo-3' : 'cd-3', 2]])
        assert.equal(confirmsStudioTargets(value, structuredClone(value), targets, attempt), true)
        assert.notDeepEqual(base, value)
        return ok
      }, structuredClone(config), false, 'full')
      assert.equal(result.code, 0)
    }
  }
})

test('only successful no-record responses enable safe defaults, failed reads stay blocked', () => {
  for (const bad of [null, {}, { code: 0 }, { code: 1, data: null }, { code: '0', data: null },
    ...[{}, [], '', false, { widgets: null }, { widgets: {} }, { widgets: [null] }, { widgets: [{ type: 'bogus' }] },
      { widgets: [{ type: 'memo', content: {} }] }, { modular: [] }, { effects: 'bad' }].map(data => ({ code: 0, data }))]) {
    assert.equal(readStudioResponse(bad), null)
    assert.equal(readCustomCodeResponse(bad), null)
  }
  assert.deepEqual(readStudioResponse({ code: 0, data: null }), defaultStudioConfig())
  assert.deepEqual(readCustomCodeResponse({ code: 0, data: null }), { snippets: [] })
  const legacy = { layoutMode: 'dock', themePreset: 'bauhaus-grid' }
  assert.deepEqual(readStudioResponse({ code: 0, data: legacy }), { ...defaultStudioConfig(), ...legacy })
})

test('existing, duplicate and missing ids keep all widget bodies and stable order on round trip', () => {
  const legacy = Array.from({ length: 15 }, (_, i) => ({ type: 'memo', content: String(i), id: i === 0 ? 'widget-2' : i === 1 ? undefined : 'dup' }))
  const config = readStudioResponse({ code: 0, data: { widgets: legacy } })
  assert.ok(config)
  assert.deepEqual(config.widgets.map(it => it.content), legacy.map(it => it.content))
  assert.deepEqual(config.widgets.slice(0, 4).map(it => it.id), ['widget-2', 'widget-2-', 'dup', 'widget-4'])
  assert.equal(new Set(config.widgets.map(it => it.id)).size, 15)
  assert.deepEqual(readStudioResponse({ code: 0, data: config }), config)
  assert.equal(legacy[1].id, undefined)
  assert.equal(canAddDesktopWidget(config.widgets), false)
  assert.equal(canAddDesktopWidget(config.widgets.slice(0, MAX_DESKTOP_WIDGETS)), false)
  assert.equal(canAddDesktopWidget(config.widgets.slice(0, MAX_DESKTOP_WIDGETS - 1)), true)
})

test('legacy widget acknowledgements use stable IDs only when the raw list is unambiguous', () => {
  for (const lastId of [undefined, 'w1']) {
    const widgets = Array.from({ length: 14 }, (_, i) => ({
      type: 'memo', id: i === 13 ? lastId : `w${i}`, title: `Title ${i}`, content: `Body ${i}`,
    }))
    const raw = { widgets }
    const target = [{ section: 'widgets' as const, widgetId: 'widget-14', field: 'title' }]
    assert.equal(confirmsStudioTargets(raw, structuredClone(raw), target), true)
    const edited = structuredClone(raw)
    edited.widgets[13].title = 'concurrent'
    assert.equal(confirmsStudioTargets(raw, edited, target), false)
    const reordered = structuredClone(raw)
    reordered.widgets.reverse()
    assert.equal(confirmsStudioTargets(raw, reordered, target), false)
    assert.equal(confirmsStudioTargets(raw, raw, [{ ...target[0], widgetId: 'widget-15' }]), false)
    if (lastId === 'w1') {
      // The first of two identical raw IDs cannot prove identity by its title.
      const first = [{ ...target[0], widgetId: 'w1' }]
      const other = structuredClone(raw)
      other.widgets[1].content = 'changed'
      assert.equal(confirmsStudioTargets(raw, raw, first), true)
      assert.equal(confirmsStudioTargets(raw, other, first), false)
    }
    assert.equal(raw.widgets[13].id, lastId)
  }
})

const ok = { code: 0, msg: 'OK' }

test('Studio serializes writes, protects overflow, retries only deliberate deletions and suppresses stale confirmations', async () => {
  const writer = createStudioWriter()
  const widgets = Array.from({ length: 14 }, (_, i) => ({ ...createDesktopWidget('memo', i), id: String(i) }))
  const current = () => true
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const calls: string[][] = []
  const persist = async (deleted: string[]) => {
    calls.push(deleted)
    await wait
    return ok
  }
  const commit = createStudioSnapshot({ widgets })
  const read = async () => ({ code: 0, data: { widgets: widgets.slice(0, 13) } })
  const save = (count: number, write = persist) => writer.enqueue(current, () =>
    commit(current, read, write, { ...defaultStudioConfig(), widgets: widgets.slice(0, count) }, false, 'full'))
  const first = save(14)
  const second = save(13)
  await Promise.resolve()
  assert.deepEqual(calls, [[]])
  release()
  assert.equal((await first).stale, true)
  assert.equal((await second).code, 0)
  assert.deepEqual(calls, [[], ['13']])
  assert.notEqual((await save(14)).code, 0)
  const offline = async () => {
    throw new Error('offline')
  }
  assert.notEqual((await save(12, offline)).code, 0)
  assert.equal((await save(12, async () => ({ code: 1200, msg: '' }))).code, 1200)
  assert.equal((await save(12)).code, 0)
  assert.notEqual((await save(13)).code, 0)
  assert.deepEqual(calls, [[], ['13'], ['12']])
})

test('a queued style success cannot hide a rejected widget write or confirm a newer draft', async () => {
  const writer = createStudioWriter()
  const failures: StudioFailures = {}
  const draft = { ...defaultStudioConfig(), widgets: [createDesktopWidget('memo', 1)] }
  const current = () => true
  const first = writer.enqueue(current, async () => ({ code: -1, msg: 'rejected' }),
    res => settleStudioDraft(failures, 'full', res.code, draft, draft))
  const second = writer.enqueue(current, async () => ok,
    res => settleStudioDraft(failures, 'style', res.code, draft, draft))
  assert.equal((await first).stale, undefined)
  assert.equal((await second).code, 0)
  assert.equal(studioRetryScope(failures), 'full')
  settleStudioDraft(failures, 'style', 1200, draft, draft)
  assert.equal(studioRetryScope(failures), 'full')
  const newer = structuredClone(draft)
  newer.widgets[0].content = 'typed during retry'
  settleStudioDraft(failures, 'full', 0, draft, newer)
  assert.equal(studioRetryScope(failures), 'full')
  const queuedStyle = structuredClone(newer)
  queuedStyle.modular.fontPreset = 'rounded-ui'
  settleStudioDraft(failures, 'full', 0, newer, queuedStyle)
  assert.equal(studioRetryScope(failures), undefined)
  settleStudioDraft(failures, 'style', -1, queuedStyle, queuedStyle)
  settleStudioDraft(failures, 'reset', 0, queuedStyle, queuedStyle)
  assert.equal(studioRetryScope(failures), 'style')
  settleStudioDraft(failures, 'style', 0, queuedStyle, queuedStyle)
  assert.equal(studioRetryScope(failures), undefined)
})

test('only confirmed local changes advance the base used for stale-tab merging', async () => {
  const initial = { widgets: [{ id: 'sample', type: 'memo', content: 'old' }] }
  const draft = readStudioResponse({ code: 0, data: initial })!
  const submit = createStudioSnapshot(initial)
  const current = () => true
  const read = async () => assert.fail('explicit responses do not replace the read baseline')
  const bases: unknown[] = []
  draft.modular.fontPreset = 'rounded-ui'
  await submit(current, read, async (_, value, base) => {
    bases.push(base)
    assert.deepEqual(value.widgets, initial.widgets)
    return ok
  }, draft, false, 'style')
  draft.widgets[0].content = 'local'
  for (let i = 0; i < 2; i++) {
    const res = await submit(current, read, async (_, value, base) => {
      bases.push(base)
      assert.equal((value.widgets as any[])[0].content, 'local')
      return { code: 1203, msg: 'conflict' }
    }, draft, false, 'full')
    assert.equal(res.code, 1203)
  }
  assert.deepEqual(bases, [initial, ...Array(2).fill({ ...initial, modular: { fontPreset: 'rounded-ui' } })])
})

test('explicit reset and failed widget targets survive equal values without claiming unrelated fields', async () => {
  const original = {
    modular: defaultModularStyleConfig(),
    widgets: [{ id: 'memo', type: 'memo', title: 'NOTE', content: 'saved' }],
  }
  const commit = createStudioSnapshot(original)
  const draft = readStudioResponse({ code: 0, data: original })!
  const current = () => true
  const read = async () => assert.fail('known outcomes do not require a read')
  const conflict = { code: 1203, msg: 'conflict' }
  draft.widgets[0].title = 'changed'
  await commit(current, read, async () => conflict, draft, false, 'full')
  draft.widgets[0].title = 'NOTE'
  await commit(current, read, async (_, value, _base, targets) => {
    assert.equal(targets.length, 5)
    assert.ok(targets.every(target => target.section === 'modular'))
    assert.equal(confirmsStudioTargets(value, { ...original, modular: { ...original.modular, fontPreset: 'rounded-ui' } }, targets), false)
    assert.equal(confirmsStudioTargets(value, { ...original, widgets: [] }, targets), true)
    return ok
  }, draft, true, 'reset')
  await commit(current, read, async (_, value, _base, targets) => {
    assert.deepEqual(targets, [{ section: 'widgets', field: 'title', widgetId: 'memo' }])
    assert.equal(confirmsStudioTargets(value, null, targets), false)
    assert.equal(confirmsStudioTargets(value, { widgets: [{ ...original.widgets[0], title: 'other' }] }, targets), false)
    assert.equal(confirmsStudioTargets(value, { widgets: [{ ...original.widgets[0], content: 'other' }] }, targets), true)
    return ok
  }, draft, false, 'full')
  await commit(current, read, async (_, _value, _base, targets) => {
    assert.deepEqual(targets, [])
    return ok
  }, draft, false, 'full')
})

test('an account switch invalidates both delayed and queued Studio writes', async () => {
  const writer = createStudioWriter()
  let active = true
  let sent = 0
  const current = () => active
  const persist = async () => {
    sent++
    active = false
    return ok
  }
  const pending = writer.enqueue(current, persist)
  const queued = writer.enqueue(current, persist)
  assert.equal((await pending).stale, true)
  assert.equal((await queued).stale, true)
  assert.equal(sent, 1)
})

test('a style reset only overlays the five modular fields, undo restores raw values and unrelated legacy data', () => {
  const widgets = Array.from({ length: 14 }, (_, i) => ({
    id: `memo-${i}`, type: 'memo', title: 'Note', enabled: i % 2 === 0, content: 'x'.repeat(4100), extra: null,
  }))
  const raw = {
    legacy: 0,
    extra: [null, 0, ''],
    widgets,
    effects: { enhancedClock: false, clockGreeting: null, reduceMotion: 0 },
    modular: { fontPreset: 'compact-condensed', iconShape: 'legacy', tone: null },
  }
  const loaded = readStudioResponse({ code: 0, data: raw })
  assert.ok(loaded)
  const reset = { ...loaded, modular: { ...loaded.modular, ...defaultModularStyleConfig() } }
  assert.deepEqual(studioPayload(raw, reset, true), { ...raw, modular: { tone: null, ...defaultModularStyleConfig() } })
  assert.deepEqual(studioPayload(raw, loaded, false), raw)
  loaded.widgets[13].content = 'updated'
  loaded.widgets[13].colSpan = 2
  loaded.widgets.reverse()
  const changed = studioPayload(raw, loaded, false)
  assert.deepEqual(changed, {
    ...raw,
    widgets: [{ ...widgets[13], colSpan: 2, content: 'updated' }, ...widgets.slice(0, 13).reverse()],
  })
  loaded.widgets.splice(2, 1)
  const removed = studioPayload(raw, loaded, false)
  assert.equal((removed.widgets as unknown[]).length, 13)
  assert.equal(widgets.length, 14)
})

test('failed reset, retry and undo preserve unsaved edits without writing them over the latest confirmed snapshot', async () => {
  const original = {
    effects: { enhancedClock: false, clockGreeting: 'saved' },
    widgets: [{ type: 'memo', id: 'm', title: 'saved', content: 'saved' }],
    modular: { fontPreset: 'studio-mono', extra: 0 },
  }
  const draft = readStudioResponse({ code: 0, data: original })
  assert.ok(draft)
  const commit = createStudioSnapshot(original)
  const current = () => true
  const read = async () => assert.fail('known business failures do not require a read')
  const sent: Record<string, unknown>[] = []
  const write = async (deleted: string[], value: Record<string, unknown>) => {
    assert.deepEqual(deleted, [])
    sent.push(value)
    return sent.length === 2 ? { code: -1, msg: '' } : ok
  }
  draft.widgets[0].content = 'confirmed'
  await commit(current, read, write, draft, false, 'full')
  const beforeReset = structuredClone(draft.modular)
  draft.widgets[0].content = 'unsaved'
  draft.widgets[0].title = 'unsaved'
  draft.effects.enhancedClock = true
  draft.effects.clockGreeting = 'unsaved'
  Object.assign(draft.modular, defaultModularStyleConfig())
  assert.equal((await commit(current, read, write, draft, true, 'reset')).code, -1)
  assert.equal((await commit(current, read, write, draft, true, 'reset')).code, 0)
  assert.deepEqual(sent[1], { ...sent[0], modular: { ...defaultModularStyleConfig(), extra: 0 } })
  assert.deepEqual(sent[2], sent[1])
  draft.modular = beforeReset
  await commit(current, read, write, draft, false, 'undo')
  assert.deepEqual(sent[3], sent[0])
  assert.equal(draft.widgets[0].content, 'unsaved')
  assert.equal(draft.widgets[0].title, 'unsaved')
  assert.equal(draft.effects.clockGreeting, 'unsaved')
  assert.equal(draft.effects.enhancedClock, true)
})

test('lost acknowledgement is checked before reset, rejecting unreadable or conflicting live data', async () => {
  const original = { widgets: [{ id: 'memo', type: 'memo', content: 'initial' }] }
  const draft = readStudioResponse({ code: 0, data: original })
  assert.ok(draft)
  draft.widgets[0].content = 'committed'
  const commit = createStudioSnapshot(original)
  const current = () => true
  let live: unknown = null
  const read = async () => live
  await assert.rejects(commit(current, read, async () => {
    throw new Error('response lost')
  }, draft, false, 'full'))
  let writes = 0
  draft.widgets[0].content = 'unsaved'
  const reset = () => commit(current, read, async (_, value) => {
    writes++
    assert.deepEqual(value.widgets, [{ id: 'memo', type: 'memo', content: 'committed' }])
    return ok
  }, draft, true, 'reset')
  assert.notEqual((await reset()).code, 0)
  live = { code: 0, data: { widgets: [] } }
  assert.notEqual((await reset()).code, 0)
  assert.equal(writes, 0)
  live = { code: 0, data: { widgets: [{ type: 'memo', content: 'committed', id: 'memo' }] } }
  assert.equal((await reset()).code, 0)
  assert.equal(writes, 1)
})

test('a pre-widget account explicitly persists the empty list after deleting the first widget', async () => {
  const original = { effects: { enhancedClock: true } }
  const draft = readStudioResponse({ code: 0, data: original })
  assert.ok(draft)
  const commit = createStudioSnapshot(original)
  const submit = () => commit(() => true, async () => null, async (deleted, value) => {
    assert.deepEqual(value, { ...original, widgets: draft.widgets })
    assert.deepEqual(deleted, draft.widgets.length ? [] : ['memo-1'])
    return ok
  }, draft, false, 'full')
  draft.widgets.push(createDesktopWidget('memo', 1))
  await submit()
  draft.widgets.pop()
  await submit()
})

test('Studio rejects oversized or dropped custom snippets without accepting truncated defaults', () => {
  const valid = { id: 'one', type: 'css', name: 'Example', code: 'body{}' }
  const read = (snippets: unknown[]) => readCustomCodeResponse({ code: 0, data: { snippets } })
  assert.ok(read([valid]))
  assert.equal(read([valid, valid]), null)
  assert.equal(read([{ ...valid, code: 'x'.repeat(MAX_SNIPPET_LENGTH + 1) }]), null)
  assert.equal(read([{ ...valid, name: 'N'.repeat(MAX_SNIPPET_NAME_LENGTH + 1) }]), null)
  assert.equal(read(Array.from({ length: MAX_CUSTOM_SNIPPETS + 1 }, (_, i) => ({ ...valid, id: String(i) }))), null)
})

test('clock writes exclude widget, font and grid drafts and keep their retries independent', async () => {
  const initial = { widgets: [{ id: 'w', title: 'Saved', type: 'memo' }], effects: { legacy: 0 } }
  const draft = readStudioResponse({ code: 0, data: initial })!
  draft.widgets[0].title = 'Draft'
  draft.modular.fontPreset = 'rounded-ui'
  draft.effects.gridOverlay = true
  draft.effects.enhancedClock = true
  draft.effects.clockGreeting = 'Hello'
  const commit = createStudioSnapshot(initial)
  const failures: StudioFailures = { full: 1200, style: 1203 }
  for (const code of [1200, 0]) {
    const result = await commit(() => true, async () => null, async (deleted, value, base, targets) => {
      assert.deepEqual(deleted, [])
      assert.deepEqual(base, initial)
      assert.deepEqual(value, { ...initial, effects: { legacy: 0, enhancedClock: true, clockGreeting: 'Hello' } })
      assert.deepEqual(targets.map(t => t.field).sort(), ['clockGreeting', 'enhancedClock'])
      return { code, msg: '' }
    }, draft, false, 'clock', [{ section: 'widgets', widgetId: 'w', field: 'title' }])
    assert.equal(result.code, code)
    settleStudioDraft(failures, 'clock', code, draft, draft)
    assert.equal(failures.clock, code || undefined)
    assert.equal(failures.style, 1203)
    assert.equal(failures.full, 1200)
  }
})

test('clock and full acknowledgements only clear their own submitted work in either order', () => {
  const before = defaultStudioConfig()
  const after = structuredClone(before)
  after.effects.clockGreeting = 'New'
  after.effects.enhancedClock = true
  after.widgets.push(createDesktopWidget('memo', 1))
  const failures: StudioFailures = { full: 1200, clock: -1 }
  settleStudioDraft(failures, 'full', 0, before, { ...before, effects: after.effects })
  assert.deepEqual(failures, { clock: -1 })
  settleStudioDraft(failures, 'clock', 0, before, after)
  assert.deepEqual(failures, { clock: -1 })
  settleStudioDraft(failures, 'full', 1203, after, after)
  settleStudioDraft(failures, 'clock', 0, after, { ...after, widgets: [] })
  assert.deepEqual(failures, { full: 1203 })
})

test('unconfirmed clock edits never enter widget or desktop payloads, even for an empty account', async () => {
  for (const original of [null, { widgets: [] }, { effects: { enhancedClock: 0, clockGreeting: null } }]) {
    const commit = createStudioSnapshot(original)
    const config = readStudioResponse({ code: 0, data: original })!
    config.effects.clockGreeting = 'Private'
    config.effects.enhancedClock = true
    const explicit = [{ section: 'effects' as const, field: 'clockGreeting' }]
    const read = async () => assert.fail('known outcomes')
    const current = () => true
    await commit(current, read, async () => ({ code: 1200, msg: '' }), config, false, 'clock', explicit)
    config.widgets.push(createDesktopWidget('memo', 1))
    for (const desktop of [false, true]) {
      await commit(current, read, async (_, value, _base, targets) => {
        assert.deepEqual(value, { ...original, widgets: config.widgets })
        assert.ok(!targets.some(t => t.section === 'effects'))
        return ok
      }, config, false, 'full', explicit, desktop)
    }
    await commit(current, read, async (_, value, _base, targets) => {
      assert.deepEqual(value.effects, { enhancedClock: true, clockGreeting: 'Private' })
      assert.deepEqual(targets.map(t => t.field).sort(), ['clockGreeting', 'enhancedClock'])
      return ok
    }, config, false, 'clock')
  }
})

test('widget retries retain the original list and only refresh previously submitted fields', () => {
  const config = defaultStudioConfig()
  config.widgets = [createDesktopWidget('memo', 1), createDesktopWidget('memo', 2)]
  const targets = [{ section: 'widgets' as const, widgetId: config.widgets[0].id, field: 'content' }]
  const live = structuredClone(config)
  live.widgets[1].title = 'Manual edit'
  live.widgets[0].enabled = false
  const failures: StudioFailures = { full: 1200 }
  settleStudioDraft(failures, 'full', 0, config, live, targets)
  assert.deepEqual(failures, {})
  failures.full = 1200
  live.widgets[0].content = 'Newest'
  settleStudioDraft(failures, 'full', 0, config, live, targets)
  assert.equal(failures.full, 1200)
  live.widgets.reverse()
  const retry = retryWidgets({ widgets: config.widgets, targets }, live.widgets)
  assert.deepEqual(retry, [{ ...config.widgets[0], content: 'Newest' }, config.widgets[1]])
})

test('retries belong to one failure even when its replacement has the same code', async () => {
  for (const scope of ['full', 'clock', 'style', 'reset', 'undo'] as const) {
    for (const code of [0, 1200]) {
      const failures: StudioFailures = { [scope]: 1200 }
      const retries = createStudioRetries()
      const config = defaultStudioConfig()
      const settle = (result: number) => {
        settleStudioDraft(failures, scope, result, config, config)
        retries.settled(scope, failures, { widgets: [], targets: [] })
      }
      settle(1200)
      const writer = createStudioWriter()
      const current = () => true
      const old = retries.capture(scope, failures)
      const write = writer.enqueue(current, async () => ({ code, msg: '' }), res => settle(res.code))
      const stale = writer.enqueue(current, async () => {
        assert.equal(old.resolve(), undefined)
        return { code: -1, msg: '', stale: true }
      }, () => assert.fail('stale retries must not settle a new failure'))
      await write
      assert.equal((await stale).stale, true)
      assert.equal(failures[scope], code || undefined)
      if (code)
        assert.equal(retries.capture(scope, failures).resolve(), scope === 'full' ? 'widgets' : scope)
    }
  }
})

test('queued retries never absorb a later style failure or discard a clock failure', () => {
  const failures: StudioFailures = { full: 1200, style: 1200, clock: 1200 }
  const retries = createStudioRetries()
  const attempt = { widgets: [], targets: [] }
  retries.settled('full', failures, attempt)
  const both = retries.capture('full', failures)
  const clock = retries.capture('clock', failures)
  assert.equal(both.resolve(), 'full')
  retries.settled('style', failures, attempt)
  assert.equal(both.resolve(), 'widgets')
  const config = defaultStudioConfig()
  settleStudioDraft(failures, 'widgets', 0, config, config)
  retries.settled('widgets', failures, attempt)
  assert.deepEqual(failures, { clock: 1200, style: 1200 })
  assert.equal(clock.resolve(), 'clock')
  assert.equal(both.resolve(), undefined)
})

test('widget retries overlay only failed fields on confirmed data and reject unfamiliar membership', async () => {
  const raw = { widgets: [{ id: 'a', type: 'memo', content: 'Old', title: 'Confirmed' }], effects: { clockGreeting: 'Confirmed' } }
  const commit = createStudioSnapshot(raw)
  const config = readStudioResponse({ code: 0, data: raw })!
  config.widgets[0].title = 'Unsubmitted'
  config.widgets[0].content = 'Latest'
  config.effects.clockGreeting = 'Other'
  config.modular.fontPreset = 'rounded-ui'
  const attempt = {
    widgets: [{ ...config.widgets[0], content: 'Failed', title: 'Stale' }],
    targets: [{ section: 'widgets' as const, field: 'content', widgetId: 'a' }],
    baseIds: ['a'],
  }
  const current = () => true
  const read = async () => assert.fail('unexpected reload')
  const first = await commit(current, read, async (deleted, value, base, targets) => {
    assert.deepEqual(deleted, [])
    assert.deepEqual(base, raw)
    assert.deepEqual(targets, attempt.targets)
    assert.deepEqual(value, { ...raw, widgets: [{ ...raw.widgets[0], content: 'Latest' }] })
    return ok
  }, config, false, 'widgets', [], false, attempt)
  assert.equal(first.code, 0)
  config.widgets.push(createDesktopWidget('memo', 2))
  assert.equal((await commit(current, read, async () => ok, config, false, 'full')).code, 0)
  const mismatched = await commit(current, read, async () => assert.fail('unexpected deletion'),
    config, false, 'widgets', [], false, attempt)
  assert.equal(mismatched.code, 1203)
})

test('two failed submissions retain every target across read failures and ambiguous writes', async () => {
  const initial = {
    widgets: [
      { ...createDesktopWidget('memo', 1), content: 'Old' },
      { ...createDesktopWidget('todo', 2), todoItems: [] },
      { ...createDesktopWidget('memo', 3), height: 1 },
    ],
  }
  const operations = [
    { index: 0, field: 'title', values: ['Changed', 'NOTE'] },
    { index: 0, field: 'content', values: ['Updated', ''] },
    { index: 0, field: 'colSpan', values: [2, 1] },
    { index: 1, field: 'todoItems', values: [[{ id: 'new', text: 'Apple', done: false }], []] },
    { index: 1, field: 'enabled', values: [false, true] },
    { index: 2, field: 'height', values: [0, 1] },
  ]
  const current = () => true
  const offline = async (): Promise<never> => {
    throw new Error('offline')
  }
  for (const first of operations) {
    for (const second of operations) {
      for (const landed of [false, true]) {
        const config = readStudioResponse({ code: 0, data: initial })!
        const commit = createStudioSnapshot(initial)
        const retries = createStudioRetries()
        const failures: StudioFailures = {}
        const edits = [first, second]
        let server: unknown = initial
        let reads = 0
        let writes = 0
        for (const [step, op] of edits.entries()) {
          const field = op.values[(step === 1 && first === second) ? 1 : 0]
          Object.assign(config.widgets[op.index], { [op.field]: field })
          let attempt: WidgetAttempt | undefined
          const pending = commit(current, async () => {
            reads++
            assert.ok(attempt, 'the submission is captured before any read')
            return offline()
          }, async (_, value) => {
            writes++
            if (landed)
              server = value
            return offline()
          }, structuredClone(config), false, 'full', [], false, undefined, {
            prepared: (value) => {
              attempt = value
            },
          })
          await assert.rejects(pending, /offline/)
          assert.ok(attempt)
          settleStudioDraft(failures, 'full', -1, config, config, attempt.targets)
          retries.settled('full', failures, attempt)
        }
        const expected = structuredClone(config.widgets)
        config.widgets[2].title = 'Not submitted'
        const retry = retries.capture('full', failures)
        assert.equal(retry.resolve(), 'widgets')
        const result = await commit(current, async () => {
          reads++
          return { code: 0, data: server }
        }, async (deleted, value, base, targets, intent) => {
          writes++
          assert.deepEqual(base, server)
          assert.deepEqual(deleted, [])
          assert.deepEqual(value.widgets, expected)
          assert.deepEqual(targets.map(t => [t.widgetId, t.field]),
            [...new Set(edits)].map(op => [config.widgets[op.index].id, op.field]))
          assert.ok(intent)
          assert.ok(confirmsStudioTargets(value, value, targets, intent))
          return ok
        }, config, false, 'widgets', [], false, retry.attempt)
        assert.equal(result.code, 0)
        assert.equal(reads, 2)
        assert.equal(writes, 2)
      }
    }
  }
})

test('a structural retry verifies order, removal and new row content without claiming unrelated fields', () => {
  const a = createDesktopWidget('memo', 1)
  const b = createDesktopWidget('memo', 2)
  const c = createDesktopWidget('memo', 3)
  const base = { widgets: [a, b] }
  const change = { widgets: [c, a] }
  const intent = { widgets: change.widgets, targets: [], addedIds: [c.id] }
  for (const widgets of [[c, a, b], [a, c], [a], [{ ...c, title: 'Wrong' }, a]])
    assert.equal(confirmsStudioTargets(change, { widgets }, [], intent), false)
  assert.ok(confirmsStudioTargets(change, { widgets: [c, { ...a, content: 'Other tab' }] }, [], intent))
  for (const widgets of [[], [b, a], [a]]) {
    const order = { widgets, targets: [], addedIds: [] }
    assert.equal(confirmsStudioTargets({ widgets }, base, [], order), false)
  }
  const target = [{ section: 'widgets' as const, widgetId: a.id, field: 'content' }]
  const intended = { widgets: [{ ...a, content: 'New' }, b], targets: target }
  assert.equal(confirmsStudioTargets(base, base, target, intended), false)
})

test('offline add then remove on a pre-widget theme confirms only a valid empty result', async () => {
  const initial = { themePreset: 'bauhaus-grid', extra: { keep: null } }
  const memo = createDesktopWidget('memo', 1)
  const empty = { widgets: [], targets: [], addedIds: [] }
  for (const bad of [null, {}, { ...initial, widgets: null }, { ...initial, widgets: {} },
    { ...initial, effects: false }, { ...initial, widgets: [memo] }])
    assert.equal(confirmsStudioTargets(initial, bad, [], empty), false)
  assert.equal(confirmsStudioTargets(initial, initial, [], { ...empty, widgets: [memo] }), false)
  assert.equal(confirmsStudioTargets({ widgets: [] }, initial, [], empty), false)

  for (const outcome of ['dropped', 'landed', 'concurrent']) {
    const commit = createStudioSnapshot(initial)
    const current = () => true
    const config = readStudioResponse({ code: 0, data: initial })!
    let server: unknown = initial
    await assert.rejects(commit(current, async () => null, async (_, value) => {
      if (outcome === 'landed')
        server = value
      if (outcome === 'concurrent')
        server = { ...initial, widgets: [{ ...memo, title: 'Other tab' }] }
      throw new Error('offline')
    }, { ...config, widgets: [memo] }, false, 'full'))
    let attempt: WidgetAttempt | undefined
    const failed = await commit(current, async () => ({ code: -1 }), async () => assert.fail('read failed'),
      config, false, 'full', [], false, undefined, { prepared: value => { attempt = value } })
    assert.notEqual(failed.code, 0)
    assert.ok(attempt)
    const retry = await commit(current, async () => ({ code: 0, data: server }), async (deleted, value, base, targets, intent) => {
      assert.notEqual(outcome, 'concurrent')
      assert.deepEqual(deleted, outcome === 'landed' ? [memo.id] : [])
      assert.deepEqual(base, server)
      assert.deepEqual(value, outcome === 'landed' ? { ...initial, widgets: [] } : initial)
      assert.ok(confirmsStudioTargets(value, value, targets, intent))
      return ok
    }, config, false, 'widgets', [], false, attempt)
    assert.equal(retry.code, outcome === 'concurrent' ? 1203 : 0)
  }
})

test('a failed pre-read keeps the earlier insert, later edits, and the final list order', async () => {
  const a = createDesktopWidget('memo', 1)
  const b = createDesktopWidget('memo', 2)
  const c = createDesktopWidget('memo', 3)
  for (const landed of [false, true]) {
    const initial = { widgets: [a] }
    const commit = createStudioSnapshot(initial)
    const current = () => true
    const config = { ...defaultStudioConfig(), widgets: [a, b] }
    const first = { widgets: [a, b] }
    const server = landed ? first : initial
    await assert.rejects(commit(current, async () => null, async () => {
      throw new Error('unknown')
    }, config, false, 'full'))
    const latest = [{ ...b, enabled: false, colSpan: 2 as const }, c]
    let attempt: WidgetAttempt | undefined
    const fail = await commit(current, async () => ({ code: -1 }), async () => assert.fail('read failed'),
      { ...config, widgets: latest }, false, 'full', [], false, undefined, {
        prepared: (value) => {
          attempt = value
        },
      })
    assert.notEqual(fail.code, 0)
    assert.ok(attempt)
    assert.deepEqual(attempt.targets.map(t => t.field).sort(), ['colSpan', 'enabled'])
    const draft = { ...config, widgets: latest.map(w => ({ ...w, title: 'Unsubmitted' })) }
    const recovered = await commit(current, async () => ({ code: 0, data: server }), async (deleted, value, base) => {
      assert.deepEqual(base, server)
      assert.deepEqual(deleted, [a.id])
      assert.deepEqual(value.widgets, latest)
      return ok
    }, draft, false, 'widgets', [], false, attempt)
    assert.equal(recovered.code, 0)
  }
})
