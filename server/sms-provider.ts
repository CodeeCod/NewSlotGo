export type SmsProviderId = string
export type SmsSendResult = {
  providerId: SmsProviderId
  providerMessageId: string
  status: 'accepted'
  cost?: { amountMinor: number; currency: string } | null
}
export type SmsProvider = {
  id: SmsProviderId
  name: string
  send(input: { account: number; recipient: string; message: string; idempotencyKey: string }): Promise<SmsSendResult>
}

const providers = new Map<SmsProviderId, SmsProvider>()

export function registerSmsProvider(provider: SmsProvider) {
  if (!/^[a-z][a-z0-9_-]{1,39}$/.test(provider.id)) throw new Error('Некорректный идентификатор SMS-провайдера.')
  if (providers.has(provider.id)) throw new Error('SMS-провайдер с таким идентификатором уже зарегистрирован.')
  providers.set(provider.id, provider)
}

export function listSmsProviders() {
  return Array.from(providers.values()).map(({ id, name }) => ({ id, name }))
}

export async function sendSms(input: {
  providerId: SmsProviderId
  account: number
  recipient: string
  message: string
  idempotencyKey: string
}): Promise<SmsSendResult> {
  const provider = providers.get(input.providerId)
  if (!provider) throw Object.assign(new Error('Выбранный SMS-провайдер не подключён.'), { httpStatus: 503 })
  if (!Number.isSafeInteger(input.account) || input.account <= 0) throw new Error('Некорректная организация для отправки SMS.')
  if (!/^\+[1-9]\d{7,14}$/.test(input.recipient)) throw new Error('Номер получателя должен быть в формате E.164.')
  if (!input.message.trim() || input.message.length > 1000) throw new Error('Некорректный текст SMS.')
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(input.idempotencyKey)) throw new Error('Некорректный ключ отправки SMS.')
  const result = await provider.send(input)
  if (result.providerId !== provider.id || !result.providerMessageId || result.providerMessageId.length > 200 || result.status !== 'accepted') {
    throw Object.assign(new Error('SMS-провайдер вернул некорректное подтверждение отправки.'), { httpStatus: 502 })
  }
  return result
}
