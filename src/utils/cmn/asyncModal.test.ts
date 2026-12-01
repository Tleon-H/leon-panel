import assert from 'node:assert/strict'
import test from 'node:test'
import { createSSRApp, defineComponent, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { defineRecoverableAsyncModal } from './asyncModal.ts'

test('defineRecoverableAsyncModal calls onLoadError on failure and retries on subsequent mount', async () => {
  let attempts = 0
  const errors: Error[] = []

  const AsyncModal = defineRecoverableAsyncModal({
    loader: async () => {
      attempts += 1
      if (attempts === 1)
        throw new Error('503 chunk unavailable')
      return defineComponent({
        render: () => h('div', { 'data-ok': 'true' }, 'loaded'),
      })
    },
    onLoadError: (err) => {
      errors.push(err)
    },
  })

  // First mount fails -> triggers onLoadError and renders empty fallback
  const firstHtml = await renderToString(createSSRApp({
    render: () => h(AsyncModal),
  }))
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(attempts, 1)
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /503 chunk unavailable/)
  assert.equal(firstHtml, '<!---->')

  // Second mount retries loader and renders resolved component
  const secondHtml = await renderToString(createSSRApp({
    render: () => h(AsyncModal),
  }))
  assert.equal(attempts, 2)
  assert.equal(errors.length, 1)
  assert.match(secondHtml, /data-ok="true"/)
  assert.match(secondHtml, /loaded/)
})
