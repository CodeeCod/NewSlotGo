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
    // Start from the previous outbox schema to verify additive upgrades in place.
    db.exec(`CREATE TABLE smstraffic_outbox(
      id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, account_scope TEXT NOT NULL,
      recipient TEXT NOT NULL, provider_message_id TEXT, tracking_data TEXT NOT NULL,
      status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      message TEXT NOT NULL DEFAULT '', sender TEXT NOT NULL DEFAULT '', secret_snapshot TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL DEFAULT 'test', event_key TEXT NOT NULL DEFAULT '', account_login TEXT NOT NULL DEFAULT '',
      attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX smstraffic_outbox_status_idx ON smstraffic_outbox(status,next_attempt,created_at);
    CREATE UNIQUE INDEX smstraffic_outbox_event_key_idx ON smstraffic_outbox(account,event_key) WHERE event_key<>'';`)
    const { sendSms } = await import('../server/sms-provider')
    const { queueSmsTraffic, cancelSmsTrafficAppointmentReminders } = await import('../server/smstraffic')
    const migratedColumns = new Set((db.pragma('table_info(smstraffic_outbox)') as { name: string }[]).map((column: any) => column.name))
    assert.ok(migratedColumns.has('request_hash'))
    assert.ok(migratedColumns.has('source_event_key'))
    assert.ok(migratedColumns.has('delivered_at'))
    const encryptedApiKey = encryptPlatformSecret('123/test-secret')
    db.prepare("INSERT INTO smstraffic_organization_settings(account,mode,sender,secret,updated_at) VALUES(71,'organization','SlotGo',?,?)")
      .run(encryptedApiKey, Date.now())

    // Legacy rows created before namespacing must still deduplicate on retry.
    const legacyNow = Date.now()
    db.prepare(`INSERT INTO smstraffic_outbox(
      account,account_scope,recipient,provider_message_id,tracking_data,status,created_at,updated_at,
      message,sender,secret_snapshot,event_type,event_key,account_login,attempts,next_attempt
    ) VALUES(71,'organization','79990000004','1122334455','legacy-otp-key-001','accepted',?,?, 'Старый код','SlotGo',?,'otp','legacy-otp-key-001','123',1,0)`)
      .run(legacyNow,legacyNow,encryptedApiKey)
    db.prepare(`INSERT INTO smstraffic_outbox(
      account,account_scope,recipient,tracking_data,status,created_at,updated_at,
      message,sender,secret_snapshot,event_type,event_key,account_login,attempts,next_attempt
    ) VALUES(71,'organization','79990000005','legacy-track-001','queued',?,?, 'Старое уведомление','SlotGo',?,'legacy','legacy-event-key-001','123',0,?)`)
      .run(legacyNow,legacyNow,encryptedApiKey,legacyNow)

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

    const legacyOtp = await sendSms({
      providerId: 'smstraffic', account: 71, recipient: '+79990000004',
      message: 'Старый код', idempotencyKey: 'legacy-otp-key-001',
    })
    assert.equal(legacyOtp.providerMessageId, '1122334455')
    assert.equal(fetchCalls, 0)
    assert.equal(queueSmsTraffic(71, 'legacy', 'legacy-event-key-001', '+79990000005', 'Старое уведомление'), true)
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM smstraffic_outbox WHERE account=71 AND event_type='legacy'").get().count, 1)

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
    assert.equal(rows.length, 5)
    assert.deepEqual(rows.map(row => row.event_type), ['otp','legacy','otp','booking','reminder'])
    assert.equal(rows[0].request_hash, '')
    assert.equal(rows[1].request_hash, '')
    assert.ok(rows.slice(2).every(row => row.request_hash.length === 64))

    // Reminder cancellation must also reach the selected SMS Traffic provider outbox.
    assert.equal(queueSmsTraffic(71, 'reminder24h', 'appointment-900-reminder24h-2027-01-03-10', '+79990000006', 'Напоминание о записи'), true)
    assert.equal(cancelSmsTrafficAppointmentReminders(71, 900), 1)
    assert.equal((db.prepare("SELECT status FROM smstraffic_outbox WHERE source_event_key LIKE 'appointment-900-%'").get() as any).status, 'cancelled')
    // A network timeout leaves the OTP in unknown state. Retrying the same key
    // must be rejected without issuing another provider request.
    db.prepare("INSERT INTO smstraffic_organization_settings(account,mode,sender,secret,updated_at) VALUES(72,'organization','SlotGo',?,?)")
      .run(encryptPlatformSecret('123/test-secret'), Date.now())
    let uncertainCalls = 0
    globalThis.fetch = (async () => {
      uncertainCalls++
      throw new Error('network unavailable')
    }) as typeof fetch
    const uncertainInput = {
      providerId: 'smstraffic', account: 72, recipient: '+79990000003',
      message: 'Ваш код: 112233', idempotencyKey: 'otp-uncertain-key-001',
    }
    await assert.rejects(sendSms(uncertainInput))
    assert.equal(uncertainCalls, 2) // primary + backup node
    const uncertainRow = db.prepare("SELECT status,provider_message_id FROM smstraffic_outbox WHERE account=72 AND event_type='otp'").get() as any
    assert.equal(uncertainRow.status, 'unknown')
    assert.equal(uncertainRow.provider_message_id, null)
    await assert.rejects(sendSms(uncertainInput), (error: any) => error.httpStatus === 409)
    assert.equal(uncertainCalls, 2)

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
