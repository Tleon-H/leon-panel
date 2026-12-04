<script setup lang="ts">
import { computed, ref } from 'vue'
import { NEllipsis } from 'naive-ui'
import { ItemIcon, LiquidOpticsLayer } from '@/components/common'
import { PanelPanelConfigStyleEnum } from '@/enums'
import { useThemeMode } from '@/hooks/useTheme'
import { usePanelState } from '@/store'
import { resolveIconImageFit } from '@/utils/icon/localIcons'
import {
  resolveCardAppearance,
  resolveCardIconInk,
  resolveHomepageThemeVars,
  resolveSmallTitleColor,
  resolveTextBackground,
} from '@/utils/panel/appearance'
import { useLiquidGlassHover } from '@/utils/panel/liquidGlassHover'

interface Prop {
  itemInfo?: Panel.ItemInfo
  size?: number // 默认70
  forceBackground?: string // 强制背景色
  iconTextColor?: string
  iconTextInfoHideDescription: boolean
  iconTextIconHideTitle: boolean
  style: PanelPanelConfigStyleEnum
}

const props = withDefaults(defineProps<Prop>(), {
  size: 70,
})

const panelState = usePanelState()
const { colorMode } = useThemeMode()

const effectiveConfig = computed(() => ({
  ...panelState.activePanelConfig,
  iconTextColor: props.iconTextColor ?? panelState.activePanelConfig.iconTextColor,
}))

const homepageTheme = computed(() => resolveHomepageThemeVars(effectiveConfig.value, colorMode.value))
const cardAppearance = computed(() => resolveCardAppearance(effectiveConfig.value, props.itemInfo?.icon, colorMode.value))
const infoIconInk = computed(() => resolveCardIconInk(homepageTheme.value, cardAppearance.value, false))
const smallIconInk = computed(() => resolveCardIconInk(homepageTheme.value, cardAppearance.value, true, props.forceBackground))

const isImageIcon = computed(() => props.itemInfo?.icon?.itemType === 2 && Boolean(props.itemInfo?.icon?.src))
const isFullBleedImage = computed(() => isImageIcon.value && resolveIconImageFit(props.itemInfo?.icon?.imageFit) === 'cover')
const infoCardRef = ref<HTMLElement | null>(null)
const smallTileRef = ref<HTMLElement | null>(null)
useLiquidGlassHover(infoCardRef)
useLiquidGlassHover(smallTileRef)

const hasCardBackdrop = computed(() => cardAppearance.value.backdropFilter !== 'none')

const infoCardStyle = computed(() => ({
  backgroundColor: cardAppearance.value.backgroundColor,
  borderColor: cardAppearance.value.borderColor,
  borderRadius: cardAppearance.value.borderRadius,
  '--lp-rest-backdrop': cardAppearance.value.backdropFilter,
  backdropFilter: 'var(--lp-active-backdrop, var(--lp-rest-backdrop))',
  WebkitBackdropFilter: 'var(--lp-active-backdrop, var(--lp-rest-backdrop))',
}))

const smallIconTileStyle = computed(() => ({
  borderRadius: cardAppearance.value.borderRadius,
  borderColor: isFullBleedImage.value ? 'transparent' : cardAppearance.value.borderColor,
  '--lp-rest-backdrop': isFullBleedImage.value ? 'none' : cardAppearance.value.backdropFilter,
  backdropFilter: 'var(--lp-active-backdrop, var(--lp-rest-backdrop))',
  WebkitBackdropFilter: 'var(--lp-active-backdrop, var(--lp-rest-backdrop))',
}))

const smallItemForceBackground = computed(() => {
  if (props.forceBackground)
    return props.forceBackground
  if (isFullBleedImage.value)
    return 'transparent'
  return cardAppearance.value.hasCustomBackground ? undefined : cardAppearance.value.backgroundColor
})

const smallTitleColor = computed(() => resolveSmallTitleColor(effectiveConfig.value, colorMode.value))
const smallTitleBackground = computed(() => resolveTextBackground(smallTitleColor.value, homepageTheme.value.wallpaperRange))

const iconBadgeClass = computed(() => {
  if (cardAppearance.value.hasCustomBackground)
    return 'leon-icon-badge-default'
  const badge = effectiveConfig.value.iconBadgeStyle || 'default'
  return `leon-icon-badge-${badge}`
})

const isMonochromeIcons = computed(() => !!effectiveConfig.value.iconMonochrome)
const isBauhausBadge = computed(() => !cardAppearance.value.hasCustomBackground && effectiveConfig.value.iconBadgeStyle === 'bauhaus')
</script>

