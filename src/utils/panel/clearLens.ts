export type LensKind = 'card' | 'meter' | 'pill' | 'search' | 'tools'

// feDisplacementMap channels are signed fractions of scale. Only geometry
// goes into this texture. The browser composites the live backdrop itself.
export const LENS_SCALE = 44

// CSS.supports only checks the syntax. Keep CSS glass active even while
// waiting for a texture, and when a browser ignores the SVG filter entirely.
export function canUseLens() {
  return Boolean(window.IntersectionObserver && window.ResizeObserver && window.MutationObserver
    && window.SVGFEDisplacementMapElement && window.SVGFEImageElement
    && window.CSS?.supports?.('backdrop-filter', 'url(#lens)')
    && window.CSS.supports('selector(:has(> span))'))
}

export async function loadLens(width: number, height: number, radius: number, kind: LensKind, phone: boolean) {
  try {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx)
      return
    const pixels = ctx.createImageData(width, height)
    fillLens(pixels.data, width, height, radius, kind, phone)
    ctx.putImageData(pixels, 0, 0)
    const url = canvas.toDataURL()
    if (!url.startsWith('data:image/png;base64,'))
      return
    // A document policy can block data: images without firing feImage.onerror.
    const image = new Image()
    image.src = url
    await image.decode()
    if (image.naturalWidth === width && image.naturalHeight === height)
      return url
  }
  catch {
    // The canvas, encoder or image decoder may be unavailable.
    return undefined
  }
}

export function fillLens(data: Uint8ClampedArray, width: number, height: number, radius: number, kind: LensKind, phone: boolean) {
  const hw = width / 2
  const hh = height / 2
  const capsule = kind !== 'card' && kind !== 'meter'
  const r = Math.min(hw, hh, capsule ? Infinity : radius)
  const meter = kind === 'meter'
  const shoulder = capsule ? Math.max(1, r * 0.4) : meter ? (phone ? 9.3 : 11.4) : (phone ? 10.6 : 12.2)
  const strength = capsule ? r * (kind === 'pill' ? 0.23 : 0.355) : meter ? (phone ? 7.7 : 10.1) : (phone ? 8.25 : 9.85)
  const exponent = capsule ? 2.1 : meter ? 2.28 : 2.3
  const scale = 255 / LENS_SCALE
  for (let y = 0; y < height; y++) {
    const b = y + 0.5 - hh
    const qy = Math.abs(b) - hh + r
    const ey = Math.max(0, qy)
    for (let x = 0; x < width; x++) {
      const a = x + 0.5 - hw
      const qx = Math.abs(a) - hw + r
      const ex = Math.max(0, qx)
      const length = Math.sqrt(ex * ex + ey * ey)
      // Signed distance to a round rect and its outward unit normal.
      const d = Math.max(0, r - length - Math.min(0, Math.max(qx, qy)))
      const nx = Math.sign(a) * (length ? ex / length : Number(qx > qy))
      const ny = Math.sign(b) * (length ? ey / length : Number(qy >= qx))
      const edge = Math.max(0, 1 - d / shoulder) ** exponent
      const falloff = Math.exp(-d * d / 289)
      const diagonal = nx * ny * 2
      const shift = (strength * edge + 1.2 * falloff) * (capsule ? 1 : 1 - 0.39 * diagonal * diagonal)
      const dx = nx * shift + (capsule ? 9 * a / width * falloff : a * (0.015 + 0.05 * falloff))
      const dy = ny * shift + (capsule ? 7 * b / height * falloff : b * (0.03 + 0.063 * falloff))
      const i = (y * width + x) * 4
      data[i] = 127.5 - dx * scale
      data[i + 1] = 127.5 - dy * scale
      // Blue stores the intensity of the edge reflection. A diagonal key
      // light and weaker return highlight roll off as the normal turns.
      if (d < 9) {
        const light = -0.656 * nx - 0.755 * ny
        const hi = Math.max(0, light)
        const lo = Math.max(0, -light)
        const edgeLight = Math.exp(-(((d - 0.48) / 0.56) ** 2))
        const inset = Math.exp(-(((d - 1.07) / 1.28) ** 2))
        const corner = Math.exp(-((d / 3.8) ** 2))
        const tip = Math.exp(-(((a / width + 0.42) / 0.2) ** 2))
        const reflection = edgeLight * (0.05 + 0.3 * hi * hi + 0.14 * lo ** 3 + 0.25 * tip * hi)
          + inset * (0.25 * hi ** 6 + 0.21 * lo ** 7)
          + corner * (0.36 * hi ** 24 + 0.23 * lo ** 26)
        data[i + 2] = 255 * reflection
      }
      data[i + 3] = 255
    }
  }
}
