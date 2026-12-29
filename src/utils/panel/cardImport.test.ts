import assert from 'node:assert/strict'
import test from 'node:test'
import { createCardImport } from './cardImport.ts'

function fixture(...sizes: number[]) {
  const groups = sizes.map((size, index) => ({
    title: `Group ${index}`,
    sort: index,
    children: Array.from({ length: size }, (_, i) => ({
      sort: i, icon: null, title: `Card ${i}`, description: '', url: 'https://example.test/', lanUrl: '', openMethod: 1,
    })),
  }))
  const rows: Panel.ItemInfo[] = []
  const creates: string[] = []
  const batches: number[] = []
  const create = async ({ title }: { title: string }) => {
    creates.push(title)
    return { code: 0, data: { id: creates.length } }
  }
  const save = async (cards: Panel.ItemInfo[]) => {
    batches.push(cards.length)
    const data = cards.map((row, i) => ({ ...row, id: rows.length + i + 1 }))
    rows.push(...data)
    return { code: 0, data }
  }
  const read = async (id: number) => ({ code: 0, data: { list: rows.filter(row => row.itemIconGroupId === id).reverse() } })
  return { groups, rows, creates, batches, create, save, read }
}
const current = () => true

test('single, empty, 50-card boundary and multiple groups', async () => {
  const api = fixture(1, 0, 50, 51, 100)
  const job = createCardImport(api.groups, api)
  assert.equal((await job.run(current))?.saved, 202)
  assert.deepEqual(api.batches, [1, 50, 50, 1, 50, 50])
  assert.equal(api.creates.length, 5)
  assert.throws(() => createCardImport([], api))
  assert.throws(() => createCardImport([{ title: 'Bad', children: [null] }], api))
})

test('group rejection leaves its cards unattempted and preserves earlier groups', async () => {
  const api = fixture(1, 2)
  let failed = false
  const job = createCardImport(api.groups, {
    ...api,
    create: (group) => {
      if (!failed && group.sort === 1) {
        failed = true
        return Promise.resolve({ code: -1 })
      }
      return api.create(group)
    },
  })
  assert.deepEqual(await job.run(current), { reason: 'groupFailed', group: 2, batch: 1, total: 3, saved: 1, pending: 2, failed: 0, unknown: 0 })
  assert.equal((await job.run(current))?.saved, 3)
  assert.equal(api.creates.length, 2)
})

test('lost creation response or missing ID never retries creation blindly', async () => {
  for (const missingId of [true, false]) {
    const api = fixture(1)
    const job = createCardImport(api.groups, {
      ...api,
      create: async (group) => {
        await api.create(group)
        if (missingId)
          return { code: 0, data: {} }
        throw new Error('offline')
      },
    })
    assert.equal((await job.run(current))?.reason, 'groupUnknown')
    assert.equal((await job.run(current))?.reason, 'groupUnknown')
    assert.equal(api.creates.length, 1)
    assert.equal(api.rows.length, 0)
  }
})

test('partial second batch, including duplicate content, retries only missing rows', async () => {
  const api = fixture(53, 1)
  api.groups[0].children[50] = api.groups[0].children[51]
  let calls = 0
  const job = createCardImport(api.groups, {
    ...api,
    save: async (batch) => {
      if (++calls === 2) {
        await api.save(batch.slice(1))
        return { code: 1200 }
      }
      return api.save(batch)
    },
  })
  assert.deepEqual(await job.run(current), { reason: 'batchFailed', group: 1, batch: 2, total: 54, saved: 52, failed: 1, unknown: 0, pending: 1 })
  assert.equal((await job.run(current))?.saved, 54)
  assert.equal(api.rows.length, 54)
  assert.deepEqual(api.batches, [50, 2, 1, 1])
  assert.equal(api.creates.length, 2)
})

test('incomplete acknowledgement and lost response require positive readback, never blind replay', async () => {
  const api = fixture(3)
  let missing: Panel.ItemInfo[] = []
  const job = createCardImport(api.groups, {
    ...api,
    save: async (batch) => {
      missing = batch.slice(1)
      return api.save(batch.slice(0, 1))
    },
  })
  assert.equal((await job.run(current))?.unknown, 3)
  assert.equal((await job.run(current))?.unknown, 2)
  assert.equal(api.rows.length, 1)
  await api.save(missing)
  assert.equal((await job.run(current))?.saved, 3)
  assert.deepEqual(api.batches, [1, 2])
})

test('rejected or conflicting readback cannot authorize another batch', async () => {
  const api = fixture(51)
  let writes = 0
  let reads = 0
  const job = createCardImport(api.groups, {
    ...api,
    save: batch => (++writes === 2 ? Promise.resolve({ code: -1 }) : api.save(batch)),
    read: async () => {
      if (++reads === 1)
        throw new Error('timeout')
      return { code: 0, data: { list: [] } }
    },
  })
  for (let i = 0; i < 3; i++)
    assert.equal((await job.run(current))?.unknown, 1)
  assert.equal(writes, 2)
  assert.equal(api.rows.length, 50)
})

test('changed session and concurrent clicks cannot continue an old import', async () => {
  const api = fixture(51)
  let valid = true
  const job = createCardImport(api.groups, {
    ...api,
    save: async (batch) => {
      valid = false
      return api.save(batch)
    },
  })
  await Promise.all([job.run(() => valid), job.run(() => valid)])
  assert.equal(api.creates.length, 1)
  assert.equal(api.rows.length, 50)
})
