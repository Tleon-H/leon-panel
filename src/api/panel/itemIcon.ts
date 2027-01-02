import { post } from '@/utils/request'

export type HdIconSource = 'all' | 'selfhst' | 'dashboard-icons'
export type HdIconConcreteSource = 'selfhst' | 'dashboard-icons'
export type HdIconFormat = 'svg' | 'webp' | 'png'
export type HdIconVariant = 'default' | 'light' | 'dark'
export type IconQuality = 'vector' | 'hd' | 'standard' | 'low'

export interface HdCatalogSearchParams {
  q?: string
  url?: string
  source?: HdIconSource
  limit?: number
}

export interface HdCatalogSearchItem {
  source: HdIconConcreteSource
  slug: string
  name: string
  tags?: string[]
  aliases?: string[]
  availableFormats: HdIconFormat[]
  preferredFormat: HdIconFormat
  hasLight: boolean
  hasDark: boolean
  previewUrl: string
  previewLightUrl?: string
  previewDarkUrl?: string
  matchedBy: string
  score: number
}

export interface HdCatalogSearchResp {
  items: HdCatalogSearchItem[]
  total: number
  warnings?: string[]
  degraded: boolean
  hints?: string[]
}

export interface SaveHdIconParams {
  source: HdIconConcreteSource
  slug: string
  format: HdIconFormat
  variant?: HdIconVariant
}

export interface SaveIconResp {
  iconUrl: string
  format: string
  width?: number
  height?: number
  isVector: boolean
  quality: IconQuality
}

export interface DiscoverSiteIconsParams {
  url: string
  title?: string
  allowInsecureTls?: boolean
  usePublicFallback?: boolean
  limit?: number
}

export interface DiscoveredIconCandidate {
  kind: 'discovered' | 'catalog'
  candidateId?: string
  previewDataUri?: string
  previewUrl?: string
  format: string
  width?: number
  height?: number
  isVector: boolean
  quality: IconQuality
  sourceType: 'catalog' | 'manifest' | 'site' | 'root' | 'public_fallback'
  sourceLabel: string
  catalogSource?: HdIconConcreteSource
  catalogSlug?: string
  catalogName?: string
  availableFormats?: HdIconFormat[]
  hasLight?: boolean
  hasDark?: boolean
}

export interface DiscoverSiteIconsResp {
  pageTitle?: string
  host: string
  candidates: DiscoveredIconCandidate[]
  warnings?: string[]
  publicFallbackSkipped?: boolean
  tlsVerificationFailed?: boolean
}

export function addMultiple<T>(req: Panel.ItemInfo[]) {
  return post<T>({
    url: '/panel/itemIcon/addMultiple',
    data: req,
  })
}

export function edit<T>(req: Panel.ItemInfo) {
  return post<T>({
    url: '/panel/itemIcon/edit',
    data: req,
  })
}

export function getListByGroupId<T>(itemIconGroupId: number | undefined) {
  return post<T>({
    url: '/panel/itemIcon/getListByGroupId',
    data: { itemIconGroupId },
  })
}

export function deletes<T>(ids: number[]) {
  return post<T>({
    url: '/panel/itemIcon/deletes',
    data: { ids },
  })
}

export function saveSort<T>(data: Panel.ItemIconSortRequest) {
  return post<T>({
    url: '/panel/itemIcon/saveSort',
    data,
  })
}

export function getSiteFavicon<T>(url: string) {
  return post<T>({
    url: '/panel/itemIcon/getSiteFavicon',
    data: { url },
  })
}

export function hdCatalogSearch<T = HdCatalogSearchResp>(params: HdCatalogSearchParams) {
  return post<T>({
    url: '/panel/itemIcon/hdCatalogSearch',
    data: params,
  })
}

export function saveHdIcon<T = SaveIconResp>(params: SaveHdIconParams) {
  return post<T>({
    url: '/panel/itemIcon/saveHdIcon',
    data: params,
  })
}

export function discoverSiteIcons<T = DiscoverSiteIconsResp>(params: DiscoverSiteIconsParams) {
  return post<T>({
    url: '/panel/itemIcon/discoverSiteIcons',
    data: params,
  })
}

export function saveDiscoveredIcon<T = SaveIconResp>(candidateId: string) {
  return post<T>({
    url: '/panel/itemIcon/saveDiscoveredIcon',
    data: { candidateId },
  })
}
