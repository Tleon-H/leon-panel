<script setup lang="ts">
import { onMounted } from 'vue'
import { NConfigProvider } from 'naive-ui'
import { NaiveProvider } from '@/components/common'
import { useLanguage } from '@/hooks/useLanguage'
import { useTheme } from '@/hooks/useTheme'
import { useStudioStore } from '@/store'

const { theme, themeOverrides } = useTheme()
const { language } = useLanguage()
const studioStore = useStudioStore()

onMounted(() => {
  studioStore.applyRuntimeModularStyle()
})
</script>

<template>
  <NConfigProvider
    class="h-full"
    :theme="theme"
    :theme-overrides="themeOverrides"
    :locale="language"
  >
    <!-- Global SVG refraction filter referenced exclusively by background decorative glass layers -->
    <svg class="lp-svg-defs" width="0" height="0" aria-hidden="true" focusable="false">
      <defs>
        <filter id="lp-liquid-refract" x="-15%" y="-15%" width="130%" height="130%" color-interpolation-filters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.016 0.026" numOctaves="2" seed="11" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="22" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
    </svg>
    <NaiveProvider>
      <RouterView />
    </NaiveProvider>
  </NConfigProvider>
</template>
