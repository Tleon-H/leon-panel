<script setup lang="ts">
import { NAlert, NButton } from 'naive-ui'
import { useStudioStore } from '@/store'

defineProps<{ busy: boolean }>()
defineEmits<{ (e: 'retry'): void }>()
const studio = useStudioStore()
</script>

<template>
  <NAlert v-if="studio.loadFailed" type="error" data-testid="studio-load-error">
    {{ $t('apps.leonStudio.loadFailed') }}
    <NButton size="tiny" :loading="studio.loading" data-testid="studio-load-retry" @click="studio.loadFromCloud()">
      {{ $t('common.retry') }}
    </NButton>
  </NAlert>
  <NAlert v-else-if="studio.saveFailed" type="warning" data-testid="studio-save-error">
    {{ $t(studio.saveIssue) }}
    <NButton size="tiny" :loading="busy" data-testid="studio-save-retry" @click="$emit('retry')">
      {{ $t('common.retry') }}
    </NButton>
  </NAlert>
</template>
