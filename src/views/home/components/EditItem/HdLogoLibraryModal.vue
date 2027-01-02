<script setup lang="ts">
import { NAlert, NButton, NEllipsis, NInput, NModal, NSpin, useMessage } from 'naive-ui'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  type HdCatalogSearchItem,
  type HdIconSource,
  type HdIconVariant,
  hdCatalogSearch,
  saveHdIcon,
} from '@/api/panel/itemIcon'
import { SvgIcon } from '@/components/common'
import { t } from '@/locales'
import {
  buildSaveHdIconPayload,
  resolveCatalogPreviewUrl,
  resolveEffectiveVariant,
} from '@/utils/icon/hdLogo'

const props = withDefaults(defineProps<{
  visible: boolean
  siteUrl?: string
  siteTitle?: string
  initialQuery?: string
}>(), {
  siteUrl: '',
  siteTitle: '',
  initialQuery: '',
})

const emit = defineEmits<{
  (e: 'update:visible', visible: boolean): void
  (e: 'select', iconUrl: string): void
}>()

const ms = useMessage()
const keyword = ref('')
const sourceFilter = ref<HdIconSource>('all')
const preferredVariant = ref<HdIconVariant>('default')
const loading = ref(false)
const savingKey = ref('')
const items = ref<HdCatalogSearchItem[]>([])
const warnings = ref<string[]>([])
const degraded = ref(false)
const hints = ref<string[]>([])
const failedPreviews = ref<Record<string, boolean>>({})
const cardVariants = ref<Record<string, HdIconVariant>>({})

let debounceTimer: ReturnType<typeof setTimeout> | null = null
let searchSerial = 0

const show = computed({
  get: () => props.visible,
  set: (v: boolean) => emit('update:visible', v),
})

const sourceOptions = computed<Array<{ value: HdIconSource; label: string }>>(() => [
  { value: 'all', label: t('iconItem.hdLogo.sourceAll') },
  { value: 'selfhst', label: t('iconItem.hdLogo.sourceSelfhst') },
  { value: 'dashboard-icons', label: t('iconItem.hdLogo.sourceDashboard') },
])

const variantOptions = computed<Array<{ value: HdIconVariant; label: string }>>(() => [
  { value: 'default', label: t('iconItem.hdLogo.variantDefault') },
  { value: 'light', label: t('iconItem.hdLogo.variantLight') },
  { value: 'dark', label: t('iconItem.hdLogo.variantDark') },
])

const showRecommendedBanner = computed(() =>
  !keyword.value.trim() && hints.value.length > 0 && items.value.some(item => item.matchedBy === 'url'),
)

function itemKey(item: HdCatalogSearchItem): string {
  return `${item.source}:${item.slug}`
}

function activeVariantFor(item: HdCatalogSearchItem): HdIconVariant {
  const key = itemKey(item)
  const chosen = cardVariants.value[key] || preferredVariant.value
  return resolveEffectiveVariant(item, chosen)
}

function previewUrlFor(item: HdCatalogSearchItem): string {
  return resolveCatalogPreviewUrl(item, activeVariantFor(item))
}

function previewFailKey(item: HdCatalogSearchItem): string {
  return `${itemKey(item)}:${activeVariantFor(item)}`
}

function markPreviewFailed(item: HdCatalogSearchItem) {
  const key = previewFailKey(item)
  failedPreviews.value = { ...failedPreviews.value, [key]: true }
}

function setCardVariant(item: HdCatalogSearchItem, variant: HdIconVariant) {
  cardVariants.value = { ...cardVariants.value, [itemKey(item)]: variant }
}

function sourceShortLabel(source: HdCatalogSearchItem['source']): string {
  return source === 'selfhst' ? 'selfh.st' : 'DI'
}