<template>
  <div class="app-icon w-full" :class="{ 'leon-icon-monochrome': isMonochromeIcons }">
    <!-- 详情图标 -->
    <div
      v-if="style === PanelPanelConfigStyleEnum.info"
      ref="infoCardRef"
      class="app-icon-info leon-themed-card relative w-full rounded-2xl transition-all duration-200 flex"
      :class="{
        'leon-card-light': cardAppearance.isLightSurface,
        'leon-card-no-shadow': !cardAppearance.useTextShadow,
        'leon-card-custom-bg': cardAppearance.hasCustomBackground,
        'leon-glass-surface': homepageTheme.card.isLiquidGlass && !cardAppearance.hasCustomBackground,
        'lp-has-backdrop': hasCardBackdrop && !cardAppearance.hasCustomBackground,
      }"
      :style="infoCardStyle"
    >
      <LiquidOpticsLayer v-if="homepageTheme.card.isLiquidGlass && !cardAppearance.hasCustomBackground" />
      <span v-if="!cardAppearance.hasCustomBackground" class="lp-glass-rim" aria-hidden="true" />
      <span class="leon-card-corner" aria-hidden="true" />
      <!-- 图标 -->
      <div class="app-icon-info-icon w-[66px] h-[68px] shrink-0">
        <div class="w-[66px] h-full flex items-center justify-center">
          <div
            class="leon-icon-badge"
            :class="[iconBadgeClass, { 'leon-icon-badge-fullbleed': isFullBleedImage }]"
          >
            <ItemIcon
              :item-icon="itemInfo?.icon"
              :fallback-text="itemInfo?.title"
              force-background="transparent"
              :foreground-color="infoIconInk.color"
              :foreground-background="infoIconInk.background"
              :size="isFullBleedImage ? 48 : 44"
              :class="isFullBleedImage ? 'w-full h-full overflow-hidden' : (isBauhausBadge ? 'overflow-hidden rounded-none' : 'overflow-hidden rounded-[10px]')"
            />
          </div>
        </div>
      </div>

      <!-- 文字 -->
      <div
        class="flex items-center min-w-0 flex-1 pr-3"
        :style="{ color: cardAppearance.textColor, maxWidth: 'calc(100% - 72px)' }"
      >
        <div
          class="app-icon-info-text-box w-full min-w-0"
          :class="{ 'leon-text-backdrop': cardAppearance.textBackground }"
          :style="{ '--leon-text-bg': cardAppearance.textBackground }"
        >
          <div class="app-icon-info-text-box-title text-[14px] leading-snug font-semibold tracking-[-0.01em] w-full">
            <NEllipsis>
              {{ itemInfo?.title }}
            </NEllipsis>
          </div>
          <div
            v-if="!iconTextInfoHideDescription"
            class="app-icon-info-text-box-description mt-0.5 leading-snug"
            :style="{ color: cardAppearance.secondaryTextColor }"
          >
            <NEllipsis :line-clamp="2" class="text-[12px]">
              {{ itemInfo?.description }}
            </NEllipsis>
          </div>
        </div>
      </div>
    </div>

    <!-- 极简(小)图标（APP） -->
    <div v-if="style === PanelPanelConfigStyleEnum.icon" class="app-icon-small min-w-0 w-full">
      <div
        ref="smallTileRef"
        class="app-icon-small-icon leon-themed-small-tile flex items-center justify-center overflow-hidden rounded-2xl w-[70px] h-[70px] mx-auto transition-all duration-200"
        :class="[
          iconBadgeClass,
          {
            'leon-card-light': cardAppearance.isLightSurface,
            'leon-card-custom-bg': cardAppearance.hasCustomBackground,
            'leon-glass-surface': homepageTheme.card.isLiquidGlass && !cardAppearance.hasCustomBackground && !isFullBleedImage,
            'leon-small-tile-fullbleed': isFullBleedImage,
            'lp-has-backdrop': hasCardBackdrop && !cardAppearance.hasCustomBackground && !isFullBleedImage,
          },
        ]"
        :style="smallIconTileStyle"
        :title="itemInfo?.description || itemInfo?.title"
      >
        <LiquidOpticsLayer v-if="homepageTheme.card.isLiquidGlass && !cardAppearance.hasCustomBackground && !isFullBleedImage" />
        <span v-if="!cardAppearance.hasCustomBackground && !isFullBleedImage" class="lp-glass-rim" aria-hidden="true" />
        <ItemIcon
          :item-icon="itemInfo?.icon"
          :fallback-text="itemInfo?.title"
          :force-background="smallItemForceBackground"
          :foreground-color="smallIconInk.color"
          :foreground-background="smallIconInk.background"
          :size="70"
        />
      </div>
      <div
        v-if="!iconTextIconHideTitle"
        class="app-icon-small-title text-center app-icon-text-shadow cursor-pointer mt-[4px]"
        :style="{ color: smallTitleColor }"
        :title="itemInfo?.title"
      >
        <span
          :class="{ 'leon-text-backdrop': smallTitleBackground }"
          :style="{ '--leon-text-bg': smallTitleBackground }"
        >{{ itemInfo?.title }}</span>
      </div>
    </div>
  </div>
</template>
