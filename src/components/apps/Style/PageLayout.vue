<script setup lang="ts">
import { onBeforeUnmount } from 'vue'
import { NCard, NInput, NInputNumber, NSwitch } from 'naive-ui'
import AppearanceRange from './AppearanceRange.vue'
import { usePanelState, useStudioStore } from '@/store'
import { maxWidthControlValue, maxWidthFromControl } from '@/utils/panel/maxWidth'

defineProps<{ disabled: boolean }>()
const emit = defineEmits<{ (e: 'saveClock'): void }>()
const panel = usePanelState()
const studio = useStudioStore()

let greetingTimer: ReturnType<typeof setTimeout> | undefined
function saveClock() {
  clearTimeout(greetingTimer)
  greetingTimer = undefined
  emit('saveClock')
}

function changeClock(key: 'enhancedClock' | 'clockGreeting') {
  studio.noteStudioEdit('effects', key)
  if (key === 'enhancedClock')
    return saveClock()
  clearTimeout(greetingTimer)
  greetingTimer = setTimeout(saveClock, 450)
}

onBeforeUnmount(() => {
  if (greetingTimer)
    saveClock()
})
</script>

<template>
  <div class="space-y-3" data-section="layout">
    <NCard size="small">
      <h3>{{ $t('apps.leonStudio.layoutModeTitle') }}</h3>
      <div class="layout-grid">
        <div class="width-row">
          <span>{{ $t('apps.baseSettings.maxWidth') }}</span>
          <NInputNumber
            :value="maxWidthControlValue(panel.panelConfig.maxWidth)"
            :input-props="{ 'aria-label': $t('apps.baseSettings.maxWidth') }"
            size="small"
            :disabled="disabled"
            :show-button="false"
            placeholder="1200"
            @update:value="panel.panelConfig.maxWidth = maxWidthFromControl($event)"
          />
          <select v-model="panel.panelConfig.maxWidthUnit" :disabled="disabled" :aria-label="$t('apps.baseSettings.unit')">
            <option>px</option>
            <option>%</option>
          </select>
        </div>
        <AppearanceRange v-model:value="panel.panelConfig.marginX" :label="$t('apps.baseSettings.leftRightMargin')" suffix="px" :disabled="disabled" :max="100" />
        <AppearanceRange v-model:value="panel.panelConfig.marginTop" :label="$t('apps.baseSettings.topMargin')" :disabled="disabled" :max="50" suffix="%" />
        <AppearanceRange v-model:value="panel.panelConfig.marginBottom" :label="$t('apps.baseSettings.bottomMargin')" :disabled="disabled" :max="50" suffix="%" />
      </div>
    </NCard>
    <NCard size="small">
      <h3>{{ $t('apps.leonStudio.headerModulesTitle') }}</h3>
      <label>
        {{ $t('apps.baseSettings.logo') }}
        <NInput v-model:value="panel.panelConfig.logoText" data-testid="layout-logo" :disabled="disabled" size="small" show-count :maxlength="20" />
      </label>
      <div class="layout-grid my-3">
        <div class="leon-toggle-row">
          {{ $t('apps.baseSettings.clockSecondShow') }}
          <NSwitch v-model:value="panel.panelConfig.clockShowSecond" data-testid="layout-seconds" :aria-label="$t('apps.baseSettings.clockSecondShow')" :disabled="disabled" />
        </div>
        <div class="leon-toggle-row">
          {{ $t('apps.leonStudio.fxEnhancedClock') }}
          <NSwitch v-model:value="studio.config.effects.enhancedClock" data-testid="layout-greeting" :aria-label="$t('apps.leonStudio.fxEnhancedClock')" :disabled="!studio.loaded" @update:value="changeClock('enhancedClock')" />
        </div>
        <div class="leon-toggle-row">
          {{ $t('apps.baseSettings.searchBar') }}
          <NSwitch v-model:value="panel.panelConfig.searchBoxShow" data-testid="layout-search" :aria-label="$t('apps.baseSettings.searchBar')" :disabled="disabled" />
        </div>
        <div v-if="panel.panelConfig.searchBoxShow" class="leon-toggle-row">
          {{ $t('apps.baseSettings.searchBarSearchItem') }}
          <NSwitch v-model:value="panel.panelConfig.searchBoxSearchIcon" :aria-label="$t('apps.baseSettings.searchBarSearchItem')" :disabled="disabled" />
        </div>
        <div class="leon-toggle-row">
          {{ $t('apps.baseSettings.systemMonitorStatus') }}
          <NSwitch v-model:value="panel.panelConfig.systemMonitorShow" :aria-label="$t('apps.baseSettings.systemMonitorStatus')" :disabled="disabled" />
        </div>
        <div v-if="panel.panelConfig.systemMonitorShow" class="leon-toggle-row">
          {{ $t('apps.baseSettings.showTitle') }}
          <NSwitch v-model:value="panel.panelConfig.systemMonitorShowTitle" :aria-label="$t('apps.baseSettings.showTitle')" :disabled="disabled" />
        </div>
        <div v-if="panel.panelConfig.systemMonitorShow" class="leon-toggle-row">
          {{ $t('apps.baseSettings.publicVisitModeShow') }}
          <NSwitch v-model:value="panel.panelConfig.systemMonitorPublicVisitModeShow" :aria-label="$t('apps.baseSettings.publicVisitModeShow')" :disabled="disabled" />
        </div>
        <div class="leon-toggle-row">
          {{ $t('apps.baseSettings.netModeChangeButtonShow') }}
          <NSwitch v-model:value="panel.panelConfig.netModeChangeButtonShow" :aria-label="$t('apps.baseSettings.netModeChangeButtonShow')" :disabled="disabled" />
        </div>
      </div>
      <label v-if="studio.loaded && studio.config.effects.enhancedClock" class="block mb-3">
        {{ $t('apps.leonStudio.fxClockGreeting') }}
        <NInput
          v-model:value="studio.config.effects.clockGreeting"
          size="small"
          :placeholder="$t('apps.leonStudio.fxClockGreetingPlaceholder')"
          :maxlength="80"
          @update:value="changeClock('clockGreeting')"
        />
      </label>
      <label>
        {{ $t('apps.baseSettings.customFooter') }}
        <NInput v-model:value="panel.panelConfig.footerHtml" :disabled="disabled" type="textarea" :rows="2" clearable />
      </label>
    </NCard>
  </div>
</template>

<style scoped>
h3 {
  font-size: 1.08em;
  font-weight: 600;
  margin-bottom: 0.6em;
}

.layout-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17em), 1fr));
  gap: 0.65em 1.3em;
  font-size: var(--lp-setting-size, 13px);
}

.width-row, .leon-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
}

.width-row :deep(.n-input-number) {
  width: 6em;
  flex-shrink: 0;
  margin-left: auto;
}

select {
  padding: 0.25em;
  border: 1px solid var(--leon-ui-border);
  border-radius: 6px;
  background: var(--leon-ui-surface);
}

.leon-toggle-row {
  padding-block: 0.4em;
  border-bottom: 1px solid var(--leon-ui-border);
}
</style>
