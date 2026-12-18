import { getBrowserLocalStorage, ss } from '../../../utils/storage/local'

export type Theme = 'light' | 'dark' | 'auto' | 'schedule'

export type Language = 'zh-CN' | 'en-US'

export interface AppState {
  siderCollapsed: boolean
  theme: Theme
  language: Language
}

const fieldKeys: Record<keyof AppState, string> = {
  theme: 'appSetting',
  language: 'appSetting.language',
  siderCollapsed: 'appSetting.siderCollapsed',
}

export function defaultSetting(): AppState {
  const lan = (navigator.language).toLowerCase()
  let language: Language = 'en-US'
  if (lan.includes('zh'))
    language = 'zh-CN'

  return { siderCollapsed: false, theme: 'auto', language }
}

function readSetting(): AppState | undefined {
  const snapshot = ss.read(fieldKeys.theme)
  if (!snapshot)
    return
  const setting: AppState = { ...defaultSetting(), ...snapshot.value }
  if (setting.theme !== 'light' && setting.theme !== 'dark' && setting.theme !== 'schedule')
    setting.theme = 'auto'

  // 旧版本把所有字段放在 appSetting。独立保存过的字段优先，未改过的沿用旧值。
  const language = ss.get(fieldKeys.language)
  const collapsed = ss.get(fieldKeys.siderCollapsed)
  if (language === 'zh-CN' || language === 'en-US')
    setting.language = language
  if (typeof collapsed === 'boolean')
    setting.siderCollapsed = collapsed
  return setting
}

export function getLocalSetting(): AppState {
  return readSetting() ?? defaultSetting()
}

export function updateSetting<K extends keyof AppState>(state: AppState, key: K, value: AppState[K]) {
  state[key] = value
  // localStorage 的读改写跨标签页不具备原子性。只有主题操作能写首屏读取的 appSetting。
  if (key === 'theme') {
    const latest = readSetting()
    if (latest)
      ss.set(fieldKeys.theme, { ...latest, theme: value })
  }
  else {
    ss.set(fieldKeys[key], value)
  }
}

export function syncThemeAcrossTabs(state: Pick<AppState, 'theme'>) {
  function onStorage(event: StorageEvent) {
    if (event.key !== fieldKeys.theme && event.key !== null)
      return
    if (!event.storageArea || event.storageArea !== getBrowserLocalStorage())
      return

    // 事件可能排队。读取当前值，删除或 clear 后回到跟随系统，不写回。
    const latest = readSetting()
    if (latest)
      state.theme = latest.theme
  }

  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}

export function removeLocalState() {
  ss.remove(fieldKeys.language)
  ss.remove(fieldKeys.siderCollapsed)
  ss.remove(fieldKeys.theme)
}
