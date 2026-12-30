<script setup lang="ts">
import { onClickOutside } from '@vueuse/core'
import { NButton } from 'naive-ui'
import { computed, ref } from 'vue'
import NetworkModes from './NetworkModes.vue'
import { SvgIcon } from '@/components/common'
import { useNetworkMode } from '@/hooks/useNetworkMode'
import { t } from '@/locales'

defineProps<{ color: string; textColor: string }>()
const { mode, status, lanActive, summaryKey } = useNetworkMode()
const root = ref<HTMLElement>()
const expanded = ref(false)
const summary = computed(() => t(`network.short.${summaryKey.value}`))
const label = computed(() => [
  t('network.label'),
  t(`network.mode.${mode.value}`),
  ...(mode.value === 'auto' ? [t(`network.status.${status.value}`)] : []),
].join(' · '))

function escape(event: KeyboardEvent) {
  if (!expanded.value)
    return
  event.stopPropagation()
  expanded.value = false
  root.value?.querySelector('button')?.focus()
}

function leave(event: FocusEvent) {
  if (!root.value?.contains(event.relatedTarget as Node | null))
    expanded.value = false
}

onClickOutside(root, () => {
  expanded.value = false
})
</script>

<template>
  <div ref="root" class="network-control" @keydown.esc="escape" @focusout="leave">
    <NButton
      :color="color" :text-color="textColor" class="leon-control-btn"
      :title="summary" :aria-label="label" :aria-expanded="expanded"
      :aria-controls="expanded ? 'home-network-options' : undefined"
      data-testid="network-switch" :data-mode="mode" :data-status="status"
      @click="expanded = !expanded"
    >
      <template #icon>
        <SvgIcon class="text-[18px]" :icon="lanActive ? 'lucide:network' : 'lucide:globe'" />
      </template>
    </NButton>
    <!-- Keep the disclosure in DOM order between the trigger and Edit. -->
    <div v-if="expanded" id="home-network-options" class="network-popover">
      <div class="mb-2 text-xs">
        {{ summary }}
      </div>
      <NetworkModes />
    </div>
  </div>
</template>

<style scoped>
.network-control {
  display: flex;
}

.n-button-group--vertical .network-control > .leon-control-btn {
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
}

.n-button-group:not(.n-button-group--vertical) .network-control > .leon-control-btn {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.network-popover {
  --menu-width: min(274px, calc(100vw - var(--tools-space) - 20px));
  position: absolute;
  right: calc(100% + 14px);
  bottom: 0;
  width: var(--menu-width);
  max-height: calc(100dvh - 90px - env(safe-area-inset-bottom));
  overflow: auto;
  padding: 14px;
  border: 1px solid var(--leon-ui-border);
  border-radius: var(--leon-ui-radius, 12px);
  background: var(--leon-ui-surface);
  color: var(--leon-ui-text);
  box-shadow: 0 8px 28px rgb(0 0 0 / 18%);
}

.n-button-group:not(.n-button-group--vertical) .network-popover {
  /* Reduced motion disables transforms throughout the home page. */
  left: calc((100% - var(--menu-width)) / 2);
  right: auto;
  bottom: calc(100% + 14px);
}
</style>
