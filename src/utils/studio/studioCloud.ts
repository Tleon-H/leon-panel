import { type LeonStudioConfig, MAX_DESKTOP_WIDGETS, defaultStudioConfig, isDesktopWidgetType, normalizeStudioConfig } from './studioConfig'
import { MAX_SNIPPET_LENGTH, MAX_SNIPPET_NAME_LENGTH, defaultCustomCodeConfig, normalizeCustomCodeConfig } from './customCode'
import { defaultModularStyleConfig } from './modularStyle'

function isObject(data: unknown): data is Record<string, unknown> {
  return !!data && typeof data === 'object' && !Array.isArray(data)
}

class AmbiguousWidgetEntries extends Error {}
export const ambiguousWidgetEntries = -2

// A successful missing row returns an explicit data: null. Missing payloads,
// error envelopes and unrecognizable objects must not enable a full write.
export function readStudioResponse(response: unknown) {
  if (!isObject(response) || response.code !== 0)
    return null
  const data = response.data
  if (data === null)
    return defaultStudioConfig()
  if (!isObject(data) || ('effects' in data && !isObject(data.effects)) || ('modular' in data && !isObject(data.modular)))
    return null
  if (!('widgets' in data)) {
    // Pre-widget backups can contain only the layout and theme.
    if (typeof data.layoutMode !== 'string' && typeof data.themePreset !== 'string'
      && !isObject(data.effects) && !isObject(data.modular))
      return null
    return normalizeStudioConfig(data)
  }
  if (!Array.isArray(data.widgets))
    return null
  const seen = new Set<string>()
  const widgets = []
  for (const widget of data.widgets) {
    if (!isObject(widget) || !isDesktopWidgetType(widget.type)
      || ('title' in widget && typeof widget.title !== 'string')
      || ('content' in widget && typeof widget.content !== 'string')
      || ('todoItems' in widget && !Array.isArray(widget.todoItems))
      || ('countdownEntries' in widget && !Array.isArray(widget.countdownEntries)))
      return null
    // Some old backups have missing or duplicate IDs. Match the server's
    // stable disambiguation without dropping an entry or writing on read.
    let id = typeof widget.id === 'string' ? widget.id : ''
    if (!id.trim() || seen.has(id)) {
      id = `widget-${widgets.length + 1}`
      while (seen.has(id))
        id += '-'
    }
    seen.add(id)
    widgets.push({ ...widget, id })
  }
  return normalizeStudioConfig({ ...data, widgets })
}

export function readCustomCodeResponse(response: unknown) {
  if (!isObject(response) || response.code !== 0)
    return null
  const data = response.data
  if (data === null)
    return defaultCustomCodeConfig()
  if (!isObject(data) || !Array.isArray(data.snippets))
    return null
  if (data.snippets.some(snippet => !isObject(snippet)
    || ('code' in snippet && (typeof snippet.code !== 'string' || snippet.code.length > MAX_SNIPPET_LENGTH))
    || ('name' in snippet && (typeof snippet.name !== 'string' || snippet.name.trim().length > MAX_SNIPPET_NAME_LENGTH))
    || (typeof snippet.id === 'string' && snippet.id.trim().length > 64)))
    return null
  const config = normalizeCustomCodeConfig(data)
  return config.snippets.length === data.snippets.length ? config : null
}

// The renderer fills missing fields and sanitizes display values. Only
// overlay fields edited since the original read, so an unrelated write
// (including reset and undo) never commits those presentation defaults.
function changedFields(before: object, next: object) {
  const baseline = before as Record<string, unknown>
  return Object.fromEntries(Object.entries(next).filter(([key, value]) =>
    JSON.stringify(value) !== JSON.stringify(baseline[key])))
}

