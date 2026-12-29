import { getBrowserLocalStorage } from '../../../utils/storage/local'

export const textSizes = ['standard', 'larger', 'large'] as const
export type TextSize = typeof textSizes[number]
const key = 'appSetting.textSize'

// This is a device preference shared by accounts on the same origin. Reading
// unknown or unavailable storage must never migrate it or touch appSetting.
export function readTextSize(): TextSize {
  try {
    const value = getBrowserLocalStorage()?.getItem(key)
    if (value === 'larger' || value === 'large')
      return value
  }
  catch {}
  return 'standard'
}

export function saveTextSize(value: TextSize) {
  try {
    const storage = getBrowserLocalStorage()
    if (!storage)
      return false
    storage.setItem(key, value)
    return true
  }
  catch {
    return false
  }
}

export function syncTextSize(update: (value: TextSize) => void) {
  function onStorage(event: StorageEvent) {
    if ((event.key === key || event.key === null) && event.storageArea && event.storageArea === getBrowserLocalStorage())
      update(readTextSize())
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}
