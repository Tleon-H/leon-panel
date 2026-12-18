<script setup lang="ts">
import { NButton } from 'naive-ui'
import { computed } from 'vue'
import { useNetworkMode } from '@/hooks/useNetworkMode'
import type { NetworkMode } from '@/utils/network/preference'

const { mode, status, signedIn, confirmed, choose, refresh } = useNetworkMode()
const choices = computed<NetworkMode[]>(() => signedIn.value ? ['auto', 'lan', 'default'] : ['lan', 'default'])
</script>

<template>
  <div class="space-y-2 text-xs">
    <div class="font-semibold">
      {{ $t('network.label') }}
    </div>
    <div class="flex flex-wrap gap-1" role="group" :aria-label="$t('network.label')">
      <NButton
        v-for="item in choices" :key="item" size="small"
        :type="mode === item ? 'primary' : 'default'"
        :aria-pressed="mode === item" :disabled="!confirmed"
        :data-testid="`network-mode-${item}`" @click="choose(item)"
      >
        {{ $t(`network.mode.${item}`) }}
      </NButton>
    </div>
    <p class="opacity-80 leading-relaxed">
      {{ $t(!confirmed ? 'network.unconfirmed' : signedIn ? 'network.consent' : 'network.guest') }}
    </p>
    <template v-if="mode === 'auto'">
      <p role="status" class="font-semibold">
        {{ $t(`network.status.${status}`) }}
      </p>
      <NButton size="small" secondary :loading="status === 'checking'" data-testid="network-retry" @click="refresh">
        {{ $t('network.retry') }}
      </NButton>
    </template>
  </div>
</template>
