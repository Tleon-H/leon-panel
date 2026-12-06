import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { computeScrollEdgeState } from '@/utils/panel/scrollEdge'

export interface UseScrollEdgeFadeOptions {
  threshold?: number
  disabled?: Ref<boolean>
}

/**
 * Track top/bottom scroll overflow state passively so views can render non-blocking edge fades.
 */
export function useScrollEdgeFade(
  targetRef: Ref<HTMLElement | undefined | null>,
  options: UseScrollEdgeFadeOptions = {},
) {
  const scrollable = ref(false)
  const showTop = ref(false)
  const showBottom = ref(false)
  let resizeObserver: ResizeObserver | null = null
  let observedEl: HTMLElement | null = null
  let observedChild: Element | null = null

  function refresh() {
    const el = targetRef.value
    if (!el || options.disabled?.value) {
      scrollable.value = false
      showTop.value = false
      showBottom.value = false
      return
    }
    const state = computeScrollEdgeState({
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
      threshold: options.threshold,
    })
    scrollable.value = state.scrollable
    showTop.value = state.showTop
    showBottom.value = state.showBottom
  }

  function handleScroll() {
    refresh()
  }

  function detach() {
    if (observedEl) {
      observedEl.removeEventListener('scroll', handleScroll)
      observedEl = null
    }
    if (resizeObserver) {
      resizeObserver.disconnect()
      resizeObserver = null
    }
    observedChild = null
  }

  function attach(el: HTMLElement | undefined | null) {
    detach()
    if (!el) {
      refresh()
      return
    }
    observedEl = el
    el.addEventListener('scroll', handleScroll, { passive: true })
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        refresh()
      })
      resizeObserver.observe(el)
      if (el.firstElementChild) {
        observedChild = el.firstElementChild
        resizeObserver.observe(observedChild)
      }
    }
    refresh()
  }

  watch(targetRef, (el) => {
    nextTick(() => attach(el))
  })

  if (options.disabled) {
    watch(options.disabled, () => {
      nextTick(() => refresh())
    })
  }

  onMounted(() => {
    nextTick(() => attach(targetRef.value))
  })

  onBeforeUnmount(() => {
    detach()
  })

  return {
    scrollable,
    showTop,
    showBottom,
    refresh,
  }
}
