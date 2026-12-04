<script setup lang="ts">
import { computed, ref } from 'vue'
import { PanelPanelConfigStyleEnum } from '@/enums'
import { isLegacyDefaultCardBackground } from '@/utils/panel/appearance'
import { useLiquidGlassHover } from '@/utils/panel/liquidGlassHover'
import LiquidOpticsLayer from '../LiquidOpticsLayer/index.vue'

interface Prop {
  cardTypeStyle: PanelPanelConfigStyleEnum
  class?: string
  backgroundColor?: string
  iconTextIconHideTitle?: boolean // 隐藏小图标标题
  iconTextColor?: string // 小图标文字颜色
  iconText?: string // 小图标文字
}

const props = withDefaults(defineProps<Prop>(), {})

const propClass = ref(props.class)
const infoCardRef = ref<HTMLElement | null>(null)
const smallTileRef = ref<HTMLElement | null>(null)
useLiquidGlassHover(infoCardRef)
useLiquidGlassHover(smallTileRef)

const usesThemeSurface = computed(() => isLegacyDefaultCardBackground(props.backgroundColor))
const surfaceStyle = computed(() => ({
  backgroundColor: usesThemeSurface.value ? 'var(--leon-card-bg, #2a2a2a6b)' : props.backgroundColor,
  borderRadius: 'var(--leon-card-radius, 16px)',
  borderColor: usesThemeSurface.value ? 'var(--leon-card-border, transparent)' : 'rgba(255, 255, 255, 0.16)',
  '--lp-rest-backdrop': usesThemeSurface.value ? 'var(--leon-card-backdrop, blur(var(--leon-card-blur, 0px)))' : 'none',
  backdropFilter: usesThemeSurface.value ? 'var(--lp-active-backdrop, var(--lp-rest-backdrop))' : 'none',
  WebkitBackdropFilter: usesThemeSurface.value ? 'var(--lp-active-backdrop, var(--lp-rest-backdrop))' : 'none',
}))
</script>

<template>
  <div class="item-card w-full">
    <!-- 详情图标 -->
    <div
      v-if="cardTypeStyle === PanelPanelConfigStyleEnum.info"
      ref="infoCardRef"
      class="item-card-info leon-themed-card w-full transition-all duration-200 flex"
      :class="[propClass, { 'leon-card-custom-bg': !usesThemeSurface, 'lp-has-backdrop': usesThemeSurface }]"
      :style="surfaceStyle"
    >
      <LiquidOpticsLayer v-if="usesThemeSurface" />
      <span v-if="usesThemeSurface" class="lp-glass-rim" aria-hidden="true" />
      <slot name="info" />
    </div>

    <!-- 极简图标（APP） -->
    <div
      v-if="cardTypeStyle === PanelPanelConfigStyleEnum.icon"
      class="item-card-small min-w-0 w-full"
    >
      <div
        ref="smallTileRef"
        class="item-card-small-icon leon-themed-small-tile overflow-hidden w-[70px] h-[70px] mx-auto transition-all duration-200"
        :class="[propClass, { 'leon-card-custom-bg': !usesThemeSurface, 'lp-has-backdrop': usesThemeSurface }]"
        :style="surfaceStyle"
      >
        <LiquidOpticsLayer v-if="usesThemeSurface" />
        <span v-if="usesThemeSurface" class="lp-glass-rim" aria-hidden="true" />
        <slot name="small" />
      </div>

      <div
        v-if="!iconTextIconHideTitle"
        class="item-card-small-title text-center app-icon-text-shadow cursor-pointer mt-[4px]"
        :style="{ color: iconTextColor }"
        :title="iconText"
      >
        <span>{{ iconText }}</span>
      </div>
    </div>
  </div>
</template>
