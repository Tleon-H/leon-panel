<script setup lang="ts">
import { computed, nextTick, watch } from 'vue'
import { messages } from './messages'
import { rate, safeOrigin, summary } from './summary'
import { useOverview } from './useOverview'
import { usePanelMotion } from './usePanelMotion'
import { useAppStore, useAuthStore } from '@/store'

const app = useAppStore()
const auth = useAuthStore()
const text = computed(() => messages[app.language] || messages['zh-CN'])
const { enabled, hidden, overview, expanded, toggle } = useOverview()
const counts = computed(() => summary(overview.value?.nodes ?? []))
const origin = computed(() => safeOrigin(overview.value?.url ?? ''))
const { clear, reduced, morphing, trigger, bounds, dialog, close } = usePanelMotion(expanded)
const metrics = ['cpu', 'memory', 'disk'] as const

async function togglePanel() {
  if (clear.value) {
    if (expanded.value) {
      close()
    }
    else {
      trigger.value?.focus({ preventScroll: true })
      expanded.value = true
    }
    return
  }
  expanded.value = true
  await nextTick()
  dialog.value?.showModal()
}

let focusAfterToggle = false
function toggleVisibility() {
  focusAfterToggle = clear.value
  toggle()
}

watch(trigger, (button) => {
  if (!button || !focusAfterToggle)
    return
  focusAfterToggle = false
  if (document.activeElement === document.body)
    button.focus({ preventScroll: true })
}, { flush: 'post' })

function format(value: string | null, withTime = false) {
  if (!value)
    return '—'
  const date = new Date(value)
  const day = date.toLocaleDateString(app.language, { month: '2-digit', day: '2-digit', year: 'numeric' })
  if (!withTime)
    return day
  const time = date.toLocaleTimeString(app.language, { hour12: false })
  return date.toDateString() === new Date().toDateString() ? time : `${day} ${time}`
}

function state(online: boolean | null) {
  return online === true ? 'online' : online === false ? 'offline' : 'unknown'
}
</script>

<template>
  <div v-if="auth.userInfo?.role === 1" class="komari-anchor" :class="{ 'is-morphing': morphing, 'is-static': clear && reduced }">
    <button v-if="enabled && hidden" ref="trigger" type="button" class="pill restore" :aria-label="text.show" :title="text.show" @click="toggleVisibility">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
        <path d="M2 12Q12 -4 22 12Q12 28 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    </button>
    <button v-else-if="overview" ref="trigger" type="button" class="pill" aria-haspopup="dialog" :aria-expanded="expanded" @click="togglePanel">
      <i class="dot" :class="overview.unavailable || !counts.total ? 'unknown' : counts.issues ? 'offline' : 'online'" />
      <strong>VPS</strong>
      <span v-if="overview.unavailable">{{ text.unknown }}</span>
      <span v-else-if="!counts.total">{{ text.empty }}</span>
      <template v-else>
        <span>{{ counts.online }}/{{ counts.total }} {{ text.online }}</span>
        <span v-if="counts.issues" class="flag offline">
          <span class="long">{{ text.issues }}</span><span class="short">{{ text.shortIssues }}</span> {{ counts.issues }}
        </span>
        <span v-if="counts.soon" class="flag soon">{{ text.soon }} {{ counts.soon }}</span>
        <span v-if="counts.expired" class="flag offline">
          <span class="long">{{ text.expired }}</span><span class="short">{{ text.shortExpired }}</span> {{ counts.expired }}
        </span>
      </template>
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
        <path d="m4 6 4 4 4-4" />
      </svg>
    </button>

    <span v-if="morphing && overview" ref="bounds" class="panel-bounds" aria-hidden="true" />
    <dialog
      v-if="(expanded || morphing) && overview"
      ref="dialog"
      :open="(morphing && expanded) || undefined"
      :inert="expanded ? undefined : ''"
      :aria-hidden="expanded ? undefined : true"
      :role="expanded ? 'dialog' : undefined"
      :aria-label="text.title"
      @close="expanded = false"
      @click.self="close()"
    >
      <section>
        <header>
          <h2>{{ text.title }}</h2>
          <a v-if="origin" :href="origin" rel="noopener noreferrer" target="_blank">{{ text.link }} ↗</a>
          <button type="button" class="close" :aria-label="text.close" @click="close()">
            ×
          </button>
        </header>
        <p v-if="overview.unavailable" role="status" class="notice">
          {{ text.unavailable }}
        </p>
        <p v-else-if="!counts.total" class="notice">
          {{ text.empty }}
        </p>
        <div v-if="counts.total" class="rows" tabindex="0">
          <div class="row labels" aria-hidden="true">
            <span>{{ text.node }}</span><span>CPU</span><span>{{ text.memory }}</span><span>{{ text.disk }}</span>
            <span>{{ text.load }}</span><span>{{ text.traffic }}</span><span>{{ text.latest }}</span><span>{{ text.expires }}</span>
          </div>
          <article v-for="(node, i) in overview.nodes" :key="i" class="row">
            <div class="identity">
              <strong>{{ node.name || text.unnamed }}</strong>
              <span :class="state(node.online)"><i class="dot" />{{ text[state(node.online)] }}</span>
            </div>
            <div v-for="key in metrics" :key="key" class="metric">
              <small>{{ key === 'cpu' ? 'CPU' : text[key] }}</small>
              {{ node[key] === null ? '—' : `${node[key]}%` }}
              <div class="track">
                <div :style="{ width: `${node[key] || 0}%` }" />
              </div>
            </div>
            <div><small>{{ text.load }}</small>{{ node.load?.toFixed(2) ?? '—' }}</div>
            <div class="traffic">
              <small>{{ text.traffic }}</small><span>↓ {{ rate(node.in) }}</span><span>↑ {{ rate(node.out) }}</span>
            </div>
            <div class="date">
              <small>{{ text.latest }}</small>{{ format(node.reported, true) }}
            </div>
            <div class="date" :class="{ offline: node.expiry === 'expired', soon: node.expiry === 'soon' }">
              <small>{{ text.expires }}</small>{{ format(node.expires) }}
              <span v-if="node.expiry || node.autoRenew">{{ node.expiry ? text[node.expiry] : text.auto }}</span>
            </div>
          </article>
        </div>
        <footer>
          <span>{{ text.updated }} {{ format(overview.updated, true) }}</span>
          <button type="button" @click="toggleVisibility">
            {{ text.hide }}
          </button>
        </footer>
      </section>
    </dialog>
  </div>
</template>

<style scoped src="./overview.css"></style>

<style scoped src="./motion.css"></style>
