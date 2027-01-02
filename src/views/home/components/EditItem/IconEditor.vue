<script setup lang="ts">
import { NButton, NColorPicker, NInput, NModal, NRadio, NSwitch, NUpload, useMessage } from 'naive-ui'
import { computed, ref } from 'vue'
import HdLogoLibraryModal from './HdLogoLibraryModal.vue'
import { ItemIcon, SvgIcon } from '@/components/common'
import { t } from '@/locales'
import { useSessionImageUpload } from '@/hooks/useSessionImageUpload'
import { defineRecoverableAsyncModal, notifyAsyncModalLoadError } from '@/utils/cmn/asyncModal'
import { type HomelabIconPreset, filterHomelabPresets } from '@/utils/icon/localIcons'

const props = defineProps<{
  itemIcon: Panel.ItemIcon | null
  siteUrl?: string
  siteTitle?: string
}>()
const emit = defineEmits<{
  (e: 'update:itemIcon', visible: Panel.ItemIcon): void // 定义修改父组件（prop内）的值的事件
}>()
const ms = useMessage()
const showPublicIcons = ref(false)
const showOwnIcons = ref(false)
const showHdLibrary = ref(false)
const hdInitialQuery = ref('')
const presetKeyword = ref('')

const OwnGallery = defineRecoverableAsyncModal({
  cacheKey: 'OwnGallery',
  loader: () => import('@/components/apps/OwnGallery/index.vue'),
  onLoadError: () => {
    notifyAsyncModalLoadError(ms, t('common.networkError'), t('common.refresh'))
    showOwnIcons.value = false
  },
})

const PublicGallery = defineRecoverableAsyncModal({
  cacheKey: 'PublicGallery',
  loader: () => import('@/components/apps/PublicGallery/index.vue'),
  onLoadError: () => {
    notifyAsyncModalLoadError(ms, t('common.networkError'), t('common.refresh'))
    showPublicIcons.value = false
  },
})

// 默认图标背景色（精密中性 + 高对比品牌色板）
const defautSwatchesBackground = [
  '#00000000',
  '#18181B',
  '#334155',
  '#0284C7',
  '#2563EB',
  '#0F766E',
  '#059669',
  '#D97706',
  '#EA580C',
  '#E11D48',
  '#F4F1EA',
  '#FFFFFF',
]

const filteredPresets = computed(() => filterHomelabPresets(presetKeyword.value))

const initData: Panel.ItemIcon = {
  itemType: 2,
  backgroundColor: '#2a2a2a6b',
}

const itemIconInfo = computed({
  get() {
    const v = {
      ...initData,
      ...props.itemIcon,
      backgroundColor: props.itemIcon?.backgroundColor || initData.backgroundColor,
    }
    return v
  },
  set() {
    handleChange()
  },
})

function handleIconTypeRadioChange(type: number) {
  itemIconInfo.value.itemType = type
  handleChange()
}

function handleChange() {
  emit('update:itemIcon', itemIconInfo.value || null)
}

function applyHomelabPreset(preset: HomelabIconPreset) {
  itemIconInfo.value.itemType = 3
  itemIconInfo.value.text = preset.icon
  itemIconInfo.value.backgroundColor = preset.bg
  handleChange()
}

function handleResetBackgroundColor() {
  itemIconInfo.value.backgroundColor = initData.backgroundColor
  handleChange()
}

const iconUpload = useSessionImageUpload({
  category: 'icon',
  enabled: () => itemIconInfo.value.itemType === 2,
  apply(src) {
    itemIconInfo.value.src = src
    handleChange()
  },
})

function handleImageFitToggle(contain: boolean) {
  itemIconInfo.value.imageFit = contain ? 'contain' : 'cover'
  handleChange()
}

function usePublicIcon(src: string) {
  itemIconInfo.value.src = src
  emit('update:itemIcon', itemIconInfo.value || null)
  showPublicIcons.value = false
}

