import { greenSmsRequest, type GreenSmsApiResult } from './greensms-api'

export type GreenSmsChannel = 'viber' | 'whatsapp' | 'vk'

export type GreenSmsChannelMessage = {
  channel: GreenSmsChannel
  token: string
  recipient: string
  message: string
  sender: string
  tag?: string
  cascade?: 'sms' | 'voice'
  recipientConsentConfirmed?: boolean
}

const PHONE = /^\d{11,14}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const WHATSAPP_TEMPLATE = /^@template:\s*[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\s*\{[\s\S]*\}$/i

function validateChannelMessage(input: GreenSmsChannelMessage) {
  const recipient = input.recipient.replace(/\D/g, '')
  if (!PHONE.test(recipient)) throw new Error('Укажите корректный номер получателя в международном формате.')
  if (!input.message.trim()) throw new Error('Текст сообщения не может быть пустым.')
  if (input.channel === 'viber') {
    if (!input.recipientConsentConfirmed) throw new Error('Для отправки Viber необходимо подтверждённое согласие получателя.')
    if (input.message.length > 1000) throw new Error('Сообщение Viber не должно превышать 1000 символов.')
  } else if (input.channel === 'whatsapp') {
    if (!input.sender || !PHONE.test(input.sender.replace(/\D/g, ''))) throw new Error('Для WhatsApp необходимо указать подключённый номер Business API.')
    if (!WHATSAPP_TEMPLATE.test(input.message.trim())) throw new Error('Первое сообщение WhatsApp должно содержать ID одобренного шаблона в формате @template.')
    if (input.message.length > 10000) throw new Error('Сообщение WhatsApp слишком длинное.')
  } else {
    if (!input.recipientConsentConfirmed) throw new Error('Для отправки VK необходимо подтверждённое согласие получателя.')
    if (!input.sender.trim()) throw new Error('Для VK необходимо указать согласованное имя публичной страницы.')
    if (input.message.length > 2048) throw new Error('Сообщение VK не должно превышать 2048 символов.')
  }
  return { recipient, message: input.message.trim() }
}

export async function sendGreenSmsChannelMessage(input: GreenSmsChannelMessage) {
  const { recipient, message } = validateChannelMessage(input)
  const params: Record<string, string | boolean> = { to: recipient, txt: message }
  if (input.sender) params.from = input.sender.trim()
  if (input.tag && input.channel === 'whatsapp') params.tag = input.tag.slice(0, 36)
  if (input.channel === 'viber' && input.cascade) params.cascade = input.cascade
  const endpoint = input.channel === 'viber' ? '/viber/send' : input.channel === 'whatsapp' ? '/whatsapp/send' : '/vk/send'
  const result = await greenSmsRequest(input.token, endpoint, params, 'POST')
  const requestId = typeof result.request_id === 'string' ? result.request_id : ''
  if (!UUID.test(requestId)) throw new Error('GreenSMS не вернул корректный идентификатор сообщения; результат требует ручной проверки.')
  return { channel: input.channel, requestId, recipient: recipient.replace(/^(\d{2})\d+(\d{2})$/, '$1••••••$2') }
}

export async function getGreenSmsChannelStatus(token: string, channel: GreenSmsChannel, requestId: string): Promise<GreenSmsApiResult> {
  if (!UUID.test(requestId)) throw new Error('Некорректный идентификатор сообщения GreenSMS.')
  const endpoint = channel === 'viber' ? '/viber/status' : channel === 'whatsapp' ? '/whatsapp/status' : '/vk/status'
  return greenSmsRequest(token, endpoint, { id: requestId }, 'GET')
}
