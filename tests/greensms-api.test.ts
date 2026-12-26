import test from 'node:test'
import assert from 'node:assert/strict'
import { getGreenSmsAccountOverview } from '../server/greensms-api'

test('GreenSMS account overview queries balance, tariff and general API status independently', async () => {
  const originalFetch = globalThis.fetch
  const paths: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input))
    paths.push(url.pathname)
    const payload = url.pathname === '/account/balance'
      ? { balance: '125.50', currency: 'RUB' }
      : url.pathname === '/account/tariff'
        ? { tariff: 'business', services: ['sms', 'viber'] }
        : { status: 'ok' }
    return new Response(JSON.stringify(payload), { status: 200 })
  }) as typeof fetch
  try {
    const result = await getGreenSmsAccountOverview('test-token')
    assert.deepEqual(paths.sort(), ['/account/balance', '/account/tariff', '/general/status'])
    assert.equal(result.balance.ok, true)
    assert.equal(result.balance.data?.balance, '125.50')
    assert.equal(result.tariff.ok, true)
    assert.equal(result.tariff.data?.tariff, 'business')
    assert.equal(result.serviceStatus.ok, true)
    assert.equal(result.serviceStatus.data?.status, 'ok')
  } finally { globalThis.fetch = originalFetch }
})

test('GreenSMS account overview preserves successful methods when one API method fails', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname
    if (path === '/account/tariff') return new Response(JSON.stringify({ error: 'Tariff unavailable' }), { status: 403 })
    return new Response(JSON.stringify(path === '/account/balance' ? { balance: 10 } : { status: 'ok' }), { status: 200 })
  }) as typeof fetch
  try {
    const result = await getGreenSmsAccountOverview('test-token')
    assert.equal(result.balance.ok, true)
    assert.equal(result.tariff.ok, false)
    assert.match(result.tariff.error || '', /GreenSMS/)
    assert.equal(result.serviceStatus.ok, true)
  } finally { globalThis.fetch = originalFetch }
})
