import test from 'node:test'
import assert from 'node:assert/strict'
import { checkSmsTrafficAccount, normalizeSmsTrafficStatus, sendSmsTrafficMessage, smsTrafficRequest } from '../server/smstraffic-api'

test('SMS Traffic account reads balance from v2/account', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request) => {
    assert.equal(new URL(String(input)).pathname, '/v2/account')
    return new Response(JSON.stringify({ success: true, data: { account: '125.50' } }), { status: 200 })
  }) as typeof fetch
  try { assert.deepEqual(await checkSmsTrafficAccount('123/token'), { balance: '125.50', currency: 'RUB' }) }
  finally { globalThis.fetch = originalFetch }
})

test('SMS Traffic send handles per-recipient error even when request success is true', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(JSON.stringify({
    success: true, destinations: [{ phone: 78000000001, error: { code: 432, message: 'blocked' } }],
  }), { status: 200 })) as typeof fetch
  try {
    await assert.rejects(sendSmsTrafficMessage('123/token', { recipient: '+78000000001', message: 'test', idempotencyKey: 'request-key-00001' }), /blocked/)
  } finally { globalThis.fetch = originalFetch }
})

test('SMS Traffic retries the backup node only after primary network failure', async () => {
  const calls: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    calls.push(String(input))
    if (calls.length === 1) throw new Error('network')
    return new Response(JSON.stringify({ success: true, data: { account: '10' } }), { status: 200 })
  }) as typeof fetch
  const result = await smsTrafficRequest('123/token', '/v2/account', { fetchImpl })
  assert.equal((result.data as any).account, '10')
  assert.match(calls[0], /api\.smstraffic\.ru/)
  assert.match(calls[1], /api2\.smstraffic\.ru/)
})

test('SMS Traffic status normalization maps only terminal delivery states', () => {
  assert.equal(normalizeSmsTrafficStatus('Delivered'), 'delivered')
  assert.equal(normalizeSmsTrafficStatus('Read'), 'delivered')
  assert.equal(normalizeSmsTrafficStatus('Non Delivered'), 'undelivered')
  assert.equal(normalizeSmsTrafficStatus('Enroute'), 'pending')
  assert.equal(normalizeSmsTrafficStatus('provider-new-state'), 'unknown')
})
