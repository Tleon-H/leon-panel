export interface VPSNode {
  name: string
  online: boolean | null
  reported: string | null
  cpu: number | null
  memory: number | null
  disk: number | null
  load: number | null
  in: number | null
  out: number | null
  expires: string | null
  expiry: '' | 'soon' | 'expired'
  autoRenew: boolean
}

export interface Overview {
  url: string
  updated: string | null
  unavailable: boolean
  nodes: VPSNode[]
}

export function summary(nodes: VPSNode[]) {
  const online = nodes.filter(node => node.online === true).length
  return {
    online,
    total: nodes.length,
    issues: nodes.length - online,
    soon: nodes.filter(node => node.expiry === 'soon').length,
    expired: nodes.filter(node => node.expiry === 'expired').length,
  }
}

export function safeOrigin(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password && url.href === `${url.origin}/`)
      return url.origin
  }
  catch {}
  return undefined
}

export function rate(bytes: number | null) {
  if (bytes === null || bytes < 0)
    return '—'
  if (bytes >= 1048576)
    return `${(bytes / 1048576).toFixed(1)} MiB/s`
  if (bytes >= 1024)
    return `${Math.round(bytes / 1024)} KiB/s`
  return `${bytes} B/s`
}
