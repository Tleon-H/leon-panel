<script setup lang="ts">
import { NAlert, NButton, NSpin, NSwitch, NTooltip, useMessage } from 'naive-ui'
import { computed, nextTick, ref } from 'vue'
import {
  type DiscoveredIconCandidate,
  discoverSiteIcons,
  saveDiscoveredIcon,
  saveHdIcon,
} from '@/api/panel/itemIcon'
import { SvgIcon } from '@/components/common'
import { t } from '@/locales'
import {
  buildSaveHdIconPayload,
  candidateSourceLabelKey,
  candidateUniqueKey,
  extractSiteSearchHint,
  normalizeDiscoverCandidates,
  resolveQualityBadge,
} from '@/utils/icon/hdLogo'

const props = withDefaults(defineProps<{
  visible: boolean
  targetUrl: string
  siteTitle?: string
}>(), {
  siteTitle: '',
})

const emit = defineEmits<{
  (e: 'update:visible', visible: boolean): void
  (e: 'select', iconUrl: string): void
  (e: 'openHdLibrary', initialQuery: string): void
}>()

const ms = useMessage()
const panelEl = ref<HTMLElement | null>(null)
const allowInsecureTls = ref(false)
const usePublicFallback = ref(false)
const loading = ref(false)
const applyingKey = ref('')
const candidates = ref<DiscoveredIconCandidate[]>([])
const warnings = ref<string[]>([])
const pageTitle = ref('')
const failedKeys = ref<Record<string, boolean>>({})
const lastError = ref('')
const tlsFailed = ref(false)

let requestSerial = 0

const qualityLabels = computed(() => ({
  vector: t('iconItem.siteIcons.qualityVector'),
  blurrySuffix: t('iconItem.siteIcons.blurrySuffix'),
  hd: t('iconItem.siteIcons.qualityHd'),
  standard: t('iconItem.siteIcons.qualityStandard'),
  low: t('iconItem.siteIcons.qualityLow'),
}))

function badgeFor(item: DiscoveredIconCandidate) {
  return resolveQualityBadge(item, qualityLabels.value)
}

function previewSrc(item: DiscoveredIconCandidate): string {
  return item.previewDataUri || item.previewUrl || ''
}

function displayTitle(item: DiscoveredIconCandidate): string {
  if (item.kind === 'catalog')
    return item.catalogName || item.catalogSlug || ''
  return item.format.toUpperCase()
}

function markFailed(key: string) {
  failedKeys.value = { ...failedKeys.value, [key]: true }
}

async function discover(overrideUrl?: string) {
  const url = (overrideUrl ?? props.targetUrl ?? '').trim()
  if (!url)
    return
  const serial = ++requestSerial
  loading.value = true
  lastError.value = ''
  tlsFailed.value = false
  failedKeys.value = {}
  emit('update:visible', true)
  try {
    const { code, data, msg } = await discoverSiteIcons({
      url,
      title: (props.siteTitle || '').trim() || undefined,
      allowInsecureTls: allowInsecureTls.value,
      usePublicFallback: usePublicFallback.value,
      limit: 8,
    })
    if (serial !== requestSerial)
      return
    if (code === 0 && data) {
      candidates.value = normalizeDiscoverCandidates(data.candidates, 8)
      warnings.value = Array.isArray(data.warnings) ? data.warnings : []
      pageTitle.value = data.pageTitle || ''
      tlsFailed.value = Boolean(data.tlsVerificationFailed)
    }
    else {
      candidates.value = []
      warnings.value = []
      lastError.value = msg || t('iconItem.geticonFail')
    }
  }
  catch {
    if (serial !== requestSerial)
      return
    candidates.value = []
    warnings.value = []
    lastError.value = t('common.networkError')
  }
  finally {
    if (serial === requestSerial) {
      loading.value = false
      nextTick(() => {
        panelEl.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      })
    }
  }
}

