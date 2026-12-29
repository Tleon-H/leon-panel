import type { NetworkMode } from './preference'

export interface NetworkConfig {
  trustedOrigin: string
  endpoint: string
  marker: string
}

export type NetworkStatus = 'manual' | 'checking' | 'origin' | 'verified' | 'unconfigured' | 'blocked' | 'mismatch' | 'unavailable' | 'timeout' | 'expired'

export const recheckMs = 60_000
const timeoutMs = 4000

function networkURL(raw: string, origin: boolean) {
  if (raw.length > 512 || /[\\?#@\s]/.test(raw) || !/^https?:\/\/[^/]+/i.test(raw))
    return null
  if (origin && !/^https?:\/\/[^/]+\/?$/i.test(raw))
    return null
  try {
    const url = new URL(raw)
    if (url.port === '0' || !url.hostname || url.username || url.password)
      return null
    return (origin || url.protocol === 'https:') ? url : null
  }
  catch {
    return null
  }
}

export function parseNetworkConfig(raw: unknown): NetworkConfig | null {
  if (!raw || typeof raw !== 'object')
    return null
  const { trustedOrigin, endpoint, marker } = raw as NetworkConfig
  if (typeof trustedOrigin !== 'string' || typeof endpoint !== 'string' || typeof marker !== 'string')
    return null
  const panel = networkURL(trustedOrigin, true)
  const probe = networkURL(endpoint, false)
  if ((trustedOrigin && !panel) || (endpoint && !probe))
    return null
  if (endpoint ? !/^[A-Za-z0-9_-]{12,96}$/.test(marker) : marker !== '')
    return null
  return { trustedOrigin: panel?.origin ?? '', endpoint: probe?.href ?? '', marker }
}

interface Environment {
  origin: string
  secure: boolean
  sessionCurrent(): boolean
  loadConfig(signal: AbortSignal): Promise<unknown>
  request: typeof fetch
  publish(status: NetworkStatus, lan: boolean): void
}

async function detect(env: Environment, signal: AbortSignal, deadline: number): Promise<NetworkStatus> {
  const policy = parseNetworkConfig(await env.loadConfig(signal))
  if (!policy || signal.aborted || !env.sessionCurrent())
    return 'unavailable'
  if (Date.now() >= deadline)
    return 'timeout'
  if (policy.trustedOrigin && policy.trustedOrigin === env.origin)
    return 'origin'
  if (!policy.endpoint)
    return 'unconfigured'

  // A different path or port on the public panel host is not a LAN witness.
  const host = (url: string) => new URL(url).hostname.replace(/\.+$/, '')
  if (!env.secure || host(policy.endpoint) === host(env.origin))
    return 'blocked'

  // Never use the panel's authenticated HTTP client for the external request.
  const response = await env.request(policy.endpoint, {
    method: 'GET',
    signal,
    mode: 'cors',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  })
  if (response.type !== 'cors' || response.redirected || response.url !== policy.endpoint
    || response.status !== 204 || response.headers.get('X-Leon-Network') !== policy.marker)
    return 'mismatch'
  return 'verified'
}

// Each check owns one controller, including its policy lookup. A new mode,
// session or network event synchronously revokes the old positive result.
export function createNetworkSelector(env: Environment) {
  let current: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let validUntil = 0
  let mode: NetworkMode = 'default'

  function selectedLan() {
    return mode === 'lan' || (mode === 'auto' && validUntil > 0)
  }

  function publish(status: NetworkStatus) {
    env.publish(status, selectedLan())
  }

  // A delayed timer must never extend a positive check. Invalidate the
  // selection and its displayed result together, even if the clock rolls back.
  function expire() {
    if (validUntil && Date.now() >= validUntil) {
      validUntil = 0
      publish('expired')
    }
  }

  function reset(next: NetworkMode) {
    clearTimeout(timer)
    current?.abort()
    current = undefined
    validUntil = 0
    mode = next
    publish('manual')
  }

  async function refresh(next: NetworkMode, signedIn: boolean) {
    reset(next)
    if (next !== 'auto' || !signedIn)
      return

    const check = new AbortController()
    const deadline = Date.now() + timeoutMs
    current = check
    publish('checking')
    timer = setTimeout(() => {
      if (current !== check || !env.sessionCurrent())
        return
      current = undefined
      check.abort()
      publish('timeout')
    }, timeoutMs)
    const result = await detect(env, check.signal, deadline).catch(() => 'unavailable' as const)
    if (current !== check || !env.sessionCurrent())
      return
    clearTimeout(timer)
    current = undefined
    // Background throttling or sleep can delay the timeout callback.
    if (Date.now() >= deadline) {
      publish('timeout')
      return
    }
    if (result === 'origin' || result === 'verified')
      validUntil = Date.now() + recheckMs
    publish(result)
  }

  function preferLan() {
    expire()
    return selectedLan()
  }

  return { refresh, reset, expire, preferLan }
}
