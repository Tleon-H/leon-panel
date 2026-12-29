import { defineStore } from 'pinia'
import { markRaw } from 'vue'
import { VisitMode } from '@/enums/auth'
import { useAuthStore } from '@/store/modules/auth'
import { useModuleConfig } from '@/store/modules/moduleConfig'
import { getHomeSession, homeSessionCurrent } from '@/utils/auth/homeSession'
import { post } from '@/utils/request'
import {
  type StudioFailures,
  type StudioScope,
  type StudioTarget,
  type StudioWrite,
  type StudioWriteScope,
  type WidgetAttempt,
  type WriteResult,
  ambiguousWidgetEntries,
  confirmsStudioTargets,
  createStudioRetries,
  createStudioSnapshot,
  createStudioWriter,
  failedWrite,
  includesTarget,
  readCustomCodeResponse,
  readStudioResponse,
  settleStudioDraft,
  staleWrite,
  studioConflict,
  studioRetryScope,
} from '@/utils/studio/studioCloud'
import {
  type LeonStudioConfig,
  STUDIO_CONFIG_MODULE_NAME,
  canAddDesktopWidget,
  defaultStudioConfig,
} from '@/utils/studio/studioConfig'
import { applyModularStyleToDocument } from '@/utils/studio/modularStyle'
import {
  CUSTOM_CODE_MODULE_NAME,
  type CustomCodeSnippet,
  type LeonCustomCodeConfig,
  applyCustomCssToDocument,
  defaultCustomCodeConfig,
  executeCustomJsSnippets,
  isSafeModeActive,
} from '@/utils/studio/customCode'

const executedJsKeys = new Set<string>()

function createSession() {
  const auth = useAuthStore()
  const token = auth.token
  const owner = auth.userInfo?.id
  const home = getHomeSession()
  const current = () => getHomeSession() === home && homeSessionCurrent()
    && token === auth.token && (!token || !owner || owner === auth.userInfo?.id)
  return markRaw({
    current,
    canWrite: () => !!token && auth.visitMode === VisitMode.VISIT_MODE_LOGIN && current(),
    studio: createStudioWriter(),
    edits: new Map<string, StudioTarget>(),
    retries: createStudioRetries(),
    commit: null as ReturnType<typeof createStudioSnapshot> | null,
    custom: createStudioWriter(),
  })
}

export interface StudioStoreState {
  config: LeonStudioConfig
  customCode: LeonCustomCodeConfig
  safeMode: boolean
  loaded: boolean
  loading: boolean
  loadFailed: boolean
  failures: StudioFailures
  modularReset: boolean
  customLoaded: boolean
  customLoadFailed: boolean
  customSaveFailed: boolean
  session: ReturnType<typeof createSession> | null
  jsErrors: Array<{ id: string; name: string; message: string }>
}

