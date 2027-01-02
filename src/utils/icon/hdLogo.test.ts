import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildSaveHdIconPayload,
  candidateSourceLabelKey,
  extractSiteSearchHint,
  isLikelyLanAddress,
  normalizeDiscoverCandidates,
  resolveCatalogPreviewUrl,
  resolveEffectiveVariant,
  resolveQualityBadge,
} from './hdLogo.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')

function read(path: string): string {
  return readFileSync(join(root, path), 'utf8')
}

test('extractSiteSearchHint strips noise subdomains, TLDs, and IP addresses safely', () => {
  assert.equal(extractSiteSearchHint('https://pve.home.arpa:8006/login', 'Proxmox'), 'pve')
  assert.equal(extractSiteSearchHint('https://www.github.com/Tleon-H/leon-panel', 'GitHub'), 'github')
  assert.equal(extractSiteSearchHint('https://192.168.1.10:8096/', 'Jellyfin Media'), 'Jellyfin Media')
  assert.equal(extractSiteSearchHint('http://[fe80::1]:8080/', 'Router'), 'Router')
  assert.equal(extractSiteSearchHint('', 'Immich'), 'Immich')
})

test('isLikelyLanAddress identifies private, loopback, CGNAT, local, and single-label hosts', () => {
  assert.equal(isLikelyLanAddress('http://192.168.2.10:5000'), true)
  assert.equal(isLikelyLanAddress('https://10.0.0.5'), true)
  assert.equal(isLikelyLanAddress('https://172.16.0.2'), true)
  assert.equal(isLikelyLanAddress('https://100.64.0.10'), true)
  assert.equal(isLikelyLanAddress('https://nas.local:8443'), true)
  assert.equal(isLikelyLanAddress('http://openwrt'), true)
  assert.equal(isLikelyLanAddress('https://github.com'), false)
  assert.equal(isLikelyLanAddress('https://172.32.0.1'), false)
})

test('buildSaveHdIconPayload strictly enforces allowlisted source, slug, format, and variant', () => {
  assert.deepEqual(
    buildSaveHdIconPayload({ source: 'selfhst', slug: 'proxmox', format: 'svg', variant: 'light' }),
    { source: 'selfhst', slug: 'proxmox', format: 'svg', variant: 'light' },
  )
  assert.deepEqual(
    buildSaveHdIconPayload({ source: 'dashboard-icons', slug: 'github', format: 'svg', availableFormats: ['png'] }),
    { source: 'dashboard-icons', slug: 'github', format: 'png', variant: 'default' },
  )
  assert.equal(buildSaveHdIconPayload({ source: 'selfhst', slug: '../secret', format: 'svg' }), null)
  assert.equal(buildSaveHdIconPayload({ source: 'selfhst', slug: 'https://evil.com/x.svg', format: 'svg' }), null)
  assert.equal(buildSaveHdIconPayload({ source: 'selfhst', slug: 'BadSlug', format: 'svg' }), null)
  assert.equal(buildSaveHdIconPayload({ source: 'invalid' as 'selfhst', slug: 'docker' }), null)
})

test('resolveCatalogPreviewUrl and resolveEffectiveVariant honor available light/dark variants', () => {
  const item = {
    previewUrl: 'https://cdn.example/svg/docker.svg',
    previewLightUrl: 'https://cdn.example/svg/docker-light.svg',
    previewDarkUrl: undefined,
    hasLight: true,
    hasDark: false,
  }
  assert.equal(resolveEffectiveVariant(item, 'light'), 'light')
  assert.equal(resolveEffectiveVariant(item, 'dark'), 'default')
  assert.equal(resolveCatalogPreviewUrl(item, 'light'), 'https://cdn.example/svg/docker-light.svg')
  assert.equal(resolveCatalogPreviewUrl(item, 'dark'), 'https://cdn.example/svg/docker.svg')
})

