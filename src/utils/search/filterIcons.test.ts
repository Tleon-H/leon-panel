import assert from 'node:assert/strict'
import test from 'node:test'
import { acceptLoadedIcons, decideSearchConfirm, decideSearchKey, filterIconGroups, iconMatchesKeyword, mergeVisibleOrder, moveMatchIndex } from './filterIcons.ts'

const groups = [
  {
    title: '常用',
    items: [
      { title: '示例文档', url: 'https://example.com/docs', description: '说明' },
      { title: '相册', url: 'https://example.com/photos', description: '图片' },
    ],
  },
]

test('search matches title, hostname and description, excluding paths', () => {
  const byTitle = filterIconGroups(groups, ' 文档 ', true)
  assert.equal(byTitle.active, true)
  assert.equal(byTitle.groups.length, 1)
  assert.equal(byTitle.groups[0].title, '常用')
  assert.deepEqual(byTitle.matches.map(item => item.title), ['示例文档'])

  assert.equal(filterIconGroups(groups, 'EXAMPLE', true).matches.length, 2)
  assert.equal(filterIconGroups(groups, 'PHOTOS', true).matches.length, 0)

  const byDescription = filterIconGroups(groups, '说明', true)
  assert.deepEqual(byDescription.matches.map(item => item.title), ['示例文档'])
})

test('dual hosts report fields once per card, without indexing any sensitive URL components', () => {
  const sample = new URL('https://public-a.example.test:9987/private?key=value#fragment')
  sample.username = 'marker-left'
  sample.password = 'marker-right'
  const dual = {
    title: 'Example',
    url: sample.href,
    lanUrl: 'https://office-a.example.test/internal?field=marker-query#part',
  }
  const match = (keyword: string) => filterIconGroups([{ items: [dual] }], keyword, true)
  for (const key of ['marker-left', 'marker-right', '9987', 'private', 'value', 'fragment', 'internal', 'marker-query', 'part', 'https'])
    assert.deepEqual(match(key).matches, [], key)
  assert.equal(iconMatchesKeyword(dual, 'Office-A'), true)
  assert.equal(iconMatchesKeyword(dual, 'marker-right'), false)
  assert.deepEqual(match('OFFICE-A').fields.get(dual), ['lanUrl'])
  assert.deepEqual(match('public-a').fields.get(dual), ['url'])
  assert.deepEqual(match('example').fields.get(dual), ['title', 'url', 'lanUrl'])
  assert.deepEqual(match('example').matches, [dual])
  dual.lanUrl = dual.url
  assert.deepEqual(match('public-a').fields.get(dual), ['url', 'lanUrl'])
  assert.equal(match('public-a').matches.length, 1)
  dual.lanUrl = ''
  assert.deepEqual(match('public-a').fields.get(dual), ['url'])
})

test('addresses and local-only searches never fall through to an engine', () => {
  for (const keyword of ['192.0.2.10', 'nas', 'office-a', 'http://sample.example.test/', 'sample:8080', '[2001:db8::1]', 'localhost', 'unseen.test', 'node.test', 'node。test']) {
    for (const localSearchEnabled of [true, false])
      assert.equal(decideSearchConfirm({ keyword, matchCount: 0, localSearchEnabled }), 'stay-local')
  }
  assert.equal(decideSearchConfirm({ keyword: 'plain', matchCount: 0, localSearchEnabled: true, localOnly: true }), 'stay-local')
  assert.equal(decideSearchConfirm({ keyword: 'node.test', matchCount: 1, localSearchEnabled: true, localOnly: true }), 'open-local')
})

test('IDNA separators match hostnames and guard misses without rewriting title text', () => {
  for (const dot of ['.', '。', '．', '｡']) {
    const card = { title: `版本${dot}一`, url: 'https://host.test', lanUrl: 'https://node.test' }
    const fields = (query: string) => filterIconGroups([{ items: [card] }], query, true).fields.get(card)
    assert.deepEqual(fields(`HOST${dot}test`), ['url'])
    assert.deepEqual(fields(`node${dot}test`), ['lanUrl'])
    assert.deepEqual(fields(card.title), ['title'])
    for (const localSearchEnabled of [false, true])
      assert.equal(decideSearchConfirm({ keyword: `missing${dot}test`, localSearchEnabled, matchCount: 0 }), 'stay-local')
  }
})

test('turning off local matching does not implicitly opt into external searches', () => {
  const query = { keyword: 'unknown', matchCount: 1, localSearchEnabled: false }
  assert.equal(decideSearchConfirm({ ...query, localOnly: true }), 'stay-local')
  assert.equal(decideSearchConfirm({ ...query, localOnly: false }), 'open-engine')
  assert.equal(decideSearchConfirm({ ...query, keyword: 'missing.test', localOnly: false }), 'stay-local')
})

