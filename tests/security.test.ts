import test from 'node:test'
import assert from 'node:assert/strict'
import type { Request, Response } from 'express'
import { rateLimit } from '../server/middleware/rateLimit'
import { securityHeaders } from '../server/middleware/security'

function response() {
  const headers = new Map<string, string>()
  let statusCode = 200
  let body: unknown
  const res = {
    headers,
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

test('security headers are applied and framework fingerprint is removed', () => {
  const headers = new Map<string, string>([['x-powered-by', 'Express']])
  const res = {
    setHeader(name: string, value: string) { headers.set(name.toLowerCase(), value) },
    removeHeader(name: string) { headers.delete(name.toLowerCase()) },
  }
  let continued = false
  securityHeaders()(request('198.51.100.42'), res as unknown as Response, () => { continued = true })

  assert.equal(continued, true)
  assert.equal(headers.get('x-frame-options'), 'DENY')
  assert.equal(headers.get('x-content-type-options'), 'nosniff')
  assert.equal(headers.get('referrer-policy'), 'strict-origin-when-cross-origin')
  assert.match(headers.get('content-security-policy') || '', /script-src 'self'/)
  assert.match(headers.get('content-security-policy') || '', /frame-ancestors 'none'/)
  assert.match(headers.get('content-security-policy') || '', /object-src 'none'/)
  assert.equal(headers.get('cross-origin-opener-policy'), 'same-origin')
  assert.equal(headers.has('strict-transport-security'), false)
  assert.equal(headers.has('x-powered-by'), false)
})


test('HSTS is emitted only for requests Express identifies as HTTPS', () => {
  const headers = new Map<string, string>()
  const res = {
    setHeader(name: string, value: string) { headers.set(name.toLowerCase(), value) },
    removeHeader(name: string) { headers.delete(name.toLowerCase()) },
  }
  const req = { ip: '198.51.100.43', secure: true, socket: {} } as unknown as Request
  securityHeaders()(req, res as unknown as Response, () => {})
  assert.equal(headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains')
})
