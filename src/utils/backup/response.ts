export function isZipContentType(value: string | undefined): boolean {
  return (value ?? '').split(';', 1)[0].trim().toLowerCase() === 'application/zip'
}

export async function readBackupFailure(blob: Blob): Promise<string> {
  const text = (await blob.slice(0, 2048).text()).slice(0, 500)
  try {
    const body = JSON.parse(text) as { msg?: unknown }
    if (typeof body.msg === 'string' && body.msg.trim() !== '')
      return body.msg.slice(0, 300)
  }
  catch {
    // 内容不是一段短的错误说明时，不把压缩包内容显示出来。
  }
  return '备份导出失败'
}

// Evaluate the page and the actual API endpoint, including reverse proxies.
// A loopback host is allowed for local administration without a certificate.
export function secureBackupTransport(page: string, apiBase: string): boolean {
  try {
    return [new URL(page), new URL(apiBase, page)].every(({ protocol, hostname }) =>
      protocol === 'https:' || (protocol === 'http:' && (
        hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname)
      )))
  }
  catch {
    return false
  }
}