export function studioPayload(raw: unknown, draft: LeonStudioConfig, resetModular: boolean, includeWidgets = true): Record<string, unknown> {
  if (raw === null)
    return { ...draft }
  const baseline = readStudioResponse({ code: 0, data: raw })
  if (!isObject(raw) || !baseline)
    throw new Error('Studio is not loaded')
  const payload = { ...raw }
  for (const key of ['effects', 'modular'] as const) {
    const changes = changedFields(baseline[key], draft[key])
    if (key === 'modular' && resetModular) {
      for (const field of Object.keys(defaultModularStyleConfig()) as Array<keyof LeonStudioConfig['modular']>)
        changes[field] = draft.modular[field]
    }
    if (Object.keys(changes).length)
      payload[key] = { ...(raw[key] as object), ...changes }
  }
  if (includeWidgets && JSON.stringify(baseline.widgets) !== JSON.stringify(draft.widgets)) {
    const original = Array.isArray(raw.widgets) ? raw.widgets : []
    const byId = new Map(baseline.widgets.map((widget, index) => [widget.id, { widget, raw: original[index] }]))
    payload.widgets = draft.widgets.map((widget) => {
      const old = byId.get(widget.id)
      if (!old)
        return widget
      const changes = changedFields(old.widget, widget)
      // Editing one entry must not serialize display defaults into its
      // siblings. An ambiguous list cannot safely describe a deletion.
      for (const key of ['todoItems', 'countdownEntries'] as const) {
        const entries = widget[key]
        if (!(key in changes) || !entries)
          continue
        const rawEntries = old.raw[key] ?? []
        const previous = old.widget[key] ?? []
        if (rawEntries.length !== previous.length || new Set(entries.map(entry => entry.id)).size !== entries.length)
          throw new AmbiguousWidgetEntries('Ambiguous widget entries')
        const rows = new Map(previous.map((entry, i) => [entry.id, { entry, raw: rawEntries[i] }]))
        changes[key] = entries.map((entry) => {
          const row = rows.get(entry.id)
          // Persist the ID assigned on read, before deletion shifts positions.
          return row ? { ...row.raw, id: entry.id, ...changedFields(row.entry, entry) } : entry
        })
      }
      return { ...old.raw, id: widget.id, ...changes }
    })
  }
  return payload
}

export interface WriteResult {
  code: number
  msg: string
  stale?: boolean
}

export const staleWrite: WriteResult = { code: -1, msg: '', stale: true }
export const failedWrite: WriteResult = { code: -1, msg: '' }

export type StudioScope = 'full' | 'clock' | 'style' | 'reset' | 'undo'
// A full retry can outlive a separately queued appearance write.
export type StudioWriteScope = StudioScope | 'widgets'

export interface StudioTarget {
  section: 'modular' | 'effects' | 'widgets'
  field: string
  widgetId?: string
}
export type StudioWrite = (deleted: string[], payload: Record<string, unknown>, base: Record<string, unknown> | null, targets: StudioTarget[], attempt?: WidgetAttempt) => Promise<WriteResult>
export const studioConflict = 1203

export type StudioFailures = Partial<Record<StudioScope, number>>

// Legacy full saves cover widgets and appearance, never the independent
// clock editor. A narrower success cannot confirm a wider draft.
export function studioRetryScope(failures: StudioFailures): StudioScope | undefined {
  return (['full', 'clock', 'style', 'undo', 'reset'] as const).find(scope => scope in failures)
}

export interface WidgetAttempt {
  widgets: LeonStudioConfig['widgets']
  targets: StudioTarget[]
  baseIds?: string[]
  uncertainIds?: string[]
  // Defined only for a submitted list change. [] means deletion or reorder.
  addedIds?: string[]
}

interface WidgetSubmission {
  // Only the manual Save button submits all edited widget fields. Automatic
  // actions declare their own fields, or [] for membership/order alone.
  fields?: StudioTarget[]
  prepared?: (attempt: WidgetAttempt) => void
}

