<script setup lang="ts">
import { NButton, NCard, NInput, useMessage } from 'naive-ui'
import { onBeforeUnmount, ref, watch } from 'vue'
import NetworkModes from './NetworkModes.vue'
import { useNetworkMode } from '@/hooks/useNetworkMode'
import { networkPolicy } from '@/api/system/network'
import { useAuthStore } from '@/store'
import { t } from '@/locales'
import type { NetworkConfig } from '@/utils/network/detection'
import { parseNetworkConfig } from '@/utils/network/detection'

const { admin, accountId, refresh, sessionCurrent } = useNetworkMode()
const auth = useAuthStore()
const message = useMessage()
const draft = ref<NetworkConfig | null>(null)
const busy = ref(false)
const error = ref('')
let pending: AbortController | undefined

async function sync(config?: NetworkConfig) {
  pending?.abort()
  const token = auth.token
  if (!admin.value || !token || !sessionCurrent())
    return
  const request = new AbortController()
  pending = request
  busy.value = true
  error.value = ''
  try {
    const result = await networkPolicy(token, request.signal, config)
    if (request.signal.aborted || !sessionCurrent())
      return
    draft.value = config ?? parseNetworkConfig(result)
    if (!draft.value) {
      draft.value = { trustedOrigin: '', endpoint: '', marker: '' }
      error.value = 'invalid'
    }
    else if (config) {
      message.success(t('common.saveSuccess'))
      refresh()
    }
  }
  catch {
    if (!request.signal.aborted)
      error.value = 'failed'
  }
  finally {
    if (pending === request)
      busy.value = false
  }
}

function save() {
  if (!draft.value)
    return
  const config = parseNetworkConfig({
    trustedOrigin: draft.value.trustedOrigin.trim(),
    endpoint: draft.value.endpoint.trim(),
    marker: draft.value.marker.trim(),
  })
  if (!config)
    error.value = 'invalid'
  else
    sync(config)
}

watch([admin, accountId, () => auth.token], () => {
  draft.value = null
  sync()
}, { immediate: true, flush: 'sync' })
onBeforeUnmount(() => pending?.abort())
</script>

<template>
  <div class="space-y-3">
    <NCard size="small">
      <NetworkModes />
      <p class="mt-2 opacity-80 text-xs">
        {{ $t('network.hint') }}
      </p>
    </NCard>
    <NCard v-if="admin" size="small" data-testid="network-policy">
      <div class="space-y-3 text-xs">
        <div class="font-semibold">
          {{ $t('network.policy') }}
        </div>
        <p>{{ $t('network.scope') }}</p>
        <template v-if="draft">
          <label class="block">
            {{ $t('network.origin') }}
            <NInput v-model:value="draft.trustedOrigin" :disabled="busy" :maxlength="512" placeholder="https://panel.lan.test:8443" data-testid="network-origin" />
          </label>
          <label class="block">
            {{ $t('network.endpoint') }}
            <NInput v-model:value="draft.endpoint" :disabled="busy" :maxlength="512" placeholder="https://check.lan.test/id" data-testid="network-endpoint" />
          </label>
          <label class="block">
            {{ $t('network.marker') }}
            <NInput v-model:value="draft.marker" :disabled="busy" :maxlength="96" placeholder="sample_network_123" data-testid="network-marker" />
          </label>
          <p class="opacity-80">
            {{ $t('network.protocol') }}
          </p>
        </template>
        <p v-if="error" role="alert">
          {{ $t(`network.${error}`) }}
        </p>
        <NButton v-if="draft" size="small" type="primary" :loading="busy" data-testid="network-save" @click="save">
          {{ $t('common.save') }}
        </NButton>
        <NButton v-else size="small" :loading="busy" @click="sync()">
          {{ $t('network.reload') }}
        </NButton>
      </div>
    </NCard>
  </div>
</template>
