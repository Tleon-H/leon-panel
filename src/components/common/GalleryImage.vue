<script setup lang="ts">
import { NImage } from 'naive-ui'
import { onBeforeUnmount, onMounted } from 'vue'
import { useMediaSource } from '@/hooks/useMediaSource'

const props = defineProps<{
  src: string
  fileName: string
  lazy?: boolean
}>()
const { display } = useMediaSource(() => props.src)

// Naive UI's preview creates an unnamed anchor for its download action.
// Limit this to this gallery item's ephemeral URL and keep its image extension.
function nameDownload(event: MouseEvent) {
  const link = event.target
  if (!(link instanceof HTMLAnchorElement) || !display.value || link.href !== display.value || display.value === props.src)
    return
  const ext = props.src.match(/\.(png|jpe?g|webp|gif|ico|avif|bmp|apng|jfif|svg)$/i)?.[0] || ''
  const name = props.fileName || 'image'
  link.download = name.toLowerCase().endsWith(ext.toLowerCase()) ? name : name + ext
}
onMounted(() => document.addEventListener('click', nameDownload, true))
onBeforeUnmount(() => document.removeEventListener('click', nameDownload, true))
</script>

<template>
  <NImage
    v-if="display" :lazy="lazy" style="object-fit: contain;height: 100%;"
    :src="display" :img-props="{ 'data-media-src': src }"
  />
</template>