async function runSearch() {
  const serial = ++searchSerial
  loading.value = true
  try {
    const q = keyword.value.trim()
    const { code, data, msg } = await hdCatalogSearch({
      q,
      url: q ? undefined : (props.siteUrl || '').trim() || undefined,
      source: sourceFilter.value,
      limit: 42,
    })
    if (serial !== searchSerial)
      return
    if (code === 0 && data) {
      items.value = Array.isArray(data.items) ? data.items : []
      warnings.value = Array.isArray(data.warnings) ? data.warnings : []
      degraded.value = Boolean(data.degraded)
      hints.value = Array.isArray(data.hints) ? data.hints : []
    }
    else {
      items.value = []
      degraded.value = true
      warnings.value = msg ? [msg] : [t('iconItem.hdLogo.degradedTip')]
    }
  }
  catch {
    if (serial !== searchSerial)
      return
    items.value = []
    degraded.value = true
    warnings.value = [t('common.networkError')]
  }
  finally {
    if (serial === searchSerial)
      loading.value = false
  }
}

function scheduleSearch() {
  if (debounceTimer)
    clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    runSearch()
  }, 260)
}

function handleSourceChange(source: HdIconSource) {
  if (sourceFilter.value === source)
    return
  sourceFilter.value = source
  runSearch()
}

function handleGlobalVariantChange(variant: HdIconVariant) {
  preferredVariant.value = variant
  cardVariants.value = {}
}

async function handlePick(item: HdCatalogSearchItem) {
  const key = itemKey(item)
  if (savingKey.value)
    return
  const variant = activeVariantFor(item)
  const payload = buildSaveHdIconPayload({
    source: item.source,
    slug: item.slug,
    format: item.preferredFormat,
    variant,
    availableFormats: item.availableFormats,
  })
  if (!payload) {
    ms.error(t('iconItem.hdLogo.saveFail'))
    return
  }

  savingKey.value = key
  try {
    const { code, data, msg } = await saveHdIcon(payload)
    if (code === 0 && data?.iconUrl) {
      ms.success(t('iconItem.hdLogo.savedSuccess'))
      emit('select', data.iconUrl)
      show.value = false
    }
    else {
      ms.error(msg ? `${t('iconItem.hdLogo.saveFail')}：${msg}` : t('iconItem.hdLogo.saveFail'))
    }
  }
  catch {
    ms.error(t('iconItem.hdLogo.saveFail'))
  }
  finally {
    savingKey.value = ''
  }
}

watch(() => props.visible, (visible) => {
  if (visible) {
    failedPreviews.value = {}
    cardVariants.value = {}
    preferredVariant.value = 'default'
    keyword.value = (props.initialQuery || '').trim()
    runSearch()
  }
})

