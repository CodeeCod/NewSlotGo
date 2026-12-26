const API_BASE = 'https://api3.greensms.ru'

export type GreenSmsApiResult = Record<string, unknown>

export async function greenSmsRequest(
  token: string,
  path: string,
  params: Record<string, string | number | boolean> = {},
  method: 'GET' | 'POST' = 'GET',
): Promise<GreenSmsApiResult> {
  if (!token.trim()) throw new Error('GreenSMS API Token не задан.')
  if (!/^\/[a-z0-9/_-]+$/i.test(path)) throw new Error('Некорректный метод GreenSMS API.')
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) query.set(key, String(value))
  const url = API_BASE + path + (query.size ? '?' + query.toString() : '')
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  })
  const raw = await response.text()
  let result: GreenSmsApiResult
  try {
    result = JSON.parse(raw) as GreenSmsApiResult
  } catch {
    throw new Error('GreenSMS API вернул некорректный ответ (HTTP ' + response.status + ').')
  }
  if ((!response.ok && response.status !== 301) || typeof result.error === 'string') {
    const code = typeof result.code === 'number' ? result.code : undefined
    const safeMessage = typeof result.error === 'string'
      ? result.error.replace(/[\r\n\t<>]/g, ' ').slice(0, 180)
      : 'HTTP ' + response.status
    const error = new Error('GreenSMS: ' + safeMessage)
    Object.assign(error, { providerCode: code, httpStatus: response.status })
    throw error
  }
  return result
}
export async function checkGreenSmsAccount(token: string) {
  const result = await greenSmsRequest(token, '/account/balance', {}, 'GET')
  return {
    balance: typeof result.balance === 'number' || typeof result.balance === 'string'
      ? String(result.balance)
      : null,
    currency: typeof result.currency === 'string' && /^[A-Z]{3}$/i.test(result.currency)
      ? result.currency.toUpperCase()
      : null,
  }
}


export async function getGreenSmsAccountOverview(token: string) {
  const methods = [
    ['balance', '/account/balance'],
    ['tariff', '/account/tariff'],
    ['serviceStatus', '/general/status'],
  ] as const
  const entries = await Promise.all(methods.map(async ([key, path]) => {
    try {
      return [key, { ok: true, data: await greenSmsRequest(token, path) }] as const
    } catch (error) {
      return [key, { ok: false, error: error instanceof Error ? error.message : 'GreenSMS request failed.' }] as const
    }
  }))
  return Object.fromEntries(entries) as Record<string, { ok: boolean; data?: GreenSmsApiResult; error?: string }>
}

const GREEN_SMS_PHONE_PATTERN = /^\d{11,14}$/
const GREEN_SMS_REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * Starts a paid HLR lookup. This is deliberately a one-shot API call:
 * callers must persist the returned request_id and must never retry an
 * ambiguous timeout automatically, because the provider may already have
 * accepted and charged the lookup.
 */
export function readGreenSmsHlrCost(result: Record<string, unknown>) {
  const rawAmount = result.cost ?? result.price
  const currency = typeof result.currency === 'string' ? result.currency.trim().toUpperCase() : ''
  if ((typeof rawAmount !== 'number' && typeof rawAmount !== 'string') || !currency || !/^[A-Z]{3}$/.test(currency)) return null
  const amount = Number(rawAmount)
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000_000) return null
  return { amountMinor: Math.round(amount * 100), currency }
}

export async function sendGreenSmsHlrCheck(token: string, phoneInput: string) {
  const phone = phoneInput.replace(/\D/g, '')
  if (!GREEN_SMS_PHONE_PATTERN.test(phone)) {
    throw new Error('Для HLR укажите номер в международном формате (11–14 цифр).')
  }
  const result = await greenSmsRequest(token, '/hlr/send', { to: phone }, 'POST')
  const requestId = typeof result.request_id === 'string' ? result.request_id : ''
  if (!GREEN_SMS_REQUEST_ID_PATTERN.test(requestId)) {
    const error = new Error('GreenSMS не вернул корректный ID HLR-запроса. Результат требует ручной сверки; повторять запрос нельзя.')
    Object.assign(error, { ambiguous: true })
    throw error
  }
  return { requestId, phone, provider: result }
}

