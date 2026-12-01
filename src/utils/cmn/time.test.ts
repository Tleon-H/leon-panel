import assert from 'node:assert/strict'
import test from 'node:test'
import { buildTimeString, formatDate, timeFormat } from './time.ts'

test('formatDate formats local date components with zero-padding for default and custom patterns', () => {
  const sample = new Date(2026, 0, 5, 7, 8, 9)
  assert.equal(formatDate(sample), '2026-01-05 07:08:09')
  assert.equal(formatDate(sample, 'YYYY-MM-DD HH:mm:ss'), '2026-01-05 07:08:09')
  assert.equal(formatDate(sample, 'YYYYMMDDHHmm'), '202601050708')
  assert.equal(formatDate(sample, ''), '2026-01-05 07:08:09')
  assert.equal(formatDate(new Date(Number.NaN)), '')
})

test('buildTimeString produces current local timestamp in default and compact export formats', () => {
  assert.match(buildTimeString(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  assert.match(buildTimeString('YYYY-MM-DD HH:mm:ss'), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  assert.match(buildTimeString('YYYYMMDDHHmm'), /^\d{12}$/)
})

test('timeFormat parses ISO 8601 strings, space-separated local strings, Date instances, and epoch timestamps', () => {
  assert.equal(timeFormat('2026-12-01 09:05:03'), '2026-12-01 09:05:03')
  assert.equal(timeFormat('  2026-12-01   09:05  '), '2026-12-01 09:05:00')
  assert.equal(timeFormat('2026-12-01 09:05:03.125'), '2026-12-01 09:05:03')

  const isoInput = '2026-06-15T12:30:45Z'
  const expectedIsoLocal = formatDate(new Date(isoInput), 'YYYY-MM-DD HH:mm:ss')
  assert.equal(timeFormat(isoInput), expectedIsoLocal)

  const dateObj = new Date(2026, 5, 15, 14, 20, 30)
  assert.equal(timeFormat(dateObj), '2026-06-15 14:20:30')
  assert.equal(timeFormat(dateObj.getTime()), '2026-06-15 14:20:30')
})

test('timeFormat returns empty string for nullish, blank, or invalid inputs', () => {
  assert.equal(timeFormat(), '')
  assert.equal(timeFormat(undefined), '')
  assert.equal(timeFormat(null), '')
  assert.equal(timeFormat(''), '')
  assert.equal(timeFormat('   '), '')
  assert.equal(timeFormat('not-a-date'), '')
  assert.equal(timeFormat('2026-99-99 25:61:61'), '')
  assert.equal(timeFormat(Number.NaN), '')
})
