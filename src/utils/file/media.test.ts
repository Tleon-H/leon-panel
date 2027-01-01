import assert from 'node:assert/strict'
import test from 'node:test'
import { localMediaPath, readMedia } from './media.ts'

test('local media keeps historical path spellings and drops search and fragment before reading', () => {
  const origin = 'https://panel.invalid'
  assert.equal(localMediaPath('/uploads/path.svg?version=1#symbol', origin), '/uploads/path.svg')
  assert.equal(localMediaPath('./ploads/photo.png', origin), '/ploads/photo.png')
  assert.equal(localMediaPath('https://panel.invalid/gallery/site.ico', origin), '/gallery/site.ico')
  assert.equal(localMediaPath('uploads/a b.jpg', origin), '/uploads/a%20b.jpg')
  for (const src of [
    'https://example.invalid/uploads/image.svg', '//example.invalid/wall.jpg', 'https://panel.invalid:444/icon.png',
    '/assets/wallpapers/clear-light.webp', '/custom/example.svg', '/api/other', '/favicon.ico',
    'blob:https://panel.invalid/image', 'data:image/png;base64,YQ==', '/\\example.invalid/image.png',
  ])
    assert.equal(localMediaPath(src, origin), null)
})

test('media reads never follow redirects or put credentials in the address and reject non-image responses', async (t) => {
  const controller = new AbortController()
  const token = crypto.randomUUID()
  const responses = [
    new Response('png', { headers: { 'Content-Type': 'image/png' } }),
    new Response(null, { status: 204 }),
    new Response('no', { status: 404 }),
    new Response('<html>', { headers: { 'Content-Type': 'text/html' } }),
  ]
  const mock = t.mock.method(globalThis, 'fetch', async () => responses.shift())
  assert.equal((await readMedia('/uploads/test.png', token, controller.signal))?.type, 'image/png')
  assert.equal(await readMedia('/other', null, controller.signal), null)
  await assert.rejects(readMedia('/uploads/gone.png', null, controller.signal))
  await assert.rejects(readMedia('/uploads/test.png', null, controller.signal))
  for (const { arguments: [url, init] } of mock.mock.calls) {
    assert.equal(url, '/api/file/media')
    assert.equal(init?.mode, 'same-origin')
    assert.equal(init?.cache, 'no-store')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.signal, controller.signal)
    assert(!String(init?.body).includes(token))
  }
  assert.deepEqual(mock.mock.calls[0].arguments[1]?.headers, { token })
  assert.deepEqual(mock.mock.calls[1].arguments[1]?.headers, {})
})
