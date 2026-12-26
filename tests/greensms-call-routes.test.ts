import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const directory = await mkdtemp(join(tmpdir(), 'slotgo-greensms-call-routes-'))
const previousDb = process.env.SLOTGO_DB
const previousKey = process.env.SLOTGO_KEY_FILE
process.env.SLOTGO_DB = join(directory, 'greensms.sqlite')
process.env.SLOTGO_KEY_FILE = join(directory, 'slotgo-key')

const { registerGreenSmsCallRoutes, getGreenSmsCallCostSummary } = await import('../server/greensms-call')
const { sql } = await import('../server/storage')
const { encryptPlatformSecret } = await import('../server/secret-storage')
const requestId = '12345678-1234-4234-8234-123456789012'
const handlers = new Map<string, Function>()
const app = {
  get: (path: string, handler: Function) => handlers.set('GET ' + path, handler),
  post: (path: string, handler: Function) => handlers.set('POST ' + path, handler),
}
let callPasswordEnabled = true
let incomingCallEnabled = true
const auditEvents: string[] = []
registerGreenSmsCallRoutes(app as any, (event) => auditEvents.push(event), {
  readPlatform: () => ({ enabled: true, secret: encryptPlatformSecret('platform-token') }),
  callPasswordEnabled: () => callPasswordEnabled,
  incomingCallEnabled: () => incomingCallEnabled,
})

async function invoke(method: string, path: string, body: unknown = {}, params: Record<string,string> = {}) {
  const handler = handlers.get(method + ' ' + path)
  assert.ok(handler, 'route handler registered: ' + method + ' ' + path)
  let statusCode = 200
  let payload: any
  const response = {
    status(code: number) { statusCode = code; return this },
    json(value: unknown) { payload = value; return this },
  }
  await handler({ body, params }, response)
  return { statusCode, payload }
}

after(async () => {
  globalThis.fetch = originalFetch
  try { sql.close() } catch {}
  if (previousDb === undefined) delete process.env.SLOTGO_DB
  else process.env.SLOTGO_DB = previousDb
  if (previousKey === undefined) delete process.env.SLOTGO_KEY_FILE
  else process.env.SLOTGO_KEY_FILE = previousKey
  await rm(directory, { recursive: true, force: true })
})

const originalFetch = globalThis.fetch

test('Call Password route persists a masked request and confirmed provider cost', async () => {
  let requestedUrl = ''
  globalThis.fetch = (async (input: string | URL | Request) => {
    requestedUrl = String(input)
    return new Response(JSON.stringify({ request_id: requestId, code: '4321', cost: 1.3, currency: 'RUB' }), { status: 200 })
  }) as typeof fetch
  const response = await invoke('POST', '/api/admin/greensms/calls/password', { phone: '+7 (999) 000-00-00', language: 'ru' })
  assert.equal(response.statusCode, 200)
  assert.equal(new URL(requestedUrl).pathname, '/call/send')
  assert.equal(new URL(requestedUrl).searchParams.get('to'), '79990000000')
  const row = sql.prepare('SELECT * FROM greensms_call_requests WHERE id=?').get(response.payload.id) as any
  assert.equal(row.kind, 'call_password')
  assert.equal(row.phone_masked, '79••••••00')
  assert.notEqual(row.phone_secret, '79990000000')
  assert.equal(row.provider_request_id, requestId)
  assert.equal(row.status, 'accepted')
  assert.equal(row.provider_cost_minor, 130)
  assert.equal(row.provider_cost_currency, 'RUB')
  const history = await invoke('GET', '/api/admin/greensms/calls')
  assert.equal(history.payload.rows[0].phone_masked, '79••••••00')
  assert.equal(history.payload.rows[0].result.code, undefined, 'verification code must not be exposed in history')
  assert.ok(auditEvents.some(event => event.includes('Call Password')))
})

test('incoming call route returns the number to call and records the request', async () => {
  let requestedUrl = ''
  globalThis.fetch = (async (input: string | URL | Request) => {
    requestedUrl = String(input)
    return new Response(JSON.stringify({ request_id: '12345678-1234-4234-8234-123456789013', number: '74951234567', cost: 0.35, currency: 'RUB' }), { status: 200 })
  }) as typeof fetch
  const response = await invoke('POST', '/api/admin/greensms/calls/incoming', { phone: '79990000001', tollFree: true })
  assert.equal(response.statusCode, 200)
  assert.equal(new URL(requestedUrl).pathname, '/call/receive')
  assert.equal(new URL(requestedUrl).searchParams.get('toll_free'), 'true')
  assert.equal(response.payload.number, '74951234567')
  const row = sql.prepare('SELECT * FROM greensms_call_requests WHERE id=?').get(response.payload.id) as any
  assert.equal(row.kind, 'incoming')
  assert.equal(row.provider_number, '74951234567')
  assert.equal(row.provider_cost_minor, 35)
})

test('call status refresh reads the existing request and never creates a second paid request', async () => {
  const saved = sql.prepare("SELECT id FROM greensms_call_requests WHERE kind='call_password' ORDER BY id DESC LIMIT 1").get() as any
  let requestedUrl = ''
  globalThis.fetch = (async (input: string | URL | Request) => {
    requestedUrl = String(input)
    return new Response(JSON.stringify({ status_code: 1, status: 'delivered' }), { status: 200 })
  }) as typeof fetch
  const response = await invoke('POST', '/api/admin/greensms/calls/:id/status', {}, { id: String(saved.id) })
  assert.equal(response.statusCode, 200)
  assert.equal(new URL(requestedUrl).pathname, '/call/status')
  assert.equal(new URL(requestedUrl).searchParams.get('id'), requestId)
  assert.equal(response.payload.status, 'completed')
  assert.equal((sql.prepare('SELECT COUNT(*) AS count FROM greensms_call_requests').get() as any).count, 2)
  assert.equal(getGreenSmsCallCostSummary(Date.now() - 60_000).total, 2)
})

test('disabled Call Password is rejected before a paid provider request', async () => {
  callPasswordEnabled = false
  let called = false
  globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as typeof fetch
  const response = await invoke('POST', '/api/admin/greensms/calls/password', { phone: '79990000000' })
  assert.equal(response.statusCode, 403)
  assert.equal(called, false)
  callPasswordEnabled = true
})

test('ambiguous incoming call response is stored as unknown and is not retried', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ accepted: true }), { status: 200 })) as typeof fetch
  const response = await invoke('POST', '/api/admin/greensms/calls/incoming', { phone: '79990000002' })
  assert.equal(response.statusCode, 502)
  assert.equal(response.payload.status, 'unknown')
  const row = sql.prepare('SELECT status FROM greensms_call_requests ORDER BY id DESC LIMIT 1').get() as any
  assert.equal(row.status, 'unknown')
})
