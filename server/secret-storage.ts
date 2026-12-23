import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function key() {
  const file = process.env.SLOTGO_KEY_FILE || join(homedir(), '.slotgo-mail-key')
  if (!existsSync(file)) writeFileSync(file, randomBytes(32), { mode: 0o600, flag: 'wx' })
  const value = readFileSync(file)
  if (value.length !== 32) throw new Error('SLOTGO_KEY_FILE must contain a 32-byte key')
  return value
}

export function encryptPlatformSecret(input: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), iv)
  const body = Buffer.concat([cipher.update(input, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
}

export function decryptPlatformSecret(input: string) {
  const bytes = Buffer.from(input, 'base64')
  if (bytes.length < 28) throw new Error('Encrypted secret is invalid')
  const decipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12))
  decipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
}
