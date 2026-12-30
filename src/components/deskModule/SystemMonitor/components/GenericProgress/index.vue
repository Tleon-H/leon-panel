<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { NProgress } from 'naive-ui'
import { PanelPanelConfigStyleEnum } from '@/enums'

interface Prop {
  textColor: string
  progressColor: string
  progressRailColor: string
  progressHeight?: number
  percentage: number
  cardTypeStyle: PanelPanelConfigStyleEnum
  infoCardLeftText?: string
  infoCardRightText?: string
}

const props = defineProps<Prop>()
const meter = inject('clearMeter', ref(''))
const capacityRow = inject('clearCapacityRow', ref<HTMLElement>())
const detailBackground = inject('clearDetailBackground', ref<string>())
const detail = ref<HTMLElement>()
const showCapacity = ref(false)
const progress = ref<HTMLElement>()
// Blur fires between pointer down and click. Collapsing on blur would move
// the next app card out from under a finger and cancel the user's first tap.
watch(showCapacity, (visible, _, onCleanup) => {
  if (!visible)
    return
  const closeOutside = (event: MouseEvent) => {
    if (event.target instanceof Node && !progress.value?.contains(event.target) && !detail.value?.contains(event.target))
      showCapacity.value = false
  }
  document.addEventListener('click', closeOutside, true)
  onCleanup(() => document.removeEventListener('click', closeOutside, true))
})
watch(meter, () => {
  showCapacity.value = false
})

const resolvedProgressColor = computed(() => {
  if (props.percentage >= 85)
    return meter.value ? 'var(--clear-critical)' : '#ef4444'
  if (props.percentage >= 65)
    return meter.value ? 'var(--clear-warning)' : '#f59e0b'
  return props.progressColor
})
</script>

<template>
  <template v-if="cardTypeStyle === PanelPanelConfigStyleEnum.info">
    <div ref="progress" class="leon-monitor-progress w-full min-w-0 flex flex-col gap-1.5">
      <div
        class="leon-monitor-progress-header leon-monitor-ink flex flex-wrap items-baseline justify-between gap-x-1 min-w-0 text-xs leading-tight"
        :style="{ color: textColor }"
      >
        <span class="leon-monitor-progress-label font-semibold truncate max-w-full shrink-0" :title="infoCardLeftText">
          {{ meter === 'memory' ? $t('deskModule.systemMonitor.clearMemory') : meter === 'disk' ? $t('deskModule.systemMonitor.clearStorage') : infoCardLeftText }}
        </span>
        <span
          class="leon-monitor-progress-value max-w-full break-words font-mono tabular-nums text-[10px] sm:text-[11px]"
          :title="meter ? undefined : infoCardRightText"
        >
          <button
            v-if="meter"
            class="clear-usage"
            :class="{ wide: Math.round(percentage) === 100 }"
            type="button"
            :aria-expanded="showCapacity"
            :aria-description="`${infoCardLeftText} ${infoCardRightText}`"
            @click.stop="showCapacity = !showCapacity"
            @keydown.tab="showCapacity = false"
            @keydown.esc="showCapacity = false"
          >
            {{ Math.round(percentage) }}%
          </button>
          <template v-else>{{ infoCardRightText }}</template>
        </span>
      </div>
      <div class="leon-monitor-progress-bar w-full">
        <NProgress
          type="line"
          :color="resolvedProgressColor"
          :rail-color="progressRailColor"
          :height="progressHeight || 6"
          :percentage="percentage"
          :show-indicator="false"
          :stroke-width="15"
          class="w-full"
        />
      </div>
      <Teleport v-if="meter && showCapacity" :to="capacityRow" :disabled="!capacityRow">
        <div
          ref="detail"
          class="clear-capacity"
          :class="{ 'leon-themed-card': capacityRow }"
          :style="{ color: textColor, backgroundColor: detailBackground }"
          @pointerdown.stop.prevent
          @click.stop
        >
          <span class="clear-mount">{{ infoCardLeftText }}</span>
          <span v-for="(value, index) in infoCardRightText?.split('/')" :key="index" class="clear-amount">
            <small v-if="meter !== 'cpu'">{{ $t(index ? 'deskModule.systemMonitor.clearFree' : 'deskModule.systemMonitor.clearUsed') }}</small>
            <span>{{ value }}</span>
          </span>
        </div>
      </Teleport>
    </div>
  </template>
  <template v-else>
    <div class="w-full flex justify-center h-full mt-3">
      <NProgress
        :color="resolvedProgressColor"
        :rail-color="progressRailColor"
        type="dashboard"
        :percentage="percentage"
        :stroke-width="14"
        style="width: 50px;"
      >
        <div class="leon-monitor-ink font-mono tabular-nums font-semibold" style="font-size: 9px;" :style="{ color: textColor }">
          {{ percentage }}%
        </div>
      </NProgress>
    </div>
  </template>
</template>
