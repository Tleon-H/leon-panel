<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import { NButton, NConfigProvider } from 'naive-ui'
import { NaiveProvider } from '@/components/common'
import { useLanguage } from '@/hooks/useLanguage'
import { useTheme } from '@/hooks/useTheme'
import { useAppStore, useAuthStore, useStudioStore } from '@/store'
import { syncThemeAcrossTabs } from '@/store/modules/app/helper'

const { theme, themeOverrides } = useTheme()
const { language } = useLanguage()
const studioStore = useStudioStore()
const auth = useAuthStore()
const stopThemeSync = syncThemeAcrossTabs(useAppStore())

function refreshSession() {
  window.location.reload()
}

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
