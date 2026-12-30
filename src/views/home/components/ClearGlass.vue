<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { LENS_SCALE, fillLens } from '@/utils/panel/clearLens'
import type { LensKind } from '@/utils/panel/clearLens'

const props = defineProps<{ radius: number }>()
const emit = defineEmits<{ (e: 'unavailable'): void }>()
const svg = ref<SVGSVGElement>()
const phone = useMediaQuery('(max-width: 640px)')
const selector = '.search-container, .komari-anchor .pill, .leon-floating-dock, .leon-themed-card, .leon-themed-small-tile'
const filters = shallowRef(new Map<string, string>())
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
  if (!root)
    return
  const sizes = new Map<Element, string>()
  const release = (node: Element) => {
    sizes.delete(node)
    ;(node as HTMLElement).style.removeProperty('--clear-lens')
  }
  const resize = new ResizeObserver((entries) => {
    const next = new Map(filters.value)
    for (const { target, borderBoxSize } of entries) {
      const box = borderBoxSize[0]
      if (!box)
        continue
      const w = Math.round(box.inlineSize)
      const h = Math.round(box.blockSize)
      if (w < 8 || h < 8 || w * h > 180000) {
        release(target)
        continue
      }
      const kind = kindOf(target)
      const radius = Math.max(0, props.radius - (kind === 'meter' ? 2 : 0) - (phone.value ? kind === 'meter' ? 4 : 3 : 0))
      const key = `leon-lens-${kind}-${w}-${h}-${radius}-${Number(phone.value)}`
      if (!next.has(key)) {
        if (next.size >= 32) {
          release(target)
          continue
        }
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          emit('unavailable')
          return
        }
        const pixels = ctx.createImageData(w, h)
        fillLens(pixels.data, w, h, radius, kind, phone.value)
        ctx.putImageData(pixels, 0, 0)
        try {
          next.set(key, canvas.toDataURL())
        }
        catch {
          emit('unavailable')
          return
        }
      }
      sizes.set(target, key)
      ;(target as HTMLElement).style.setProperty('--clear-lens', `url("#${key}")`)
    }
    const inUse = new Set(sizes.values())
    for (const key of next.keys()) {
      if (!inUse.has(key))
        next.delete(key)
    }
    filters.value = next
  })
  const visible = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) {
        resize.observe(target)
      }
      else {
        resize.unobserve(target)
        release(target)
      }
    }
  }, { rootMargin: '160px' })
  function track(node: Element) {
    if (root?.contains(node)) {
      visible.observe(node)
    }
    else {
      visible.unobserve(node)
      resize.unobserve(node)
      release(node)
    }
  }
  root.querySelectorAll(selector).forEach(track)
  const changes = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes).concat(Array.from(record.removedNodes))) {
        if (!(node instanceof HTMLElement))
          continue
        if (node.matches(selector))
          track(node)
        node.querySelectorAll(selector).forEach(track)
      }
    }
  })
  changes.observe(root, { childList: true, subtree: true })
  dispose = () => {
    changes.disconnect()
    visible.disconnect()
    resize.disconnect()
    sizes.forEach((_, node) => release(node))
    filters.value = new Map()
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
        <feDisplacementMap in="SourceGraphic" in2="lens" :scale="LENS_SCALE" xChannelSelector="R" yChannelSelector="G" />
        <feGaussianBlur stdDeviation="0.72" result="glass" />
        <feColorMatrix in="lens" type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 1 0 0" />
        <feComposite in2="glass" operator="over" />
      </filter>
    </defs>
  </svg>
</template>