export const useStudioStore = defineStore('leon-studio-store', {
  state: (): StudioStoreState => ({
    config: defaultStudioConfig(),
    customCode: defaultCustomCodeConfig(),
    safeMode: typeof window !== 'undefined' ? isSafeModeActive(window.location) : false,
    loaded: false,
    loading: false,
    loadFailed: false,
    failures: {},
    modularReset: false,
    customLoaded: false,
    customLoadFailed: false,
    customSaveFailed: false,
    session: null,
    jsErrors: [],
  }),
  getters: {
    saveFailed: state => !!studioRetryScope(state.failures),
    saveIssue(state) {
      if (Object.values(state.failures).includes(ambiguousWidgetEntries))
        return 'apps.leonStudio.ambiguousEntries'
      if (Object.values(state.failures).includes(studioConflict))
        return 'apiErrorCode.1203'
      if ('full' in state.failures)
        return 'apps.leonStudio.unsavedWidgets'
      if ('clock' in state.failures)
        return 'apps.leonStudio.unsavedClock'
      return 'apps.leonStudio.unsavedStyles'
    },
    canAddWidget: state => state.loaded && canAddDesktopWidget(state.config.widgets),
  },
  actions: {
    refreshSafeMode() {
      if (typeof window !== 'undefined')
        this.safeMode = isSafeModeActive(window.location)
    },

    applyRuntimeModularStyle() {
      this.refreshSafeMode()
      applyModularStyleToDocument(this.config.modular, {
        safeMode: this.safeMode,
        reduceMotion: this.config.effects.reduceMotion,
      })
    },

    async loadFromCloud() {
      if (this.session && !this.session.current())
        this.resetRuntimeState()
      if (!homeSessionCurrent() || this.loading || (this.loaded && this.customLoaded))
        return
      const session = this.session ?? (this.session = createSession())
      const current = () => this.session === session && session.current()
      this.loading = true
      this.refreshSafeMode()
      const moduleConfig = useModuleConfig()

      // Retry only the failed module. A successful sibling may already have
      // manual edits that must not be replaced by another read.
      const loadStudio = async () => {
        if (this.loaded)
          return
        const res = await moduleConfig.getValueByNameFromCloud<unknown>(STUDIO_CONFIG_MODULE_NAME).catch(() => null)
        if (!current())
          return
        const config = readStudioResponse(res)
        this.loadFailed = !config
        if (!config)
          return
        session.commit = createStudioSnapshot(res?.data)
        this.config = config
        this.loaded = true
        this.applyRuntimeModularStyle()
      }
      const loadCustom = async () => {
        if (this.customLoaded)
          return
        const res = await moduleConfig.getValueByNameFromCloud<unknown>(CUSTOM_CODE_MODULE_NAME).catch(() => null)
        if (!current())
          return
        const config = readCustomCodeResponse(res)
        this.customLoadFailed = !config
        if (!config)
          return
        this.customCode = config
        this.customLoaded = true
        this.applyRuntimeCustomCode()
      }
      try {
        await Promise.all([loadStudio(), loadCustom()])
      }
      finally {
        if (current())
          this.loading = false
      }
    },

    applyRuntimeCustomCode() {
      this.refreshSafeMode()
      if (typeof document !== 'undefined')
        applyCustomCssToDocument(this.customCode.snippets, this.safeMode, document)
      const jsRes = executeCustomJsSnippets(this.customCode.snippets, this.safeMode, executedJsKeys)
      if (jsRes.errors.length > 0)
        this.jsErrors = jsRes.errors
    },

    noteStudioEdit(section: StudioTarget['section'], field: string, widgetId?: string) {
      this.session?.edits.set(JSON.stringify([section, widgetId, field]), { section, field, widgetId })
    },

    async queueStudioWrite(write: StudioWrite, moduleScope?: StudioScope, retry = false, fields?: StudioTarget[]): Promise<WriteResult> {
      const session = this.session
      const commit = session?.commit
      if (!session || !commit || !this.loaded)
        return failedWrite
      const current = () => this.session === session && session.canWrite()
      const draft: LeonStudioConfig = JSON.parse(JSON.stringify(this.config))
      const resetModular = this.modularReset
      const read = () => useModuleConfig().getValueByNameFromCloud<unknown>(STUDIO_CONFIG_MODULE_NAME)
      const requested = moduleScope ?? 'full'
      const batch = retry ? session.retries.capture(requested, this.failures) : undefined
      let edits = [...session.edits]
      let scope: StudioWriteScope = requested
      const attempt = batch?.attempt
      let prepared: WidgetAttempt | undefined
      return session.studio.enqueue(current, async () => {
        if (batch) {
          const active = batch.resolve()
          if (!active)
            return staleWrite
          scope = active
        }
        const allowed = attempt?.targets ?? fields
        edits = edits.filter(([, target]) => includesTarget(scope, target)
          && (!allowed || target.section !== 'widgets' || allowed.some(t => t.widgetId === target.widgetId && t.field === target.field)))
        const explicit = edits.map(([, target]) => target)
        return commit(current, read, write, draft, resetModular, scope, explicit, !moduleScope, attempt, {
          fields,
          prepared: (intent) => {
            prepared = intent
          },
        })
      }, (result) => {
        if (result.code === 0) {
          for (const [key, target] of edits) {
            if (session.edits.get(key) === target)
              session.edits.delete(key)
          }
        }
        // Desktop transaction failures belong to the open layout editor.
        // Cancelling it must leave previously failed module edits retryable.
        if (!moduleScope && result.code !== 0)
          return
        const intent = prepared ?? attempt ?? { widgets: draft.widgets, targets: [] }
        settleStudioDraft(this.failures, scope, result.code, { ...draft, widgets: intent.widgets }, this.config, intent.targets)
        session.retries.settled(scope, this.failures, intent)
      })
    },

    async saveStudioConfig(requested: StudioScope | 'retry' = 'full', fields?: StudioTarget[]): Promise<WriteResult> {
      const session = this.session
      if (!this.loaded || !session?.canWrite())
        return failedWrite
      const scope = requested === 'retry' ? studioRetryScope(this.failures) : requested
      if (!scope)
        return staleWrite
      if (requested === 'reset')
        this.modularReset = true
      this.applyRuntimeModularStyle()
      const draft = JSON.stringify(this.config)
      const result = await this.queueStudioWrite(async (deletedWidgetIds, value, studioBase, studioTargets, intent) => {
        const res = await post<{ value: unknown }>({
          url: '/system/moduleConfig/save',
          data: { name: `module-${STUDIO_CONFIG_MODULE_NAME}`, value, deletedWidgetIds, studioBase, studioTargets },
        })
        if (res.code === 0 && !confirmsStudioTargets(value, res.data?.value, studioTargets, intent))
          return { code: studioConflict, msg: '' }
        return res
      }, scope, requested === 'retry', fields)
      if (this.session !== session || !session.canWrite())
        return staleWrite
      return (result.code === 0 && draft !== JSON.stringify(this.config)) ? staleWrite : result
    },

    async saveCustomCode(snippets?: CustomCodeSnippet[]): Promise<WriteResult> {
      const session = this.session
      if (!session || !this.customLoaded)
        return failedWrite
      const current = () => this.session === session && session.canWrite()
      const draft = JSON.stringify({ snippets: snippets ?? this.customCode.snippets })
      const config = readCustomCodeResponse({ code: 0, data: JSON.parse(draft) })
      if (!config) {
        this.customSaveFailed = true
        return failedWrite
      }
      const moduleConfig = useModuleConfig()
      const res = await session.custom.enqueue(current, () => moduleConfig.saveToCloud(CUSTOM_CODE_MODULE_NAME, config))
      if (!current() || res.stale)
        return staleWrite
      this.customSaveFailed = res.code !== 0
      if (res.code === 0) {
        if (draft !== JSON.stringify(this.customCode))
          return staleWrite
        this.customCode = config
        this.applyRuntimeCustomCode()
      }
      return res
    },

    resetRuntimeState() {
      this.$reset()
      this.applyRuntimeModularStyle()
      if (typeof document !== 'undefined')
        applyCustomCssToDocument([], true, document)
    },
  },
})
