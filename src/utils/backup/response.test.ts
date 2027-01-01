import assert from 'node:assert/strict'
import test from 'node:test'
import { asRequestFailure, isBackupVerificationRefusal } from '../request/failure.ts'
import { isZipContentType, readBackupFailure, secureBackupTransport } from './response.ts'

test('a zip response is accepted and an error message stays short', async () => {
  assert.equal(isZipContentType('application/zip'), true)
  assert.equal(isZipContentType('application/json; charset=utf-8'), false)
  const message = await readBackupFailure(new Blob([JSON.stringify({ msg: '当前使用的是 MySQL，这项功能不会导出数据库。' })]))
  assert.match(message, /MySQL/)
  const fallback = await readBackupFailure(new Blob(['not-json']))
  assert.equal(fallback, '备份导出失败')
  const huge = await readBackupFailure(new Blob([JSON.stringify({ msg: '测'.repeat(350) })]))
  assert.equal(huge.length, 300)
  const truncated = await readBackupFailure(new Blob([JSON.stringify({ msg: 'x'.repeat(800) })]))
  assert.equal(truncated, '备份导出失败')
})

test('password confirmation needs a secure page and API or loopback', () => {
  for (const origin of ['http://localhost:3002', 'http://127.0.0.1:1234', 'http://[::1]', 'https://panel.example'])
    assert.ok(secureBackupTransport(origin, '/api'))

  for (const origin of ['http://panel.example', 'http://localhost.example', 'http://127.0.0.1.example', 'http://192.0.2.1', 'file:///tmp/example', 'bad URL']) {
    assert.equal(secureBackupTransport(origin, '/api'), false)
    assert.equal(secureBackupTransport(origin, 'https://panel.example/api'), false)
  }
  assert.equal(secureBackupTransport('https://panel.example', 'http://panel.example/api'), false)
  assert.equal(isZipContentType('application/json; filename=application/zip'), false)
  assert.equal(isZipContentType('Application/ZIP; charset=binary'), true)
})

test('only the explicit backup verification maintenance refusal uses the page notice alone', () => {
  const path = '/backup/verification'
  const msg = '正在维护或等待恢复检查，本次请求未执行。请稍后再试。'
  const refusal = { response: { status: 503, data: { code: -1, msg } } }
  assert.equal(isBackupVerificationRefusal(path, refusal), true)
  assert.equal(asRequestFailure(refusal).message, msg)
  for (const other of ['/backup/export', '/backup/restore', '/user/updatePassword', '/login'])
    assert.equal(isBackupVerificationRefusal(other, refusal), false)
  for (const error of [
    new Error('Network Error'),
    { response: { status: 503, data: 'Gateway unavailable' } },
    { response: { status: 503, data: { code: -1, msg: 'Other error' } } },
    { response: { status: 503, data: { code: 1200, msg } } },
    { response: { status: 500, data: { code: -1, msg } } },
  ])
    assert.equal(isBackupVerificationRefusal(path, error), false)
})
