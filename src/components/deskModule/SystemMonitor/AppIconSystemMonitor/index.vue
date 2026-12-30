<script setup lang="ts">
import { computed, provide } from 'vue'
import { MonitorType } from '../typings'
import type { CardStyle } from '../typings'
import GenericMonitorCard from '../components/GenericMonitorCard/index.vue'
import CardCPU from './CPU.vue'
import Memory from './Memory.vue'
import Disk from './Disk.vue'
import { SvgIcon } from '@/components/common'
import { PanelPanelConfigStyleEnum } from '@/enums'
import { useSolidGlass } from '@/hooks/useClearGlass'
import { useThemeMode } from '@/hooks/useTheme'
import { usePanelState } from '@/store'
import { isClearGlass, resolveMonitorCardAppearance } from '@/utils/panel/appearance'

interface Prop {
  extendParam?: any
  iconTextColor?: string
  iconTextIconHideTitle: boolean
  cardTypeStyle: PanelPanelConfigStyleEnum
  monitorType: string
  cardStyle: CardStyle
}

const props = withDefaults(defineProps<Prop>(), {})
const panelState = usePanelState()
const { colorMode } = useThemeMode()
const solid = useSolidGlass()
const monitorAppearance = computed(() =>
  resolveMonitorCardAppearance(panelState.activePanelConfig, props.extendParam, colorMode.value, solid.value),
)

const effectiveTextColor = computed(() => monitorAppearance.value.textColor)
const clearMeter = computed(() => props.cardTypeStyle === PanelPanelConfigStyleEnum.info && isClearGlass(panelState.activePanelConfig.cardSurface) && monitorAppearance.value.usesThemeSurface)
provide('clearMeter', computed(() => clearMeter.value ? props.monitorType : ''))
// The narrow detail row renders outside the meter and its inherited ink protection.
provide('clearDetailBackground', computed(() => monitorAppearance.value.textBackground))
const effectiveProgressColor = computed(() => (clearMeter.value && (!props.extendParam?.progressColor || /^#(?:fff|ffffff)$/i.test(props.extendParam.progressColor)))
  ? 'var(--clear-fill, var(--clear-progress))'
  : monitorAppearance.value.progressColor)
const effectiveRailColor = computed(() => (clearMeter.value && (!props.extendParam?.progressRailColor || String(props.extendParam.progressRailColor).toLowerCase() === '#cfcfcfa8'))
  ? 'transparent'
  : monitorAppearance.value.railColor)

const iconText = computed(() => {
  switch (props.monitorType) {
    case MonitorType.cpu:
      return 'CPU'
    case MonitorType.disk:
      return props.extendParam.path
    case MonitorType.memory:
      return 'RAM'
  }
  return ''
})
const refreshInterval = 5000
</script>

<template>
  <div class="w-full" :data-meter="clearMeter ? monitorType : undefined" :style="{ '--leon-monitor-text-bg': monitorAppearance.textBackground }">
    <GenericMonitorCard
      :icon-text-icon-hide-title="false"
      :card-type-style="cardTypeStyle"
      :icon-text="iconText"
      :icon-text-color="iconTextColor"
      :text-color="effectiveTextColor"
      :background-color="extendParam?.backgroundColor"
    >
      <template #icon>
        <!-- 图标 -->
        <div class="app-icon w-full h-full flex items-center justify-center">
          <SvgIcon v-if="monitorType === MonitorType.cpu" icon="lucide:cpu" class="leon-monitor-ink text-[22px] sm:text-[26px]" :style="{ color: effectiveTextColor }" />
          <SvgIcon v-if="monitorType === MonitorType.memory" icon="lucide:memory-stick" class="leon-monitor-ink text-[22px] sm:text-[26px]" :style="{ color: effectiveTextColor }" />
          <SvgIcon v-if="monitorType === MonitorType.disk" icon="lucide:hard-drive" class="leon-monitor-ink text-[22px] sm:text-[26px]" :style="{ color: effectiveTextColor }" />
        </div>
      </template>
      <template #info>
        <div class="w-full min-w-0 flex items-center" :style="{ color: effectiveTextColor }">
          <CardCPU
            v-if="monitorType === MonitorType.cpu"
            :card-type-style="PanelPanelConfigStyleEnum.info"
            :progress-color="effectiveProgressColor"
            :progress-rail-color="effectiveRailColor"
            :text-color="effectiveTextColor"
            :refresh-interval="refreshInterval"
          />
          <Memory
            v-else-if="monitorType === MonitorType.memory"
            :card-type-style="PanelPanelConfigStyleEnum.info"
            :progress-color="effectiveProgressColor"
            :progress-rail-color="effectiveRailColor"
            :text-color="effectiveTextColor"
            :refresh-interval="refreshInterval"
          />
          <Disk
            v-else-if="monitorType === MonitorType.disk"
            :card-type-style="PanelPanelConfigStyleEnum.info"
            :progress-color="effectiveProgressColor"
            :progress-rail-color="effectiveRailColor"
            :text-color="effectiveTextColor"
            :path="extendParam?.path"
            :refresh-interval="refreshInterval"
          />
        </div>
      </template>
      <template #small>
        <CardCPU
          v-if="monitorType === MonitorType.cpu"
          :card-type-style="PanelPanelConfigStyleEnum.icon"
          :progress-color="effectiveProgressColor"
          :progress-rail-color="effectiveRailColor"
          :text-color="effectiveTextColor"
          :refresh-interval="refreshInterval"
        />
        <Memory
          v-else-if="monitorType === MonitorType.memory"
          :card-type-style="PanelPanelConfigStyleEnum.icon"
          :progress-color="effectiveProgressColor"
          :progress-rail-color="effectiveRailColor"
          :text-color="effectiveTextColor"
          :refresh-interval="refreshInterval"
        />
        <Disk
          v-else-if="monitorType === MonitorType.disk"
          :card-type-style="PanelPanelConfigStyleEnum.icon"
          :progress-color="effectiveProgressColor"
          :progress-rail-color="effectiveRailColor"
          :text-color="effectiveTextColor"
          :path="extendParam?.path"
          :refresh-interval="refreshInterval"
        />
      </template>
    </GenericMonitorCard>
  </div>
</template>
