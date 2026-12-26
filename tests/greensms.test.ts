import test from 'node:test'
import assert from 'node:assert/strict'
import { greenSmsRequest } from '../server/greensms-api'

test('GreenSMS request uses bearer token and accepts a JSON response', async () => {
  const originalFetch = globalThis.fetch
  let captured: { url: string; init?: RequestInit } | undefined
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    captured = { url: String(input), init }
    return new Response(JSON.stringify({ balance: 123.45 }), { status: 200 })
  }) as typeof fetch
  try {
    const result = await greenSmsRequest('test-token', '/account/balance', {}, 'GET')
    assert.equal(result.balance, 123.45)
    assert.equal(captured?.url, 'https://api3.greensms.ru/account/balance')
    assert.equal(captured?.init?.method, 'GET')
    const headers = new Headers(captured?.init?.headers)
    assert.equal(headers.get('Authorization'), 'Bearer test-token')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('GreenSMS request rejects provider errors without exposing credentials', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ error: 'Insufficient funds', code: -1 }), { status: 402 },
  )) as typeof fetch
  try {
    await assert.rejects(
      greenSmsRequest('do-not-log-this-token', '/sms/send', { to: '79990000000', txt: 'test' }, 'POST'),
      (error: Error & { providerCode?: number }) => {
        assert.match(error.message, /Insufficient funds/)
        assert.equal(error.providerCode, -1)
        assert.equal(error.message.includes('do-not-log-this-token'), false)
        return true
      },
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('GreenSMS request rejects invalid API paths and empty tokens', async () => {
  await assert.rejects(greenSmsRequest('', '/account/balance'), /Token/)
  await assert.rejects(greenSmsRequest('token', 'https://attacker.invalid/'), /метод/)
})

test('GreenSMS POST parameters are encoded in the URL as required by the official SDK', async () => {
  const originalFetch = globalThis.fetch
  let capturedUrl = ''
  let capturedMethod = ''
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input); capturedMethod = init?.method || ''
    return new Response(JSON.stringify({ request_id: 'request-123' }), { status: 200 })
  }) as typeof fetch
  try {
    const result = await greenSmsRequest('test-token', '/sms/send', {
      to: '79990000000', txt: 'Запись подтверждена', tag: 'slotgo-test',
    }, 'POST')
    const url = new URL(capturedUrl)
    assert.equal(capturedMethod, 'POST')
    assert.equal(url.pathname, '/sms/send')
    assert.equal(url.searchParams.get('to'), '79990000000')
    assert.equal(url.searchParams.get('txt'), 'Запись подтверждена')
    assert.equal(result.request_id, 'request-123')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('GreenSMS 301 response with request_id is treated as accepted by the provider', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ request_id: 'request-redirected' }), { status: 301, headers: { Location: 'https://api3.greensms.ru/sms/status' } },
  )) as typeof fetch
  try {
    const result = await greenSmsRequest('test-token', '/sms/send', { to: '79990000000', txt: 'test' }, 'POST')
    assert.equal(result.request_id, 'request-redirected')
  } finally {
    globalThis.fetch = originalFetch
  }
})