async function applyCandidate(item: DiscoveredIconCandidate, idx: number) {
  const key = candidateUniqueKey(item, idx)
  if (applyingKey.value)
    return
  applyingKey.value = key
  try {
    if (item.kind === 'catalog' && item.catalogSource && item.catalogSlug) {
      const payload = buildSaveHdIconPayload({
        source: item.catalogSource,
        slug: item.catalogSlug,
        format: (item.format === 'svg' || item.format === 'webp' || item.format === 'png') ? item.format : 'svg',
        availableFormats: item.availableFormats,
      })
      if (!payload) {
        ms.error(t('iconItem.siteIcons.applyFail'))
        return
      }
      const { code, data, msg } = await saveHdIcon(payload)
      if (code === 0 && data?.iconUrl) {
        ms.success(t('iconItem.siteIcons.appliedSuccess'))
        emit('select', data.iconUrl)
      }
      else {
        ms.error(msg ? `${t('iconItem.siteIcons.applyFail')}：${msg}` : t('iconItem.siteIcons.applyFail'))
      }
      return
    }

    if (!item.candidateId) {
      ms.error(t('iconItem.siteIcons.applyFail'))
      return
    }
    const { code, data, msg } = await saveDiscoveredIcon(item.candidateId)
    if (code === 0 && data?.iconUrl) {
      ms.success(t('iconItem.siteIcons.appliedSuccess'))
      emit('select', data.iconUrl)
    }
    else {
      ms.error(msg ? `${t('iconItem.siteIcons.applyFail')}：${msg}` : t('iconItem.siteIcons.applyFail'))
    }
  }
  catch {
    ms.error(t('iconItem.siteIcons.applyFail'))
  }
  finally {
    applyingKey.value = ''
  }
}

function handleToggleChange() {
  if (props.visible && props.targetUrl.trim())
    discover()
}

function openHdLibraryFromHint() {
  const hint = extractSiteSearchHint(props.targetUrl, pageTitle.value || props.siteTitle)
  emit('openHdLibrary', hint)
}

defineExpose({
  discover,
})
</script>