/** Reads the result of a previously accepted HLR request without resubmitting it. */
export async function getGreenSmsHlrStatus(token: string, phoneInput: string, requestId: string) {
  const phone = phoneInput.replace(/\D/g, '')
  if (!GREEN_SMS_PHONE_PATTERN.test(phone)) {
    throw new Error('Для проверки HLR укажите исходный номер в международном формате (11–14 цифр).')
  }
  if (!GREEN_SMS_REQUEST_ID_PATTERN.test(requestId)) {
    throw new Error('Некорректный ID HLR-запроса GreenSMS.')
  }
  return greenSmsRequest(token, '/hlr/status', { to: phone, id: requestId }, 'GET')
}


const GREEN_SMS_CALL_REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function readGreenSmsCallCost(result: Record<string, unknown>) {
  const rawAmount = result.cost ?? result.price
  const currency = typeof result.currency === 'string' ? result.currency.trim().toUpperCase() : ''
  if ((typeof rawAmount !== 'number' && typeof rawAmount !== 'string') || !/^[A-Z]{3}$/.test(currency)) return null
  const amount = Number(rawAmount)
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000_000) return null
  return { amountMinor: Math.round(amount * 100), currency }
}

function normalizeGreenSmsCallPhone(phoneInput: string) {
  const phone = phoneInput.replace(/\\D/g, '')
  if (!/^\\d{11,14}$/.test(phone)) throw new Error('Укажите номер телефона в международном формате (11–14 цифр).')
  return phone
}

/** Sends a paid Call Password verification call. Ambiguous submissions must never be retried automatically. */
export async function sendGreenSmsCallPassword(token: string, phoneInput: string, language: 'ru' | 'en' = 'ru', tag?: string) {
  const phone = normalizeGreenSmsCallPhone(phoneInput)
  const result = await greenSmsRequest(token, '/call/send', { to: phone, language, ...(tag ? { tag } : {}) }, 'POST')
  const requestId = typeof result.request_id === 'string' ? result.request_id : ''
  if (!GREEN_SMS_CALL_REQUEST_ID_PATTERN.test(requestId)) {
    const error = new Error('GreenSMS не вернул корректный ID звонка. Результат требует ручной сверки; повторять запрос нельзя.')
    Object.assign(error, { ambiguous: true })
    throw error
  }
  return { requestId, phone, code: result.code ?? null, provider: result }
}

/** Retrieves status for an accepted Call Password request without placing another call. */
export async function getGreenSmsCallStatus(token: string, requestId: string, extended = true) {
  if (!GREEN_SMS_CALL_REQUEST_ID_PATTERN.test(requestId)) throw new Error('Некорректный ID звонка GreenSMS.')
  return greenSmsRequest(token, '/call/status', { id: requestId, ...(extended ? { extended: true } : {}) }, 'GET')
}

/** Requests a GreenSMS number that the recipient can call to authenticate by an incoming call. */
export async function requestGreenSmsIncomingCall(token: string, phoneInput: string, tollFree = false, tag?: string) {
  const phone = normalizeGreenSmsCallPhone(phoneInput)
  const result = await greenSmsRequest(token, '/call/receive', { to: phone, ...(tollFree ? { toll_free: true } : {}), ...(tag ? { tag } : {}) }, 'POST')
  const requestId = typeof result.request_id === 'string' ? result.request_id : ''
  const number = typeof result.number === 'string' || typeof result.number === 'number' ? String(result.number) : ''
  if (!GREEN_SMS_CALL_REQUEST_ID_PATTERN.test(requestId) || !/^\\+?\\d{5,18}$/.test(number)) {
    const error = new Error('GreenSMS не вернул корректный ID или номер для входящего звонка. Результат требует ручной сверки; повторять запрос нельзя.')
    Object.assign(error, { ambiguous: true })
    throw error
  }
  return { requestId, phone, number, provider: result }
}
