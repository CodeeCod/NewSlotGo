import test from 'node:test'
import assert from 'node:assert/strict'
import type { Express } from 'express'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('SMS Traffic callback reconciles unknown sends, stores provider ID and delivery time, and ignores duplicates', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-smstraffic-callback-'))
  const previousDb = process.env.SLOTGO_DB
  const previousKey = process.env.SLOTGO_KEY_FILE
  const previousNodeEnv = process.env.NODE_ENV
  const previousWebhookSecret = process.env.SLOTGO_SMSTRAFFIC_WEBHOOK_SECRET
  const secret = 'smstraffic-webhook-test-secret-0123456789'
  process.env.SLOTGO_DB = join(directory, 'smstraffic.sqlite')
  process.env.SLOTGO_KEY_FILE = join(directory, 'slotgo-key')
  process.env.NODE_ENV = 'test'
  process.env.SLOTGO_SMSTRAFFIC_WEBHOOK_SECRET = secret
  let db: any
  try {
    const storage = await import('../server/storage')
    db = storage.sql
    const { registerSmsTrafficRoutes } = await import('../server/smstraffic')
    let callback: ((req: any, res: any) => void) | undefined
    const app = {
      post(path: string, handler: (req: any, res: any) => void) {
        if (path === '/api/smstraffic/webhook') callback = handler
      },
      get() {},
      put() {},
    } as unknown as Express
    registerSmsTrafficRoutes(app, () => {})
    assert.ok(callback)

    const now = Date.now()
    const insert = db.prepare(`INSERT INTO smstraffic_outbox(
      account,account_scope,recipient,tracking_data,status,created_at,updated_at,
      message,sender,secret_snapshot,event_type,event_key,account_login,attempts,next_attempt
    ) VALUES(17,'organization',?,?,'unknown',?,?, 'Test SMS','SlotGo','encrypted','test',?, 'test-login',1,0)`)
    insert.run('79990000001','tracking-unknown-1',now,now,'event-unknown-1')

    const invoke = (items: unknown[]) => {
      let statusCode = 0
      let responseBody = ''
      callback!({ query: { token: secret }, get: () => '', body: items }, {
        status(code: number) { statusCode = code; return this },
        send(value: string) { responseBody = value; return this },
      })
      return { statusCode, responseBody }
    }

    const deliveryDate = '2026-12-30T10:15:30.000Z'
    const deliveredCallback = [{
      login: 'test-login', sms_id: '12345678901234567890',
      phone_number: '79990000001', channel: 'sms',
      tracking_data: 'tracking-unknown-1', status: 'Delivered',
      delivery_date: deliveryDate,
    }]
    assert.deepEqual(invoke(deliveredCallback), { statusCode: 200, responseBody: 'OK' })
    const reconciled = db.prepare('SELECT provider_message_id,status,delivered_at FROM smstraffic_outbox WHERE event_key=?').get('event-unknown-1') as any
    assert.deepEqual(reconciled, {
      provider_message_id: '12345678901234567890',
      status: 'delivered',
      delivered_at: Date.parse(deliveryDate),
    })

    // A later conflicting callback must not move a terminal state backwards or sideways.
    invoke([{ ...deliveredCallback[0], status: 'Non Delivered', delivery_date: undefined }])
    const afterDuplicate = db.prepare('SELECT provider_message_id,status,delivered_at FROM smstraffic_outbox WHERE event_key=?').get('event-unknown-1') as any
    assert.deepEqual(afterDuplicate, reconciled)

    // Ambiguous tracking data must never update multiple possible recipients/rows.
    insert.run('79990000002','tracking-duplicate',now,now,'event-duplicate-1')
    insert.run('79990000002','tracking-duplicate',now,now,'event-duplicate-2')
    invoke([{
      login: 'test-login', sms_id: '22345678901234567890',
      phone_number: '79990000002', channel: 'sms',
      tracking_data: 'tracking-duplicate', status: 'Delivered',
      delivery_date: deliveryDate,
    }])
    const ambiguous = db.prepare("SELECT status,provider_message_id,delivered_at FROM smstraffic_outbox WHERE tracking_data='tracking-duplicate' ORDER BY id").all() as any[]
    assert.equal(ambiguous.length, 2)
    assert.ok(ambiguous.every(row => row.status === 'unknown' && row.provider_message_id === null && row.delivered_at === null))
  } finally {
    try { db?.close?.() } catch {}
    if (previousDb === undefined) delete process.env.SLOTGO_DB
    else process.env.SLOTGO_DB = previousDb
    if (previousKey === undefined) delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE = previousKey
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previousNodeEnv
    if (previousWebhookSecret === undefined) delete process.env.SLOTGO_SMSTRAFFIC_WEBHOOK_SECRET
    else process.env.SLOTGO_SMSTRAFFIC_WEBHOOK_SECRET = previousWebhookSecret
    await rm(directory, { recursive: true, force: true })
  }
})
