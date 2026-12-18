<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import { NConfigProvider } from 'naive-ui'
import { NaiveProvider } from '@/components/common'
import { useLanguage } from '@/hooks/useLanguage'
import { useTheme } from '@/hooks/useTheme'
import { useAppStore, useStudioStore } from '@/store'
import { syncThemeAcrossTabs } from '@/store/modules/app/helper'

const { theme, themeOverrides } = useTheme()
const { language } = useLanguage()
const studioStore = useStudioStore()
const stopThemeSync = syncThemeAcrossTabs(useAppStore())

onUnmounted(stopThemeSync)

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
    <NaiveProvider>
      <RouterView />
    </NaiveProvider>
  </NConfigProvider>
</template>