// Per-session identities are independent of error codes. A second failure
// with the same code replaces the first one just as a success retires it.
export function createStudioRetries() {
  let widgetAttempt: WidgetAttempt | undefined
  let clock = 0
  let appearance = 0

  return {
    capture(scope: StudioScope, failures: StudioFailures) {
      const batch = widgetAttempt
      const clockAtClick = clock
      const appearanceAtClick = appearance
      const retryAppearance = 'style' in failures || 'undo' in failures || 'reset' in failures
      return {
        attempt: scope === 'full' ? batch : undefined,
        // Evaluate only when this job reaches the front of the writer.
        resolve(): StudioWriteScope | undefined {
          if (!(scope in failures))
            return
          if (scope === 'clock')
            return clock === clockAtClick ? scope : undefined
          if (scope !== 'full')
            return appearance === appearanceAtClick ? scope : undefined
          if (!batch || batch !== widgetAttempt)
            return
          // Keep the legacy joint retry only for failures already shown
          // together. A later style failure needs its own explicit retry.
          return (retryAppearance && appearance === appearanceAtClick) ? 'full' : 'widgets'
        },
      }
    },
    settled(scope: StudioWriteScope, failures: StudioFailures, attempt: WidgetAttempt) {
      if (scope === 'full' || scope === 'widgets')
        widgetAttempt = 'full' in failures ? { ...attempt } : undefined
      if (scope === 'clock')
        clock++
      else if (scope !== 'widgets')
        appearance++
    },
  }
}

// Keep the list (including additions, order and deletions) from the actual
// submission. Retry the latest value of its fields, not new manual drafts.
export function retryWidgets(attempt: WidgetAttempt, live: LeonStudioConfig['widgets']) {
  const fields = new Map<string, string[]>()
  for (const { section, widgetId, field } of attempt.targets) {
    if (section === 'widgets' && widgetId)
      fields.set(widgetId, [...(fields.get(widgetId) ?? []), field])
  }
  const byId = new Map(live.map(item => [item.id, item]))
  return attempt.widgets.map((widget) => {
    const current = byId.get(widget.id)
    const keys = fields.get(widget.id)
    if (!current || !keys)
      return widget
    return { ...widget, ...Object.fromEntries(keys.map(key => [key, current[key as keyof typeof current]])) }
  })
}

// Keep order and new rows from the submission. For existing rows, update
// only selected fields on top of the most recent accepted representation.
function projectWidgets(base: LeonStudioConfig['widgets'], desired: LeonStudioConfig['widgets'], targets: StudioTarget[]) {
  const byId = new Map(base.map(widget => [widget.id, widget]))
  const widgets = desired.map(widget => byId.get(widget.id) ?? widget)
  return retryWidgets({ widgets, targets }, desired)
}

export function settleStudioDraft(failures: StudioFailures, scope: StudioWriteScope, code: number,
  submitted: LeonStudioConfig, live: LeonStudioConfig, targets?: StudioTarget[]) {
  if (code !== 0) {
    failures[scope === 'widgets' ? 'full' : scope] = code
    return
  }
  if (scope === 'clock') {
    if (submitted.effects.enhancedClock === live.effects.enhancedClock
      && submitted.effects.clockGreeting === live.effects.clockGreeting)
      delete failures.clock
    return
  }
  if (scope === 'full' || scope === 'widgets') {
    const current = targets ? retryWidgets({ widgets: submitted.widgets, targets }, live.widgets) : live.widgets
    if (comparableJson(submitted.widgets) === comparableJson(current))
      delete failures.full
    if (scope === 'widgets')
      return
  }
  if (comparableJson(submitted.modular) !== comparableJson(live.modular))
    return
  delete failures.reset
  if (scope === 'reset')
    return
  const effects = ['gridOverlay', 'hardShadowHover', 'reduceMotion'] as const
  if (effects.some(key => submitted.effects[key] !== live.effects[key]))
    return
  delete failures.style
  delete failures.undo
}

const clockEffects = ['enhancedClock', 'clockGreeting']

