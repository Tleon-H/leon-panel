import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import CryptoJS from 'crypto-js'
import { deCrypto, enCrypto } from './index.ts'

const LEGACY_PAYLOAD = {
  data: {
    token: 'tok_legacy_123',
    userInfo: { id: 7, name: 'Leon' },
  },
  expire: null,
}

// Produced by full CryptoJS.AES.encrypt(JSON.stringify(LEGACY_PAYLOAD), '__CRYPTO_SECRET__')
const LEGACY_CIPHERTEXT = 'U2FsdGVkX1//ep4bAhLBa3TQ6tjmtA+ak+PXj/TeaI8cJS8o5Y57BDLpolNJfQzMZf8sBpqfSbB8WVWqTUp+Tjw8gqIegYaVO8EheA92upCKQIy8rlpa3Eg1lHN9bVNLkHRWBybBwLZm3d3ugd9Ilw=='

test('enCrypto and deCrypto round-trip structured payloads and stay compatible with full CryptoJS', () => {
  const sample = {
    token: 'abc-123',
    userInfo: { id: 42, username: 'leon', role: 1 },
    nested: ['zh-CN', 'en-US', true, 0],
  }

  const encrypted = enCrypto(sample)
  assert.equal(typeof encrypted, 'string')
  assert.notEqual(encrypted, JSON.stringify(sample))
  assert.deepEqual(deCrypto(encrypted), sample)

  // Full barrel CryptoJS must decrypt output produced by targeted sub-imports
  const legacyDecrypted = CryptoJS.AES.decrypt(encrypted, '__CRYPTO_SECRET__').toString(CryptoJS.enc.Utf8)
  assert.deepEqual(JSON.parse(legacyDecrypted), sample)
})

test('deCrypto decrypts known legacy ciphertext produced by full CryptoJS.AES.encrypt', () => {
  assert.deepEqual(deCrypto(LEGACY_CIPHERTEXT), LEGACY_PAYLOAD)
})

test('deCrypto returns null for empty ciphertext and never yields a value for wrong-secret ciphertext', () => {
  assert.equal(deCrypto(''), null)
  const wrongSecretCiphertext = CryptoJS.AES.encrypt(JSON.stringify({ ok: true }), '__WRONG_SECRET__').toString()
  try {
    assert.equal(deCrypto(wrongSecretCiphertext), null)
  }
  catch (err) {
    assert.ok(err instanceof Error)
  }
})

test('isolated process importing only crypto/index.ts handles CJK + emoji round-trip and legacy ciphertext without loading full crypto-js barrel', () => {
  const script = `
    import assert from 'node:assert/strict';
    import { enCrypto, deCrypto } from './src/utils/crypto/index.ts';
    const payload = { title: '你好 Leon 🚀✨', tags: ['中文', '日本語', '🔐'] };
    const encrypted = enCrypto(payload);
    assert.deepEqual(deCrypto(encrypted), payload);
    assert.deepEqual(deCrypto(${JSON.stringify(LEGACY_CIPHERTEXT)}), ${JSON.stringify(LEGACY_PAYLOAD)});
    console.log('ISOLATED_OK');
  `
  const out = execFileSync(
    process.execPath,
    ['--experimental-strip-types', '--import', './scripts/register-ts-extension.mjs', '--input-type=module', '-e', script],
    { encoding: 'utf8' },
  )
  assert.match(out, /ISOLATED_OK/)
})
