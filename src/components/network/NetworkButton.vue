<script setup lang="ts">
import { NButton, NPopover } from 'naive-ui'
import { computed } from 'vue'
import NetworkModes from './NetworkModes.vue'
import { SvgIcon } from '@/components/common'
import { useNetworkMode } from '@/hooks/useNetworkMode'
import { t } from '@/locales'

defineProps<{ color: string; textColor: string }>()
const { mode, status } = useNetworkMode()
const lan = computed(() => mode.value === 'lan' || status.value === 'origin' || status.value === 'verified')
const label = computed(() => [
  t('network.label'),
  t(`network.mode.${mode.value}`),
  ...(mode.value === 'auto' ? [t(`network.status.${status.value}`)] : []),
].join(' · '))
</script>

<template>
  <NPopover trigger="click" placement="left-end" display-directive="if" :width="252">
    <template #trigger>
      <NButton
        :color="color" :text-color="textColor" class="leon-control-btn"
        :title="label" :aria-label="label"
        data-testid="network-switch" :data-mode="mode" :data-status="status"
      >
        <template #icon>
          <SvgIcon class="text-[18px]" :icon="lan ? 'lucide:network' : 'lucide:globe'" />
        </template>
      </NButton>
    </template>
    <NetworkModes />
  </NPopover>
</template>
