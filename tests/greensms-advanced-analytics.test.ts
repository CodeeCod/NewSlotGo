import test from 'node:test'
import assert from 'node:assert/strict'

test('GreenSMS advanced analytics compares channels, confirmed delivery cost and safe failure reasons per tenant', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-greensms-analytics-'))
  const previousDb = process.env.SLOTGO_DB
  const previousKey = process.env.SLOTGO_KEY_FILE
  process.env.SLOTGO_DB = join(directory, 'analytics.sqlite')
  process.env.SLOTGO_KEY_FILE = join(directory, 'slotgo-key')
  try {
    const storage = await import('../server/storage')
    await import('../server/greensms')
    const analytics = await import('../server/greensms-advanced-analytics')
    const db = storage.sql
    const now = Date.now()
    const insert = db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,created_at,updated_at,channel,error,provider_cost_minor,provider_cost_currency
    ) VALUES(?, 'platform', '79990000000', 'private message', 'SlotGo', 'created', ?, 'secret',
      ?, 0, 0, ?, ?, ?, ?, ?, ?)`)
    const add = (account: number, key: string, channel: string, status: string, error: string | null, cost: number | null, currency: string | null) =>
      insert.run(account, key, status, now, now, channel, error, cost, currency)

    add(21, 'sms-delivered', 'sms', 'delivered', null, 125, 'RUB')
    add(21, 'sms-read', 'sms', 'read', null, 50, 'RUB')
    add(21, 'sms-failed', 'sms', 'failed', 'Insufficient funds', null, null)
    add(21, 'sms-unknown', 'sms', 'unknown', 'request timed out', null, null)
    add(21, 'viber-delivered', 'viber', 'delivered', null, null, null)
    add(21, 'viber-undelivered', 'viber', 'undelivered', 'Delivery failed', null, null)
    add(21, 'wa-delivered-a', 'whatsapp', 'delivered', null, 80, 'RUB')
    add(21, 'wa-delivered-b', 'whatsapp', 'delivered', null, 120, 'RUB')
    add(22, 'other-tenant', 'sms', 'delivered', null, 999, 'RUB')

    let handlers: Record<string, (req: any, res: any) => void> = {}
    analytics.registerGreenSmsAdvancedAnalyticsRoutes({
      get(path: string, handler: (req: any, res: any) => void) { handlers[path] = handler },
    } as any)
    const call = (path: string, accountId: number | null, days: string | undefined) => {
      let status = 200
      let body: any
      const req = { query: days === undefined ? {} : { days } }
      const res = {
        locals: { id: accountId },
        status(value: number) { status = value; return this },
        send(value: string) { body = value; return this },
        json(value: unknown) { body = value; return this },
      }
      handlers[path](req, res)
      return { status, body }
    }

    const owner = call('/api/private/greensms/advanced-analytics', 21, '30')
    assert.equal(owner.status, 200)
    assert.equal(owner.body.total, 8)
    const sms = owner.body.byChannel.find((row: any) => row.channel === 'sms')
    assert.equal(sms.delivered, 2)
    assert.equal(sms.read, 1)
    assert.equal(sms.deliveryRate, 66.7)
    assert.equal(sms.costs[0].costMinor, 175)
    assert.equal(sms.costs[0].pricedDeliveredMessages, 2)
    assert.equal(sms.costs[0].costPerDeliveredMinor, 87.5)
    // Unknown delivery results are unresolved, not final outcomes, and stay outside the delivery-rate denominator.
    const whatsapp = owner.body.byChannel.find((row: any) => row.channel === 'whatsapp')
    assert.equal(whatsapp.delivered, 2)
    assert.equal(whatsapp.costs[0].costMinor, 200)
    assert.equal(whatsapp.costs[0].costPerDeliveredMinor, 100)
    const viber = owner.body.byChannel.find((row: any) => row.channel === 'viber')
    assert.equal(viber.costs[0].currency, 'UNCONFIRMED')
    assert.equal(viber.costs[0].costPerDeliveredMinor, null)
    assert.ok(owner.body.failureReasons.some((row: any) => row.reason === 'insufficient_funds'))
    assert.ok(owner.body.failureReasons.some((row: any) => row.reason === 'uncertain_result'))
    assert.equal(JSON.stringify(owner.body).includes('79990000000'), false)
    assert.equal(JSON.stringify(owner.body).includes('private message'), false)

    const admin = call('/api/admin/greensms/advanced-analytics', null, '30')
    assert.equal(admin.body.total, 9)
    const invalid = call('/api/private/greensms/advanced-analytics', 21, '14')
    assert.equal(invalid.status, 400)
  } finally {
    if (previousDb === undefined) delete process.env.SLOTGO_DB
    else process.env.SLOTGO_DB = previousDb
    if (previousKey === undefined) delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE = previousKey
    await rm(directory, { recursive: true, force: true })
  }
})
