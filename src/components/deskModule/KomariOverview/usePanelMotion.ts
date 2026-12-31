import { computed, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { createOverviewMotion } from './motion'
import { usePanelState, useStudioStore } from '@/store'
import { isClearGlass } from '@/utils/panel/appearance'

export function usePanelMotion(expanded: Ref<boolean>) {
  const panel = usePanelState()
  const studio = useStudioStore()
  const clear = computed(() => isClearGlass(panel.activePanelConfig.cardSurface))
  const prefersReduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const reduced = computed(() => prefersReduced.value || studio.config.effects.reduceMotion)
  const trigger = ref<HTMLButtonElement>()
  const bounds = ref<HTMLElement>()
  const dialog = ref<HTMLDialogElement>()
  const leaving = ref(false)
  const morphing = computed(() => clear.value && (expanded.value || leaving.value))

  function close(restoreFocus = true) {
    if (!clear.value) {
      dialog.value?.close()
      return
    }
    if (!expanded.value)
      return
    leaving.value = !reduced.value
    expanded.value = false
    if (restoreFocus)
      trigger.value?.focus({ preventScroll: true })
  }

  // The trigger and the non-modal dialog share one surface. Let clicks on
  // other controls finish at their original position before moving the grid.
  watch([expanded, clear], ([open, active], _, cleanup) => {
    if (!active || !open)
      return
    function outside(event: Event) {
      const target = event.target
      if (target instanceof Node && !trigger.value?.contains(target) && !dialog.value?.contains(target))
        close(false)
    }
    function dismiss(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented)
        return
      if (document.querySelector('.n-modal, .n-dialog, .leon-card-hold, .sortable-fallback, .leon-group-drag-chosen'))
        return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    document.addEventListener('click', outside, true)
    document.addEventListener('keydown', dismiss)
    cleanup(() => {
      document.removeEventListener('click', outside, true)
      document.removeEventListener('keydown', dismiss)
    })
  })

  // A removed overview (account changes, page hide, revoked permissions)
  // must never wait for an exit animation. Reset on theme switches too.
  watch(clear, () => {
    leaving.value = expanded.value = false
  })
  watch(bounds, (area, _, cleanup) => {
    const button = trigger.value
    const surface = dialog.value
    const content = surface?.querySelector('section')
    const anchor = area?.parentElement
    if (!area || !anchor || !button || !surface || !content) {
      leaving.value = false
      return
    }

    // Measure only stable boxes. The moving surface clips a full-size body
    // so a narrow intermediate frame never reflows or scales the data.
    const style = anchor.style
    const measure = () => {
      // Use the same local CSS pixels as the flex spacers. Interpolate
      // between two safe centres, independently of scroll and page zoom.
      const panel = getComputedStyle(area)
      const pill = getComputedStyle(button)
      const gutter = parseFloat(panel.right)
      const spare = parseFloat(getComputedStyle(anchor).width) - parseFloat(pill.width)
      style.setProperty('--start-shift', `${Math.min(0, spare / 2 - gutter)}px`)
      style.setProperty('--origin-width', pill.width)
      style.setProperty('--origin-height', pill.height)
      style.setProperty('--panel-width', panel.width)
      style.setProperty('--panel-shift', `${-gutter / 2}px`)
      style.setProperty('--body-height', `${content.offsetHeight}px`)
    }
    measure()
    const observer = window.ResizeObserver && new ResizeObserver(measure)
    for (const box of [area, button, content])
      observer?.observe(box)
    window.addEventListener('resize', measure)

    const motion = createOverviewMotion()
    let frame = 0
    let last = 0
    function paint(now: number) {
      frame = 0
      const state = motion.step(expanded.value, last ? (now - last) / 1000 : 0, reduced.value)
      style.setProperty('--expansion', String(state.expansion))
      style.setProperty('--reveal', String(state.opacity))
      style.setProperty('--drift', `${state.offset}px`)
      last = state.settled ? 0 : now
      if (!state.settled)
        frame = requestAnimationFrame(paint)
      else
        leaving.value = false
    }
    const stop = watch([expanded, reduced], () => {
      if (frame && !reduced.value)
        return
      cancelAnimationFrame(frame)
      paint(performance.now())
    }, { immediate: true })

    cleanup(() => {
      stop()
      cancelAnimationFrame(frame)
      observer?.disconnect()
      window.removeEventListener('resize', measure)
      for (const key of ['origin-width', 'origin-height', 'panel-width', 'start-shift', 'panel-shift', 'body-height', 'expansion', 'reveal', 'drift'])
        style.removeProperty(`--${key}`)
    })
  }, { flush: 'post' })

  return { clear, reduced, morphing, trigger, bounds, dialog, close }
}
