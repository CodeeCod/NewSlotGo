import type { Response } from 'express'
import type { ZodError } from 'zod'

export type ApiErrorDetails = Record<string, unknown>

const STATUS_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  408: 'REQUEST_TIMEOUT',
  409: 'CONFLICT',
  410: 'GONE',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'VALIDATION_ERROR',
  429: 'RATE_LIMITED',
  500: 'INTERNAL_ERROR',
  502: 'UPSTREAM_ERROR',
  503: 'SERVICE_UNAVAILABLE',
  504: 'UPSTREAM_TIMEOUT',
}

export function apiErrorCode(status: number): string {
  return STATUS_CODES[status] || (status >= 500 ? 'SERVER_ERROR' : 'REQUEST_ERROR')
}

export function apiErrorBody(status: number, message: string, details?: ApiErrorDetails, code = apiErrorCode(status)) {
  return {
    error: {
      code,
      message,
      ...(details && Object.keys(details).length ? { details } : {}),
    },
  }
}

export function sendApiError(
  res: Response,
  status: number,
  message: string,
  details?: ApiErrorDetails,
  code?: string,
) {
  return res.status(status).json(apiErrorBody(status, message, details, code))
}

export function zodErrorDetails(error: ZodError): ApiErrorDetails {
  const fields: Record<string, string> = {}
  const issues = error.issues.map(issue => {
    const path = issue.path.map(String).join('.')
    if (path && !fields[path]) fields[path] = issue.message
    return { path, code: issue.code, message: issue.message }
  })
  return { fields, issues }
}

export function sendValidationError(
  res: Response,
  error: ZodError,
  message = 'Проверьте введённые данные.',
  status = 400,
) {
  return sendApiError(res, status, message, zodErrorDetails(error), 'VALIDATION_ERROR')
}

/** Convert an existing legacy JSON error object without dropping useful metadata. */
export function sendApiErrorResponse(
  res: Response,
  status: number,
  payload: Record<string, unknown>,
) {
  const legacyError = payload.error
  const message = typeof legacyError === 'string'
    ? legacyError
    : typeof payload.message === 'string'
      ? payload.message
      : typeof payload.reason === 'string'
        ? payload.reason
        : 'Не удалось обработать запрос.'
  const code = typeof payload.code === 'string' ? payload.code : undefined
  const details = Object.fromEntries(
    Object.entries(payload).filter(([key]) => !['error', 'message', 'reason', 'code'].includes(key)),
  )
  return sendApiError(res, status, message, Object.keys(details).length ? details : undefined, code)
}
