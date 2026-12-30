import test from 'node:test'
import assert from 'node:assert/strict'
import { checkSmsTrafficAccount, normalizeSmsTrafficStatus, sendSmsTrafficMessage, smsTrafficRequest, smsTrafficRetryDelayMs, smsTrafficStaleSendCutoff, findUniqueSmsTrafficStatusMatch, normalizeSmsTrafficMessageId, findUniqueSmsTrafficCallbackMatch, normalizeSmsTrafficIdempotencyKey, normalizeSmsTrafficDeliveryDate, calculateSmsTrafficSegments } from '../server/smstraffic-api'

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
    await assert.rejects(sendSmsTrafficMessage('123/token', { recipient: '+78000000001', message: 'test', idempotencyKey: 'request-key-00001' }), (error: any) => error.httpStatus === 502 && error.providerRejected === true && /blocked/.test(error.message))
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

test('SMS Traffic sends JSON v2 request with idempotency key and parses the provider message id', async () => {
  const originalFetch = globalThis.fetch
  let body: any = null
  let authorization = ''
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body || '{}'))
    authorization = new Headers(init?.headers).get('Authorization') || ''
    return new Response(JSON.stringify({ success: true, destinations: [{ phone: 78000000001, id: '1046379029789147161', trackingData: body.destinations[0].trackingData }] }), { status: 200 })
  }) as typeof fetch
  try {
    const result = await sendSmsTrafficMessage('123/secret', { recipient: '+78000000001', message: 'Hello', sender: 'SlotGo', idempotencyKey: 'request-key-00001' })
    assert.equal(result.providerMessageId, '1046379029789147161')
    assert.equal(authorization, 'Bearer 123/secret')
    assert.equal(body.channels.sms.message, 'Hello')
    assert.equal(body.destinations[0].to, 78000000001)
    assert.equal(body.restrictiveId, 'request-key-00001')
  } finally { globalThis.fetch = originalFetch }
})

test('SMS Traffic maps documented terminal failures and buffered state', () => {
  assert.equal(normalizeSmsTrafficStatus('Rejected'), 'undelivered')
  assert.equal(normalizeSmsTrafficStatus('Expired'), 'undelivered')
  assert.equal(normalizeSmsTrafficStatus('Deleted'), 'undelivered')
  assert.equal(normalizeSmsTrafficStatus('Unknown status'), 'undelivered')
  assert.equal(normalizeSmsTrafficStatus('Buffered SMSC'), 'pending')
  assert.equal(normalizeSmsTrafficStatus(''), 'pending')
})

test('SMS Traffic 429 response is surfaced with Retry-After and is not retried on the backup node', async () => {
  let calls = 0
  const fetchImpl = (async () => {
    calls++
    return new Response(JSON.stringify({ error: { code: 429, message: 'Rate limit' } }), { status: 429, headers: { 'Retry-After': '30' } })
  }) as typeof fetch
  await assert.rejects(
    smsTrafficRequest('123/token','/v2/account',{fetchImpl}),
    (error: any) => error.httpStatus === 429 && error.retryAfter === '30',
  )
  assert.equal(calls,1)
})

test('SMS Traffic webhook secret requires a configured 32-character secret and compares safely', async () => {
  const { verifySmsTrafficWebhookSecret } = await import('../server/smstraffic-api')
  const secret = 'a'.repeat(64)
  assert.equal(verifySmsTrafficWebhookSecret(undefined, secret), false)
  assert.equal(verifySmsTrafficWebhookSecret('short', 'short'), false)
  assert.equal(verifySmsTrafficWebhookSecret(secret, secret), true)
  assert.equal(verifySmsTrafficWebhookSecret(secret, 'b'.repeat(64)), false)
  assert.equal(verifySmsTrafficWebhookSecret(secret, secret.slice(1)), false)
})


test('SMS Traffic Retry-After supports both delta seconds and HTTP dates with bounded delays', () => {
  const now = Date.parse('2026-12-30T10:00:00.000Z')
  assert.equal(smsTrafficRetryDelayMs('30', now), 30_000)
  assert.equal(smsTrafficRetryDelayMs('Wed, 30 Dec 2026 10:00:45 GMT', now), 45_000)
  assert.equal(smsTrafficRetryDelayMs('0', now), 1_000)
  assert.equal(smsTrafficRetryDelayMs('99999', now), 3_600_000)
  assert.equal(smsTrafficRetryDelayMs('invalid', now), 60_000)
})

test('SMS Traffic stale sending lease expires into reconciliation window, not automatic resend', () => {
  const now = Date.parse('2026-12-30T10:00:00.000Z')
  assert.equal(smsTrafficStaleSendCutoff(now), now - 120_000)
  assert.equal(smsTrafficStaleSendCutoff(now, 300_000), now - 300_000)
  assert.equal(smsTrafficStaleSendCutoff(now, 1_000), now - 30_000)
})


