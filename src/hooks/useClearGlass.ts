import { computed, inject, provide, ref } from 'vue'
import type { InjectionKey, Ref } from 'vue'
import { useMediaQuery } from '@vueuse/core'

const solidKey: InjectionKey<Readonly<Ref<boolean>>> = Symbol('clear-solid')

// One subscription per home, not one media listener per app card.
export function provideClearGlass() {
  const prefersSolid = useMediaQuery('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)')
  // A failed displacement map should never disable ordinary frosted glass.
  const unavailable = ref(!window.CSS?.supports?.('backdrop-filter', 'blur(2px)')
    && !window.CSS?.supports?.('-webkit-backdrop-filter', 'blur(2px)'))
  const solid = computed(() => unavailable.value || prefersSolid.value)
  provide(solidKey, solid)
  return { solid, unavailable }
}

export function useSolidGlass() {
  return inject(solidKey, ref(false))
}
