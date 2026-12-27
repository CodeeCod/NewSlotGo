import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const directory = await mkdtemp(join(tmpdir(), 'slotgo-greensms-admin-channel-'))
const previousDb = process.env.SLOTGO_DB
const previousKey = process.env.SLOTGO_KEY_FILE
process.env.SLOTGO_DB = join(directory, 'greensms.sqlite')
process.env.SLOTGO_KEY_FILE = join(directory, 'slotgo-key')

const { sendGreenSmsChannelTest } = await import('../server/greensms')
const { sql } = await import('../server/storage')
const originalFetch = globalThis.fetch
const requestId = '12345678-1234-4234-8234-123456789012'
const template = '@template: 2265f0d8-1481-4fb5-a236-55aa63cd4ac1 { [[client]]; [[date]] }'

after(async () => {
  globalThis.fetch = originalFetch
  if (previousDb === undefined) delete process.env.SLOTGO_DB
  else process.env.SLOTGO_DB = previousDb
  if (previousKey === undefined) delete process.env.SLOTGO_KEY_FILE
  else process.env.SLOTGO_KEY_FILE = previousKey
  await rm(directory, { recursive: true, force: true })
})

test('platform Viber test send persists a paid test in the platform outbox', async () => {
  let requestedUrl = ''
  globalThis.fetch = (async (input: string | URL | Request) => {
    requestedUrl = String(input)
    return new Response(JSON.stringify({ request_id: requestId, cost: 1.25, currency: 'RUB' }), { status: 200 })
  }) as typeof fetch
  const result = await sendGreenSmsChannelTest('platform-token', 'viber', 'SlotGo', '+7 999 000-00-00', 'Проверка Viber', 0, 'platform', 'sms')
  const row = sql.prepare('SELECT * FROM greensms_outbox WHERE id=?').get(result.id) as any
  assert.equal(new URL(requestedUrl).pathname, '/viber/send')
  assert.equal(new URL(requestedUrl).searchParams.get('cascade'), 'sms')
  assert.equal(result.channel, 'viber')
  assert.equal(row.account, 0)
  assert.equal(row.account_scope, 'platform')
  assert.equal(row.event_type, 'test')
  assert.equal(row.channel, 'viber')
  assert.equal(row.status, 'accepted')
  assert.equal(row.provider_request_id, requestId)
  assert.equal(row.provider_cost_minor, 125)
  assert.equal(row.provider_cost_currency, 'RUB')
})

test('platform WhatsApp test send accepts the approved template and records the channel', async () => {
  let requestedUrl = ''
  globalThis.fetch = (async (input: string | URL | Request) => {
    requestedUrl = String(input)
    return new Response(JSON.stringify({ request_id: requestId, cost: 2, currency: 'RUB' }), { status: 200 })
  }) as typeof fetch
  const result = await sendGreenSmsChannelTest('platform-token', 'whatsapp', '79991112233', '79990000000', template, 0, 'platform')
  const row = sql.prepare('SELECT * FROM greensms_outbox WHERE id=?').get(result.id) as any
  assert.equal(new URL(requestedUrl).pathname, '/whatsapp/send')
  assert.equal(new URL(requestedUrl).searchParams.get('txt'), template)
  assert.equal(result.channel, 'whatsapp')
  assert.equal(row.account, 0)
  assert.equal(row.account_scope, 'platform')
  assert.equal(row.event_type, 'test')
  assert.equal(row.channel, 'whatsapp')
  assert.equal(row.status, 'accepted')
  assert.equal(row.provider_cost_minor, 200)
})

test('platform WhatsApp test send rejects an invalid Business API sender before contacting GreenSMS', async () => {
  let called = false
  globalThis.fetch = (async () => { called = true; return new Response(JSON.stringify({ request_id: requestId }), { status: 200 }) }) as typeof fetch
  await assert.rejects(sendGreenSmsChannelTest('platform-token', 'whatsapp', 'invalid-sender', '79990000000', template, 0, 'platform'), /номер Business API/)
  assert.equal(called, false)
  const count = sql.prepare("SELECT COUNT(*) AS count FROM greensms_outbox WHERE event_type='test'").get() as any
  assert.equal(count.count, 2)
})