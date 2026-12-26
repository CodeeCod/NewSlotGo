import assert from 'node:assert/strict'
import test from 'node:test'
import { getGreenSmsHlrStatus, readGreenSmsHlrCost, sendGreenSmsHlrCheck } from '../server/greensms-api'

const REQUEST_ID = '12345678-1234-4234-8234-123456789012'

test('HLR send normalizes phone and sends one POST request to the documented endpoint', async () => {
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify({ request_id: REQUEST_ID, status: 'accepted' }), { status: 200 })
  }) as typeof fetch
  try {
    const result = await sendGreenSmsHlrCheck('test-token', '+7 (999) 000-00-00')
    assert.equal(result.phone, '79990000000')
    assert.equal(result.requestId, REQUEST_ID)
    assert.equal(calls.length, 1)
    assert.equal(new URL(calls[0].url).pathname, '/hlr/send')
    assert.equal(calls[0].init?.method, 'POST')
    assert.equal(new URL(calls[0].url).searchParams.get('to'), '79990000000')
    assert.equal(calls[0].init?.body, undefined)
    assert.equal((calls[0].init?.headers as Record<string, string>).Authorization, 'Bearer test-token')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('HLR send rejects invalid phone before contacting provider', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => {
    calls++
    return new Response('{}', { status: 200 })
  }) as typeof fetch
  try {
    await assert.rejects(sendGreenSmsHlrCheck('test-token', '12345'), /международном формате/)
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('HLR send marks a successful HTTP response without request ID as ambiguous', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(JSON.stringify({ status: 'accepted' }), { status: 200 })) as typeof fetch
  try {
    await assert.rejects(
      sendGreenSmsHlrCheck('test-token', '79990000000'),
      (error: Error & { ambiguous?: boolean }) => error.ambiguous === true && /повторять запрос нельзя/.test(error.message),
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('HLR status reads the original number and request ID without resubmitting', async () => {
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify({ status: 'Delivery success', status_code: 1 }), { status: 200 })
  }) as typeof fetch
  try {
    const result = await getGreenSmsHlrStatus('test-token', '+7 999 000-00-00', REQUEST_ID)
    const url = new URL(calls[0].url)
    assert.equal(url.pathname, '/hlr/status')
    assert.equal(url.searchParams.get('to'), '79990000000')
    assert.equal(url.searchParams.get('id'), REQUEST_ID)
    assert.equal(calls[0].init?.method, 'GET')
    assert.equal(result.status_code, 1)
    assert.equal(calls.length, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('HLR status rejects malformed request ID before contacting provider', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => {
    calls++
    return new Response('{}', { status: 200 })
  }) as typeof fetch
  try {
    await assert.rejects(getGreenSmsHlrStatus('test-token', '79990000000', 'not-an-id'), /Некорректный ID/)
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('HLR cost is recorded only when the provider explicitly returns amount and ISO currency', () => {
  assert.deepEqual(readGreenSmsHlrCost({ cost: '1.25', currency: 'rub' }), { amountMinor: 125, currency: 'RUB' })
  assert.deepEqual(readGreenSmsHlrCost({ price: 2, currency: 'EUR' }), { amountMinor: 200, currency: 'EUR' })
  assert.equal(readGreenSmsHlrCost({ cost: 1.25 }), null)
  assert.equal(readGreenSmsHlrCost({ cost: 'unknown', currency: 'RUB' }), null)
  assert.equal(readGreenSmsHlrCost({ cost: -1, currency: 'RUB' }), null)
})
