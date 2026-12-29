import { contextHostname } from '../panel/contextMenu'

export interface SearchableIcon {
  title?: string | null
  url?: string | null
  lanUrl?: string | null
  description?: string | null
}

export interface IconSearchResult<T, G> {
  active: boolean
  groups: G[]
  // Keys retain the original group, including its live sort and hover state.
  byGroup: Map<G, T[]>
  matches: T[]
  fields: Map<T, MatchField[]>
}

export function normalizeSearchKeyword(keyword?: string | null): string {
  return (keyword ?? '').trim().toLowerCase()
}

// These three Unicode separators are equivalent to a dot in domain names.
// Preserve the original query when matching a title or description.
function normalizeHostQuery(term: string) {
  return term.replace(/[\u3002\uFF0E\uFF61]/g, '.')
}

export type MatchField = 'title' | 'description' | 'url' | 'lanUrl'

// The caller supplies only the current home list. Never look up missing
// addresses in another account's snapshot or store a second address index.
export function matchingFields(item: SearchableIcon, keyword: string): MatchField[] {
  const term = normalizeSearchKeyword(keyword)
  if (!term)
    return []
  const fields: MatchField[] = []
  if (item.title?.toLowerCase().includes(term))
    fields.push('title')
  if (item.description?.toLowerCase().includes(term))
    fields.push('description')
  const hostTerm = normalizeHostQuery(term)
  if (contextHostname(item.url).includes(hostTerm))
    fields.push('url')
  if (contextHostname(item.lanUrl).includes(hostTerm))
    fields.push('lanUrl')
  return fields
}

export function iconMatchesKeyword(item: SearchableIcon, keyword: string): boolean {
  return matchingFields(item, keyword).length > 0
}

export function looksLikeAddress(keyword?: string | null): boolean {
  const term = normalizeHostQuery(normalizeSearchKeyword(keyword))
  return /[.:/@?#\\]/.test(term)
    || /^(localhost|nas|intranet|router|[a-z0-9]+[-_][a-z0-9_-]+)$/.test(term)
}

export function acceptLoadedIcons<T>(input: {
  groups: Array<{ id?: number | null; items?: T[] | null }>
  requestId: number
  currentRequestId: number
  groupId: number
  icons: T[]
}): boolean {
  if (input.requestId !== input.currentRequestId)
    return false
  const group = input.groups.find(item => item.id === input.groupId)
  if (!group)
    return false
  group.items = input.icons
  return true
}

export function filterIconGroups<T extends SearchableIcon, G extends { items?: T[] | null }>(
  groups: G[],
  keyword: string | undefined | null,
  enabled: boolean,
): IconSearchResult<T, G> {
  const normalized = normalizeSearchKeyword(keyword)
  const fields = new Map<T, MatchField[]>()
  const byGroup = new Map<G, T[]>()
  if (!enabled || normalized === '')
    return { active: false, groups, byGroup, matches: [], fields }

  const matches: T[] = []
  for (const group of groups) {
    const items = (group.items ?? []).filter((item) => {
      const hits = matchingFields(item, normalized)
      if (!hits.length)
        return false
      fields.set(item, hits)
      return true
    })
    if (items.length === 0)
      continue
    byGroup.set(group, items)
    matches.push(...items)
  }
  return {
    active: true,
    byGroup,
    matches,
    fields,
    // Keep the read-only filtered view available without cloning group state
    // on the interactive path.
    get groups() {
      return Array.from(byGroup, ([group, items]) => ({ ...group, items }))
    },
  }
}

// A drag updates the visible slots only. Ignore stale or cross-group updates
// rather than replacing the full group with a partial list.
export function mergeVisibleOrder<T extends { id?: number }>(all: T[], visible: T[], reordered: T[]): T[] {
  if (!visible.length || visible.length !== reordered.length)
    return all
  const byId = new Map(all.map(item => [item.id, item]))
  const slots = new Set(visible.map(item => item.id))
  // Reject ambiguous IDs and stale objects, even if they reuse a current ID.
  if (byId.size !== all.length || slots.size !== visible.length
    || visible.some(item => !item.id || byId.get(item.id) !== item)
    || new Set(reordered.map(item => item.id)).size !== slots.size
    || reordered.some(item => !slots.has(item.id) || byId.get(item.id) !== item))
    return all
  let index = 0
  return all.map(item => slots.has(item.id) ? reordered[index++] : item)
}

export function moveMatchIndex(current: number, delta: number, count: number): number {
  if (count <= 0)
    return -1
  const start = current < 0 ? (delta < 0 ? count - 1 : 0) : current
  if (current < 0)
    return start
  return (current + delta + count) % count
}

export function decideSearchConfirm(input: {
  keyword?: string | null
  localSearchEnabled: boolean
  matchCount: number
  localOnly?: boolean
}): 'open-local' | 'open-engine' | 'stay-local' {
  const keyword = normalizeSearchKeyword(input.keyword)
  if (input.localSearchEnabled && keyword !== '' && input.matchCount > 0)
    return 'open-local'
  if (input.localOnly || looksLikeAddress(keyword))
    return 'stay-local'
  return 'open-engine'
}

export type SearchKeyDecision =
  | { type: 'ignore' }
  | { type: 'move'; delta: number }
  | { type: 'confirm' }
  | { type: 'clear' }

// Arrow keys move the caret unless a local match can actually be selected.
// Composition keys, including Enter used to commit an IME phrase, are left to the input.
export function decideSearchKey(input: {
  key: string
  isComposing?: boolean
  keyCode?: number
  localSearchEnabled: boolean
  matchCount: number
}): SearchKeyDecision {
  if (input.isComposing || input.keyCode === 229 || input.key === 'Process' || input.key === 'Unidentified')
    return { type: 'ignore' }
  if (input.key === 'ArrowDown' || input.key === 'ArrowUp') {
    if (!input.localSearchEnabled || input.matchCount <= 0)
      return { type: 'ignore' }
    return { type: 'move', delta: input.key === 'ArrowDown' ? 1 : -1 }
  }
  if (input.key === 'Enter')
    return { type: 'confirm' }
  if (input.key === 'Escape')
    return { type: 'clear' }
  return { type: 'ignore' }
}
