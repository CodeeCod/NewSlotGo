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
