import test from 'node:test'
import assert from 'node:assert/strict'
import { encryptPlatformSecret, decryptPlatformSecret } from '../server/secret-storage'

test('platform integration secrets are encrypted and can be decrypted', () => {
  const secret = 'telegram-test-secret-123'
  const encrypted = encryptPlatformSecret(secret)
  assert.notEqual(encrypted, secret)
  assert.equal(decryptPlatformSecret(encrypted), secret)
})

test('AES-GCM rejects modified encrypted integration secrets', () => {
  const encrypted = encryptPlatformSecret('sensitive-value')
  const bytes = Buffer.from(encrypted, 'base64')
  bytes[bytes.length - 1] ^= 1
  assert.throws(() => decryptPlatformSecret(bytes.toString('base64')))
})