test('resolveQualityBadge and normalizeDiscoverCandidates format badges and drop malformed items', () => {
  const labels = { vector: 'SVG 矢量', blurrySuffix: '偏模糊', hd: '高清', standard: '标准', low: '低分' }
  assert.deepEqual(resolveQualityBadge({ isVector: true, quality: 'vector' }, labels), { label: 'SVG 矢量', tone: 'vector', isBlurry: false })
  assert.deepEqual(resolveQualityBadge({ isVector: false, width: 512, height: 512, quality: 'hd' }, labels), { label: '512×512', tone: 'hd', isBlurry: false })
  assert.deepEqual(resolveQualityBadge({ isVector: false, width: 32, height: 32, quality: 'low' }, labels), { label: '32×32 偏模糊', tone: 'low', isBlurry: true })

  const normalized = normalizeDiscoverCandidates([
    { kind: 'catalog', catalogSource: 'selfhst', catalogSlug: 'docker', format: 'svg', isVector: true, quality: 'vector', sourceType: 'catalog', sourceLabel: '高清库' },
    { kind: 'catalog', catalogSource: 'selfhst', catalogSlug: '../bad', format: 'svg', isVector: true, quality: 'vector', sourceType: 'catalog', sourceLabel: '高清库' },
    { kind: 'discovered', candidateId: 'abc123', previewDataUri: 'data:image/png;base64,AA==', format: 'png', width: 256, height: 256, isVector: false, quality: 'hd', sourceType: 'manifest', sourceLabel: 'Manifest' },
    { kind: 'discovered', candidateId: '', previewDataUri: 'data:image/png;base64,AA==', format: 'png', isVector: false, quality: 'hd', sourceType: 'site', sourceLabel: '网站原生' },
  ], 8)
  assert.equal(normalized.length, 2)
  assert.equal(candidateSourceLabelKey('manifest'), 'iconItem.siteIcons.sourceManifest')
  assert.equal(candidateSourceLabelKey('public_fallback'), 'iconItem.siteIcons.sourcePublicFallback')
})

test('HD logo locales stay in sync and new components avoid v-html / innerHTML', () => {
  const zh = JSON.parse(read('src/locales/zh-CN.json'))
  const en = JSON.parse(read('src/locales/en-US.json'))
  assert.deepEqual(Object.keys(zh.iconItem.hdLogo).sort(), Object.keys(en.iconItem.hdLogo).sort())
  assert.deepEqual(Object.keys(zh.iconItem.siteIcons).sort(), Object.keys(en.iconItem.siteIcons).sort())

  for (const file of [
    'src/views/home/components/EditItem/HdLogoLibraryModal.vue',
    'src/views/home/components/EditItem/SiteIconPicker.vue',
    'src/views/home/components/EditItem/IconEditor.vue',
    'src/views/home/components/EditItem/index.vue',
  ]) {
    const content = read(file)
    assert.doesNotMatch(content, /v-html|innerHTML/)
  }

  assert.match(read('src/views/home/components/EditItem/IconEditor.vue'), /data-testid="open-hd-logo-library"/)
  const iconEditor = read('src/views/home/components/EditItem/IconEditor.vue')
  const imgBlockIdx = iconEditor.indexOf('v-if="itemIconInfo.itemType === 2"')
  const imgBlockCloseIdx = iconEditor.indexOf('</div>\n        </div>', imgBlockIdx)
  const modalIdx = iconEditor.indexOf('<HdLogoLibraryModal')
  assert.ok(imgBlockIdx !== -1 && imgBlockCloseIdx !== -1 && modalIdx > imgBlockCloseIdx, 'HdLogoLibraryModal must stay mounted outside the itemType === 2 conditional block')
  assert.match(read('src/views/home/components/EditItem/SiteIconPicker.vue'), /data-testid="site-icon-candidates-panel"/)
  assert.match(read('src/api/panel/itemIcon.ts'), /\/panel\/itemIcon\/hdCatalogSearch/)
  assert.match(read('src/api/panel/itemIcon.ts'), /\/panel\/itemIcon\/saveHdIcon/)
  assert.match(read('src/api/panel/itemIcon.ts'), /\/panel\/itemIcon\/discoverSiteIcons/)
  assert.match(read('src/api/panel/itemIcon.ts'), /\/panel\/itemIcon\/saveDiscoveredIcon/)
})
