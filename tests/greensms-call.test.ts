import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getGreenSmsCallStatus,
  readGreenSmsCallCost,
  requestGreenSmsIncomingCall,
  sendGreenSmsCallPassword,
} from '../server/greensms-api'

const REQUEST_ID = '12345678-1234-4234-8234-123456789012'

test('Call Password sends one request with normalized phone and returns provider code', async () => {
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify({ request_id: REQUEST_ID, code: '4321', cost: '1.30', currency: 'RUB' }), { status: 200 })
  }) as typeof fetch
  try {
    const result = await sendGreenSmsCallPassword('test-token', '+7 (999) 000-00-00', 'ru', 'slotgo-call-test')
    assert.equal(result.phone, '79990000000')
    assert.equal(result.requestId, REQUEST_ID)
    assert.equal(result.code, '4321')
    assert.equal(calls.length, 1)
    assert.equal(new URL(calls[0].url).pathname, '/call/send')
    assert.equal(calls[0].init?.method, 'POST')
    assert.equal(new URL(calls[0].url).searchParams.get('to'), '79990000000')
    assert.equal(new URL(calls[0].url).searchParams.get('language'), 'ru')
    assert.equal(new URL(calls[0].url).searchParams.get('tag'), 'slotgo-call-test')
    assert.equal((calls[0].init?.headers as Record<string, string>).Authorization, 'Bearer test-token')
    assert.deepEqual(readGreenSmsCallCost(result.provider), { amountMinor: 130, currency: 'RUB' })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Call Password rejects invalid phone before contacting provider', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => { calls++; return new Response('{}', { status: 200 }) }) as typeof fetch
  try {
    await assert.rejects(sendGreenSmsCallPassword('test-token', '12345'), /международном формате/)
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Call Password marks a success without request ID as ambiguous and must not be retried', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(JSON.stringify({ code: '1234' }), { status: 200 })) as typeof fetch
  try {
    await assert.rejects(
      sendGreenSmsCallPassword('test-token', '79990000000'),
      (error: Error & { ambiguous?: boolean }) => error.ambiguous === true && /повторять запрос нельзя/.test(error.message),
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Call status reads the accepted request without sending another call', async () => {
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify({ status_code: 1, status: 'delivered' }), { status: 200 })
  }) as typeof fetch
  try {
    const result = await getGreenSmsCallStatus('test-token', REQUEST_ID)
    assert.equal(new URL(calls[0].url).pathname, '/call/status')
    assert.equal(new URL(calls[0].url).searchParams.get('id'), REQUEST_ID)
    assert.equal(new URL(calls[0].url).searchParams.get('extended'), 'true')
    assert.equal(calls[0].init?.method, 'GET')
    assert.equal(result.status_code, 1)
    assert.equal(calls.length, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Call status rejects malformed request ID before contacting provider', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => { calls++; return new Response('{}', { status: 200 }) }) as typeof fetch
  try {
    await assert.rejects(getGreenSmsCallStatus('test-token', 'not-an-id'), /Некорректный ID звонка/)
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('incoming call requests a provider number and returns the request ID', async () => {
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify({ request_id: REQUEST_ID, number: '74951234567', cost: 0.35, currency: 'RUB' }), { status: 200 })
  }) as typeof fetch
  try {
    const result = await requestGreenSmsIncomingCall('test-token', '+7 999 000-00-00', true, 'slotgo-receive-test')
    assert.equal(result.phone, '79990000000')
    assert.equal(result.requestId, REQUEST_ID)
    assert.equal(result.number, '74951234567')
    assert.equal(new URL(calls[0].url).pathname, '/call/receive')
    assert.equal(calls[0].init?.method, 'POST')
    assert.equal(new URL(calls[0].url).searchParams.get('to'), '79990000000')
    assert.equal(new URL(calls[0].url).searchParams.get('toll_free'), 'true')
    assert.deepEqual(readGreenSmsCallCost(result.provider), { amountMinor: 35, currency: 'RUB' })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('incoming call rejects invalid phone before contacting provider', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => { calls++; return new Response('{}', { status: 200 }) }) as typeof fetch
  try {
    await assert.rejects(requestGreenSmsIncomingCall('test-token', 'bad-number'), /международном формате/)
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('incoming call marks malformed provider response as ambiguous', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(JSON.stringify({ request_id: REQUEST_ID }), { status: 200 })) as typeof fetch
  try {
    await assert.rejects(
      requestGreenSmsIncomingCall('test-token', '79990000000'),
      (error: Error & { ambiguous?: boolean }) => error.ambiguous === true && /повторять запрос нельзя/.test(error.message),
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('call cost is accepted only with an explicit amount and ISO currency', () => {
  assert.deepEqual(readGreenSmsCallCost({ price: '1.75', currency: 'rub' }), { amountMinor: 175, currency: 'RUB' })
  assert.equal(readGreenSmsCallCost({ cost: 1.3 }), null)
  assert.equal(readGreenSmsCallCost({ cost: -1, currency: 'RUB' }), null)
  assert.equal(readGreenSmsCallCost({ cost: 'unknown', currency: 'RUB' }), null)
})