test('SMS Traffic status reconciliation accepts only unique provider ID or trackingData matches', () => {
  const accepted = { provider_message_id: '123456789', tracking_data: 'track-a', status: 'accepted' }
  const unknown = { provider_message_id: null, tracking_data: 'track-b', status: 'unknown' }
  assert.equal(findUniqueSmsTrafficStatusMatch([accepted, unknown], { smsId: '123456789' }), accepted)
  assert.equal(findUniqueSmsTrafficStatusMatch([accepted, unknown], { trackingData: 'track-b' }), unknown)
  assert.equal(findUniqueSmsTrafficStatusMatch([unknown, { ...unknown }], { trackingData: 'track-b' }), null)
  assert.equal(findUniqueSmsTrafficStatusMatch([accepted], { smsId: '999999999' }), null)
  assert.equal(findUniqueSmsTrafficStatusMatch([unknown], { smsId: '999999999', trackingData: 'track-b' }), unknown)
  const duplicateId = { ...accepted, tracking_data: 'track-b' }
  assert.equal(findUniqueSmsTrafficStatusMatch([accepted, duplicateId], { smsId: '123456789', trackingData: 'track-b' }), duplicateId)
})

test('SMS Traffic provider message IDs normalize strings and safe numeric values only', () => {
  assert.equal(normalizeSmsTrafficMessageId('12345678901234567890'), '12345678901234567890')
  assert.equal(normalizeSmsTrafficMessageId(123456789), '123456789')
  assert.equal(normalizeSmsTrafficMessageId(Number.MAX_SAFE_INTEGER + 1), null)
  assert.equal(normalizeSmsTrafficMessageId('not-an-id'), null)
  assert.equal(normalizeSmsTrafficMessageId(-1), null)
})

test('SMS Traffic callback updates require exactly one matching outbox row', () => {
  const row = { id: 7 }
  assert.equal(findUniqueSmsTrafficCallbackMatch([row]), row)
  assert.equal(findUniqueSmsTrafficCallbackMatch([]), null)
  assert.equal(findUniqueSmsTrafficCallbackMatch([row, { id: 8 }]), null)
})

test('SMS Traffic idempotency keys preserve short safe values and hash long or unsafe values without prefix collisions', () => {
  assert.equal(normalizeSmsTrafficIdempotencyKey('request-key-00001'), 'request-key-00001')
  const prefix = 'same-prefix-that-is-longer-than-thirty-six-characters-'
  const first = normalizeSmsTrafficIdempotencyKey(prefix + 'first')
  const second = normalizeSmsTrafficIdempotencyKey(prefix + 'second')
  assert.match(first, /^[a-f0-9]{36}$/)
  assert.match(second, /^[a-f0-9]{36}$/)
  assert.notEqual(first, second)
  assert.notEqual(normalizeSmsTrafficIdempotencyKey('request:key-00001'), normalizeSmsTrafficIdempotencyKey('request.key-00001'))
})


test('SMS Traffic normalizes valid provider delivery dates and rejects invalid values', () => {
  assert.equal(normalizeSmsTrafficDeliveryDate('2026-12-30T10:15:30.000Z'), Date.parse('2026-12-30T10:15:30.000Z'))
  assert.equal(normalizeSmsTrafficDeliveryDate('not-a-date'), null)
  assert.equal(normalizeSmsTrafficDeliveryDate(''), null)
  assert.equal(normalizeSmsTrafficDeliveryDate(1767090000000), null)
  assert.equal(normalizeSmsTrafficDeliveryDate('x'.repeat(81)), null)
})


test('SMS Traffic timeout on primary automatically switches to backup node', async () => {
  const calls: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    calls.push(String(input))
    if (calls.length === 1) throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
    return new Response(JSON.stringify({ success: true, data: { account: '12' } }), { status: 200 })
  }) as typeof fetch
  const result = await smsTrafficRequest('123/token', '/v2/account', { fetchImpl, timeoutMs: 1000 })
  assert.equal((result.data as any).account, '12')
  assert.match(calls[0], /api\.smstraffic\.ru/)
  assert.match(calls[1], /api2\.smstraffic\.ru/)
})

test('SMS Traffic 5xx on primary falls back to backup node', async () => {
  const calls: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    calls.push(String(input))
    if (calls.length === 1) return new Response(JSON.stringify({ error: { message: 'temporary upstream failure' } }), { status: 503 })
    return new Response(JSON.stringify({ success: true, data: { account: '22' } }), { status: 200 })
  }) as typeof fetch
  const result = await smsTrafficRequest('123/token', '/v2/account', { fetchImpl })
  assert.equal((result.data as any).account, '22')
  assert.equal(calls.length, 2)
  assert.match(calls[1], /api2\.smstraffic\.ru/)
})