<template>
  <div v-if="visible" ref="panelEl" class="sip-panel" data-testid="site-icon-candidates-panel">
    <div class="sip-header">
      <div class="sip-title-wrap">
        <SvgIcon icon="lucide:sparkles" class="text-[14px] sip-accent" />
        <span class="sip-title">{{ t('iconItem.siteIcons.panelTitle') }}</span>
      </div>
      <div class="sip-header-actions">
        <NButton size="tiny" quaternary :disabled="!targetUrl.trim() || loading" @click="discover()">
          <template #icon>
            <SvgIcon icon="lucide:refresh-cw" />
          </template>
          {{ t('iconItem.siteIcons.refresh') }}
        </NButton>
        <NButton size="tiny" quaternary @click="emit('update:visible', false)">
          {{ t('iconItem.siteIcons.close') }}
        </NButton>
      </div>
    </div>

    <div class="sip-options">
      <NTooltip trigger="hover">
        <template #trigger>
          <label class="sip-toggle">
            <NSwitch
              v-model:value="allowInsecureTls"
              size="small"
              data-testid="toggle-allow-insecure-tls"
              @update:value="handleToggleChange"
            />
            <span>{{ t('iconItem.siteIcons.allowInsecureTls') }}</span>
          </label>
        </template>
        {{ t('iconItem.siteIcons.allowInsecureTlsTip') }}
      </NTooltip>

      <NTooltip trigger="hover">
        <template #trigger>
          <label class="sip-toggle">
            <NSwitch
              v-model:value="usePublicFallback"
              size="small"
              data-testid="toggle-public-fallback"
              @update:value="handleToggleChange"
            />
            <span>{{ t('iconItem.siteIcons.usePublicFallback') }}</span>
          </label>
        </template>
        {{ t('iconItem.siteIcons.usePublicFallbackTip') }}
      </NTooltip>
    </div>

    <NAlert
      v-if="warnings.length > 0"
      :type="tlsFailed ? 'warning' : 'info'"
      :bordered="false"
      class="sip-alert"
    >
      {{ warnings[0] }}
    </NAlert>

    <div v-if="loading" class="sip-state">
      <NSpin size="small" />
      <span>{{ t('iconItem.siteIcons.probing') }}</span>
    </div>

    <div v-else-if="candidates.length === 0" class="sip-empty">
      <div class="sip-empty-title">
        {{ lastError || t('iconItem.siteIcons.empty') }}
      </div>
      <div class="sip-empty-hint">
        {{ t('iconItem.siteIcons.emptyHint') }}
      </div>
      <NButton
        size="tiny"
        type="primary"
        secondary
        data-testid="site-icon-open-hd-library"
        @click="openHdLibraryFromHint"
      >
        <template #icon>
          <SvgIcon icon="lucide:sparkles" />
        </template>
        {{ t('iconItem.siteIcons.openHdLibrary') }}
      </NButton>
    </div>

    <div v-else class="sip-grid">
      <button
        v-for="(item, idx) in candidates"
        :key="candidateUniqueKey(item, idx)"
        type="button"
        class="sip-card"
        :class="{
          'is-blurry': badgeFor(item).isBlurry,
          'is-applying': applyingKey === candidateUniqueKey(item, idx),
        }"
        :disabled="Boolean(applyingKey)"
        :data-testid="`site-icon-candidate-${idx}`"
        @click="applyCandidate(item, idx)"
      >
        <span class="sip-source-tag" :class="`is-${item.sourceType}`">
          {{ t(candidateSourceLabelKey(item.sourceType)) }}
        </span>

        <div class="sip-stage">
          <img
            v-if="previewSrc(item) && !failedKeys[candidateUniqueKey(item, idx)]"
            :src="previewSrc(item)"
            :alt="displayTitle(item)"
            class="sip-img"
            @error="markFailed(candidateUniqueKey(item, idx))"
          >
          <SvgIcon v-else icon="lucide:image" class="text-lg opacity-40" />

          <div v-if="applyingKey === candidateUniqueKey(item, idx)" class="sip-overlay">
            <NSpin :size="16" />
          </div>
        </div>

        <span class="sip-quality-tag" :class="`tone-${badgeFor(item).tone}`">
          {{ badgeFor(item).label }}
        </span>
        <span class="sip-name">
          {{ displayTitle(item) }}
        </span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.sip-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 8px;
  padding: 11px 12px;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: rgba(248, 250, 252, 0.85);
}

.sip-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.sip-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.sip-accent {
  color: var(--leon-ui-primary, #0284c7);
}

.sip-title {
  font-size: 12.5px;
  font-weight: 600;
}

.sip-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.sip-options {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 18px;
}

.sip-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  opacity: 0.86;
  cursor: pointer;
}

.sip-alert {
  border-radius: 10px;
  font-size: 11.5px;
  padding: 7px 10px;
}

.sip-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 18px 0;
  font-size: 12px;
  opacity: 0.76;
}

.sip-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 14px 8px;
  text-align: center;
}

.sip-empty-title {
  font-size: 12.5px;
  font-weight: 600;
}

.sip-empty-hint {
  font-size: 11.5px;
  opacity: 0.68;
  margin-bottom: 4px;
}

.sip-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 8px;
}

.sip-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding: 24px 8px 8px;
  border-radius: 12px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(255, 255, 255, 0.9);
  color: inherit;
  cursor: pointer;
  transition: transform 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
}

