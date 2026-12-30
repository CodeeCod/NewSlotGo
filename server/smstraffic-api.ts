import { createHash, timingSafeEqual } from 'node:crypto'
const API_NODES = ['https://api.smstraffic.ru', 'https://api2.smstraffic.ru'] as const

export type SmsTrafficResult = Record<string, unknown>
function safeError(value: unknown) {
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const message = typeof record.message === 'string' ? record.message : 'Неизвестная ошибка SMS Traffic.'
    const code = typeof record.code === 'number' ? record.code : undefined
    return { message: message.replace(/[\r\n\t<>]/g, ' ').slice(0, 220), code }
  }
  return { message: 'Неизвестная ошибка SMS Traffic.', code: undefined }
}

export type SmsTrafficRequestOptions = {
  method?: 'GET' | 'POST'
  body?: unknown
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

function transientHttpStatus(status: number): boolean {
  return status === 408 || status === 425 || status >= 500
}

function retryableTransportError(error: unknown): boolean {
  return error instanceof Error && (
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    /timeout|timed out|abort|network|fetch failed|socket|econnreset|enotfound|eai_again/i.test(error.message)
  )
}

export async function smsTrafficRequest(
  apiKey: string,
  path: string,
  options: SmsTrafficRequestOptions = {},
): Promise<SmsTrafficResult> {
  if (!apiKey.trim() || !apiKey.includes('/')) throw new Error('Укажите API Key SMS Traffic в формате login/secret.')
  if (!/^\/v2\/[a-z0-9/_-]+$/i.test(path)) throw new Error('Некорректный метод SMS Traffic API.')
  const method = options.method || 'GET'
  const fetchImpl = options.fetchImpl || fetch
  const timeoutMs = Math.max(1000, Math.min(60_000, Math.floor(options.timeoutMs ?? 15_000)))
  let lastTransportError: Error | null = null

  for (let index = 0; index < API_NODES.length; index++) {
    const node = API_NODES[index]
    let response: Response
    try {
      response = await fetchImpl(node + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + apiKey,
          Accept: 'application/json',
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(method === 'POST' ? { body: JSON.stringify(options.body ?? {}) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      lastTransportError = Object.assign(
        new Error(timedOut ? 'SMS Traffic: превышено время ожидания ответа API.' : 'SMS Traffic: узел API недоступен.'),
        { httpStatus: timedOut ? 504 : 503, retryable: true, node },
      )
      if (index < API_NODES.length - 1 && retryableTransportError(error)) continue
      throw lastTransportError
    }

    // 429 is an account/API quota signal, not a node outage. Do not replay it
    // against the backup node; the durable outbox schedules the next attempt.
    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After')
      const error = new Error('SMS Traffic: превышен лимит запросов.' + (retryAfter ? ' Повторите через ' + retryAfter + '.' : ''))
      Object.assign(error, { httpStatus: 429, retryAfter, retryable: true, node })
      throw error
    }

    // Fail over only for transient upstream failures. POST /send is safe to
    // retry on the second node because restrictiveId is stable/idempotent.
    if (transientHttpStatus(response.status) && index < API_NODES.length - 1) {
      lastTransportError = Object.assign(new Error('SMS Traffic: временная ошибка основного API-узла.'), {
        httpStatus: response.status, retryable: true, node,
      })
      continue
    }

    const raw = response.status === 204 ? '' : await response.text()
    let result: SmsTrafficResult = {}
    if (raw) {
      try { result = JSON.parse(raw) as SmsTrafficResult }
      catch {
        throw Object.assign(new Error('SMS Traffic API вернул некорректный JSON (HTTP ' + response.status + ').'), {
          httpStatus: response.status, node,
        })
      }
    }
    if (!response.ok) {
      const detail = safeError(result.error || result)
      throw Object.assign(new Error('SMS Traffic: ' + detail.message), {
        httpStatus: response.status, providerCode: detail.code, node,
      })
    }
    if (result.success === false) {
      const detail = safeError(result.error)
      throw Object.assign(new Error('SMS Traffic: ' + detail.message), {
        providerCode: detail.code, httpStatus: 502, node,
      })
    }
    return result
  }

  throw lastTransportError || Object.assign(new Error('SMS Traffic API временно недоступен.'), { httpStatus: 503 })
}
export async function checkSmsTrafficAccount(apiKey: string) {
  const result = await smsTrafficRequest(apiKey, '/v2/account')
  const data = result.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : {}
  const balance = typeof data.account === 'string' || typeof data.account === 'number' ? String(data.account) : null
  if (balance === null || !Number.isFinite(Number(balance))) throw new Error('SMS Traffic не вернул корректный баланс аккаунта.')
  return { balance, currency: 'RUB' }
}

export function buildSmsTrafficEventKey(eventType: string, eventKey: string): string {
  const type = eventType.trim().toLowerCase()
  const key = eventKey.trim()
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(type) || !key || key.length > 256) {
    throw new Error('Некорректный тип события или ключ идемпотентности SMS Traffic.')
  }
  // Namespace keys by event type and hash the caller key to avoid cross-flow collisions
  // and SQLite index limits while preserving deterministic retries.
  return type + ':' + createHash('sha256').update(key).digest('hex')
}

export function buildSmsTrafficRequestHash(input: {
  eventType: string; recipient: string; message: string; sender: string; accountScope: string
}): string {
  return createHash('sha256').update(JSON.stringify([
    input.eventType.trim().toLowerCase(),
    input.recipient.replace(/\D/g, ''),
    input.message,
    input.sender,
    input.accountScope,
  ])).digest('hex')
}

export type SmsTrafficEncoding = 'GSM-7' | 'UCS-2'
export type SmsTrafficSegmentation = {
  encoding: SmsTrafficEncoding
  units: number
  parts: number
  singlePartLimit: number
  multipartPartLimit: number
}

// GSM 03.38 default alphabet. Characters in the extension table consume
// two septets (ESC + character); all other Unicode text uses UCS-2/UTF-16 units.
const GSM7_BASIC = new Set(Array.from(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
))
const GSM7_EXTENSION = new Set(Array.from("\f^{}\\[~]|€"))

export function calculateSmsTrafficSegments(message: string): SmsTrafficSegmentation {
  const characters = Array.from(message)
  const isGsm7 = characters.every(character => GSM7_BASIC.has(character) || GSM7_EXTENSION.has(character))
  const encoding: SmsTrafficEncoding = isGsm7 ? 'GSM-7' : 'UCS-2'
  const unitsPerCharacter = isGsm7
    ? characters.map(character => GSM7_EXTENSION.has(character) ? 2 : 1)
    : characters.map(character => character.length)
  const units = unitsPerCharacter.reduce((total, value) => total + value, 0)
  const singlePartLimit = isGsm7 ? 160 : 70
  const multipartPartLimit = isGsm7 ? 153 : 67

  if (units <= singlePartLimit) {
    return { encoding, units, parts: 1, singlePartLimit, multipartPartLimit }
  }

  // Pack whole characters into concatenated segments. This matters for GSM-7
  // extension pairs and UTF-16 surrogate pairs near a segment boundary.
  let parts = 1
  let usedInPart = 0
  for (const characterUnits of unitsPerCharacter) {
    if (usedInPart + characterUnits > multipartPartLimit) {
      parts++
      usedInPart = 0
    }
    usedInPart += characterUnits
  }
  return { encoding, units, parts, singlePartLimit, multipartPartLimit }
}

export function normalizeSmsTrafficIdempotencyKey(value: string): string {
  if (/^[A-Za-z0-9_-]{8,36}$/.test(value)) return value
  return createHash('sha256').update(value).digest('hex').slice(0, 36)
}

export async function sendSmsTrafficMessage(apiKey: string, input: {
  recipient: string; message: string; sender?: string; idempotencyKey: string; fetchImpl?: typeof fetch
}) {
  const phone = input.recipient.replace(/^\+/, '')
  if (!/^\d{8,15}$/.test(phone)) throw new Error('Номер получателя SMS Traffic должен содержать 8–15 цифр без знака +.')
  if (!input.message.trim()) throw new Error('Некорректный текст SMS.')
  const segmentation = calculateSmsTrafficSegments(input.message)
  if (segmentation.parts > 10) {
    throw Object.assign(new Error(`SMS Traffic: сообщение занимает ${segmentation.parts} частей ${segmentation.encoding}; максимально допустимо 10.`), {
      httpStatus: 400, segmentation,
    })
  }
  if (!input.idempotencyKey || input.idempotencyKey.length > 128) throw new Error('Некорректный ключ идемпотентности SMS Traffic.')
  const restrictiveId = normalizeSmsTrafficIdempotencyKey(input.idempotencyKey)
  const result = await smsTrafficRequest(apiKey, '/v2/send', {
    method: 'POST',
    fetchImpl: input.fetchImpl,
    body: {
      channels: { sms: { message: input.message, transliterate: false, maxParts: 10 } },
      destinations: [{ to: Number(phone), trackingData: restrictiveId }],
      ...(input.sender ? { originator: input.sender } : {}),
      restrictiveId,
    },
  })
  const destinations = Array.isArray(result.destinations) ? result.destinations as Record<string, unknown>[] : []
  const destination = destinations.find(item => String(item.phone) === phone) || destinations[0]
  if (!destination || destination.error || typeof destination.id !== 'string' || !/^\d{1,40}$/.test(destination.id)) {
    const error = destination?.error && typeof destination.error === 'object' ? safeError(destination.error) : { message: 'SMS Traffic не подтвердил приём сообщения.' }
    throw Object.assign(new Error('SMS Traffic: ' + error.message), { httpStatus: 502, providerRejected: true, providerCode: 'code' in error ? error.code : undefined })
  }
  return { providerMessageId: destination.id, trackingData: typeof destination.trackingData === 'string' ? destination.trackingData : restrictiveId, raw: destination }
}

export function normalizeSmsTrafficStatus(status: string): 'delivered' | 'undelivered' | 'pending' | 'unknown' {
  const value = status.trim().toLowerCase().replace(/[ _-]+/g, ' ')
  if (value === 'delivered' || value === 'read') return 'delivered'
  if (['non delivered','not delivered','undelivered','rejected','expired','deleted','unknown status'].includes(value)) return 'undelivered'
  if (['', 'accepted', 'queued', 'sent', 'sending', 'submitted', 'enroute', 'en route', 'pending', 'buffered smsc'].includes(value)) return 'pending'
  return 'unknown'
}

export function verifySmsTrafficWebhookSecret(configuredSecret: string | undefined, suppliedSecret: string): boolean {
  if (!configuredSecret || configuredSecret.length < 32) return false
  const expected = Buffer.from(configuredSecret, 'utf8')
  const supplied = Buffer.from(suppliedSecret, 'utf8')
  return expected.length === supplied.length && timingSafeEqual(expected, supplied)
}

export function smsTrafficRetryDelayMs(retryAfter: string | null | undefined, now = Date.now()): number {
  if (!retryAfter) return 60_000
  const value = retryAfter.trim()
  const seconds = /^\d+$/.test(value) ? Number(value) : NaN
  const milliseconds = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now
  if (!Number.isFinite(milliseconds)) return 60_000
  return Math.max(1_000, Math.min(3_600_000, milliseconds))
}

export function smsTrafficStaleSendCutoff(now = Date.now(), leaseMs = 120_000): number {
  return now - Math.max(30_000, leaseMs)
}

export function normalizeSmsTrafficMessageId(value: unknown): string | null {
  if (typeof value === 'string' && /^[0-9]{1,40}$/.test(value)) return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value)
  return null
}

export function findUniqueSmsTrafficStatusMatch<T extends { provider_message_id?: string | null; tracking_data?: string; status?: string }>(
  items: T[],
  status: { smsId?: unknown; trackingData?: unknown },
): T | null {
  const messageId = normalizeSmsTrafficMessageId(status.smsId)
  const trackingData = typeof status.trackingData === 'string' ? status.trackingData : ''
  const byId = messageId ? items.filter(item => item.provider_message_id === messageId) : []
  const candidates = byId.length
    ? trackingData ? byId.filter(item => item.tracking_data === trackingData) : byId
    : trackingData
      ? items.filter(item => item.status === 'unknown' && item.tracking_data === trackingData)
      : []
  return candidates.length === 1 ? candidates[0] : null
}

export function findUniqueSmsTrafficCallbackMatch<T>(items: T[]): T | null {
  return items.length === 1 ? items[0] : null
}


export function normalizeSmsTrafficDeliveryDate(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim() || value.length > 80) return null
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}
