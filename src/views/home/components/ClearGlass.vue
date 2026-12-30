<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowReactive, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { LENS_SCALE, canUseLens, loadLens } from '@/utils/panel/clearLens'
import type { LensKind } from '@/utils/panel/clearLens'
import { createLensPool } from '@/utils/panel/clearLensPool'
import type { LensTarget } from '@/utils/panel/clearLensPool'
import { observeGlassScroll } from '@/utils/panel/clearScroll'

const props = defineProps<{ radius: number }>()
defineEmits<{ (e: 'unavailable'): void }>()
const svg = ref<SVGSVGElement>()
const phone = useMediaQuery('(max-width: 640px)')
const selector = '.search-container, .komari-anchor .pill, .leon-floating-dock, .leon-themed-card, .leon-themed-small-tile'
const excluded = '.leon-card-custom-bg, .leon-small-tile-fullbleed, .leon-edit-card-shell *'
const filters = shallowReactive(new Map<string, string>())
const targets = shallowReactive(new Map<Element, LensTarget>())
const pool = createLensPool(targets, filters)
let dispose: (() => void) | undefined

function kindOf(node: Element): LensKind {
  if (node.classList.contains('search-container'))
    return 'search'
  if (node.classList.contains('pill'))
    return 'pill'
  if (node.classList.contains('leon-floating-dock'))
    return 'tools'
  return node.closest('.system-monitor') ? 'meter' : 'card'
}

// Observe only mounted home surfaces. Equal geometry shares one map, even
// across hundreds of cards. Neither scrolling nor polling repaints the maps.
function attach() {
  dispose?.()
  const root = svg.value?.parentElement
  if (!root || !canUseLens())
    return
  const scroll = root.querySelector<HTMLElement>('.lp-home-scroll')
  const stopScroll = scroll && observeGlassScroll(scroll)
  const tracked = new Set<Element>()
  const resize = new ResizeObserver((entries) => {
    for (const { target, borderBoxSize } of entries) {
      const box = borderBoxSize?.[0]
      if (!box || !tracked.has(target))
        continue
      const w = Math.round(box.inlineSize)
      const h = Math.round(box.blockSize)
      if (w < 8 || h < 8 || w * h > 180000) {
        pool.release(target)
        continue
      }
      const kind = kindOf(target)
      const radius = Math.max(0, props.radius - (kind === 'meter' ? 2 : 0) - (phone.value ? kind === 'meter' ? 4 : 3 : 0))
      const key = `leon-lens-${kind}-${w}-${h}-${radius}-${Number(phone.value)}`
      pool.assign(target, key, () => loadLens(w, h, radius, kind, phone.value))
    }
  })
  const visible = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && tracked.has(target)) {
        resize.observe(target)
      }
      else {
        resize.unobserve(target)
        pool.release(target)
      }
    }
  }, { rootMargin: '160px' })
  function track(node: Element) {
    if (root?.contains(node) && node.matches(selector) && !node.matches(excluded)) {
      tracked.add(node)
      visible.observe(node)
    }
    else if (tracked.delete(node)) {
      visible.unobserve(node)
      resize.unobserve(node)
      pool.release(node)
    }
  }
  root.querySelectorAll(selector).forEach(track)
  const changes = new MutationObserver((records) => {
    for (const record of records) {
      // Vue may reuse an existing card when its background or edit mode changes.
      if (record.type === 'attributes' && record.target instanceof HTMLElement) {
        track(record.target)
        if (record.target.classList.contains('leon-card-item'))
          record.target.querySelectorAll(selector).forEach(track)
        continue
      }
      for (const node of Array.from(record.addedNodes).concat(Array.from(record.removedNodes))) {
        if (!(node instanceof HTMLElement))
          continue
        if (node.matches(selector))
          track(node)
        node.querySelectorAll(selector).forEach(track)
      }
    }
  })
  changes.observe(root, { childList: true, subtree: true, attributeFilter: ['class'] })
  dispose = () => {
    stopScroll?.()
    changes.disconnect()
    visible.disconnect()
    resize.disconnect()
    tracked.clear()
    pool.clear()
  }
}
onMounted(attach)
watch([phone, () => props.radius], attach, { flush: 'post' })
onBeforeUnmount(() => dispose?.())
</script>

<template>
  <svg ref="svg" width="0" height="0" class="absolute pointer-events-none" aria-hidden="true">
    <defs>
      <filter v-for="[id, url] of filters" :id="id" :key="id" x="0%" y="0%" width="100%" height="100%" color-interpolation-filters="sRGB">
        <!-- Intrinsic map dimensions match the border box. Percentages here
             resolve against the zero-size SVG viewport in Chromium. -->
        <feImage :href="url" preserveAspectRatio="none" result="lens" />
        <feDisplacementMap in="SourceGraphic" in2="lens" :scale="LENS_SCALE" xChannelSelector="R" yChannelSelector="G" result="glass" />
        <feColorMatrix in="lens" type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 1 0 0" />
        <feComposite in2="glass" operator="over" />
      </filter>
    </defs>
  </svg>
  <template v-for="[target, lens] of targets" :key="lens.id">
    <Teleport v-if="filters.has(lens.key)" :to="target">
      <span class="leon-clear-optics" aria-hidden="true" :style="{ '--clear-lens': `url('#${lens.key}')` }" />
    </Teleport>
  </template>
</template>

<style src="./clearOptics.css"></style>