.sip-card:hover:not(:disabled) {
  transform: translateY(-1px);
  border-color: var(--leon-ui-primary, #0284c7);
  box-shadow: 0 5px 14px rgba(15, 23, 42, 0.08);
}

.sip-card.is-blurry {
  opacity: 0.84;
}

.sip-card:disabled {
  cursor: wait;
}

.sip-source-tag {
  position: absolute;
  top: 5px;
  left: 6px;
  padding: 1px 5px;
  border-radius: 5px;
  font-size: 9.5px;
  font-weight: 700;
  background: rgba(148, 163, 184, 0.18);
  color: #475569;
}

.sip-source-tag.is-catalog {
  background: rgba(2, 132, 199, 0.15);
  color: #0369a1;
}

.sip-source-tag.is-manifest {
  background: rgba(16, 185, 129, 0.16);
  color: #047857;
}

.sip-stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  padding: 6px;
  border-radius: 10px;
  background-color: rgba(241, 245, 249, 0.85);
  background-image:
    linear-gradient(45deg, rgba(148, 163, 184, 0.12) 25%, transparent 25%, transparent 75%, rgba(148, 163, 184, 0.12) 75%),
    linear-gradient(45deg, rgba(148, 163, 184, 0.12) 25%, transparent 25%, transparent 75%, rgba(148, 163, 184, 0.12) 75%);
  background-size: 10px 10px;
  background-position: 0 0, 5px 5px;
}

.sip-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  display: block;
}

.sip-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.3);
}

.sip-quality-tag {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
}

.sip-quality-tag.tone-vector {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}

.sip-quality-tag.tone-hd {
  background: rgba(2, 132, 199, 0.14);
  color: #0369a1;
}

.sip-quality-tag.tone-standard {
  background: rgba(100, 116, 139, 0.16);
  color: #334155;
}

.sip-quality-tag.tone-low {
  background: rgba(245, 158, 11, 0.18);
  color: #b45309;
}

.sip-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  opacity: 0.78;
}
</style>

<style>
.dark .sip-panel {
  background: rgba(30, 41, 59, 0.72);
  border-color: rgba(148, 163, 184, 0.24);
  color: #e2e8f0;
}

.dark .sip-panel .sip-accent {
  color: #38bdf8;
}

.dark .sip-panel .sip-card {
  background: rgba(15, 23, 42, 0.72);
  border-color: rgba(148, 163, 184, 0.24);
  color: #f1f5f9;
}

.dark .sip-panel .sip-card:hover:not(:disabled) {
  border-color: #38bdf8;
  box-shadow: 0 5px 14px rgba(2, 6, 23, 0.35);
}

.dark .sip-panel .sip-source-tag {
  background: rgba(148, 163, 184, 0.2);
  color: #cbd5e1;
}

.dark .sip-panel .sip-source-tag.is-catalog {
  background: rgba(56, 189, 248, 0.22);
  color: #7dd3fc;
}

.dark .sip-panel .sip-source-tag.is-manifest {
  background: rgba(52, 211, 153, 0.2);
  color: #6ee7b7;
}

.dark .sip-panel .sip-stage {
  background-color: rgba(30, 41, 59, 0.9);
  background-image:
    linear-gradient(45deg, rgba(148, 163, 184, 0.08) 25%, transparent 25%, transparent 75%, rgba(148, 163, 184, 0.08) 75%),
    linear-gradient(45deg, rgba(148, 163, 184, 0.08) 25%, transparent 25%, transparent 75%, rgba(148, 163, 184, 0.08) 75%);
}

.dark .sip-panel .sip-quality-tag.tone-vector {
  background: rgba(52, 211, 153, 0.2);
  color: #6ee7b7;
}

.dark .sip-panel .sip-quality-tag.tone-hd {
  background: rgba(56, 189, 248, 0.22);
  color: #7dd3fc;
}

.dark .sip-panel .sip-quality-tag.tone-standard {
  background: rgba(148, 163, 184, 0.2);
  color: #e2e8f0;
}

.dark .sip-panel .sip-quality-tag.tone-low {
  background: rgba(251, 191, 36, 0.2);
  color: #fcd34d;
}
</style>
