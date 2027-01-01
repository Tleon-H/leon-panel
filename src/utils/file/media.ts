// Persistent state and exports keep the original string. Only local image
// candidates enter the authenticated reader, which has a fixed destination.
export function localMediaPath(src: string, origin: string): string | null {
  if (!src.trim() || src.includes('\\'))
    return null
  try {
    const url = new URL(src, origin)
    if (url.origin !== origin || !/^https?:$/.test(url.protocol) || url.username || url.password)
      return null
    if (/^\/(?:assets|api|custom)(?:\/|$)|^\/(?:favicon(?:-black)?\.(?:svg|ico)|apple-touch-icon\.png|pwa-\d+x\d+\.png)$/.test(url.pathname))
      return null
    return url.pathname
  }
  catch {
    return null
  }
}

export async function readMedia(path: string, token: string | null, signal: AbortSignal): Promise<Blob | null> {
  const response = await fetch('/api/file/media', {
    method: 'POST',
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    headers: token ? { token } : {},
    body: path,
    signal,
  })
  if (response.status === 204)
    return null // Custom resource outside the configured upload routes.
  const type = (response.headers.get('Content-Type') || '').split(';')[0].toLowerCase().trim()
  if (response.status !== 200 || !/^image\/(?:jpeg|png|gif|webp|avif|bmp|apng|x-icon|svg\+xml)$/.test(type))
    throw new Error('Image unavailable')
  return (await response.blob()).slice(0, undefined, type)
}

// A same-origin blob: SVG opened in its own window would lose the server's
// sandbox. Use a data: image (opaque origin) for SVG, also in previews.
export function svgDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}
