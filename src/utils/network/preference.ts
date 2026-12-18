export type NetworkMode = 'default' | 'lan' | 'auto'

export function modeKey(accountId: number | null) {
  return `leon.network.mode.${accountId ?? 'guest'}`
}

export function readMode(value: unknown, accountId: number | null): NetworkMode {
  if (value === 'auto' && accountId !== null)
    return value
  return value === 'lan' ? 'lan' : 'default'
}

// Legacy panelStorage used numeric 0 (LAN) and 1 (default). Never infer
// consent to automatic checks from a legacy value or the cloud appearance.
export function migrateNetworkMode(
  storage: { get(key: string): unknown; set(key: string, value: unknown): void },
  panel: { networkMode?: unknown; ownerUserId?: unknown },
  activeUserId: number | null,
) {
  const { networkMode, ownerUserId } = panel
  if (networkMode !== 0 && networkMode !== 1)
    return
  const owner = ownerUserId === undefined ? activeUserId : ownerUserId
  if (owner !== null && (typeof owner !== 'number' || !Number.isSafeInteger(owner) || owner <= 0))
    return
  const key = modeKey(owner)
  if (storage.get(key) == null)
    storage.set(key, networkMode === 0 ? 'lan' : 'default')
}
