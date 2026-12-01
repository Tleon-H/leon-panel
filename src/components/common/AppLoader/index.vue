<script setup lang="ts">
import { type Component, onMounted, shallowRef, watch } from 'vue'
import { NButton, NSpin, useMessage } from 'naive-ui'
import { t } from '@/locales'
import { defineRecoverableAsyncModal, notifyAsyncModalLoadError } from '@/utils/cmn/asyncModal'

const props = defineProps<{
  componentName: string | null
}>()
const ms = useMessage()
const loading = shallowRef(false)
const loadFailed = shallowRef(false)
const dynamicComponent = shallowRef<Component | null>(null)

function updateComponent() {
  const targetName = props.componentName
  if (!targetName) {
    dynamicComponent.value = null
    loading.value = false
    loadFailed.value = false
    return
  }

  loadFailed.value = false
  loading.value = true
  dynamicComponent.value = defineRecoverableAsyncModal({
    cacheKey: targetName,
    loader: () => import(`../../apps/${targetName}/index.vue`)
      .finally(() => {
        if (props.componentName === targetName)
          loading.value = false
      }),
    onLoadError: () => {
      if (props.componentName === targetName) {
        loading.value = false
        loadFailed.value = true
        dynamicComponent.value = null
      }
      notifyAsyncModalLoadError(ms, t('common.networkError'), t('common.refresh'))
    },
  })
}

watch(() => props.componentName, () => {
  updateComponent()
})

onMounted(() => {
  updateComponent()
})
</script>

<template>
  <div class="h-full">
    <NSpin :show="loading" style="height: 100%;" content-style="height: 100%;" :delay="500" description="loading...">
      <component :is="dynamicComponent" v-if="dynamicComponent" />
      <div
        v-else-if="loadFailed"
        class="h-full flex flex-col items-center justify-center gap-3 p-6 text-center"
        data-testid="app-loader-error"
      >
        <span class="text-sm opacity-75">{{ $t('common.networkError') }}</span>
        <NButton size="small" type="primary" data-testid="app-loader-retry-btn" @click="updateComponent">
          {{ $t('common.retry') }}
        </NButton>
      </div>
      <div
        v-else-if="!componentName"
      >
        Component not found!
      </div>
    </NSpin>
  </div>
</template>
