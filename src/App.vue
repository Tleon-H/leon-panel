<script setup lang="ts">
import { onMounted, onUnmounted, watch } from 'vue'
import { NButton, NConfigProvider } from 'naive-ui'
import { NaiveProvider } from '@/components/common'
import { useLanguage } from '@/hooks/useLanguage'
import { useTheme } from '@/hooks/useTheme'
import { useAppStore, useAuthStore, useStudioStore } from '@/store'
import { syncTextSize } from '@/store/modules/app/textSize'
import { syncThemeAcrossTabs } from '@/store/modules/app/helper'

const { theme, themeOverrides } = useTheme()
const { language } = useLanguage()
const studioStore = useStudioStore()
const auth = useAuthStore()
const app = useAppStore()
const stopThemeSync = syncThemeAcrossTabs(app)
const stopSizeSync = syncTextSize((size) => {
  app.textSize = size
})
watch(() => app.textSize, (size) => {
  if (size === 'standard')
    delete document.documentElement.dataset.leonTextSize
  else
    document.documentElement.dataset.leonTextSize = size
}, { immediate: true })

function refreshSession() {
  window.location.reload()
}

onUnmounted(stopThemeSync)
onUnmounted(stopSizeSync)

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
    <main v-if="auth.sessionLocked" class="h-full flex flex-col items-center justify-center gap-4" role="alert" data-testid="home-session-locked">
      {{ $t('common.sessionChanged') }}
      <NButton type="primary" data-testid="home-session-refresh" @click="refreshSession">
        {{ $t('common.refresh') }}
      </NButton>
    </main>
    <NaiveProvider v-else>
      <RouterView />
    </NaiveProvider>
  </NConfigProvider>
</template>