function useOwnIcon(src: string) {
  itemIconInfo.value.src = src
  emit('update:itemIcon', itemIconInfo.value || null)
  showOwnIcons.value = false
}

function useHdLogoIcon(src: string) {
  itemIconInfo.value.itemType = 2
  itemIconInfo.value.src = src
  emit('update:itemIcon', itemIconInfo.value || null)
  showHdLibrary.value = false
}

function openHdLibrary(initialQuery = '') {
  hdInitialQuery.value = initialQuery
  showHdLibrary.value = true
}

defineExpose({
  openHdLibrary,
})
</script>

<template>
  <div>
    <div class="mb-[10px]">
      <NRadio
        :checked="itemIconInfo.itemType === 1"
        :value="1"
        name="iconType"
        @change="handleIconTypeRadioChange(1)"
      >
        {{ $t('common.text') }}
      </NRadio>

      <NRadio
        :checked="itemIconInfo.itemType === 2"
        :value="2"
        name="iconType"
        @change="handleIconTypeRadioChange(2)"
      >
        {{ $t('common.image') }}
      </NRadio>

      <NRadio
        :checked="itemIconInfo.itemType === 3"
        :value="3"
        name="iconType"
        @change="handleIconTypeRadioChange(3)"
      >
        {{ $t('iconItem.onlineIcon') }}
      </NRadio>
    </div>

    <div class="min-h-[100px]">
      <div class="flex">
        <div>
          <div class="border bg-slate-200 overflow-hidden transparent-grid" style="border-radius: var(--leon-ui-radius, 10px);">
            <ItemIcon :item-icon="itemIconInfo" />
          </div>
        </div>
        <!-- 文字 -->
        <div class="ml-[20px] flex-1 min-w-0">
          <div v-if="itemIconInfo.itemType === 1">
            <NInput v-model:value="itemIconInfo.text" class="mb-[5px]" size="small" type="text" @input="handleChange" />
          </div>

          <div v-if="itemIconInfo.itemType === 3">
            <div>
              <NInput v-model:value="itemIconInfo.text" class="mb-[6px]" size="small" type="text" :placeholder="$t('iconItem.inputIconName')" @input="handleChange" />

              <NInput
                v-model:value="presetKeyword"
                size="tiny"
                clearable
                class="mb-[6px]"
                :placeholder="$t('iconItem.searchBuiltinIcons')"
              >
                <template #prefix>
                  <SvgIcon icon="lucide:search" class="text-xs opacity-60" />
                </template>
              </NInput>

              <div class="leon-icon-preset-grid my-1.5">
                <button
                  v-for="preset in filteredPresets"
                  :key="preset.id"
                  type="button"
                  class="leon-icon-preset-btn"
                  :class="{ 'is-selected': itemIconInfo.text === preset.icon && itemIconInfo.backgroundColor === preset.bg }"
                  :title="`${preset.label} (${preset.icon})`"
                  @click="applyHomelabPreset(preset)"
                >
                  <span class="leon-icon-preset-swatch" :style="{ backgroundColor: preset.bg }">
                    <SvgIcon :icon="preset.icon" class="text-[13px] text-white" />
                  </span>
                  <span class="leon-icon-preset-label">{{ preset.label }}</span>
                </button>
              </div>

              <NButton quaternary type="info" size="small">
                <a target="_blank" rel="noopener noreferrer" href="https://icon-sets.iconify.design/">{{ $t('iconItem.onlineIconLibrary') }}</a>
              </NButton>
            </div>
          </div>

          <!-- 图片 -->
          <div v-if="itemIconInfo.itemType === 2">
            <NInput
              v-model:value="itemIconInfo.src"
              class="mb-[5px] w-full"
              size="small"
              type="text"
              data-testid="icon-src-input"
              :placeholder="$t('iconItem.inputIconUrlOrUpload')"
              @input="handleChange"
            />
            <NUpload v-bind="iconUpload">
              <NButton size="small">
                {{ $t('iconItem.selectUpload') }}
              </NButton>
            </NUpload>
            <div class="mt-1 flex flex-wrap gap-2">
              <NButton size="small" type="primary" data-testid="open-hd-logo-library" @click="openHdLibrary('')">
                <template #icon>
                  <SvgIcon icon="lucide:sparkles" />
                </template>
                {{ $t('iconItem.hdLogo.openButton') }}
              </NButton>
              <NButton size="small" data-testid="open-own-icons" @click="showOwnIcons = true">
                {{ $t('apps.ownGallery.open') }}
              </NButton>
              <NButton size="small" type="primary" secondary data-testid="open-public-icons" @click="showPublicIcons = true">
                <template #icon>
                  <SvgIcon icon="lucide:images" />
                </template>
                {{ $t('apps.publicGallery.open') }}
              </NButton>
            </div>
            <div class="mt-2 flex items-center gap-2 text-xs">
              <NSwitch
                :value="itemIconInfo.imageFit === 'contain'"
                size="small"
                data-testid="icon-image-fit-toggle"
                @update:value="handleImageFitToggle"
              />
              <span class="font-medium">{{ $t('iconItem.imageFitContain') }}</span>
              <span class="opacity-65">{{ $t('iconItem.imageFitContainTip') }}</span>
            </div>
            <NModal v-model:show="showOwnIcons" preset="card" :title="$t('apps.ownGallery.title')" style="width: min(760px, 96vw);">
              <OwnGallery v-if="showOwnIcons" selectable @select="useOwnIcon" />
            </NModal>
            <NModal v-model:show="showPublicIcons" preset="card" :title="$t('apps.publicGallery.appName')" style="width: min(860px, 96vw);">
              <PublicGallery v-if="showPublicIcons" locked-category="icon" selectable @select="usePublicIcon" />
            </NModal>
            <HdLogoLibraryModal
              v-model:visible="showHdLibrary"
              :site-url="props.siteUrl"
              :site-title="props.siteTitle"
              :initial-query="hdInitialQuery"
              @select="useHdLogoIcon"
            />
          </div>
        </div>
      </div>

      <div class="flex items-center mt-[10px]">
        <div class="w-auto text-slate-500 mr-[10px]">
          {{ $t('common.backgroundColor') }}
        </div>
        <div class="w-[150px] flex items-center mr-[10px]">
          <NColorPicker
            v-model:value="itemIconInfo.backgroundColor"
            size="small"
            :modes="['hex']"
            :swatches="defautSwatchesBackground"
            @complete="handleChange"
            @update-value="handleChange"
          />
        </div>
        <div v-if="itemIconInfo.backgroundColor !== initData.backgroundColor" class="w-auto text-slate-500 mr-[10px] cursor-pointer">
          <NButton quaternary type="info" @click="handleResetBackgroundColor">
            {{ $t('common.reset') }}
          </NButton>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.transparent-grid {
  background-image: linear-gradient(45deg, #fff 25%, transparent 25%, transparent 75%, #fff 75%),
                    linear-gradient(45deg, #fff 25%, transparent 25%, transparent 75%, #fff 75%);
  background-size: 16px 16px;
  background-position: 0 0, 8px 8px;
}

.leon-icon-preset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 6px;
  max-height: 156px;
  overflow-y: auto;
  padding-right: 2px;
}

.leon-icon-preset-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 4px 7px;
  border: 1px solid var(--leon-ui-border, #d4d4d8);
  border-radius: var(--leon-ui-radius, 6px);
  background: transparent;
  color: inherit;
  font-size: 12px;
  cursor: pointer;
  text-align: left;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.leon-icon-preset-btn:hover,
.leon-icon-preset-btn.is-selected {
  border-color: var(--leon-ui-primary, #0ea5e9);
  background: color-mix(in srgb, var(--leon-ui-primary, #0ea5e9) 10%, transparent);
}

.leon-icon-preset-swatch {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 5px;
  flex-shrink: 0;
}

.leon-icon-preset-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
