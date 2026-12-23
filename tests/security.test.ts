import test from 'node:test'
import assert from 'node:assert/strict'
import type { Request, Response } from 'express'
import { rateLimit, rateLimitStoreSize } from '../server/middleware/rateLimit'
import { securityHeaders } from '../server/middleware/security'

function response() {
  const headers = new Map<string, string>()
  let statusCode = 200
  let body: unknown
  const res = {
    headers,
    locals: {} as Record<string, unknown>,
    setHeader(name: string, value: string) { headers.set(name.toLowerCase(), value); return this },
    removeHeader(name: string) { headers.delete(name.toLowerCase()); return this },
    status(code: number) { statusCode = code; return this },
    json(value: unknown) { body = value; return this },
    get statusCode() { return statusCode },
    get body() { return body },
  }
  return res
}

function request(ip: string) {
  return { ip, secure: false, socket: {} } as unknown as Request
}

test('rate limit counters are isolated between middleware policies', () => {
  const strict = rateLimit({ windowMs: 60_000, max: 1 })
  const separate = rateLimit({ windowMs: 60_000, max: 1 })
  const relaxed = rateLimit({ windowMs: 60_000, max: 2 })
  const req = request('198.51.100.41')
  let nextCalls = 0
  const first = response()
  strict(req, first as unknown as Response, () => { nextCalls += 1 })
  assert.equal(nextCalls, 1)
  const blocked = response()
  strict(req, blocked as unknown as Response, () => { nextCalls += 1 })
  assert.equal(blocked.statusCode, 429)
  const separateRes = response()
  separate(req, separateRes as unknown as Response, () => { nextCalls += 1 })
  assert.equal(separateRes.statusCode, 200)
  for (let i = 0; i < 2; i += 1) {
    const res = response()
    relaxed(req, res as unknown as Response, () => { nextCalls += 1 })
    assert.equal(res.statusCode, 200)
  }
  assert.equal(nextCalls, 4)
})

test('rate limiter evicts old client keys at its configured memory ceiling', () => {
  const limited = rateLimit({ windowMs: 60_000, max: 10, maxEntries: 2 })
  for (const ip of ['198.51.100.51', '198.51.100.52', '198.51.100.53', '198.51.100.54']) {
    const res = response()
    limited(request(ip), res as unknown as Response, () => {})
    assert.equal(res.statusCode, 200)
    assert.ok(rateLimitStoreSize() <= 2)
  }
})

test('security headers allow Yandex Metrica frame and secure websocket without weakening script-src', () => {
  const first = response()
  const second = response()
  securityHeaders()(request('198.51.100.42'), first as unknown as Response, () => {})
  securityHeaders()(request('198.51.100.44'), second as unknown as Response, () => {})
  const csp = first.headers.get('content-security-policy') || ''
  const directives = new Map(csp.split(';').map((directive) => {
    const [name, ...values] = directive.trim().split(/\\s+/)
    return [name, values.join(' ')]
  }))
  const scriptSrc = directives.get('script-src') || ''
  const frameSrc = directives.get('frame-src') || ''
  const connectSrc = directives.get('connect-src') || ''
  const nonce = String(first.locals.cspNonce || '')
  assert.match(nonce, /^[A-Za-z0-9+/]+=*$/)
  assert.ok(scriptSrc.includes(`'nonce-${nonce}'`))
  assert.ok(!scriptSrc.includes("'unsafe-inline'"))
  assert.equal(directives.get('script-src-attr'), "'none'")
  assert.ok(frameSrc.includes('https://mc.yandex.ru'))
  assert.ok(connectSrc.includes('wss://mc.yandex.ru'))
  assert.notEqual(nonce, second.locals.cspNonce)
  assert.equal(first.headers.get('x-frame-options'), 'DENY')
  assert.equal(first.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(first.headers.get('referrer-policy'), 'strict-origin-when-cross-origin')
  assert.equal(first.headers.get('cross-origin-opener-policy'), 'same-origin')
  assert.equal(first.headers.has('strict-transport-security'), false)
  assert.equal(first.headers.has('x-powered-by'), false)
})

test('HSTS is emitted only for requests Express identifies as HTTPS', () => {
  const res = response()
  const req = { ip: '198.51.100.43', secure: true, socket: {} } as unknown as Request
  securityHeaders()(req, res as unknown as Response, () => {})
  assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains')
})