function stylePayload(initial: unknown, confirmed: unknown, draft: LeonStudioConfig, resetModular: boolean, scope: StudioScope) {
  const payload: Record<string, unknown> = isObject(confirmed) ? { ...confirmed } : { widgets: [] }
  // Undo must restore even originally absent, deprecated or empty settings.
  // Take only the editable style keys from the initial-to-draft projection.
  const projection = studioPayload(initial ?? { widgets: [] }, draft, resetModular, false)
  function overlay(section: 'effects' | 'modular', keys: string[]) {
    const old = payload[section]
    const next = projection[section]
    const fields = isObject(old) ? { ...old } : {}
    for (const key of keys) {
      if (isObject(next) && key in next)
        fields[key] = next[key]
      else
        delete fields[key]
    }
    if (Object.keys(fields).length || (isObject(initial) && section in initial))
      payload[section] = fields
    else
      delete payload[section]
  }
  if (scope === 'clock') {
    overlay('effects', clockEffects)
    return payload
  }
  overlay('modular', Object.keys(defaultModularStyleConfig()))
  if (scope !== 'reset')
    overlay('effects', ['gridOverlay', 'hardShadowHover', 'reduceMotion'])
  return payload
}

function comparableJson(value: unknown) {
  return JSON.stringify(value, (_, entry) => isObject(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]))
    : entry)
}

const visualEffects = ['gridOverlay', 'hardShadowHover', 'reduceMotion']

export function includesTarget(scope: StudioWriteScope, target: StudioTarget) {
  if (scope === 'widgets')
    return target.section === 'widgets'
  if (target.section === 'effects' && clockEffects.includes(target.field))
    return scope === 'clock'
  if (scope === 'clock')
    return false
  return scope === 'full' || target.section === 'modular'
    || (scope !== 'reset' && target.section === 'effects' && visualEffects.includes(target.field))
}

function captureTargets(before: LeonStudioConfig, draft: LeonStudioConfig, scope: StudioWriteScope, explicit: StudioTarget[]) {
  const targets = [...explicit]
  for (const section of ['modular', 'effects'] as const) {
    const changes = (scope === 'reset' && section === 'modular')
      ? defaultModularStyleConfig()
      : changedFields(before[section], draft[section])
    for (const field of Object.keys(changes))
      targets.push({ section, field })
  }
  if (scope === 'full' || scope === 'widgets') {
    const old = new Map(before.widgets.map(widget => [widget.id, widget]))
    for (const widget of draft.widgets) {
      const previous = old.get(widget.id)
      if (previous) {
        for (const field of Object.keys(changedFields(previous, widget)))
          targets.push({ section: 'widgets', widgetId: widget.id, field })
      }
    }
  }
  return targets.filter(target => includesTarget(scope, target))
}

// A successful response must match the edited fields. Independent changes
// merged from another tab are intentionally not part of this comparison.
export function confirmsStudioTargets(value: unknown, saved: unknown, targets: StudioTarget[], attempt?: WidgetAttempt) {
  if (!isObject(value) || !isObject(saved))
    return false
  const requested = readStudioResponse({ code: 0, data: value })
  const returned = readStudioResponse({ code: 0, data: saved })
  if (!requested || !returned)
    return false
  // On a validated pre-widget record an offline add followed by removal
  // can leave both raw snapshots untouched. A missing list cannot confirm
  // an explicit deletion, an insertion or a change to an existing widget.
  const unchangedLegacy = !('widgets' in value) && !('widgets' in saved)
    && attempt?.widgets.length === 0 && attempt.addedIds?.length === 0
  if (attempt?.addedIds && !unchangedLegacy) {
    // A lost response may have been read back already, so the latest base
    // alone cannot tell us whether the user submitted a membership change.
    const order = attempt.widgets.map(w => w.id)
    if (!Array.isArray(value.widgets) || !Array.isArray(saved.widgets)
      || comparableJson(order) !== comparableJson(saved.widgets.map(w => w.id)))
      return false
    for (const [index, id] of order.entries()) {
      if (attempt.addedIds.includes(id) && comparableJson(value.widgets[index]) !== comparableJson(saved.widgets[index]))
        return false
    }
  }
  const section = (record: Record<string, unknown>, target: StudioTarget) => {
    if (target.section !== 'widgets')
      return record[target.section]
    const rows = record.widgets
    if (!Array.isArray(rows))
      return undefined
    const stable = record === value ? requested : returned
    const index = stable.widgets.findIndex(widget => widget.id === target.widgetId)
    if (index < 0)
      return undefined
    // A generated ID depends on list order. Only trust that correspondence
    // for an unchanged legacy list. Compare raw values, not display defaults.
    const ambiguous = rows[index].id !== target.widgetId || rows.some((row, i) => i !== index && row.id === target.widgetId)
    if (ambiguous && comparableJson(value.widgets) !== comparableJson(saved.widgets))
      return undefined
    return rows[index]
  }
  return targets.every((target) => {
    const expected = section(value, target)
    const actual = section(saved, target)
    if (target.section === 'widgets') {
      if (!expected || !actual)
        return false
      if (attempt) {
        const goal = attempt.widgets.find(w => w.id === target.widgetId)
        const projected = requested.widgets.find(w => w.id === target.widgetId)
        if (!goal || !projected)
          return false
        // Old sparse records may render a default while the raw key is
        // absent. An unrelated raw or display value cannot confirm a goal.
        const field = target.field as keyof typeof goal
        const intended = comparableJson(goal[field])
        if (comparableJson(expected[field]) !== intended && comparableJson(projected[field]) !== intended)
          return false
      }
    }
    return comparableJson(expected?.[target.field]) === comparableJson(actual?.[target.field])
  })
}

