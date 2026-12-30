import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('SMS Traffic queue and OTP are idempotent across retries, concurrency and event types', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-smstraffic-idempotency-'))
  const previousDb = process.env.SLOTGO_DB
  const previousKey = process.env.SLOTGO_KEY_FILE
  const previousNodeEnv = process.env.NODE_ENV
  const previousFetch = globalThis.fetch
  process.env.SLOTGO_DB = join(directory, 'smstraffic.sqlite')
  process.env.SLOTGO_KEY_FILE = join(directory, 'slotgo-key')
  process.env.NODE_ENV = 'test'
  let db: any
  try {
    const storage = await import('../server/storage')
    db = storage.sql
    const { encryptPlatformSecret } = await import('../server/secret-storage')
    const { sendSms } = await import('../server/sms-provider')
    const { queueSmsTraffic } = await import('../server/smstraffic')
    db.prepare("INSERT INTO smstraffic_organization_settings(account,mode,sender,secret,updated_at) VALUES(71,'organization','SlotGo',?,?)")
      .run(encryptPlatformSecret('123/test-secret'), Date.now())

    let fetchCalls = 0
    let releaseSend!: () => void
    const sendGate = new Promise<void>(resolve => { releaseSend = resolve })
    globalThis.fetch = (async (_input: string | URL | Request) => {
      fetchCalls++
      await sendGate
      return new Response(JSON.stringify({
        success: true,
        destinations: [{ phone: 79990000001, id: '98765432101234567890' }],
      }), { status: 200 })
    }) as typeof fetch

    const otpInput = {
      providerId: 'smstraffic', account: 71, recipient: '+79990000001',
      message: 'Ваш код: 123456', idempotencyKey: 'otp-request-key-0001',
    }
    const first = sendSms(otpInput)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fetchCalls, 1)

    await assert.rejects(
      sendSms(otpInput),
      (error: any) => error.httpStatus === 409 && /уже обрабатывается|не подтверждён/i.test(error.message),
    )
    releaseSend()
    const firstResult = await first
    assert.equal(firstResult.providerMessageId, '98765432101234567890')

    const replay = await sendSms(otpInput)
    assert.deepEqual(replay, firstResult)
    assert.equal(fetchCalls, 1)

    await assert.rejects(
      sendSms({ ...otpInput, message: 'Другой код: 654321' }),
      (error: any) => error.httpStatus === 409 && /другого SMS-запроса/i.test(error.message),
    )
    await assert.rejects(
      sendSms({ ...otpInput, recipient: '+79990000002' }),
      (error: any) => error.httpStatus === 409,
    )
    assert.equal(fetchCalls, 1)

    // The same caller key in a different event type is a different logical notification.
    assert.equal(queueSmsTraffic(71, 'booking', otpInput.idempotencyKey, otpInput.recipient, 'Запись создана'), true)
    assert.equal(queueSmsTraffic(71, 'booking', otpInput.idempotencyKey, otpInput.recipient, 'Запись создана'), true)
    assert.equal(queueSmsTraffic(71, 'booking', otpInput.idempotencyKey, otpInput.recipient, 'Другой текст'), false)
    assert.equal(queueSmsTraffic(71, 'reminder', otpInput.idempotencyKey, otpInput.recipient, 'Напоминание'), true)
    const rows = db.prepare('SELECT event_type,event_key,request_hash,status FROM smstraffic_outbox ORDER BY id').all() as any[]
    assert.equal(rows.length, 3)
    assert.equal(rows[0].event_type, 'otp')
    assert.equal(rows[1].event_type, 'booking')
    assert.equal(rows[2].event_type, 'reminder')
    assert.ok(rows.every(row => row.request_hash.length === 64))
  } finally {
    globalThis.fetch = previousFetch
    try { db?.close?.() } catch {}
    if (previousDb === undefined) delete process.env.SLOTGO_DB
    else process.env.SLOTGO_DB = previousDb
    if (previousKey === undefined) delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE = previousKey
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previousNodeEnv
    await rm(directory, { recursive: true, force: true })
  }
})

test('SMS Traffic never resends an OTP after an uncertain provider response', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-smstraffic-unknown-'))
  const previousDb = process.env.SLOTGO_DB
  const previousKey = process.env.SLOTGO_KEY_FILE
  const previousNodeEnv = process.env.NODE_ENV
  const previousFetch = globalThis.fetch
  process.env.SLOTGO_DB = join(directory, 'smstraffic.sqlite')
  process.env.SLOTGO_KEY_FILE = join(directory, 'slotgo-key')
  process.env.NODE_ENV = 'test'
  let db: any
  try {
    const storage = await import('../server/storage')
    db = storage.sql
    const { encryptPlatformSecret } = await import('../server/secret-storage')
    const { sendSms } = await import('../server/sms-provider')
    await import('../server/smstraffic')
    db.prepare("INSERT INTO smstraffic_organization_settings(account,mode,sender,secret,updated_at) VALUES(72,'organization','SlotGo',?,?)")
      .run(encryptPlatformSecret('123/test-secret'), Date.now())

    let fetchCalls = 0
    globalThis.fetch = (async () => {
      fetchCalls++
      throw new Error('network unavailable')
    }) as typeof fetch
    const input = {
      providerId: 'smstraffic', account: 72, recipient: '+79990000003',
      message: 'Ваш код: 112233', idempotencyKey: 'otp-uncertain-key-001',
    }
    await assert.rejects(sendSms(input))
    assert.equal(fetchCalls, 2) // primary + backup node; never a second submission
    const row = db.prepare("SELECT status,provider_message_id FROM smstraffic_outbox WHERE account=72 AND event_type='otp'").get() as any
    assert.equal(row.status, 'unknown')
    assert.equal(row.provider_message_id, null)

    await assert.rejects(sendSms(input), (error: any) => error.httpStatus === 409)
    assert.equal(fetchCalls, 2)
  } finally {
    globalThis.fetch = previousFetch
    try { db?.close?.() } catch {}
    if (previousDb === undefined) delete process.env.SLOTGO_DB
    else process.env.SLOTGO_DB = previousDb
    if (previousKey === undefined) delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE = previousKey
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previousNodeEnv
    await rm(directory, { recursive: true, force: true })
  }
})
