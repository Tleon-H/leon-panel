import service from '@/utils/request/axios'
import { post } from '@/utils/request'
import { useAuthStore } from '@/store'
import { buildRestoreForm } from '@/utils/backup/restore'
import { isZipContentType, readBackupFailure, secureBackupTransport } from '@/utils/backup/response'

export function canVerifyBackupPassword() {
  return secureBackupTransport(window.location.href, service.defaults.baseURL || '/api')
}

export async function verifyBackup(password?: string) {
  if (password !== undefined && !canVerifyBackupPassword())
    throw new Error('请使用 HTTPS 或本机回环地址确认密码。')
  const result = await post<{ recent: boolean }>({
    url: '/backup/verification',
    data: password === undefined ? {} : { password },
  })
  if (result.code !== 0 || typeof result.data?.recent !== 'boolean')
    throw new Error(result.msg || '身份确认服务暂不可用。')
  return result.data.recent
}

export async function downloadBackup() {
  const token = useAuthStore().token
  const response = await service.post('/backup/export', {}, {
    responseType: 'blob',
    timeout: 120000,
    headers: {
      token: token ?? '',
    },
  })
  const headerType = String(response.headers?.['content-type'] ?? '')
  const blob = response.data as Blob
  if (!isZipContentType(headerType || blob.type))
    throw new Error(await readBackupFailure(blob))

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `leon-panel-backup-${stamp}.zip`
  try {
    document.body.appendChild(link)
    link.click()
  }
  finally {
    link.remove()
    URL.revokeObjectURL(url)
  }
}

export class RestoreStatusUnknown extends Error {}

export async function restoreBackup(file: File) {
  const result = await post<{ restored: boolean; sessionCleanupPending: boolean; fileCleanupPending: boolean; settingsCleanupPending?: boolean }>({
    url: '/backup/restore',
    data: buildRestoreForm(file),
  }).catch(() => {
    // The request may have committed before the connection closed.
    throw new RestoreStatusUnknown()
  })
  if (typeof result.code !== 'number')
    throw new RestoreStatusUnknown()
  if (result.code !== 0)
    throw new Error(result.msg || '恢复失败')
  if (result.data?.restored !== true)
    throw new RestoreStatusUnknown()
  return result.data
}
