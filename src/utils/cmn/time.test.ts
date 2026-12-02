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

test('timeFormat parses date-only strings as local midnight regardless of timezone', () => {
  assert.equal(timeFormat('2026-12-01'), '2026-12-01 00:00:00')
  assert.equal(timeFormat('  2024-02-29  '), '2024-02-29 00:00:00')
})

test('timeFormat parses local, ISO 8601, RFC3339 nanosecond, Date, and epoch inputs', () => {
  assert.equal(timeFormat('2026-12-01 09:05:03'), '2026-12-01 09:05:03')
  assert.equal(timeFormat('  2026-12-01   09:05  '), '2026-12-01 09:05:00')
  assert.equal(timeFormat('2026-12-01 09:05:03.125'), '2026-12-01 09:05:03')
  assert.equal(timeFormat('2026-12-01T09:05:03'), '2026-12-01 09:05:03')
  assert.equal(timeFormat('2024-02-29 12:00:00'), '2024-02-29 12:00:00')

  const isoUtc = '2026-06-15T12:30:45Z'
  assert.equal(timeFormat(isoUtc), formatDate(new Date(isoUtc), 'YYYY-MM-DD HH:mm:ss'))

  const rfcNano = '2026-06-15T12:30:45.123456789+08:00'
  assert.equal(timeFormat(rfcNano), formatDate(new Date('2026-06-15T12:30:45.123+08:00'), 'YYYY-MM-DD HH:mm:ss'))

  const dateObj = new Date(2026, 5, 15, 14, 20, 30)
  assert.equal(timeFormat(dateObj), '2026-06-15 14:20:30')
  assert.equal(timeFormat(dateObj.getTime()), '2026-06-15 14:20:30')
})

test('timeFormat rejects impossible calendar dates without silent JS Date rollover', () => {
  assert.equal(timeFormat('2026-02-30'), '')
  assert.equal(timeFormat('2026-02-30 09:05:03'), '')
  assert.equal(timeFormat('2026-04-31'), '')
  assert.equal(timeFormat('2026-04-31 12:00:00'), '')
  assert.equal(timeFormat('2026-02-29 12:00:00'), '')
  assert.equal(timeFormat('2026-02-30T12:00:00Z'), '')
  assert.equal(timeFormat('2026-13-01 00:00:00'), '')
  assert.equal(timeFormat('2026-01-01 25:00:00'), '')
  assert.equal(timeFormat('2026-01-01 12:60:00'), '')
})

test('timeFormat preserves 0000-0099 years without JS Date 1900-1999 mapping', () => {
  const zeroUtc = '0001-01-01T00:00:00Z'
  assert.equal(timeFormat(zeroUtc), formatDate(new Date(zeroUtc), 'YYYY-MM-DD HH:mm:ss'))
  assert.match(timeFormat(zeroUtc), /^000[01]-/)

  const offsetZero = '0001-01-01T09:05:03+08:00'
  assert.equal(timeFormat(offsetZero), formatDate(new Date(offsetZero), 'YYYY-MM-DD HH:mm:ss'))

  const year99 = '0099-12-31T23:59:59Z'
  assert.equal(timeFormat(year99), formatDate(new Date(year99), 'YYYY-MM-DD HH:mm:ss'))
  assert.match(timeFormat(year99), /^0(?:099|100)-/)

  assert.equal(timeFormat('0001-01-01'), '0001-01-01 00:00:00')
  assert.equal(timeFormat('0042-02-28'), '0042-02-28 00:00:00')
  assert.equal(timeFormat('0001-02-29'), '')
})

test('timeFormat returns empty string for nullish, blank, or invalid inputs', () => {
  assert.equal(timeFormat(), '')
  assert.equal(timeFormat(undefined), '')
  assert.equal(timeFormat(null), '')
  assert.equal(timeFormat(''), '')
  assert.equal(timeFormat('   '), '')
  assert.equal(timeFormat('not-a-date'), '')
  assert.equal(timeFormat('2026-12-01T'), '')
  assert.equal(timeFormat(Number.NaN), '')
  assert.equal(timeFormat(new Date(Number.NaN)), '')
})
