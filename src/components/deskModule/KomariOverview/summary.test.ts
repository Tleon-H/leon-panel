import assert from 'node:assert/strict'
import test from 'node:test'
import { rate, safeOrigin, summary } from './summary.ts'
import type { VPSNode } from './summary.ts'

test('counts only explicit online reports and separates expiry categories', () => {
  const normal: VPSNode = {
    name: 'Sample',
    online: true,
    reported: null,
    cpu: null,
    memory: null,
    disk: null,
    load: null,
    in: null,
    out: null,
    expires: null,
    expiry: '',
    autoRenew: false,
  }
  assert.deepEqual(summary([]), { total: 0, online: 0, issues: 0, soon: 0, expired: 0 })
  assert.deepEqual(summary([normal]), { total: 1, online: 1, issues: 0, soon: 0, expired: 0 })
  assert.deepEqual(summary([
    ...Array.from({ length: 10 }, () => normal),
    { ...normal, online: false, expiry: 'expired' },
    { ...normal, online: null, expiry: 'soon' },
  ]), { total: 12, online: 10, issues: 2, soon: 1, expired: 1 })
})

test('link accepts only a bare HTTPS origin', () => {
  assert.equal(safeOrigin('https://example.test:8443/'), 'https://example.test:8443')
  for (const input of ['http://example.test', 'javascript:alert(1)', 'https://u@example.test', '//example.test', 'https://example.test/?x', 'https://example.test/a'])
    assert.equal(safeOrigin(input), undefined)
})

test('missing network rate is distinct from zero', () => {
  assert.equal(rate(null), '—')
  assert.equal(rate(0), '0 B/s')
  assert.equal(rate(2048), '2 KiB/s')
  assert.equal(rate(1048576), '1.0 MiB/s')
})