test('SMS Traffic retries POST on backup after 5xx while preserving idempotency payload', async () => {
  const requests: Array<{ url: string; body: string }> = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), body: String(init?.body || '') })
    if (requests.length === 1) return new Response('temporary', { status: 502 })
    return new Response(JSON.stringify({ success: true, destinations: [{ phone: 78000000001, id: '123456789' }] }), { status: 200 })
  }) as typeof fetch
  const result = await sendSmsTrafficMessage('123/token', {
    recipient: '+78000000001', message: 'Retry safely', idempotencyKey: 'same-request-key-0001', fetchImpl,
  })
  assert.equal(result.providerMessageId, '123456789')
  assert.equal(requests.length, 2)
  assert.equal(JSON.parse(requests[0].body).restrictiveId, JSON.parse(requests[1].body).restrictiveId)
  assert.match(requests[0].url, /api\.smstraffic\.ru/)
  assert.match(requests[1].url, /api2\.smstraffic\.ru/)
})

test('SMS Traffic does not fail over on 429 because the quota applies to the account', async () => {
  let calls = 0
  const fetchImpl = (async () => {
    calls++
    return new Response(JSON.stringify({ error: { code: 429, message: 'Rate limit' } }), {
      status: 429, headers: { 'Retry-After': '15' },
    })
  }) as typeof fetch
  await assert.rejects(smsTrafficRequest('123/token', '/v2/account', { fetchImpl }), (error: any) =>
    error.httpStatus === 429 && error.retryAfter === '15' && error.retryable === true)
  assert.equal(calls, 1)
})

test('SMS Traffic surfaces backup-node 5xx as a retryable upstream failure', async () => {
  let calls = 0
  const fetchImpl = (async () => {
    calls++
    return new Response('upstream unavailable', { status: 503 })
  }) as typeof fetch
  await assert.rejects(smsTrafficRequest('123/token', '/v2/account', { fetchImpl }), (error: any) =>
    error.httpStatus === 503 && error.node === 'https://api2.smstraffic.ru')
  assert.equal(calls, 2)
})

test('SMS Traffic GSM-7 uses 160 septets for one part and 153 for concatenated parts', () => {
  assert.deepEqual(calculateSmsTrafficSegments('A'.repeat(160)), {
    encoding: 'GSM-7', units: 160, parts: 1, singlePartLimit: 160, multipartPartLimit: 153,
  })
  assert.equal(calculateSmsTrafficSegments('A'.repeat(161)).parts, 2)
  assert.equal(calculateSmsTrafficSegments('A'.repeat(306)).parts, 2)
  assert.equal(calculateSmsTrafficSegments('A'.repeat(307)).parts, 3)
})

test('SMS Traffic GSM-7 extension-table characters consume two septets each', () => {
  assert.deepEqual(calculateSmsTrafficSegments('^'.repeat(80)), {
    encoding: 'GSM-7', units: 160, parts: 1, singlePartLimit: 160, multipartPartLimit: 153,
  })
  assert.equal(calculateSmsTrafficSegments('^'.repeat(81)).units, 162)
  assert.equal(calculateSmsTrafficSegments('^'.repeat(81)).parts, 2)
  assert.equal(calculateSmsTrafficSegments('A'.repeat(152) + '^' + 'A'.repeat(152)).parts, 3)
})

test('SMS Traffic Cyrillic and other non-GSM characters use UCS-2 limits', () => {
  assert.deepEqual(calculateSmsTrafficSegments('Я'.repeat(70)), {
    encoding: 'UCS-2', units: 70, parts: 1, singlePartLimit: 70, multipartPartLimit: 67,
  })
  assert.equal(calculateSmsTrafficSegments('Я'.repeat(71)).parts, 2)
  assert.equal(calculateSmsTrafficSegments('Я'.repeat(134)).parts, 2)
  assert.equal(calculateSmsTrafficSegments('Я'.repeat(135)).parts, 3)
})

test('SMS Traffic UCS-2 counts UTF-16 surrogate pairs without splitting a character', () => {
  assert.deepEqual(calculateSmsTrafficSegments('😀'.repeat(35)), {
    encoding: 'UCS-2', units: 70, parts: 1, singlePartLimit: 70, multipartPartLimit: 67,
  })
  assert.equal(calculateSmsTrafficSegments('😀'.repeat(36)).parts, 2)
  assert.equal(calculateSmsTrafficSegments('Я'.repeat(66) + '😀'.repeat(3)).parts, 2)
})

test('SMS Traffic send rejects messages exceeding ten encoded parts before making a request', async () => {
  let calls = 0
  const fetchImpl = (async () => {
    calls++
    return new Response(JSON.stringify({ success: true, destinations: [{ phone: 78000000001, id: '123456789' }] }), { status: 200 })
  }) as typeof fetch
  await assert.rejects(
    sendSmsTrafficMessage('123/token', { recipient: '+78000000001', message: 'Я'.repeat(671), idempotencyKey: 'segment-limit-001', fetchImpl }),
    (error: any) => error.httpStatus === 400 && error.segmentation.parts === 11,
  )
  assert.equal(calls, 0)
})