onBeforeUnmount(() => {
  if (debounceTimer)
    clearTimeout(debounceTimer)
})
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    size="small"
    :title="t('iconItem.hdLogo.title')"
    style="width: min(780px, 95vw); border-radius: 18px;"
    data-testid="hd-logo-library-modal"
  >
    <div class="hd-lib">
      <div class="hd-lib-subtitle">
        {{ t('iconItem.hdLogo.subtitle') }}
      </div>

      <div class="hd-lib-controls">
        <NInput
          v-model:value="keyword"
          clearable
          size="medium"
          data-testid="hd-logo-search-input"
          :placeholder="t('iconItem.hdLogo.searchPlaceholder')"
          @update:value="scheduleSearch"
          @keydown.enter.prevent="runSearch"
        >
          <template #prefix>
            <SvgIcon icon="lucide:search" class="text-sm opacity-60" />
          </template>
        </NInput>

        <div class="hd-lib-filter-row">
          <div class="hd-lib-pills" role="group">
            <button
              v-for="opt in sourceOptions"
              :key="opt.value"
              type="button"
              class="hd-pill"
              :class="{ 'is-active': sourceFilter === opt.value }"
              :data-testid="`hd-logo-source-${opt.value}`"
              @click="handleSourceChange(opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>

          <div class="hd-lib-pills" role="group">
            <button
              v-for="opt in variantOptions"
              :key="opt.value"
              type="button"
              class="hd-pill is-subtle"
              :class="{ 'is-active': preferredVariant === opt.value }"
              :data-testid="`hd-logo-variant-${opt.value}`"
              @click="handleGlobalVariantChange(opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>
      </div>

      <NAlert
        v-if="degraded || warnings.length > 0"
        type="warning"
        :bordered="false"
        class="hd-lib-alert"
      >
        {{ warnings[0] || t('iconItem.hdLogo.degradedTip') }}
      </NAlert>

      <div v-if="showRecommendedBanner" class="hd-lib-rec-banner">
        <SvgIcon icon="lucide:sparkles" class="text-[13px] shrink-0" />
        <span>{{ t('iconItem.hdLogo.recommendedByUrl') }}</span>
        <span v-for="hint in hints.slice(0, 4)" :key="hint" class="hd-hint-chip">{{ hint }}</span>
      </div>

      <div v-if="loading" class="hd-lib-state">
        <NSpin size="medium" />
        <span>{{ t('iconItem.hdLogo.loading') }}</span>
      </div>

      <div v-else-if="items.length === 0" class="hd-lib-state">
        <SvgIcon icon="lucide:search" class="text-2xl opacity-35" />
        <span>{{ t('iconItem.hdLogo.empty') }}</span>
      </div>

      <div v-else class="hd-lib-grid" data-testid="hd-logo-grid">
        <div
          v-for="item in items"
          :key="itemKey(item)"
          class="hd-card"
          :class="{ 'is-saving': savingKey === itemKey(item) }"
          :data-testid="`hd-logo-card-${item.slug}`"
        >
          <div
            class="hd-stage"
            :class="{
              'is-dark-stage': activeVariantFor(item) === 'light',
              'is-light-stage': activeVariantFor(item) === 'dark',
            }"
            role="button"
            tabindex="0"
            @click="handlePick(item)"
            @keydown.enter.prevent="handlePick(item)"
          >
            <img
              v-if="!failedPreviews[previewFailKey(item)]"
              :src="previewUrlFor(item)"
              :alt="item.name"
              loading="lazy"
              class="hd-img"
              @error="markPreviewFailed(item)"
            >
            <SvgIcon v-else icon="lucide:image" class="text-xl opacity-40" />

            <span class="hd-badge hd-badge-fmt">{{ item.preferredFormat.toUpperCase() }}</span>
            <span class="hd-badge hd-badge-src">{{ sourceShortLabel(item.source) }}</span>

            <div v-if="savingKey === itemKey(item)" class="hd-stage-overlay">
              <NSpin :size="20" />
            </div>
          </div>

          <div class="hd-meta">
            <NEllipsis class="hd-name">
              {{ item.name }}
            </NEllipsis>
            <div class="hd-meta-row">
              <div v-if="item.hasLight || item.hasDark" class="hd-variant-dots">
                <button
                  type="button"
                  class="hd-dot-btn"
                  :class="{ 'is-active': activeVariantFor(item) === 'default' }"
                  :title="t('iconItem.hdLogo.variantDefault')"
                  @click.stop="setCardVariant(item, 'default')"
                >
                  <span class="hd-dot hd-dot-default" />
                </button>
                <button
                  v-if="item.hasLight"
                  type="button"
                  class="hd-dot-btn"
                  :class="{ 'is-active': activeVariantFor(item) === 'light' }"
                  :title="t('iconItem.hdLogo.variantLight')"
                  @click.stop="setCardVariant(item, 'light')"
                >
                  <span class="hd-dot hd-dot-light" />
                </button>
                <button
                  v-if="item.hasDark"
                  type="button"
                  class="hd-dot-btn"
                  :class="{ 'is-active': activeVariantFor(item) === 'dark' }"
                  :title="t('iconItem.hdLogo.variantDark')"
                  @click.stop="setCardVariant(item, 'dark')"
                >
                  <span class="hd-dot hd-dot-dark" />
                </button>
              </div>
              <NButton
                size="tiny"
                type="primary"
                secondary
                class="hd-pick-btn"
                :loading="savingKey === itemKey(item)"
                :disabled="Boolean(savingKey) && savingKey !== itemKey(item)"
                @click.stop="handlePick(item)"
              >
                {{ t('iconItem.hdLogo.pickAndSave') }}
              </NButton>
            </div>
          </div>
        </div>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.hd-lib {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.hd-lib-subtitle {
  font-size: 12.5px;
  line-height: 1.45;
  opacity: 0.72;
}

.hd-lib-controls {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.hd-lib-filter-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.hd-lib-pills {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
}

.hd-pill {
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.34);
  background: rgba(148, 163, 184, 0.08);
  color: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.hd-pill:hover {
  border-color: var(--leon-ui-primary, #0284c7);
}

.hd-pill.is-active {
  background: var(--leon-ui-primary, #0284c7);
  border-color: var(--leon-ui-primary, #0284c7);
  color: #ffffff;
  font-weight: 600;
}

.hd-pill.is-subtle.is-active {
  background: rgba(2, 132, 199, 0.16);
  border-color: var(--leon-ui-primary, #0284c7);
  color: var(--leon-ui-primary, #0284c7);
}

.hd-lib-alert {
  border-radius: 12px;
  font-size: 12px;
}

.hd-lib-rec-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 7px 11px;
  border-radius: 10px;
  font-size: 12px;
  background: rgba(2, 132, 199, 0.09);
  border: 1px solid rgba(2, 132, 199, 0.22);
  color: #0369a1;
}

.hd-hint-chip {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(2, 132, 199, 0.14);
}

.hd-lib-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 220px;
  font-size: 13px;
  opacity: 0.72;
}

.hd-lib-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(134px, 1fr));
  gap: 10px;
  max-height: 416px;
  overflow-y: auto;
  padding: 2px 4px 6px 2px;
}

.hd-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border-radius: 13px;
  border: 1px solid rgba(148, 163, 184, 0.26);
  background: rgba(255, 255, 255, 0.82);
  overflow: hidden;
  transition: transform 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
}

.hd-card:hover {
  transform: translateY(-1px);
  border-color: var(--leon-ui-primary, #0284c7);
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.08);
}

.hd-card.is-saving {
  border-color: var(--leon-ui-primary, #0284c7);
}

.hd-stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 82px;
  padding: 14px;
  cursor: pointer;
  background-color: rgba(241, 245, 249, 0.72);
  background-image:
    linear-gradient(45deg, rgba(148, 163, 184, 0.11) 25%, transparent 25%, transparent 75%, rgba(148, 163, 184, 0.11) 75%),
    linear-gradient(45deg, rgba(148, 163, 184, 0.11) 25%, transparent 25%, transparent 75%, rgba(148, 163, 184, 0.11) 75%);
  background-size: 14px 14px;
  background-position: 0 0, 7px 7px;
}

.hd-stage.is-dark-stage {
  background-color: #1e293b;
  background-image:
    linear-gradient(45deg, rgba(255, 255, 255, 0.05) 25%, transparent 25%, transparent 75%, rgba(255, 255, 255, 0.05) 75%),
    linear-gradient(45deg, rgba(255, 255, 255, 0.05) 25%, transparent 25%, transparent 75%, rgba(255, 255, 255, 0.05) 75%);
}

.hd-stage.is-light-stage {
  background-color: #f8fafc;
  background-image:
    linear-gradient(45deg, rgba(15, 23, 42, 0.06) 25%, transparent 25%, transparent 75%, rgba(15, 23, 42, 0.06) 75%),
    linear-gradient(45deg, rgba(15, 23, 42, 0.06) 25%, transparent 25%, transparent 75%, rgba(15, 23, 42, 0.06) 75%);
}

.hd-img {
  max-width: 48px;
  max-height: 48px;
  width: auto;
  height: auto;
  object-fit: contain;
  display: block;
}

.hd-badge {
  position: absolute;
  top: 6px;
  padding: 1px 5px;
  border-radius: 5px;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
  line-height: 1.35;
}

.hd-badge-fmt {
  left: 6px;
  background: rgba(2, 132, 199, 0.14);
  color: #0369a1;
}

.hd-stage.is-dark-stage .hd-badge-fmt {
  background: rgba(56, 189, 248, 0.24);
  color: #bae6fd;
}

.hd-badge-src {
  right: 6px;
  background: rgba(15, 23, 42, 0.08);
  color: #475569;
}

.hd-stage.is-dark-stage .hd-badge-src {
  background: rgba(255, 255, 255, 0.16);
  color: #e2e8f0;
}

.hd-stage-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(15, 23, 42, 0.28);
}

.hd-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 9px 9px;
  min-width: 0;
}

