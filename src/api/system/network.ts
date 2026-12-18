import request from '@/utils/request/axios'
import type { NetworkConfig } from '@/utils/network/detection'

// The policy API is authenticated. Keep background failures local to the
// switcher (no global error toasts or session redirects on an aborted check).
export async function networkPolicy(token: string, signal: AbortSignal, config?: NetworkConfig) {
  const url = config ? '/system/network/save' : '/system/network/get'
  const { data } = await request.post(url, config ?? {}, { headers: { token }, signal, timeout: 6000 })
  if (data?.code !== 0)
    throw new Error('Network policy unavailable')
  return data.data as unknown
}
