<script setup lang="ts">
import { computed } from 'vue'
import { NEllipsis } from 'naive-ui'
import { ItemIcon, SvgIcon } from '@/components/common'
import { PanelPanelConfigStyleEnum } from '@/enums'
import { useSolidGlass } from '@/hooks/useClearGlass'
import { useThemeMode } from '@/hooks/useTheme'
import { usePanelState } from '@/store'
import { resolveIconImageFit } from '@/utils/icon/localIcons'
import {
  isClearGlass,
  resolveCardAppearance,
  resolveCardIconInk,
  resolveHomepageThemeVars,
  resolveSmallTitleColor,
  resolveTextBackground,
} from '@/utils/panel/appearance'

interface Prop {
  itemInfo?: Panel.ItemInfo
  sorting?: boolean
  matchLabel?: string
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

// Keep each icon's phase when its position in the list changes.
const jiggleDelay = computed(() => props.sorting ? `-${Math.abs((props.itemInfo?.id ?? 0) * 193) % 480}ms` : undefined)

const panelState = usePanelState()
const { colorMode } = useThemeMode()
const solid = useSolidGlass()

const effectiveConfig = computed(() => ({
  ...panelState.activePanelConfig,
  iconTextColor: props.iconTextColor ?? panelState.activePanelConfig.iconTextColor,
}))

const homepageTheme = computed(() => resolveHomepageThemeVars(effectiveConfig.value, colorMode.value, solid.value))
const cardAppearance = computed(() => resolveCardAppearance(effectiveConfig.value, props.itemInfo?.icon, colorMode.value, solid.value))
const infoIconInk = computed(() => resolveCardIconInk(homepageTheme.value, cardAppearance.value, false))
const smallIconInk = computed(() => resolveCardIconInk(homepageTheme.value, cardAppearance.value, true, props.forceBackground))

const isImageIcon = computed(() => props.itemInfo?.icon?.itemType === 2 && Boolean(props.itemInfo?.icon?.src))
const isFullBleedImage = computed(() => isImageIcon.value && resolveIconImageFit(props.itemInfo?.icon?.imageFit) === 'cover')

const infoCardStyle = computed(() => ({
  backgroundColor: cardAppearance.value.backgroundColor,
  borderColor: cardAppearance.value.borderColor,
  borderRadius: cardAppearance.value.borderRadius,
  backdropFilter: cardAppearance.value.backdropFilter,
  WebkitBackdropFilter: cardAppearance.value.backdropFilter,
}))

const smallIconTileStyle = computed(() => ({
  borderRadius: cardAppearance.value.borderRadius,
  borderColor: isFullBleedImage.value ? 'transparent' : cardAppearance.value.borderColor,
  backdropFilter: isFullBleedImage.value ? 'none' : cardAppearance.value.backdropFilter,
  WebkitBackdropFilter: isFullBleedImage.value ? 'none' : cardAppearance.value.backdropFilter,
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
  <div class="app-icon w-full" :style="{ animationDelay: jiggleDelay }" :class="{ 'leon-icon-monochrome': isMonochromeIcons }">
    <!-- 详情图标 -->
    <div
      v-if="style === PanelPanelConfigStyleEnum.info"
      class="app-icon-info leon-themed-card relative w-full rounded-2xl flex"
      :class="{
        'leon-card-light': cardAppearance.isLightSurface,
        'leon-card-no-shadow': !cardAppearance.useTextShadow,
        'leon-card-custom-bg': cardAppearance.hasCustomBackground,
        'leon-glass-surface': homepageTheme.card.isLiquidGlass && !cardAppearance.hasCustomBackground,
      }"
      :style="infoCardStyle"
    >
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
              :show-error-title="false"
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
            <NEllipsis :tooltip="false">
              {{ itemInfo?.title }}
            </NEllipsis>
          </div>
          <div
            v-if="!iconTextInfoHideDescription"
            class="app-icon-info-text-box-description mt-0.5 leading-snug"
            :style="{ color: cardAppearance.secondaryTextColor }"
          >
            <NEllipsis :tooltip="false" :line-clamp="2" class="text-[12px]">
              {{ itemInfo?.description }}
            </NEllipsis>
          </div>
        </div>
      </div>
      <SvgIcon v-if="itemInfo && isClearGlass(homepageTheme.cardSurface)" icon="lucide:arrow-up-right" class="clear-link" :style="{ color: cardAppearance.textColor }" aria-hidden="true" />
    </div>

    <!-- 极简(小)图标（APP） -->
    <div v-if="style === PanelPanelConfigStyleEnum.icon" class="app-icon-small min-w-0 w-full">
      <div
        class="app-icon-small-icon leon-themed-small-tile flex items-center justify-center overflow-hidden rounded-2xl w-[70px] h-[70px] mx-auto"
        :class="[
          iconBadgeClass,
          {
            'leon-card-light': cardAppearance.isLightSurface,
            'leon-card-custom-bg': cardAppearance.hasCustomBackground,
            'leon-glass-surface': homepageTheme.card.isLiquidGlass && !cardAppearance.hasCustomBackground && !isFullBleedImage,
            'leon-small-tile-fullbleed': isFullBleedImage,
          },
        ]"
        :style="smallIconTileStyle"
      >
        <ItemIcon
          :item-icon="itemInfo?.icon"
          :show-error-title="false"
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
      >
        <span
          :class="{ 'leon-text-backdrop': smallTitleBackground }"
          :style="{ '--leon-text-bg': smallTitleBackground }"
        >{{ itemInfo?.title }}</span>
      </div>
    </div>
    <div v-if="matchLabel" class="leon-match-field mt-1 text-center text-xs">
      {{ matchLabel }}
    </div>
  </div>
</template>