.hd-name {
  font-size: 12px;
  font-weight: 600;
}

.hd-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.hd-variant-dots {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.hd-dot-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
}

.hd-dot-btn.is-active {
  border-color: var(--leon-ui-primary, #0284c7);
}

.hd-dot {
  width: 9px;
  height: 9px;
  border-radius: 999px;
  border: 1px solid rgba(100, 116, 139, 0.45);
}

.hd-dot-default {
  background: linear-gradient(135deg, #38bdf8, #0284c7);
}

.hd-dot-light {
  background: #f8fafc;
}

.hd-dot-dark {
  background: #0f172a;
}

.hd-pick-btn {
  margin-left: auto;
  flex-shrink: 0;
}
</style>

<style>
.dark .hd-lib .hd-pill.is-subtle.is-active {
  background: rgba(56, 189, 248, 0.2);
  border-color: #38bdf8;
  color: #7dd3fc;
}

.dark .hd-lib .hd-lib-rec-banner {
  background: rgba(56, 189, 248, 0.12);
  border-color: rgba(56, 189, 248, 0.28);
  color: #bae6fd;
}

.dark .hd-lib .hd-hint-chip {
  background: rgba(56, 189, 248, 0.22);
}

.dark .hd-lib .hd-card {
  background: rgba(30, 41, 59, 0.68);
  border-color: rgba(148, 163, 184, 0.2);
}

.dark .hd-lib .hd-card:hover {
  border-color: #38bdf8;
  box-shadow: 0 6px 18px rgba(2, 6, 23, 0.36);
}

.dark .hd-lib .hd-stage {
  background-color: rgba(15, 23, 42, 0.62);
  background-image:
    linear-gradient(45deg, rgba(148, 163, 184, 0.08) 25%, transparent 25%, transparent 75%, rgba(148, 163, 184, 0.08) 75%),
    linear-gradient(45deg, rgba(148, 163, 184, 0.08) 25%, transparent 25%, transparent 75%, rgba(148, 163, 184, 0.08) 75%);
}

.dark .hd-lib .hd-stage.is-light-stage {
  background-color: #f8fafc;
  background-image:
    linear-gradient(45deg, rgba(15, 23, 42, 0.06) 25%, transparent 25%, transparent 75%, rgba(15, 23, 42, 0.06) 75%),
    linear-gradient(45deg, rgba(15, 23, 42, 0.06) 25%, transparent 25%, transparent 75%, rgba(15, 23, 42, 0.06) 75%);
}

.dark .hd-lib .hd-badge-fmt {
  background: rgba(56, 189, 248, 0.24);
  color: #bae6fd;
}

.dark .hd-lib .hd-badge-src {
  background: rgba(255, 255, 255, 0.14);
  color: #e2e8f0;
}

.dark .hd-lib .hd-stage.is-light-stage .hd-badge-fmt {
  background: rgba(2, 132, 199, 0.14);
  color: #0369a1;
}

.dark .hd-lib .hd-stage.is-light-stage .hd-badge-src {
  background: rgba(15, 23, 42, 0.1);
  color: #334155;
}

.dark .hd-lib .hd-name {
  color: #f1f5f9;
}
</style>
