import { computed, inject, provide, ref } from 'vue'
import type { InjectionKey, Ref } from 'vue'
import { useMediaQuery } from '@vueuse/core'

const solidKey: InjectionKey<Readonly<Ref<boolean>>> = Symbol('clear-solid')

// One subscription per home, not one media listener per app card.
export function provideClearGlass() {
  const prefersSolid = useMediaQuery('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)')
  const unavailable = ref(!window.IntersectionObserver || !window.ResizeObserver
    || !window.SVGFEDisplacementMapElement || !window.CSS?.supports('backdrop-filter', 'url(#lens)'))
  const solid = computed(() => unavailable.value || prefersSolid.value)
  provide(solidKey, solid)
  return { solid, unavailable }
}

export function useSolidGlass() {
  return inject(solidKey, ref(false))
}
