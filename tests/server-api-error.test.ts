import test from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import type { Response } from 'express'
import { apiErrorBody, apiErrorCode, sendApiError, sendApiErrorResponse, sendValidationError, zodErrorDetails } from '../server/api-error'

function responseMock() {
  let status = 200
  let body: unknown
  const response = {
    status(value: number) { status = value; return this },
    json(value: unknown) { body = value; return this },
  } as unknown as Response
  return { response, get status() { return status }, get body() { return body } }
}

test('server error contract maps HTTP statuses to stable machine-readable codes', () => {
  assert.equal(apiErrorCode(400), 'BAD_REQUEST')
  assert.equal(apiErrorCode(401), 'UNAUTHORIZED')
  assert.equal(apiErrorCode(403), 'FORBIDDEN')
  assert.equal(apiErrorCode(404), 'NOT_FOUND')
  assert.equal(apiErrorCode(409), 'CONFLICT')
  assert.equal(apiErrorCode(422), 'VALIDATION_ERROR')
  assert.equal(apiErrorCode(429), 'RATE_LIMITED')
  assert.equal(apiErrorCode(502), 'UPSTREAM_ERROR')
  assert.deepEqual(apiErrorBody(409, 'Конфликт.', { appointmentId: 7 }), {
    error: { code: 'CONFLICT', message: 'Конфликт.', details: { appointmentId: 7 } },
  })
})

test('Zod validation errors expose field-level details without losing the HTTP status', () => {
  const schema = z.object({ phone: z.string().min(10), name: z.string().min(1) })
  const parsed = schema.safeParse({ phone: '123', name: '' })
  assert.equal(parsed.success, false)
  if (parsed.success) return
  const details = zodErrorDetails(parsed.error)
  assert.ok(details.fields)
  assert.equal((details.fields as Record<string, string>).phone, 'Too small: expected string to have >=10 characters')
  assert.ok(Array.isArray(details.issues))
  const mock = responseMock()
  sendValidationError(mock.response, parsed.error, 'Проверьте поля формы.')
  assert.equal(mock.status, 400)
  assert.deepEqual(mock.body, { error: { code: 'BAD_REQUEST', message: 'Проверьте поля формы.', details } })
})

test('sendApiError returns nested error object and preserves explicit domain codes', () => {
  const mock = responseMock()
  sendApiError(mock.response, 403, 'Подтвердите электронную почту.', undefined, 'EMAIL_NOT_VERIFIED')
  assert.equal(mock.status, 403)
  assert.deepEqual(mock.body, { error: { code: 'EMAIL_NOT_VERIFIED', message: 'Подтвердите электронную почту.' } })
})

test('legacy JSON error metadata is retained as details', () => {
  const mock = responseMock()
  sendApiErrorResponse(mock.response, 409, { error: 'Недостаточно средств.', requiredKop: 5000, balanceKop: 1000 })
  assert.deepEqual(mock.body, {
    error: { code: 'CONFLICT', message: 'Недостаточно средств.', details: { requiredKop: 5000, balanceKop: 1000 } },
  })
  const reason = responseMock()
  sendApiErrorResponse(reason.response, 400, { ok: false, reason: 'Неверный формат.' })
  assert.deepEqual(reason.body, { error: { code: 'BAD_REQUEST', message: 'Неверный формат.', details: { ok: false } } })
})
