import type {
  DiscoveredIconCandidate,
  HdCatalogSearchItem,
  HdIconConcreteSource,
  HdIconFormat,
  HdIconVariant,
  IconQuality,
  SaveHdIconParams,
} from '@/api/panel/itemIcon'

const NOISE_LABELS = new Set([
  'www', 'app', 'my', 'web', 'admin', 'panel', 'console', 'portal', 'hub',
  'cloud', 'api', 'm', 'dev', 'prod', 'stage', 'test', 'srv', 'server',
  'host', 'node', 'nas', 'home', 'lan',
])

const IGNORED_TLDS = new Set([
  'com', 'net', 'org', 'io', 'cn', 'co', 'uk', 'de', 'jp', 'fr', 'me', 'tv',
  'cc', 'app', 'dev', 'ai', 'cloud', 'site', 'top', 'xyz', 'info', 'local',
  'lan', 'internal', 'home', 'arpa', 'localdomain', 'intranet', 'corp', 'private',
])

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/

export interface QualityBadgeInfo {
  label: string
  tone: 'vector' | 'hd' | 'standard' | 'low'
  isBlurry: boolean
}

export function isLikelyLanAddress(rawUrl?: string | null): boolean {
  const trimmed = (rawUrl ?? '').trim()
  if (!trimmed)
    return false
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/\//, '')}`)
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
    if (!host)
      return false
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.internal') || host.endsWith('.home.arpa'))
      return true
    if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host) || host === '::1')
      return true
    const m172 = host.match(/^172\.(\d+)\./)
    if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31)
      return true
    const m100 = host.match(/^100\.(\d+)\./)
    if (m100 && Number(m100[1]) >= 64 && Number(m100[1]) <= 127)
      return true
    if (!host.includes('.') && !/^\d+$/.test(host))
      return true
    return false
  }
  catch {
    return false
  }
}

export function extractSiteSearchHint(rawUrl?: string | null, title?: string | null): string {
  const cleanTitle = (title ?? '').trim()
  const trimmed = (rawUrl ?? '').trim()
  if (trimmed) {
    try {
      const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/\//, '')}`)
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
      const isIPv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
      const isIPv6 = host.includes(':')
      if (host && !isIPv4 && !isIPv6) {
        const labels = host.split('.').filter(Boolean)
        const kept = labels.filter((label, idx) => {
          if (idx === labels.length - 1 && IGNORED_TLDS.has(label))
            return false
          if (idx === labels.length - 2 && labels.length >= 3 && IGNORED_TLDS.has(label) && label.length <= 3)
            return false
          if (labels.length > 1 && NOISE_LABELS.has(label))
            return false
          return true
        })
        if (kept.length > 0)
          return kept[0]
      }
    }
    catch {
      // fall through to title
    }
  }
  return cleanTitle
}

export function resolveEffectiveVariant(
  item: Pick<HdCatalogSearchItem, 'hasLight' | 'hasDark'>,
  requested: HdIconVariant,
): HdIconVariant {
  if (requested === 'light' && item.hasLight)
    return 'light'
  if (requested === 'dark' && item.hasDark)
    return 'dark'
  return 'default'
}

export function resolveCatalogPreviewUrl(
  item: Pick<HdCatalogSearchItem, 'previewUrl' | 'previewLightUrl' | 'previewDarkUrl' | 'hasLight' | 'hasDark'>,
  variant: HdIconVariant = 'default',
): string {
  if (variant === 'light' && item.hasLight && item.previewLightUrl)
    return item.previewLightUrl
  if (variant === 'dark' && item.hasDark && item.previewDarkUrl)
    return item.previewDarkUrl
  return item.previewUrl
}

export function buildSaveHdIconPayload(params: {
  source: HdIconConcreteSource
  slug: string
  format?: HdIconFormat
  variant?: HdIconVariant
  availableFormats?: HdIconFormat[]
}): SaveHdIconParams | null {
  const source = params.source
  if (source !== 'selfhst' && source !== 'dashboard-icons')
    return null
  const slug = params.slug.trim()
  if (!SLUG_RE.test(slug))
    return null
  const allowedFormats: HdIconFormat[] = ['svg', 'webp', 'png']
  let format: HdIconFormat = params.format || 'svg'
  if (!allowedFormats.includes(format)) {
    format = 'svg'
  }
  else if (params.availableFormats && params.availableFormats.length > 0 && !params.availableFormats.includes(format)) {
    format = params.availableFormats[0]
  }
  const variant: HdIconVariant = (params.variant === 'light' || params.variant === 'dark') ? params.variant : 'default'
  return { source, slug, format, variant }
}

export function resolveQualityBadge(
  candidate: Pick<DiscoveredIconCandidate, 'isVector' | 'width' | 'height' | 'quality'>,
  labels: { vector: string; blurrySuffix: string; hd: string; standard: string; low: string },
): QualityBadgeInfo {
  if (candidate.isVector || candidate.quality === 'vector') {
    return { label: labels.vector, tone: 'vector', isBlurry: false }
  }
  const w = candidate.width || 0
  const h = candidate.height || 0
  const tone: IconQuality = candidate.quality === 'hd' ? 'hd' : (candidate.quality === 'standard' ? 'standard' : 'low')
  if (w > 0 && h > 0) {
    const dim = `${w}×${h}`
    if (tone === 'low')
      return { label: `${dim} ${labels.blurrySuffix}`, tone: 'low', isBlurry: true }
    return { label: dim, tone, isBlurry: false }
  }
  if (tone === 'hd')
    return { label: labels.hd, tone: 'hd', isBlurry: false }
  if (tone === 'standard')
    return { label: labels.standard, tone: 'standard', isBlurry: false }
  return { label: labels.low, tone: 'low', isBlurry: true }
}

export function normalizeDiscoverCandidates(raw: DiscoveredIconCandidate[] | null | undefined, max = 8): DiscoveredIconCandidate[] {
  if (!Array.isArray(raw))
    return []
  return raw
    .filter((item) => {
      if (!item)
        return false
      if (item.kind === 'catalog')
        return Boolean(item.catalogSource && item.catalogSlug && SLUG_RE.test(item.catalogSlug))
      return Boolean(item.candidateId && (item.previewDataUri || item.previewUrl))
    })
    .slice(0, max)
}

export function candidateSourceLabelKey(sourceType: DiscoveredIconCandidate['sourceType']): string {
  switch (sourceType) {
    case 'catalog':
      return 'iconItem.siteIcons.sourceCatalog'
    case 'manifest':
      return 'iconItem.siteIcons.sourceManifest'
    case 'site':
      return 'iconItem.siteIcons.sourceSite'
    case 'root':
      return 'iconItem.siteIcons.sourceRoot'
    case 'public_fallback':
      return 'iconItem.siteIcons.sourcePublicFallback'
    default:
      return 'iconItem.siteIcons.sourceSite'
  }
}

export function candidateUniqueKey(item: DiscoveredIconCandidate, idx: number): string {
  if (item.kind === 'catalog')
    return `cat:${item.catalogSource}:${item.catalogSlug}:${idx}`
  return `disc:${item.candidateId || idx}`
}