test('filtered grids use the owning group and observe its current sort state', () => {
  const first = { id: 41, sortStatus: true, items: [{ title: 'Other' }] }
  const hit = { title: 'Sample card', url: 'https://public-a.example.test', lanUrl: 'https://office-a.example.test' }
  const second = { id: 87, sortStatus: false, items: [hit, { title: 'Hidden' }] }
  for (const query of ['public-a', 'office-a']) {
    const result = filterIconGroups([first, second], query, true)
    const [owner] = result.byGroup.keys()
    assert.equal(owner, second)
    assert.deepEqual(result.byGroup.get(owner), [hit])
    assert.equal(result.matches[0], hit)
    assert.deepEqual(result.groups[0].items, [hit])
    owner.sortStatus = !owner.sortStatus
    assert.equal(second.sortStatus, query === 'public-a')
    assert.equal(first.sortStatus, true)
    assert.equal(second.items.length, 2)
  }
})

test('a filtered drag changes only matching slots and rejects stale, duplicate or foreign cards', () => {
  const [a, b, c, d, e, foreign] = [1, 2, 3, 4, 5, 6].map(id => ({ id }))
  const all = [a, b, c, d, e]
  const visible = [b, d]
  assert.deepEqual(mergeVisibleOrder(all, visible, [d, b]), [a, d, c, b, e])
  assert.deepEqual(mergeVisibleOrder(all, all, [...all].reverse()), [e, d, c, b, a])
  for (const invalid of [[d], [b, b], [d, foreign], [a, b], [b, { ...d }], [b, d, e]])
    assert.equal(mergeVisibleOrder(all, visible, invalid), all)
  assert.equal(mergeVisibleOrder(all, [b, foreign], [foreign, b]), all)
  const ambiguous = [a, b, c, d, { ...b }]
  assert.equal(mergeVisibleOrder(ambiguous, visible, [d, b]), ambiguous)
  assert.equal(mergeVisibleOrder(all, [{ ...b }, d], [d, b]), all)
  assert.deepEqual(all, [a, b, c, d, e])
})

test('icons that arrive after the groups are loaded can be searched, and a stale load is ignored', () => {
  const groups = [{ id: 1, title: '常用', items: [] as { title: string }[] }]
  const applied = acceptLoadedIcons({
    groups,
    requestId: 2,
    currentRequestId: 2,
    groupId: 1,
    icons: [{ title: '示例文档' }],
  })
  assert.equal(applied, true)
  assert.deepEqual(filterIconGroups(groups, '文档', true).matches.map(item => item.title), ['示例文档'])

  const stale = acceptLoadedIcons({
    groups,
    requestId: 2,
    currentRequestId: 3,
    groupId: 1,
    icons: [{ title: '后来才到的旧结果' }],
  })
  assert.equal(stale, false)
  assert.deepEqual(groups[0].items.map(item => item.title), ['示例文档'])
})

test('blank keyword or disabled local search leaves the original groups', () => {
  assert.equal(filterIconGroups(groups, '   ', true).active, false)
  assert.equal(filterIconGroups(groups, '文档', false).groups, groups)
})

test('no match is an empty result and does not invent a group', () => {
  const result = filterIconGroups(groups, '不存在的词', true)
  assert.equal(result.active, true)
  assert.deepEqual(result.groups, [])
  assert.deepEqual(result.matches, [])
})

test('arrow keys wrap the current match and enter opens a local match when one exists', () => {
  assert.equal(moveMatchIndex(-1, 1, 3), 0)
  assert.equal(moveMatchIndex(0, -1, 3), 2)
  assert.equal(moveMatchIndex(2, 1, 3), 0)
  assert.equal(moveMatchIndex(0, 1, 0), -1)
  assert.equal(decideSearchConfirm({ keyword: '文档', localSearchEnabled: true, matchCount: 1 }), 'open-local')
  assert.equal(decideSearchConfirm({ keyword: '没有', localSearchEnabled: true, matchCount: 0 }), 'open-engine')
  assert.equal(decideSearchConfirm({ keyword: '文档', localSearchEnabled: false, matchCount: 2 }), 'open-engine')
})

test('typing, external search, and IME composition are not captured by the search keys', () => {
  const base = { localSearchEnabled: true, matchCount: 2 }
  assert.deepEqual(decideSearchKey({ ...base, key: 'a' }), { type: 'ignore' })
  assert.deepEqual(decideSearchKey({ ...base, key: 'Enter', isComposing: true }), { type: 'ignore' })
  assert.deepEqual(decideSearchKey({ ...base, key: 'Enter', keyCode: 229 }), { type: 'ignore' })
  assert.deepEqual(decideSearchKey({ ...base, key: 'Process' }), { type: 'ignore' })
  assert.deepEqual(decideSearchKey({ ...base, key: 'ArrowDown', localSearchEnabled: false, matchCount: 2 }), { type: 'ignore' })
  assert.deepEqual(decideSearchKey({ ...base, key: 'ArrowUp', matchCount: 0 }), { type: 'ignore' })
  assert.deepEqual(decideSearchKey({ ...base, key: 'ArrowDown' }), { type: 'move', delta: 1 })
  assert.deepEqual(decideSearchKey({ ...base, key: 'Enter' }), { type: 'confirm' })
  assert.deepEqual(decideSearchKey({ ...base, key: 'Escape' }), { type: 'clear' })
  assert.equal(decideSearchConfirm({ keyword: '文档', localSearchEnabled: true, matchCount: 0 }), 'open-engine')
})
