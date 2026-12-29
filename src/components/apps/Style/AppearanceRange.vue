<script setup lang="ts">
defineProps<{
  label: string
  value?: number | null
  max: number
  step?: number
  suffix?: string
  disabled: boolean
}>()
defineEmits<{ (e: 'update:value', value: number): void }>()
</script>

<template>
  <label>
    <span>{{ label }}</span>
    <input
      type="range"
      min="0"
      :max="max"
      :step="step ?? 1"
      :value="value ?? 0"
      :disabled="disabled"
      :aria-label="label"
      @input="$emit('update:value', ($event.target as HTMLInputElement).valueAsNumber)"
    >
    <output>{{ max === 1 ? Math.round((value ?? 0) * 100) : value ?? 0 }}{{ suffix }}</output>
  </label>
</template>

<style scoped>
label {
  display: flex;
  align-items: center;
  gap: 0.65em;
  font-size: var(--lp-setting-size, 13px);
}

input {
  flex: 1;
  min-width: 3em;
  height: 2em;
  accent-color: var(--leon-ui-primary);
}

output {
  min-width: 3.1em;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
</style>