// Keep the editable object separate from the last confirmed raw record.
// This runs *inside* the queue so it sees the preceding job's actual result.
export function createStudioSnapshot(initial: unknown) {
  let confirmed = initial
  const pending = new Map<string, StudioTarget>()
  let uncertain: Record<string, unknown> | undefined
  let pendingWidgets: WidgetAttempt | undefined

  return async (current: () => boolean, read: () => Promise<unknown>, write: StudioWrite,
    draft: LeonStudioConfig, resetModular: boolean, scope: StudioWriteScope,
    explicit: StudioTarget[] = [], desktop = false, retry?: WidgetAttempt,
    submission?: WidgetSubmission): Promise<WriteResult> => {
    const before = readStudioResponse({ code: 0, data: confirmed })
    if (!before)
      return failedWrite
    const writesWidgets = scope === 'full' || scope === 'widgets'
    const baseIds = before.widgets.map(widget => widget.id)
    const uncertainConfig = uncertain && readStudioResponse({ code: 0, data: uncertain })
    const acceptsOrder = (ids: string[]) => !retry?.baseIds
      || [retry.baseIds, retry.uncertainIds, retry.widgets.map(w => w.id)].some(order => comparableJson(order) === comparableJson(ids))
    if (!acceptsOrder(baseIds))
      return { code: studioConflict, msg: '' }

    // Freeze the operation before any fallible reconciliation read. Merge
    // automatic edits into the last submitted list, never the whole live form.
    if (writesWidgets && (retry || submission?.fields)) {
      const source = retry ? before.widgets : pendingWidgets?.widgets ?? before.widgets
      const desired = retry ? retryWidgets(retry, draft.widgets) : draft.widgets
      const fields = retry?.targets ?? submission?.fields ?? []
      draft = { ...draft, widgets: projectWidgets(source, desired, fields) }
    }
    const tracked = desktop ? new Map(pending) : pending
    const track = (target: StudioTarget) => {
      tracked.set(JSON.stringify([target.section, target.widgetId, target.field]), target)
    }
    for (const target of retry?.targets ?? []) {
      if (target.section === 'widgets')
        track(target)
    }
    for (const target of captureTargets(before, draft, scope, explicit))
      track(target)
    // The first insert may already be on the server. Capture edits to that
    // row too, even when it is absent from the last acknowledged snapshot.
    if (writesWidgets && uncertainConfig && !retry) {
      for (const target of captureTargets(uncertainConfig, draft, 'widgets', []))
        track(target)
    }
    const covered = [...tracked].filter(([, target]) => includesTarget(scope, target))
    const submittedIds = draft.widgets.map(widget => widget.id)
    const included = new Set(submittedIds)
    const targets = covered.map(([, target]) => target)
      .filter(target => target.section !== 'widgets' || included.has(target.widgetId!))
    let intent: WidgetAttempt | undefined
    if (writesWidgets) {
      const priorAdds = retry?.addedIds ?? pendingWidgets?.addedIds
      const listChanged = priorAdds !== undefined || comparableJson(baseIds) !== comparableJson(submittedIds)
      intent = {
        widgets: draft.widgets,
        targets,
        baseIds,
        uncertainIds: retry ? retry.uncertainIds : uncertainConfig?.widgets.map(w => w.id),
        addedIds: listChanged ? submittedIds.filter(id => !baseIds.includes(id) || priorAdds?.includes(id)) : undefined,
      }
      if (!desktop)
        pendingWidgets = intent
      submission?.prepared?.(intent)
    }

    let previous = before
    if (uncertain) {
      // Only either exact raw snapshot is a safe basis for the next write.
      const fresh = await read()
      if (!current())
        return staleWrite
      const config = readStudioResponse(fresh)
      if (!isObject(fresh) || !config)
        return failedWrite
      const value = comparableJson(fresh.data)
      if (value !== comparableJson(confirmed) && value !== comparableJson(uncertain))
        return { code: studioConflict, msg: '' }
      previous = config
      confirmed = fresh.data
      uncertain = undefined
    }
    const knownIds = previous.widgets.map(widget => widget.id)
    if (!acceptsOrder(knownIds))
      return { code: studioConflict, msg: '' }
    if (retry && previous !== before) {
      // A read may confirm an earlier, partially superseded submission.
      // Keep any independent fields from it, applying only pending targets.
      draft = { ...draft, widgets: projectWidgets(previous.widgets, draft.widgets, targets) }
    }
    const ids = writesWidgets ? submittedIds : knownIds
    const next = new Set(ids)
    if (next.size !== ids.length || (ids.length > MAX_DESKTOP_WIDGETS && ids.some(id => !knownIds.includes(id))))
      return failedWrite
    // The server merges value against base as well as checking targets.
    // Project both clock fields from the last confirmed write in this queue.
    // Starting from an empty row also leaves absent and null keys untouched.
    let payload: Record<string, unknown>
    if (scope === 'widgets') {
      payload = studioPayload(confirmed ?? { widgets: [] }, { ...previous, widgets: draft.widgets }, false)
    }
    else if (scope === 'full') {
      payload = studioPayload(confirmed ?? { widgets: [] }, {
        ...draft,
        effects: {
          ...draft.effects,
          enhancedClock: previous.effects.enhancedClock,
          clockGreeting: previous.effects.clockGreeting,
        },
      }, resetModular)
    }
    else {
      payload = stylePayload(initial, confirmed, draft, resetModular, scope)
    }
    uncertain = payload
    // Advance only our local projection. The server may have preserved
    // unseen edits from another tab, which this tab must never send as edits.
    const result = await write(knownIds.filter(id => !next.has(id)), payload, isObject(confirmed) ? confirmed : null, targets, intent)
    if (typeof result?.code === 'number') {
      if (result.code === 0) {
        confirmed = payload
        if (writesWidgets)
          pendingWidgets = undefined
        for (const [key] of covered)
          pending.delete(key)
      }
      uncertain = undefined
    }
    return result
  }
}

// Jobs carry immutable payloads. A delayed response cannot confirm a newer
// draft, and a queued job cannot pick up a replacement account's credentials.
export function createStudioWriter() {
  let tail: Promise<unknown> = Promise.resolve()
  let revision = 0
  return {
    enqueue(current: () => boolean, write: () => Promise<WriteResult>, settled?: (result: WriteResult) => void) {
      const job = ++revision
      const pending = tail.then(async () => {
        if (!current())
          return staleWrite
        let result: WriteResult
        try {
          result = await write()
        }
        catch (error) {
          result = error instanceof AmbiguousWidgetEntries ? { code: ambiguousWidgetEntries, msg: '' } : failedWrite
        }
        if (!current())
          return staleWrite
        if (typeof result?.code !== 'number')
          result = failedWrite
        if (!result.stale)
          settled?.(result)
        // A pending request can supersede a success toast, never a failure.
        return (job !== revision && result.code === 0) ? staleWrite : result
      })
      tail = pending
      return pending
    },
  }
}
