import type { IconGroup } from '../jsonImportExport'

type Reason = 'groupFailed' | 'groupUnknown' | 'batchFailed' | 'batchUnknown'
interface Reply<T> { code: number; data?: T }
interface ImportAPI {
  create: (group: Pick<IconGroup, 'title' | 'sort'>) => Promise<Reply<{ id?: number }>>
  save: (cards: Panel.ItemInfo[]) => Promise<Reply<Panel.ItemInfo[]>>
  read: (id: number) => Promise<Reply<{ list: Panel.ItemInfo[] }>>
}

const batchSize = 50
const validId = (id?: number): id is number => Number.isSafeInteger(id) && Number(id) > 0
const rejected = (code?: number) => Number.isSafeInteger(code) && code !== 0

// The request layer rejects unknown business codes but wraps HTTP errors in Error.
async function request<T>(send: () => Promise<Reply<T>>) {
  try {
    return await send()
  }
  catch (error) {
    if (error && typeof error === 'object' && !(error instanceof Error) && 'code' in error && typeof error.code === 'number')
      return { code: error.code, data: undefined }
  }
}

// Compare the fields persisted by ItemIcon. Go expands a null icon to zero values.
function cardKey(row: Panel.ItemInfo) {
  const icon = row.icon
  return JSON.stringify([row.title, row.sort ?? 0, row.url, row.lanUrl ?? '', row.description ?? '', row.openMethod ?? 0,
    icon?.itemType ?? 0, icon?.src ?? '', icon?.text ?? '', icon?.backgroundColor ?? '', icon?.imageFit ?? ''])
}

export function createCardImport(groups: IconGroup[], api: ImportAPI) {
  if (!Array.isArray(groups) || !groups.length || groups.some(group =>
    typeof group?.title !== 'string' || !Array.isArray(group.children)
    || group.children.some(card => typeof card?.title !== 'string' || typeof card.url !== 'string')))
    throw new TypeError('Invalid card groups')

  const total = groups.reduce((n, group) => n + group.children.length, 0)
  const confirmed = new Set<number>()
  let groupIndex = 0
  let groupId = 0
  let offset = 0
  let saved = 0
  let batch: Panel.ItemInfo[] = []
  let reason: Reason | undefined
  let running = false
  let verified = false

  function status() {
    const failed = (reason === 'batchFailed' && verified) ? batch.length : 0
    const unknown = batch.length - failed
    return { reason, group: groupIndex + 1, batch: 1 + offset / batchSize, total, saved, failed, unknown, pending: total - saved - failed - unknown }
  }

  // Newly created groups start empty. During recovery, require all previously
  // confirmed IDs and a multiset match for any new rows, independent of sort.
  function confirm(rows: Panel.ItemInfo[] | undefined, readback: boolean) {
    if (!Array.isArray(rows) || (!readback && rows.length !== batch.length))
      return false
    const seen = new Set<number>()
    const remaining = batch.slice()
    for (const row of rows) {
      if (!validId(row?.id) || row.itemIconGroupId !== groupId || seen.has(row.id))
        return false
      seen.add(row.id)
      if (readback && confirmed.has(row.id))
        continue
      const key = cardKey(row)
      const index = remaining.findIndex(card => cardKey(card) === key)
      if (index < 0 || confirmed.has(row.id))
        return false
      remaining.splice(index, 1)
    }
    if (readback && [...confirmed].some(id => !seen.has(id)))
      return false
    for (const id of seen)
      confirmed.add(id)
    saved += batch.length - remaining.length
    batch = remaining
    return true
  }

  async function readBack(current: () => boolean) {
    const reply = await request(() => api.read(groupId))
    return current() && reply?.code === 0 && confirm(reply.data?.list, true)
  }

  async function run(current: () => boolean) {
    if (running || !current())
      return
    running = true
    try {
      // Without a group ID, even matching names cannot identify our creation.
      if (reason === 'groupUnknown')
        return status()
      if (reason === 'batchFailed' || reason === 'batchUnknown') {
        if (!await readBack(current) || !current())
          return status()
        // A lost response may still be in flight. Never replay a missing row
        // until the server has explicitly rejected that write.
        if (batch.length && reason === 'batchUnknown')
          return status()
        if (!batch.length)
          offset += batchSize
      }
      reason = undefined
      for (; groupIndex < groups.length && current(); groupIndex++) {
        const { title, sort, children } = groups[groupIndex]
        if (!groupId) {
          const reply = await request(() => api.create({ title, sort }))
          const id = reply?.data?.id
          if (reply?.code !== 0 || !validId(id)) {
            reason = rejected(reply?.code) ? 'groupFailed' : 'groupUnknown'
            return status()
          }
          groupId = id
        }
        while (offset < children.length) {
          if (!current())
            return
          if (!batch.length) {
            batch = children.slice(offset, offset + batchSize).map(({ title, sort, icon, url, lanUrl, description, openMethod }) =>
              ({ title, sort, icon, url, lanUrl, description, openMethod, itemIconGroupId: groupId }))
          }
          const reply = await request(() => api.save(batch))
          if (reply?.code !== 0 || !confirm(reply.data, false)) {
            reason = rejected(reply?.code) ? 'batchFailed' : 'batchUnknown'
            // Check even a rejection against older servers that may have
            // persisted part of the batch. A failed read confirms nothing.
            verified = reason === 'batchFailed' && current() && await readBack(current)
            return status()
          }
          offset += batchSize
        }
        groupId = 0
        offset = 0
        confirmed.clear()
      }
      if (current())
        return status()
    }
    finally {
      running = false
    }
  }
  return { run, status }
}

// Resume the same file after closing the dialog or switching settings pages.
// Do not put private cards in browser storage or carry them to a new login.
export const unfinishedCardImports = new WeakMap<AbortSignal, { source: string; job: ReturnType<typeof createCardImport> }>()
