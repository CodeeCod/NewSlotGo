import type { Express } from 'express'
import { sendApiError, sendApiErrorResponse } from './api-error'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { sql } from './storage'
import { encryptPlatformSecret, decryptPlatformSecret } from './secret-storage'
import { hasOption } from './plans'
import { checkGreenSmsAccount, getGreenSmsAccountOverview, getGreenSmsHlrStatus, readGreenSmsHlrCost, sendGreenSmsHlrCheck, greenSmsRequest } from './greensms-api'
import { getGreenSmsReconciliation, importGreenSmsStatement, recordGreenSmsBalanceSnapshot } from './greensms-reconciliation'
import { sendGreenSmsChannelMessage, getGreenSmsChannelStatus, type GreenSmsChannel } from './greensms-channels'
import { getMessageTemplate, type MessageEvent } from './message-templates'
import { getGreenSmsCallCostSummary, registerGreenSmsCallRoutes } from './greensms-call'
import { registerSmsProvider } from './sms-provider'
import { recordClientInteraction } from './client-interactions'
import { getSmsProviderId } from './sms-provider-settings'
import { queueSmsTraffic, cancelSmsTrafficAppointmentReminders } from './smstraffic'
import { getDueAppointmentReminder, moscowAppointmentTimestamp } from './appointments/reminders'

type AccountMode = 'platform' | 'organization' | 'disabled'
type GreenSmsEvent = 'created' | 'changed' | 'cancelled' | 'reminder24h' | 'reminder2h'
type Audit = (event: string, detail?: string) => void

const GREEN_SMS_DISABLED_MESSAGE = 'Модуль GreenSMS полностью отключён суперадминистратором SlotGo.'
export function isGreenSmsModuleEnabled() {
  const row = sql.prepare('SELECT enabled FROM greensms_module_settings WHERE id=1').get() as { enabled: number } | undefined
  return row ? !!row.enabled : true
}
function assertGreenSmsModuleEnabled() {
  if (!isGreenSmsModuleEnabled()) throw Object.assign(new Error(GREEN_SMS_DISABLED_MESSAGE), { httpStatus: 503 })
}

class GreenSmsBudgetExceededError extends Error {
  readonly httpStatus = 409
  constructor() {
    super('Тестовая отправка заблокирована: подтверждённые расходы достигли месячного лимита GreenSMS.')
    this.name = 'GreenSmsBudgetExceededError'
  }
}
function assertGreenSmsTestBudgetAvailable(account: number, now = Date.now()) {
  if (getGreenSmsBudgetStatus(account, now).limitExceeded) throw new GreenSmsBudgetExceededError()
}
const GREEN_SMS_EVENTS: GreenSmsEvent[] = ['created', 'changed', 'cancelled', 'reminder24h', 'reminder2h']
const greenSmsEventsSchema = z.object({
  created: z.boolean(), changed: z.boolean(), cancelled: z.boolean(),
  reminder24h: z.boolean(), reminder2h: z.boolean(),
}).strict()
function readGreenSmsEvents(account: number) {
  const rows = sql.prepare('SELECT event_type,enabled FROM greensms_organization_events WHERE account=?').all(account) as {event_type:string;enabled:number}[]
  const saved = new Map(rows.map(row => [row.event_type, !!row.enabled]))
  return Object.fromEntries(GREEN_SMS_EVENTS.map(event => [event, saved.get(event) ?? true])) as Record<GreenSmsEvent, boolean>
}
function eventEnabled(account: number, event: GreenSmsEvent) {
  return readGreenSmsEvents(account)[event]
}
type GreenSmsChannelSettings = {
  preferredChannel: 'sms' | 'viber' | 'whatsapp'
  viberSender: string
  viberCascade: '' | 'sms' | 'voice'
  whatsappSender: string
  whatsappTemplates: Partial<Record<GreenSmsEvent, string>>
  eventChannels: Partial<Record<GreenSmsEvent, 'sms' | 'viber' | 'whatsapp'>>
}
function readChannelSettings(account: number): GreenSmsChannelSettings {
  const row = sql.prepare('SELECT preferred_channel,viber_sender,viber_cascade,whatsapp_sender,whatsapp_templates,event_channels FROM greensms_channel_settings WHERE account=?').get(account) as any
  let whatsappTemplates: Partial<Record<GreenSmsEvent, string>> = {}
  let eventChannels: Partial<Record<GreenSmsEvent, 'sms' | 'viber' | 'whatsapp'>> = {}
  try { whatsappTemplates = JSON.parse(row?.whatsapp_templates || '{}') } catch {}
  try { eventChannels = JSON.parse(row?.event_channels || '{}') } catch {}
  return {
    preferredChannel: row?.preferred_channel || 'sms', viberSender: row?.viber_sender || '',
    viberCascade: row?.viber_cascade || '', whatsappSender: row?.whatsapp_sender || '', whatsappTemplates, eventChannels,
  }
}
function readPlatformChannels() {
  const row = sql.prepare('SELECT viber_enabled,whatsapp_enabled,hlr_enabled,call_password_enabled,call_receive_enabled FROM greensms_platform_channels WHERE id=1').get() as { viber_enabled: number; whatsapp_enabled: number; hlr_enabled: number; call_password_enabled: number; call_receive_enabled: number } | undefined
  return { viberEnabled: !!row?.viber_enabled, whatsappEnabled: !!row?.whatsapp_enabled, hlrEnabled: !!row?.hlr_enabled, callPasswordEnabled: !!row?.call_password_enabled, incomingCallEnabled: !!row?.call_receive_enabled }
}
function hasChannelConsent(account: number, recipient: string, channel: 'viber' | 'whatsapp') {
  const row = sql.prepare('SELECT consented FROM greensms_channel_consents WHERE account=? AND recipient=? AND channel=?').get(account, recipient, channel) as { consented: number } | undefined
  return row?.consented === 1
}
export async function sendGreenSmsTest(
  token: string,
  sender: string,
  phoneInput: string,
  messageInput: string,
  account: number,
  accountScope: 'platform' | 'organization',
) {
  assertGreenSmsModuleEnabled()
  const phone = phoneInput.replace(/\D/g, '')
  const message = messageInput.trim()
  if (!/^\d{11,14}$/.test(phone)) throw new Error('Укажите корректный номер телефона в международном формате.')
  if (!message || message.length > 400) throw new Error('Текст тестового SMS должен содержать от 1 до 400 символов.')
  if (!Number.isSafeInteger(account) || account < 0 || (accountScope === 'organization' && account <= 0)) throw new Error('Некорректная область учёта тестового SMS.')
  assertGreenSmsTestBudgetAvailable(account)

  // Test messages must use the same durable history/cost ledger as regular sends.
  // Platform-level tests use account 0; organization tests remain tenant-scoped.
  const now = Date.now()
  const eventKey = 'test-' + randomUUID()
  const inserted = sql.prepare(
    "INSERT INTO greensms_outbox(account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,status,attempts,next_attempt,created_at,updated_at,channel,channel_options) VALUES(?,?,?,?,?,'test',?,?,'sending',1,0,?,?, 'sms','{}')",
  ).run(account, accountScope, phone, message, sender, eventKey, encryptPlatformSecret(token), now, now)
  const outboxId = Number(inserted.lastInsertRowid)

  try {
    const result = await greenSmsRequest(token, '/sms/send', {
      to: phone, txt: message, ...(sender ? { from: sender } : {}),
      tag: ('slotgo-test-' + outboxId).slice(0, 36),
    }, 'POST')
    // Persist any explicit provider charge even if the response omitted its request ID.
    recordProviderCost(outboxId, result)
    if (typeof result.request_id !== 'string' || !result.request_id || result.request_id.length !== 36) {
      sql.prepare("UPDATE greensms_outbox SET status='unknown',error=?,updated_at=? WHERE id=? AND status='sending'")
        .run('GreenSMS не вернул корректный идентификатор тестового сообщения; требуется сверка.', Date.now(), outboxId)
      throw new Error('GreenSMS не вернул идентификатор тестового сообщения.')
    }
    sql.prepare("UPDATE greensms_outbox SET status='accepted',provider_request_id=?,error=NULL,updated_at=? WHERE id=? AND status='sending'")
      .run(result.request_id, Date.now(), outboxId)
    return {
      ok: true,
      id: outboxId,
      requestId: result.request_id,
      recipient: phone.replace(/^(\d{2})\d+(\d{2})$/, '$1••••••$2'),
      cost: readProviderCost(result),
    }
  } catch (error) {
    const details = error as Error & { httpStatus?: number }
    const definitiveRejection = [400, 401, 402, 403, 422, 429].includes(details.httpStatus || 0)
    sql.prepare("UPDATE greensms_outbox SET status=?,error=?,updated_at=? WHERE id=? AND status='sending'")
      .run(definitiveRejection ? 'failed' : 'unknown',
        (error instanceof Error ? error.message : 'Не удалось подтвердить результат тестовой отправки').slice(0, 240),
        Date.now(), outboxId)
    throw error
  }
}

export async function sendGreenSmsChannelTest(
  token: string,
  channel: 'viber' | 'whatsapp',
  sender: string,
  phoneInput: string,
  messageInput: string,
  account: number,
  accountScope: 'platform' | 'organization',
  cascade: '' | 'sms' | 'voice' = '',
) {
  assertGreenSmsModuleEnabled()
  const phone = phoneInput.replace(/\D/g, '')
  const message = messageInput.trim()
  const senderPhone = sender.replace(/\D/g, '')
  const templatePattern = /^@template:\s*[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\s*\{[\s\S]*\}$/i
  if (!/^\d{11,14}$/.test(phone)) throw new Error('Укажите корректный номер получателя в международном формате.')
  if (!message) throw new Error('Текст тестового сообщения не может быть пустым.')
  if (channel === 'viber' && message.length > 1000) throw new Error('Сообщение Viber не должно превышать 1000 символов.')
  if (channel === 'whatsapp' && (!/^\d{11,14}$/.test(senderPhone) || !templatePattern.test(message))) {
    throw new Error('Для WhatsApp укажите номер Business API и сохранённый одобренный шаблон.')
  }
  if (!Number.isSafeInteger(account) || account < 0 || (accountScope === 'organization' && account <= 0)) throw new Error('Некорректная область учёта тестового сообщения.')
  assertGreenSmsTestBudgetAvailable(account)

  const now = Date.now()
  const eventKey = 'test-' + channel + '-' + randomUUID()
  const options = channel === 'viber'
    ? { recipientConsentConfirmed: true, ...(cascade ? { cascade } : {}) }
    : { approvedTemplate: true }
  const inserted = sql.prepare(
    "INSERT INTO greensms_outbox(account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,status,attempts,next_attempt,created_at,updated_at,channel,channel_options) VALUES(?,?,?,?,?,'test',?,?,'sending',1,0,?,?,?,?)",
  ).run(account, accountScope, phone, message, sender, eventKey, encryptPlatformSecret(token), now, now, channel, JSON.stringify(options))
  const outboxId = Number(inserted.lastInsertRowid)
  try {
    const params: Record<string, string | boolean> = { to: phone, txt: message }
    if (sender) params.from = sender
    if (channel === 'viber' && cascade) params.cascade = cascade
    if (channel === 'whatsapp') params.tag = ('slotgo-test-' + outboxId).slice(0, 36)
    const result = await greenSmsRequest(token, channel === 'viber' ? '/viber/send' : '/whatsapp/send', params, 'POST')
    recordProviderCost(outboxId, result)
    const requestId = typeof result.request_id === 'string' ? result.request_id : ''
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
      sql.prepare("UPDATE greensms_outbox SET status='unknown',error=?,updated_at=? WHERE id=? AND status='sending'")
        .run('GreenSMS не вернул корректный ID; требуется сверка результата тестовой отправки.', Date.now(), outboxId)
      throw new Error('GreenSMS не вернул идентификатор тестового сообщения. Результат отмечен для сверки.')
    }
    sql.prepare("UPDATE greensms_outbox SET status='accepted',provider_request_id=?,error=NULL,updated_at=? WHERE id=? AND status='sending'")
      .run(requestId, Date.now(), outboxId)
    return { ok: true, id: outboxId, channel, requestId, recipient: phone.replace(/^(\d{2})\d+(\d{2})$/, '$1••••••$2'), cost: readProviderCost(result) }
  } catch (error) {
    const details = error as Error & { httpStatus?: number }
    const definitiveRejection = [400, 401, 402, 403, 422, 429].includes(details.httpStatus || 0)
    sql.prepare("UPDATE greensms_outbox SET status=?,error=?,updated_at=? WHERE id=? AND status='sending'")
      .run(definitiveRejection ? 'failed' : 'unknown',
        (error instanceof Error ? error.message : 'Не удалось подтвердить результат тестовой отправки').slice(0, 240),
        Date.now(), outboxId)
    throw error
  }
}

const platformSchema = z.object({
  enabled: z.boolean(),
  sender: z.string().trim().max(11).default(''),
  token: z.string().max(2048).optional(),
}).strict()
const organizationSchema = z.object({
  mode: z.enum(['platform', 'organization', 'disabled']),
  sender: z.string().trim().max(11).default(''),
  token: z.string().max(2048).optional(),
  events: greenSmsEventsSchema.optional(),
}).strict()

sql.exec(`
  CREATE TABLE IF NOT EXISTS greensms_module_settings(
    id INTEGER PRIMARY KEY CHECK(id=1),
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT NOT NULL DEFAULT 'system'
  );
  INSERT OR IGNORE INTO greensms_module_settings(id,enabled,updated_at,updated_by) VALUES(1,1,0,'system');
  CREATE TABLE IF NOT EXISTS greensms_platform_settings(
    id INTEGER PRIMARY KEY CHECK(id=1),
    enabled INTEGER NOT NULL DEFAULT 0,
    sender TEXT NOT NULL DEFAULT '',
    secret TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS greensms_organization_settings(
    account INTEGER PRIMARY KEY,
    mode TEXT NOT NULL DEFAULT 'platform' CHECK(mode IN ('platform','organization','disabled')),
    sender TEXT NOT NULL DEFAULT '',
    secret TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS greensms_organization_events(
    account INTEGER NOT NULL,
    event_type TEXT NOT NULL CHECK(event_type IN ('created','changed','cancelled','reminder24h','reminder2h')),
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(account,event_type)
  );
  CREATE TABLE IF NOT EXISTS greensms_outbox(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account INTEGER NOT NULL,
    account_scope TEXT NOT NULL CHECK(account_scope IN ('platform','organization')),
    recipient TEXT NOT NULL,
    message TEXT NOT NULL,
    sender TEXT NOT NULL DEFAULT '',
    event_type TEXT NOT NULL,
    event_key TEXT NOT NULL,
    secret_snapshot TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt INTEGER NOT NULL DEFAULT 0,
    provider_request_id TEXT,
    error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    status_checked_at INTEGER,
    UNIQUE(account,event_type,event_key)
  );
  CREATE INDEX IF NOT EXISTS greensms_outbox_due ON greensms_outbox(status,next_attempt,id);
  CREATE TABLE IF NOT EXISTS greensms_platform_channels(
    id INTEGER PRIMARY KEY CHECK(id=1),
    viber_enabled INTEGER NOT NULL DEFAULT 0,
    whatsapp_enabled INTEGER NOT NULL DEFAULT 0,
    hlr_enabled INTEGER NOT NULL DEFAULT 0,
    call_password_enabled INTEGER NOT NULL DEFAULT 0,
    call_receive_enabled INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS greensms_channel_settings(
    account INTEGER PRIMARY KEY,
    preferred_channel TEXT NOT NULL DEFAULT 'sms' CHECK(preferred_channel IN ('sms','viber','whatsapp')),
    viber_sender TEXT NOT NULL DEFAULT '',
    viber_cascade TEXT NOT NULL DEFAULT '' CHECK(viber_cascade IN ('','sms','voice')),
    whatsapp_sender TEXT NOT NULL DEFAULT '',
    whatsapp_templates TEXT NOT NULL DEFAULT '{}',
    event_channels TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS greensms_channel_consents(
    account INTEGER NOT NULL,
    recipient TEXT NOT NULL,
    channel TEXT NOT NULL CHECK(channel IN ('viber','whatsapp')),
    consented INTEGER NOT NULL DEFAULT 0,
    consented_at INTEGER,
    source TEXT NOT NULL DEFAULT 'owner_attestation',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(account,recipient,channel)
  );
`)

const platformChannelColumns = sql.prepare('PRAGMA table_info(greensms_platform_channels)').all() as { name: string }[]
if (!platformChannelColumns.some(column => column.name === 'hlr_enabled')) sql.exec('ALTER TABLE greensms_platform_channels ADD COLUMN hlr_enabled INTEGER NOT NULL DEFAULT 0')
if (!platformChannelColumns.some(column => column.name === 'call_password_enabled')) sql.exec('ALTER TABLE greensms_platform_channels ADD COLUMN call_password_enabled INTEGER NOT NULL DEFAULT 0')
if (!platformChannelColumns.some(column => column.name === 'call_receive_enabled')) sql.exec('ALTER TABLE greensms_platform_channels ADD COLUMN call_receive_enabled INTEGER NOT NULL DEFAULT 0')

sql.exec(`CREATE TABLE IF NOT EXISTS greensms_hlr_requests(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone_secret TEXT NOT NULL,
  phone_masked TEXT NOT NULL,
  provider_request_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'sending',
  result_json TEXT,
  error TEXT,
  provider_cost_minor INTEGER,
  provider_cost_currency TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  status_checked_at INTEGER
);
CREATE INDEX IF NOT EXISTS greensms_hlr_requests_created ON greensms_hlr_requests(created_at DESC);
CREATE INDEX IF NOT EXISTS greensms_hlr_requests_status ON greensms_hlr_requests(status,updated_at);
`)
sql.prepare("UPDATE greensms_hlr_requests SET status='unknown',error=COALESCE(error,?),updated_at=? WHERE status='sending' AND created_at<?")
  .run('Процесс завершился до сохранения ответа GreenSMS; требуется ручная сверка. Автоматический повтор запрещён.', Date.now(), Date.now() - 10 * 60 * 1000)

const channelSettingsColumns = sql.prepare('PRAGMA table_info(greensms_channel_settings)').all() as { name: string }[]
if (!channelSettingsColumns.some(column => column.name === 'event_channels')) {
  sql.exec("ALTER TABLE greensms_channel_settings ADD COLUMN event_channels TEXT NOT NULL DEFAULT '{}'")
}

const greenSmsOutboxColumns = sql.prepare('PRAGMA table_info(greensms_outbox)').all() as { name: string }[]
if (!greenSmsOutboxColumns.some(column => column.name === 'status_checked_at')) {
  sql.exec('ALTER TABLE greensms_outbox ADD COLUMN status_checked_at INTEGER')
}
if (!greenSmsOutboxColumns.some(column => column.name === 'channel')) {
  sql.exec("ALTER TABLE greensms_outbox ADD COLUMN channel TEXT NOT NULL DEFAULT 'sms' CHECK(channel IN ('sms','viber','whatsapp'))")
}
if (!greenSmsOutboxColumns.some(column => column.name === 'channel_options')) {
  sql.exec("ALTER TABLE greensms_outbox ADD COLUMN channel_options TEXT NOT NULL DEFAULT '{}'")
}

sql.exec(`
  CREATE TABLE IF NOT EXISTS greensms_webhook_events(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_key TEXT NOT NULL UNIQUE,
    outbox_id INTEGER NOT NULL,
    account INTEGER NOT NULL,
    channel TEXT NOT NULL,
    provider_request_id TEXT NOT NULL,
    provider_status TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    provider_at TEXT,
    received_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS greensms_webhook_events_outbox ON greensms_webhook_events(outbox_id,received_at);
`)

sql.exec(`CREATE TABLE IF NOT EXISTS greensms_cost_settings(
  account INTEGER PRIMARY KEY,
  monthly_limit_minor INTEGER,
  currency TEXT NOT NULL DEFAULT 'RUB',
  warning_percent INTEGER NOT NULL DEFAULT 80,
  updated_at INTEGER NOT NULL
)`)
const costColumns = sql.prepare('PRAGMA table_info(greensms_outbox)').all() as { name: string }[]
if (!costColumns.some(column => column.name === 'provider_cost_minor')) sql.exec('ALTER TABLE greensms_outbox ADD COLUMN provider_cost_minor INTEGER')
if (!costColumns.some(column => column.name === 'provider_cost_currency')) sql.exec('ALTER TABLE greensms_outbox ADD COLUMN provider_cost_currency TEXT')
if (!costColumns.some(column => column.name === 'provider_cost_source')) sql.exec('ALTER TABLE greensms_outbox ADD COLUMN provider_cost_source TEXT')

export function cancelPendingGreenSmsReminders(account: number, appointmentId: number) {
  const now = Date.now()
  const result = sql.prepare(
    "UPDATE greensms_outbox SET status='cancelled',error=?,updated_at=? WHERE account=? AND event_type IN ('reminder24h','reminder2h') AND event_key LIKE ? AND status='queued'",
  ).run('Напоминание отменено: запись перенесена или отменена.', now, account, 'appointment-' + appointmentId + '-%')
  return result.changes + cancelSmsTrafficAppointmentReminders(account, appointmentId, now)
}

export function queueGreenSms(
  account: number,
  eventType: 'created' | 'changed' | 'cancelled' | 'reminder24h' | 'reminder2h',
  eventKey: string,
  recipient: string,
  message: string,
  templateValues: Record<string,string|number|null|undefined> = {},
) {
  try {
    if (!eventEnabled(account, eventType)) return false
    const phone = recipient.replace(/\D/g, '')
    if (!/^\d{11,14}$/.test(phone) || !message.trim()) return false
    const channelSettings = readChannelSettings(account)
    const channel = channelSettings.eventChannels[eventType] || channelSettings.preferredChannel
    if (channel === 'sms' && getSmsProviderId(account) === 'smstraffic') {
      const templateEvent: MessageEvent = eventType === 'created' ? 'booking_created' : eventType === 'changed' ? 'booking_changed' : eventType === 'cancelled' ? 'booking_cancelled' : eventType === 'reminder24h' ? 'reminder_24h' : 'reminder_2h'
      const selectedTemplate = getMessageTemplate(account,templateEvent,'sms',templateValues)
      return queueSmsTraffic(account,eventType,eventKey,phone,selectedTemplate?.body || message)
    }
    if (!isGreenSmsModuleEnabled()) return false
    const resolved = resolveGreenSmsAccount(account)
    if (!resolved.available || (resolved.scope === 'platform' && !hasOption(account, 'sms'))) return false
    if (resolved.scope === 'platform') {
      const platformChannels = readPlatformChannels()
      if (channel === 'viber' && !platformChannels.viberEnabled) return false
      if (channel === 'whatsapp' && !platformChannels.whatsappEnabled) return false
    }
    let channelOptions: Record<string, unknown> = {}
    let sender = resolved.sender
    const templateEvent: MessageEvent = eventType === 'created' ? 'booking_created' : eventType === 'changed' ? 'booking_changed' : eventType === 'cancelled' ? 'booking_cancelled' : eventType === 'reminder24h' ? 'reminder_24h' : 'reminder_2h'
    const selectedTemplate = channel === 'whatsapp' ? null : getMessageTemplate(account,templateEvent,channel === 'viber' ? 'viber' : 'sms',templateValues)
    let queuedMessage = (selectedTemplate?.body || message.trim()).slice(0, channel === 'viber' ? 1000 : 4000)
    if (channel === 'viber') {
      if (!hasChannelConsent(account, phone, 'viber') || queuedMessage.length > 1000) return false
      sender = channelSettings.viberSender
      channelOptions = { recipientConsentConfirmed: true, cascade: channelSettings.viberCascade || undefined }
    } else if (channel === 'whatsapp') {
      const template = channelSettings.whatsappTemplates[eventType]
      if (!hasChannelConsent(account, phone, 'whatsapp') || !channelSettings.whatsappSender || !template) return false
      sender = channelSettings.whatsappSender
      queuedMessage = template
      channelOptions = { approvedTemplate: true }
    }
    const now = Date.now()
    const result = sql.prepare(
      "INSERT OR IGNORE INTO greensms_outbox(account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,status,attempts,next_attempt,created_at,updated_at,channel,channel_options) VALUES(?,?,?,?,?,?,?,?,'queued',0,?,?,?,?,?)",
    ).run(
      account, resolved.scope, phone, queuedMessage, sender,
      eventType, eventKey, encryptPlatformSecret(resolved.token), now, now, now, channel, JSON.stringify(channelOptions),
    )
    return result.changes === 1
  } catch {
    // Messaging failures must never roll back or fail the booking operation.
    return false
  }
}

type GreenSmsWebhookPayload = {
  type: string; uuid: string; dt?: string; status: string; status_code: number
}
type GreenSmsDeliveryStatus = 'delivered' | 'undelivered' | 'read' | 'failed' | 'unknown'
function mapGreenSmsDeliveryStatus(code: number): GreenSmsDeliveryStatus | null {
  if (code === 1) return 'delivered'
  if (code === 2) return 'undelivered'
  if (code === 3) return 'read'
  if (code === 16) return 'failed'
  if (code === 34) return 'unknown'
  return null
}
function clientSmsInteractionStatus(status: GreenSmsDeliveryStatus) {
  return status === 'undelivered' || status === 'failed' ? 'failed' : status
}
function clientSmsInteractionSummary(status: ReturnType<typeof clientSmsInteractionStatus>) {
  return status === 'delivered' ? 'SMS доставлено'
    : status === 'read' ? 'Провайдер подтвердил прочтение SMS'
    : status === 'unknown' ? 'GreenSMS не смог подтвердить итоговый статус SMS'
    : 'SMS не доставлено'
}

export function processGreenSmsWebhook(input: unknown) {
  const parsed = z.object({
    type: z.string().trim().min(1).max(64),
    uuid: z.string().trim().min(1).max(128),
    dt: z.string().trim().max(64).optional(),
    status: z.string().trim().min(1).max(180),
    status_code: z.coerce.number().int().min(-1000).max(1000),
  }).passthrough().safeParse(input)
  if (!parsed.success) return { accepted: false as const, reason: 'invalid_payload' as const }
  const event = parsed.data as GreenSmsWebhookPayload
  const channelByType: Record<string, 'sms' | 'viber' | 'whatsapp'> = {
    onSMSStatus: 'sms', onSmsStatus: 'sms',
    onViberStatus: 'viber',
    onWhatsappStatus: 'whatsapp', onWhatsAppStatus: 'whatsapp',
  }
  const channel = channelByType[event.type]
  if (!channel) return { accepted: false as const, reason: 'unsupported_event' as const }
  const row = sql.prepare("SELECT id,account,channel,status,recipient FROM greensms_outbox WHERE provider_request_id=? AND channel=? ORDER BY id DESC LIMIT 1")
    .get(event.uuid, channel) as { id: number; account: number; channel: string; status: string; recipient: string } | undefined
  if (!row) return { accepted: true as const, matched: false as const, duplicate: false }
  const eventKey = createHash('sha256').update([event.type,event.uuid,event.status_code,event.dt || '',event.status].join('|')).digest('hex')
  const now = Date.now()
  const mapped = mapGreenSmsDeliveryStatus(event.status_code)
  const apply = sql.transaction(() => {
    const inserted = sql.prepare(`INSERT OR IGNORE INTO greensms_webhook_events
      (event_key,outbox_id,account,channel,provider_request_id,provider_status,status_code,provider_at,received_at)
      VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(eventKey,row.id,row.account,channel,event.uuid,event.status,event.status_code,event.dt || null,now)
    if (!inserted.changes) return { accepted: true as const, matched: true as const, duplicate: true }
    // Provider status may advance accepted/unknown to a final state, and
    // delivered to read. A late callback must never downgrade read or another
    // terminal result.
    const canAdvance = row.status === 'accepted' || row.status === 'unknown'
      || (row.status === 'delivered' && mapped === 'read')
    if (mapped && canAdvance) {
      const updated = sql.prepare("UPDATE greensms_outbox SET status=?,error=?,updated_at=? WHERE id=? AND (status IN ('accepted','unknown') OR (status='delivered' AND ?='read'))")
        .run(mapped, mapped === 'delivered' || mapped === 'read' ? null : event.status.slice(0,180), now, row.id, mapped)
      if (updated.changes && channel === 'sms') {
        const interactionStatus = clientSmsInteractionStatus(mapped)
        recordClientInteraction({
          account: row.account, phone: row.recipient, eventType: 'sms_delivery_' + interactionStatus,
          channel: 'sms', direction: 'outbound', status: interactionStatus,
          summary: clientSmsInteractionSummary(interactionStatus),
          provider: 'greensms', providerEventId: 'greensms:' + event.uuid + ':' + interactionStatus,
          occurredAt: event.dt ? Date.parse(event.dt) || now : now,
          metadata: { reasonCode: String(event.status_code) },
        })
      }
    }
    return { accepted: true as const, matched: true as const, duplicate: false }
  })
  return apply()
}

export function queueGreenSmsReminder(
  account: number,
  appointment: { id: number; details: { phone?: string; day?: string; start?: number; name?: string; service?: number; staff?: number } },
  eventType: 'reminder24h' | 'reminder2h',
) {
  const details=appointment.details
  if(!details.phone||!details.day||!Number.isInteger(details.start))return false
  const company=(sql.prepare('SELECT company FROM owners WHERE id=?').get(account) as {company:string}|undefined)?.company||'SlotGo'
  const when=details.day+' в '+String(Math.floor(Number(details.start)/60)).padStart(2,'0')+':'+String(Number(details.start)%60).padStart(2,'0')
  const message=eventType==='reminder24h'
    ? company+': напоминаем о вашей записи завтра, '+when+'.'
    : company+': напоминаем, что через 2 часа у вас запись ('+when+').'
  let serviceName='услуга',staffName='Специалист'
  try{
    const catalog=sql.prepare('SELECT items FROM catalogs WHERE account=?').get(account) as {items:string}|undefined
    serviceName=JSON.parse(catalog?.items||'[]')[Number(details.service)]?.name||serviceName
    const member=sql.prepare('SELECT profile FROM members WHERE account=? AND id=?').get(account,Number(details.staff)) as {profile:string}|undefined
    staffName=JSON.parse(member?.profile||'{}').name||staffName
  }catch{}
  return queueGreenSms(account,eventType,'appointment-'+appointment.id+'-'+eventType+'-'+details.day+'-'+details.start,details.phone,message,{
    client_name:details.name||'',service_name:serviceName,employee_name:staffName,
    booking_date:details.day,booking_time:when.split(' в ')[1]||'',company_name:company,
  })
}

let lastReminderScan = 0
function enqueueDueGreenSmsReminders(now: number) {
  if (now - lastReminderScan < 60_000) return
  lastReminderScan = now
  const rows = sql.prepare('SELECT account,id,details FROM appointments').all() as { account: number; id: number; details: string }[]
  const companies = new Map<number, string>()
  for (const row of rows) {
    try {
      const details = JSON.parse(row.details) as { phone?: string; day?: string; start?: number; name?: string; service?: number; staff?: number }
      if (!details.phone || !details.day || !Number.isFinite(details.start)) continue
      const target = moscowAppointmentTimestamp(details.day, Number(details.start))
      const reminder = getDueAppointmentReminder(target, now)
      if (!reminder) continue
      const eventType = reminder.event
      let company = companies.get(row.account)
      if (!company) {
        company = (sql.prepare('SELECT company FROM owners WHERE id=?').get(row.account) as { company: string } | undefined)?.company || 'SlotGo'
        companies.set(row.account, company)
      }
      const when = details.day + ' в ' + String(Math.floor(Number(details.start) / 60)).padStart(2, '0') + ':' + String(Number(details.start) % 60).padStart(2, '0')
      const message = eventType === 'reminder24h'
        ? company + ': напоминаем о вашей записи завтра, ' + when + '.'
        : company + ': напоминаем, что через 2 часа у вас запись (' + when + ').'
      let serviceName='услуга',staffName='Специалист'
      try {
        const catalog=sql.prepare('SELECT items FROM catalogs WHERE account=?').get(row.account) as {items:string}|undefined
        serviceName=JSON.parse(catalog?.items||'[]')[Number(details.service)]?.name||serviceName
        const member=sql.prepare('SELECT profile FROM members WHERE account=? AND id=?').get(row.account,Number(details.staff)) as {profile:string}|undefined
        staffName=JSON.parse(member?.profile||'{}').name||staffName
      } catch {}
      queueGreenSms(row.account, eventType, 'appointment-' + row.id + '-' + eventType + '-' + details.day + '-' + details.start, details.phone, message, {
        client_name:details.name||'',service_name:serviceName,employee_name:staffName,
        booking_date:details.day,booking_time:when.split(' в ')[1]||'',company_name:company,
      })
    } catch {
      // A malformed appointment must not stop reminders for other bookings.
    }
  }
}

type GreenSmsOutboxRow = {
  id: number; account: number; account_scope: 'platform' | 'organization'
  recipient: string; message: string; sender: string; event_type: string
  secret_snapshot: string; attempts: number; next_attempt: number; status: string
  channel?: GreenSmsChannel | 'sms'; channel_options?: string
}

export function resolveUnknownGreenSmsMessage(
  id: number,
  status: 'delivered' | 'undelivered' | 'failed',
  note: string,
  now = Date.now(),
) {
  const cleanNote = note.trim().slice(0, 500)
  if (!Number.isSafeInteger(id) || id <= 0 || !cleanNote) return false
  const result = sql.prepare(
    "UPDATE greensms_outbox SET status=?,error=?,updated_at=? WHERE id=? AND status='unknown'",
  ).run(status, 'Ручная сверка: ' + cleanNote, now, id)
  return result.changes === 1
}

export function recoverStaleGreenSmsSending(now = Date.now(), staleAfterMs = 10 * 60_000) {
  // A crash between provider acceptance and persistence of request_id is ambiguous.
  // Never resend such jobs automatically: move them to manual reconciliation.
  const cutoff = now - Math.max(60_000, staleAfterMs)
  return sql.prepare("UPDATE greensms_outbox SET status='unknown',error=?,updated_at=? WHERE status='sending' AND updated_at<=?")
    .run('Отправка прервана перезапуском или таймаутом; результат неоднозначен, повторная отправка запрещена.', now, cutoff).changes
}

export function getGreenSmsReliability(account: number | null, now = Date.now()) {
  const scope = account === null ? '' : ' AND account=?'
  const params = account === null ? [now] : [now, account]
  const row = sql.prepare(`SELECT
    SUM(CASE WHEN status IN ('queued','budget_blocked') THEN 1 ELSE 0 END) AS pending,
    SUM(CASE WHEN status='sending' AND updated_at<=? THEN 1 ELSE 0 END) AS staleSending,
    SUM(CASE WHEN status='accepted' AND created_at<=? THEN 1 ELSE 0 END) AS awaitingProviderStatus,
    SUM(CASE WHEN status='unknown' THEN 1 ELSE 0 END) AS requiresReview,
    MIN(CASE WHEN status IN ('queued','budget_blocked') THEN created_at END) AS oldestPendingAt,
    AVG(CASE WHEN status IN ('delivered','read','undelivered','failed') THEN MAX(0,updated_at-created_at) END) AS averageFinalizationMs
    FROM greensms_outbox WHERE 1=1${scope}`).get(...(account === null ? [now - 10 * 60_000, now - 15 * 60_000] : [now - 10 * 60_000, now - 15 * 60_000, account])) as any
  const oldestPendingAt = row?.oldestPendingAt == null ? null : Number(row.oldestPendingAt)
  return {
    pending: Number(row?.pending || 0),
    staleSending: Number(row?.staleSending || 0),
    awaitingProviderStatus: Number(row?.awaitingProviderStatus || 0),
    requiresReview: Number(row?.requiresReview || 0),
    oldestPendingAt,
    oldestPendingAgeMs: oldestPendingAt === null ? null : Math.max(0, now - oldestPendingAt),
    averageFinalizationMs: row?.averageFinalizationMs == null ? null : Math.round(Number(row.averageFinalizationMs)),
    measuredAt: new Date(now).toISOString(),
  }
}

let workerBusy = false
export async function processGreenSmsQueue(now = Date.now()) {
  if (!isGreenSmsModuleEnabled()) return 'disabled' as const
  if (workerBusy) return 'busy' as const
  workerBusy = true
  try {
    recoverStaleGreenSmsSending(now)
    enqueueDueGreenSmsReminders(now)
    const accepted = sql.prepare(`SELECT * FROM greensms_outbox
      WHERE (status='accepted' AND (status_checked_at IS NULL OR status_checked_at<=?))
         OR (status='delivered' AND created_at>=? AND (status_checked_at IS NULL OR status_checked_at<=?)
             AND NOT EXISTS (SELECT 1 FROM greensms_outbox queued WHERE queued.status IN ('queued','budget_blocked') AND queued.next_attempt<=?))
      ORDER BY CASE WHEN status='accepted' THEN 0 ELSE 1 END,id LIMIT 1`)
      .get(now - 60_000, now - 24 * 60 * 60_000, now - 5 * 60_000, now) as (GreenSmsOutboxRow & { provider_request_id: string }) | undefined
    if (accepted) {
      // Accepted messages are checked every minute. A delivered message is
      // checked less often for a possible provider-confirmed read receipt.
      // Claiming a poll must not change the actual delivery timestamp.
      const pollInterval = accepted.status === 'delivered' ? 5 * 60_000 : 60_000
      const pollClaim = sql.prepare(
        "UPDATE greensms_outbox SET status_checked_at=? WHERE id=? AND status=? AND (status_checked_at IS NULL OR status_checked_at<=?)",
      ).run(now, accepted.id, accepted.status, now - pollInterval)
      if (pollClaim.changes) {
      try {
        const token = decryptPlatformSecret(accepted.secret_snapshot)
        const channel = accepted.channel || 'sms'
        const status = channel === 'sms'
          ? await greenSmsRequest(token, '/sms/status', { id: accepted.provider_request_id }, 'GET')
          : await getGreenSmsChannelStatus(token, channel as GreenSmsChannel, accepted.provider_request_id)
        // Some provider responses expose the final charge only during status lookup.
        recordProviderCost(accepted.id, status)
        const code = Number(status.status_code)
        const mapped = mapGreenSmsDeliveryStatus(code)
        // Polling can advance accepted to a provider-confirmed result, or
        // delivered to read. Unknown/intermediate codes leave the known state intact.
        const canAdvance = accepted.status === 'accepted'
          || (accepted.status === 'delivered' && mapped === 'read')
        if (mapped && canAdvance) {
          const detail = mapped === 'undelivered' || mapped === 'failed' || mapped === 'unknown'
            ? (typeof status.status === 'string' ? status.status.slice(0, 180) : null)
            : null
          const finalizedAt = Date.now()
          const finalized = sql.prepare("UPDATE greensms_outbox SET status=?,error=?,updated_at=? WHERE id=? AND status=?")
            .run(mapped, detail, finalizedAt, accepted.id, accepted.status)
          if (finalized.changes && (accepted.channel || 'sms') === 'sms') {
            const interactionStatus = clientSmsInteractionStatus(mapped)
            recordClientInteraction({
              account: accepted.account, phone: accepted.recipient, eventType: 'sms_delivery_' + interactionStatus,
              channel: 'sms', direction: 'outbound', status: interactionStatus,
              summary: clientSmsInteractionSummary(interactionStatus),
              provider: 'greensms', providerEventId: 'greensms:' + accepted.provider_request_id + ':' + interactionStatus,
              occurredAt: finalizedAt, metadata: { reasonCode: String(code) },
            })
          }
        }
        return 'polled' as const
      } catch {
        // status_checked_at is the retry gate: a transient status API failure
        // is retried after the normal polling interval, not on every worker tick.
        return 'poll_retry' as const
      }
      }
    }

    const row = sql.prepare("SELECT * FROM greensms_outbox WHERE status IN ('queued','budget_blocked') AND next_attempt<=? ORDER BY id LIMIT 1")
      .get(now) as GreenSmsOutboxRow | undefined
    if (!row) return 'empty' as const
    const budget = getGreenSmsBudgetStatus(row.account, now)
    if (budget.limitExceeded) {
      const nextMonth = new Date(now)
      nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1, 1)
      nextMonth.setUTCHours(0, 0, 0, 0)
      sql.prepare("UPDATE greensms_outbox SET status='budget_blocked',next_attempt=?,error=?,updated_at=? WHERE id=? AND status IN ('queued','budget_blocked')")
        .run(nextMonth.getTime(), 'Отправка остановлена: подтверждённые расходы достигли месячного лимита GreenSMS.', now, row.id)
      return 'budget_blocked' as const
    }
    const claimed = sql.prepare("UPDATE greensms_outbox SET status='sending',error=NULL,updated_at=? WHERE id=? AND status IN ('queued','budget_blocked') AND next_attempt<=?")
      .run(now, row.id, now)
    if (!claimed.changes) return 'busy' as const
    if (!isGreenSmsModuleEnabled()) {
      sql.prepare("UPDATE greensms_outbox SET status='cancelled',error=?,updated_at=? WHERE id=? AND status='sending'")
        .run(GREEN_SMS_DISABLED_MESSAGE, Date.now(), row.id)
      return 'cancelled' as const
    }
    try {
      const channel = row.channel || 'sms'
      // Consent can be revoked after this job was queued or claimed by a worker.
      // Re-check immediately before contacting the provider; never dispatch a
      // Viber/WhatsApp message on a stale consent snapshot.
      if (channel !== 'sms' && !hasChannelConsent(row.account, row.recipient, channel)) {
        sql.prepare("UPDATE greensms_outbox SET status='cancelled',error=?,updated_at=? WHERE id=? AND status='sending'")
          .run('Отправка отменена: согласие получателя отозвано до передачи провайдеру.', Date.now(), row.id)
        return 'cancelled' as const
      }
      const token = decryptPlatformSecret(row.secret_snapshot)
      let requestId = ''
      let providerCostResult: Record<string, unknown> | null = null
      if (channel === 'sms') {
        const params: Record<string, string> = {
          to: row.recipient, txt: row.message,
          tag: ('slotgo-' + row.account + '-' + row.id).slice(0, 36),
        }
        if (row.sender) params.from = row.sender
        const result = await greenSmsRequest(token, '/sms/send', params, 'POST')
        providerCostResult = result
        requestId = typeof result.request_id === 'string' ? result.request_id : ''
      } else {
        const options = JSON.parse(row.channel_options || '{}') as { recipientConsentConfirmed?: boolean; cascade?: 'sms' | 'voice' }
        const result = await sendGreenSmsChannelMessage({
          channel, token, recipient: row.recipient, message: row.message, sender: row.sender,
          tag: ('slotgo-' + row.account + '-' + row.id).slice(0, 36),
          recipientConsentConfirmed: options.recipientConsentConfirmed,
          cascade: options.cascade,
        })
        requestId = result.requestId
        providerCostResult = result.providerResult
      }
      if (!requestId || requestId.length !== 36) {
        // Only the process that still owns the sending state may change it.
        // A stale-send recovery may already have moved the row to unknown.
        sql.prepare("UPDATE greensms_outbox SET status='unknown',error=?,updated_at=? WHERE id=? AND status='sending'")
          .run('GreenSMS принял запрос без request_id; автоматическая повторная отправка запрещена.', Date.now(), row.id)
        return 'unknown' as const
      }
      if (providerCostResult) recordProviderCost(row.id, providerCostResult)
      const persistedStatus = sql.transaction(() => {
        const current = sql.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(row.id) as { status: string } | undefined
        if (!current) return 'unknown'
        if (current.status === 'sending') {
          const updated = sql.prepare("UPDATE greensms_outbox SET status='accepted',provider_request_id=?,error=NULL,updated_at=? WHERE id=? AND status='sending'")
            .run(requestId, Date.now(), row.id)
          return updated.changes === 1 ? 'accepted' : 'unknown'
        }
        if (current.status === 'unknown') {
          // Preserve the uncertainty state, but attach the provider ID so a late
          // webhook can reconcile the already-accepted request without resending.
          sql.prepare("UPDATE greensms_outbox SET provider_request_id=COALESCE(provider_request_id,?),updated_at=? WHERE id=? AND status='unknown'")
            .run(requestId, Date.now(), row.id)
          return 'unknown'
        }
        // Never overwrite a terminal status that may have been committed by a
        // webhook or an operator while the provider request was in flight.
        return current.status
      })()
      return persistedStatus === 'accepted' ? 'accepted' as const
        : persistedStatus === 'unknown' ? 'unknown' as const
        : persistedStatus as 'delivered' | 'undelivered' | 'failed' | 'cancelled'
    } catch (error) {
      const attempts = row.attempts + 1
      const details = error as Error & { providerCode?: number; httpStatus?: number }
      const permanentHttpError = [400, 401, 402, 403, 422].includes(details.httpStatus || 0)
      const exhaustedRateLimitRetries = details.httpStatus === 429 && attempts >= 8
      const permanent = permanentHttpError || exhaustedRateLimitRetries
      // HTTP 408 can mean the provider timed out after accepting the request.
      // Only an explicit rate-limit response is safe for automatic retry.
      const retryable = details.httpStatus === 429 && !permanent
      const delay = Math.min(6 * 60 * 60 * 1000, 30_000 * 2 ** Math.min(attempts - 1, 10))
      const nextStatus = permanent ? 'failed' : retryable ? 'queued' : 'unknown'
      const updated = sql.prepare("UPDATE greensms_outbox SET status=?,attempts=?,next_attempt=?,error=?,updated_at=? WHERE id=? AND status='sending'")
        .run(nextStatus, attempts, retryable ? now + delay : 0,
          (error instanceof Error ? error.message : 'GreenSMS delivery result is uncertain').slice(0, 240), Date.now(), row.id)
      if (updated.changes) return nextStatus === 'queued' ? 'retry' as const : nextStatus as 'failed' | 'unknown'
      const current = sql.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(row.id) as { status: string } | undefined
      return current?.status === 'unknown' ? 'unknown' as const
        : current?.status === 'failed' ? 'failed' as const
        : current?.status === 'delivered' ? 'delivered' as const
        : current?.status === 'undelivered' ? 'undelivered' as const
        : 'unknown' as const
    }
  } finally {
    workerBusy = false
  }
}
function startGreenSmsWorker() {
  // A process may have stopped after handing a request to GreenSMS but before persisting its ID.
  // Mark such jobs as uncertain instead of retrying blindly and sending a duplicate SMS.
  recoverStaleGreenSmsSending(Date.now(), 10 * 60 * 1000)
  const timer = setInterval(() => { void processGreenSmsQueue() }, 5000)
  timer.unref()
}


function readProviderCost(result: Record<string, unknown>) {
  const rawAmount = result.cost ?? result.price
  const currency = typeof result.currency === 'string' ? result.currency.trim().toUpperCase() : ''
  if ((typeof rawAmount !== 'number' && typeof rawAmount !== 'string') || !currency || !/^[A-Z]{3}$/.test(currency)) return null
  const amount = Number(rawAmount)
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000_000) return null
  return { amountMinor: Math.round(amount * 100), currency }
}
function recordProviderCost(id: number, result: Record<string, unknown>) {
  const cost = readProviderCost(result)
  if (!cost) return false
  sql.prepare("UPDATE greensms_outbox SET provider_cost_minor=?,provider_cost_currency=?,provider_cost_source='provider_response' WHERE id=? AND provider_cost_minor IS NULL")
    .run(cost.amountMinor, cost.currency, id)
  return true
}
export function getGreenSmsCostAnalytics(account: number | null, days: 7 | 30 | 90 = 30, now = Date.now()) {
  const since = now - days * 24 * 60 * 60_000
  const scope = account === null ? '' : ' AND account=?'
  const params = account === null ? [since] : [since, account]
  const totals = sql.prepare("SELECT COUNT(*) AS messages,SUM(CASE WHEN provider_cost_minor IS NOT NULL THEN 1 ELSE 0 END) AS priced,SUM(CASE WHEN provider_cost_minor IS NULL AND status NOT IN ('cancelled','queued') THEN 1 ELSE 0 END) AS unconfirmed FROM greensms_outbox WHERE created_at>=?" + scope).get(...params) as any
  const currencies = sql.prepare("SELECT provider_cost_currency AS currency,COUNT(*) AS messages,SUM(provider_cost_minor) AS amountMinor FROM greensms_outbox WHERE created_at>=?" + scope + " AND provider_cost_minor IS NOT NULL GROUP BY provider_cost_currency ORDER BY provider_cost_currency").all(...params) as { currency: string; messages: number; amountMinor: number }[]
  const byChannel = sql.prepare("SELECT channel,provider_cost_currency AS currency,COUNT(*) AS messages,SUM(provider_cost_minor) AS amountMinor,SUM(CASE WHEN provider_cost_minor IS NULL AND status NOT IN ('cancelled','queued') THEN 1 ELSE 0 END) AS unconfirmed FROM greensms_outbox WHERE created_at>=?" + scope + " GROUP BY channel,provider_cost_currency ORDER BY channel,provider_cost_currency").all(...params) as any[]
  const byAccount = account === null ? sql.prepare("SELECT account,account_scope,provider_cost_currency AS currency,COUNT(*) AS messages,SUM(provider_cost_minor) AS amountMinor FROM greensms_outbox WHERE created_at>=? GROUP BY account,account_scope,provider_cost_currency ORDER BY account,provider_cost_currency").all(since) as any[] : []
  const hlr = account === null
    ? sql.prepare('SELECT COUNT(*) AS total,SUM(CASE WHEN provider_cost_minor IS NOT NULL THEN 1 ELSE 0 END) AS priced,SUM(CASE WHEN provider_cost_minor IS NULL AND status NOT IN (\'failed\',\'cancelled\') THEN 1 ELSE 0 END) AS unconfirmed FROM greensms_hlr_requests WHERE created_at>=?').get(since) as any
    : { total: 0, priced: 0, unconfirmed: 0 }
  const calls = account === null ? getGreenSmsCallCostSummary(since) : { total: 0, priced: 0, unconfirmed: 0, currencies: [], byKind: [] }
  const hlrCurrencies = account === null
    ? sql.prepare('SELECT provider_cost_currency AS currency,COUNT(*) AS messages,SUM(provider_cost_minor) AS amountMinor FROM greensms_hlr_requests WHERE created_at>=? AND provider_cost_minor IS NOT NULL GROUP BY provider_cost_currency').all(since) as any[]
    : []
  const mergedCurrencies = new Map<string,{currency:string;messages:number;amountMinor:number}>()
  for (const row of currencies) mergedCurrencies.set(row.currency,{currency:row.currency,messages:Number(row.messages),amountMinor:Number(row.amountMinor)})
  for (const row of hlrCurrencies) {
    const current=mergedCurrencies.get(row.currency)||{currency:row.currency,messages:0,amountMinor:0}
    current.messages+=Number(row.messages); current.amountMinor+=Number(row.amountMinor); mergedCurrencies.set(row.currency,current)
  }
  for (const row of calls.currencies) {
    const current=mergedCurrencies.get(row.currency)||{currency:row.currency,messages:0,amountMinor:0}
    current.messages+=Number(row.requests); current.amountMinor+=Number(row.amountMinor); mergedCurrencies.set(row.currency,current)
  }
  if (account === null) {
    for (const row of calls.byKind) {
      byChannel.push({ channel:row.kind === 'call_password' ? 'call_password' : 'call_receive',currency:row.currency || 'UNCONFIRMED',messages:Number(row.requests),amountMinor:row.amountMinor === null ? null : Number(row.amountMinor),unconfirmed:Number(row.unconfirmed || 0) })
      byAccount.push({ account:0,account_scope:'platform',currency:row.currency || 'UNCONFIRMED',messages:Number(row.requests),amountMinor:row.amountMinor === null ? null : Number(row.amountMinor) })
    }
    for (const row of hlrCurrencies) {
      byChannel.push({ channel:'hlr',currency:row.currency,messages:Number(row.messages),amountMinor:Number(row.amountMinor),unconfirmed:0 })
      byAccount.push({ account:0,account_scope:'platform',currency:row.currency,messages:Number(row.messages),amountMinor:Number(row.amountMinor) })
    }
    const hlrUnpriced = Math.max(0, Number(hlr?.total||0)-Number(hlr?.priced||0))
    if (hlrUnpriced) {
      byChannel.push({ channel:'hlr',currency:'UNCONFIRMED',messages:hlrUnpriced,amountMinor:null,unconfirmed:hlrUnpriced })
      byAccount.push({ account:0,account_scope:'platform',currency:'UNCONFIRMED',messages:hlrUnpriced,amountMinor:null })
    }
  }
  return { days, since: new Date(since).toISOString(), messages: Number(totals?.messages || 0)+Number(hlr?.total||0)+Number(calls.total||0), pricedMessages: Number(totals?.priced || 0)+Number(hlr?.priced||0)+Number(calls.priced||0), unconfirmedMessages: Number(totals?.unconfirmed || 0)+Number(hlr?.unconfirmed||0)+Number(calls.unconfirmed||0), currencies:Array.from(mergedCurrencies.values()), byChannel, byAccount, hlr: { total:Number(hlr?.total||0), priced:Number(hlr?.priced||0), unconfirmed:Number(hlr?.unconfirmed||0) }, calls: { total:Number(calls.total||0), priced:Number(calls.priced||0), unconfirmed:Number(calls.unconfirmed||0) } }
}

export function getGreenSmsBudgetStatus(account: number, now = Date.now()) {
  const row = sql.prepare('SELECT monthly_limit_minor,currency,warning_percent FROM greensms_cost_settings WHERE account=?').get(account) as { monthly_limit_minor: number | null; currency: string; warning_percent: number } | undefined
  const currency = row?.currency || 'RUB'
  const monthStart = new Date(now)
  monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0)
  const spent = sql.prepare("SELECT COALESCE(SUM(provider_cost_minor),0) AS amount FROM greensms_outbox WHERE account=? AND provider_cost_currency=? AND provider_cost_minor IS NOT NULL AND created_at>=?")
    .get(account, currency, monthStart.getTime()) as { amount: number }
  const monthlyLimitMinor = row?.monthly_limit_minor ?? null
  const monthSpentMinor = Number(spent?.amount || 0)
  const warningPercent = row?.warning_percent ?? 80
  const usagePercent = monthlyLimitMinor === null ? null : monthlyLimitMinor > 0
    ? Math.round(monthSpentMinor / monthlyLimitMinor * 1000) / 10
    : monthSpentMinor > 0 ? 100 : 0
  return {
    monthlyLimitMinor, currency, warningPercent, monthSpentMinor, usagePercent,
    warningReached: monthlyLimitMinor !== null && (monthlyLimitMinor === 0 || monthSpentMinor >= monthlyLimitMinor * warningPercent / 100),
    limitExceeded: monthlyLimitMinor !== null && monthSpentMinor >= monthlyLimitMinor,
  }
}

function maskRecipient(value: string) {
  return value.length > 4 ? value.slice(0, 2) + '••••••' + value.slice(-2) : '••••'
}

function readPlatform() {
  const row = sql.prepare(
    'SELECT enabled,sender,secret FROM greensms_platform_settings WHERE id=1',
  ).get() as { enabled: number; sender: string; secret: string } | undefined
  return row ? { enabled: !!row.enabled, sender: row.sender, secret: row.secret } : null
}

function readOrganization(account: number) {
  const row = sql.prepare(
    'SELECT mode,sender,secret FROM greensms_organization_settings WHERE account=?',
  ).get(account) as { mode: AccountMode; sender: string; secret: string } | undefined
  return row || { mode: 'platform' as AccountMode, sender: '', secret: '' }
}

export function resolveGreenSmsAccount(account: number) {
  const organization = readOrganization(account)
  if (organization.mode === 'disabled') return { available: false as const, reason: 'disabled' as const }
  if (organization.mode === 'organization') {
    if (!organization.secret) return { available: false as const, reason: 'organization_not_configured' as const }
    return {
      available: true as const,
      scope: 'organization' as const,
      token: decryptPlatformSecret(organization.secret),
      sender: organization.sender,
    }
  }
  const platform = readPlatform()
  if (!platform?.enabled || !platform.secret) return { available: false as const, reason: 'platform_unavailable' as const }
  return {
    available: true as const,
    scope: 'platform' as const,
    token: decryptPlatformSecret(platform.secret),
    sender: platform.sender,
  }
}

// The SMS tariff option controls only the shared SlotGo account. An organization
// may use its own GreenSMS credentials independently of that platform option.
export function hasGreenSmsAccess(account: number) {
  const setting = readOrganization(account)
  return setting.mode === 'organization' || (setting.mode === 'platform' && hasOption(account, 'sms'))
}


// GreenSMS is an adapter for the provider-neutral transactional SMS contract.
// CRM/OTP callers never depend on GreenSMS request formats or channel routing.
registerSmsProvider({
  id: 'greensms',
  name: 'GreenSMS',
  async send({ account, recipient, message, idempotencyKey }) {
    assertGreenSmsModuleEnabled()
    const resolved = resolveGreenSmsAccount(account)
    if (!resolved.available) {
      throw Object.assign(new Error('SMS-аккаунт организации недоступен.'), { httpStatus: 503 })
    }
    if (getGreenSmsBudgetStatus(account).limitExceeded) {
      throw Object.assign(new Error('Отправка SMS остановлена: месячный лимит расходов исчерпан.'), { httpStatus: 409 })
    }
    const existing = sql.prepare("SELECT id,status,provider_request_id,provider_cost_minor,provider_cost_currency FROM greensms_outbox WHERE account=? AND event_type='client_otp' AND event_key=?")
      .get(account, idempotencyKey) as { id: number; status: string; provider_request_id: string | null; provider_cost_minor: number | null; provider_cost_currency: string | null } | undefined
    if (existing) {
      if (existing.status === 'accepted' && existing.provider_request_id) {
        return {
          providerId: 'greensms',
          providerMessageId: existing.provider_request_id,
          status: 'accepted' as const,
          cost: existing.provider_cost_minor === null || !existing.provider_cost_currency ? null : { amountMinor: existing.provider_cost_minor, currency: existing.provider_cost_currency },
        }
      }
      throw Object.assign(new Error('Результат предыдущей отправки SMS ещё не подтверждён; повторная отправка запрещена.'), { httpStatus: 409 })
    }
    const now = Date.now()
    const inserted = sql.prepare("INSERT INTO greensms_outbox(account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,status,attempts,next_attempt,created_at,updated_at,channel,channel_options) VALUES(?,?,?,?,?,'client_otp',?,?,'sending',1,0,?,?, 'sms','{}')")
      .run(account, resolved.scope, recipient.replace(/^\\+/, ''), 'SlotGo: одноразовый SMS-код (содержимое скрыто).', resolved.sender, idempotencyKey, encryptPlatformSecret(resolved.token), now, now)
    const outboxId = Number(inserted.lastInsertRowid)
    try {
      const result = await greenSmsRequest(resolved.token, '/sms/send', {
        to: recipient.replace(/^\\+/, ''),
        txt: message,
        ...(resolved.sender ? { from: resolved.sender } : {}),
        tag: idempotencyKey.slice(0, 36),
      }, 'POST')
      const providerMessageId = typeof result.request_id === 'string' ? result.request_id : ''
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(providerMessageId)) {
        sql.prepare("UPDATE greensms_outbox SET status='unknown',error=?,updated_at=? WHERE id=? AND status='sending'")
          .run('GreenSMS не вернул корректный ID; результат OTP отправки требует сверки.', Date.now(), outboxId)
        throw Object.assign(new Error('GreenSMS не вернул корректный идентификатор SMS.'), { httpStatus: 502 })
      }
      recordProviderCost(outboxId, result)
      sql.prepare("UPDATE greensms_outbox SET status='accepted',provider_request_id=?,error=NULL,updated_at=? WHERE id=? AND status='sending'")
        .run(providerMessageId, Date.now(), outboxId)
      return { providerId: 'greensms', providerMessageId, status: 'accepted' as const, cost: readProviderCost(result) }
    } catch (error) {
      const details = error as Error & { httpStatus?: number }
      const definitive = [400, 401, 402, 403, 422].includes(details.httpStatus || 0)
      sql.prepare("UPDATE greensms_outbox SET status=?,error=?,updated_at=? WHERE id=? AND status='sending'")
        .run(definitive ? 'failed' : 'unknown', (error instanceof Error ? error.message : 'Не удалось подтвердить отправку SMS-кода.').slice(0, 240), Date.now(), outboxId)
      throw error
    }
  },
})


export function getGreenSmsAnalytics(account: number | null, days: 7 | 30 | 90 = 30, now = Date.now()) {
  const today = new Date(now)
  const firstDay = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - (days - 1) * 24 * 60 * 60_000
  const scopeSql = account === null ? '' : ' AND account=?'
  const params = account === null ? [firstDay] : [firstDay, account]
  const totals = sql.prepare(`SELECT COUNT(*) AS total,
    SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END) AS queued,
    SUM(CASE WHEN status='budget_blocked' THEN 1 ELSE 0 END) AS budgetBlocked,
    SUM(CASE WHEN status='sending' THEN 1 ELSE 0 END) AS sending,
    SUM(CASE WHEN status='accepted' THEN 1 ELSE 0 END) AS accepted,
    SUM(CASE WHEN status='delivered' THEN 1 ELSE 0 END) AS delivered,
    SUM(CASE WHEN status='read' THEN 1 ELSE 0 END) AS read,
    SUM(CASE WHEN status='undelivered' THEN 1 ELSE 0 END) AS undelivered,
    SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
    SUM(CASE WHEN status='unknown' THEN 1 ELSE 0 END) AS unknown,
    SUM(CASE WHEN status='cancelled' THEN 1 ELSE 0 END) AS cancelled
    FROM greensms_outbox WHERE created_at>=?${scopeSql}`).get(...params) as Record<string, number | null>
  const events = sql.prepare(`SELECT event_type AS eventType,COUNT(*) AS total,
    SUM(CASE WHEN status IN ('delivered','read') THEN 1 ELSE 0 END) AS delivered,
    SUM(CASE WHEN status IN ('failed','undelivered') THEN 1 ELSE 0 END) AS failed
    FROM greensms_outbox WHERE created_at>=?${scopeSql} GROUP BY event_type ORDER BY total DESC,event_type`)
    .all(...params) as { eventType: string; total: number; delivered: number; failed: number }[]
  const accounts = sql.prepare(`SELECT account_scope AS scope,COUNT(*) AS total
    FROM greensms_outbox WHERE created_at>=?${scopeSql} GROUP BY account_scope ORDER BY account_scope`)
    .all(...params) as { scope: string; total: number }[]
  const channels = sql.prepare(`SELECT channel AS channel,COUNT(*) AS total,
    SUM(CASE WHEN status IN ('delivered','read') THEN 1 ELSE 0 END) AS delivered,
    SUM(CASE WHEN status IN ('failed','undelivered') THEN 1 ELSE 0 END) AS failed
    FROM greensms_outbox WHERE created_at>=?${scopeSql} GROUP BY channel ORDER BY total DESC,channel`)
    .all(...params) as { channel: string; total: number; delivered: number; failed: number }[]
  const dailyRows = sql.prepare(`SELECT strftime('%Y-%m-%d',created_at/1000,'unixepoch') AS day,
    COUNT(*) AS total,
    SUM(CASE WHEN status IN ('delivered','read') THEN 1 ELSE 0 END) AS delivered,
    SUM(CASE WHEN status IN ('failed','undelivered') THEN 1 ELSE 0 END) AS failed
    FROM greensms_outbox WHERE created_at>=?${scopeSql}
    GROUP BY strftime('%Y-%m-%d',created_at/1000,'unixepoch') ORDER BY day`)
    .all(...params) as { day: string; total: number; delivered: number; failed: number }[]
  const dailyMap = new Map(dailyRows.map(row => [row.day, row]))
  const daily = Array.from({ length: days }, (_, index) => {
    const day = new Date(firstDay + index * 24 * 60 * 60_000).toISOString().slice(0, 10)
    const row = dailyMap.get(day)
    return { day, total: row?.total || 0, delivered: row?.delivered || 0, failed: row?.failed || 0 }
  })
  const number = (key: string) => Number(totals[key] || 0)
  const terminal = number('delivered') + number('read') + number('undelivered') + number('failed')
  return {
    days,
    since: new Date(firstDay).toISOString(),
    total: number('total'),
    statuses: {
      queued: number('queued'), budgetBlocked: number('budgetBlocked'), sending: number('sending'), accepted: number('accepted'),
      delivered: number('delivered'), read: number('read'), undelivered: number('undelivered'),
      failed: number('failed'), unknown: number('unknown'), cancelled: number('cancelled'),
    },
    delivery: {
      checked: terminal,
      delivered: number('delivered') + number('read'),
      read: number('read'),
      failed: number('undelivered') + number('failed'),
      rate: terminal ? Math.round((number('delivered') + number('read')) / terminal * 1000) / 10 : null,
    },
    events,
    accounts,
    channels,
    daily,
  }
}

export function registerGreenSmsRoutes(app: Express, audit: Audit) {
  app.get('/api/admin/greensms/module', (_req, res) => {
    const row = sql.prepare('SELECT enabled,updated_at AS updatedAt,updated_by AS updatedBy FROM greensms_module_settings WHERE id=1').get() as any
    res.json({ enabled: isGreenSmsModuleEnabled(), updatedAt: row?.updatedAt || 0, updatedBy: row?.updatedBy || 'system' })
  })
  app.post('/api/admin/greensms/module', (req, res) => {
    const parsed = z.object({ enabled: z.boolean() }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Укажите состояние модуля GreenSMS.' }); return }
    const now = Date.now()
    sql.transaction(() => {
      sql.prepare(`INSERT INTO greensms_module_settings(id,enabled,updated_at,updated_by) VALUES(1,?,?,?)
        ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
        .run(+parsed.data.enabled, now, 'superadmin')
      if (!parsed.data.enabled) {
        sql.prepare("UPDATE greensms_outbox SET status='cancelled',error=?,updated_at=? WHERE status IN ('queued','budget_blocked')")
          .run('Отправка отменена: модуль GreenSMS полностью отключён суперадминистратором.', now)
      }
    })()
    audit(parsed.data.enabled ? 'Включён модуль GreenSMS' : 'Полностью отключён модуль GreenSMS', parsed.data.enabled ? 'Провайдерские операции разрешены.' : 'Ожидающие отправки отменены; настройки и история сохранены.')
    res.json({ ok: true, enabled: parsed.data.enabled, updatedAt: now })
  })
  // GreenSMS callbacks are unauthenticated: its documented callback example
  // does not specify a verifiable signature/header. Only known request IDs and
  // monotonic terminal status transitions can affect the outbox.
  app.post('/api/greensms/webhook', (req, res) => {
    // Passive status callbacks remain accepted while disabled so existing history can be reconciled;
    // callbacks never enqueue or initiate paid provider operations.
    const result = processGreenSmsWebhook(req.body)
    if (!result.accepted) { sendApiErrorResponse(res,400,{ ok: false, reason: result.reason }); return }
    res.status(200).json({ success: true })
  })
  if (process.env.NODE_ENV !== 'test') startGreenSmsWorker()
  registerGreenSmsCallRoutes(app, audit, {
    readPlatform: () => { const value = readPlatform(); return value ? { enabled: value.enabled, secret: value.secret } : null },
    callPasswordEnabled: () => readPlatformChannels().callPasswordEnabled,
    incomingCallEnabled: () => readPlatformChannels().incomingCallEnabled,
    moduleEnabled: isGreenSmsModuleEnabled,
  })
  app.get('/api/admin/greensms/account-info', async (_req, res) => {
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    const saved = readPlatform()
    if (!saved?.secret) { sendApiErrorResponse(res,409,{ error: 'Сначала сохраните API Token общего аккаунта GreenSMS.' }); return }
    try {
      const overview = await getGreenSmsAccountOverview(decryptPlatformSecret(saved.secret))
      const balance = overview.balance?.ok ? overview.balance.data : null
      if (balance && (typeof balance.balance === 'number' || typeof balance.balance === 'string')) {
        recordGreenSmsBalanceSnapshot(String(balance.balance), typeof balance.currency === 'string' ? balance.currency.toUpperCase() : null)
      }
      res.json({ checkedAt: new Date().toISOString(), ...overview })
    } catch (error) {
      sendApiErrorResponse(res,502,{ error: error instanceof Error ? error.message : 'Не удалось получить сведения аккаунта GreenSMS.' })
    }
  })
  app.get('/api/admin/greensms/reliability', (_req, res) => {
    res.json(getGreenSmsReliability(null))
  })
  app.get('/api/private/greensms/account-info', async (_req, res) => {
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    const account = Number(res.locals.id)
    const resolved = resolveGreenSmsAccount(account)
    if (!hasGreenSmsAccess(account)) {
      res.json({
        available: false,
        reason: 'platform_entitlement_missing',
        message: 'Общий аккаунт GreenSMS SlotGo не входит в ваш тариф. Вы можете подключить собственный аккаунт GreenSMS в настройках или выбрать тариф с опцией SMS.',
      })
      return
    }
    if (!resolved.available) {
      const messages: Record<typeof resolved.reason, string> = {
        disabled: 'Использование GreenSMS отключено в настройках организации.',
        organization_not_configured: 'Собственный аккаунт GreenSMS ещё не настроен. Укажите API Token в настройках GreenSMS.',
        platform_unavailable: 'Общий аккаунт GreenSMS SlotGo пока не настроен или временно отключён.',
      }
      res.json({ available: false, reason: resolved.reason, message: messages[resolved.reason] })
      return
    }
    try {
      const overview = await getGreenSmsAccountOverview(resolved.token)
      const balance = overview.balance?.ok ? overview.balance.data : null
      if (balance && (typeof balance.balance === 'number' || typeof balance.balance === 'string')) {
        recordGreenSmsBalanceSnapshot(String(balance.balance), typeof balance.currency === 'string' ? balance.currency.toUpperCase() : null)
      }
      res.json({ checkedAt: new Date().toISOString(), mode: resolved.scope, ...overview })
    } catch (error) {
      sendApiErrorResponse(res,502,{ error: error instanceof Error ? error.message : 'Не удалось получить сведения аккаунта GreenSMS.' })
    }
  })
  app.get('/api/private/greensms/reliability', (_req, res) => {
    res.json(getGreenSmsReliability(Number(res.locals.id)))
  })
  app.get('/api/admin/greensms/analytics', (req, res) => {
    const days = req.query.days === undefined ? 30 : Number(req.query.days)
    if (![7, 30, 90].includes(days)) { sendApiError(res,400,'Период аналитики должен быть 7, 30 или 90 дней.'); return }
    res.json(getGreenSmsAnalytics(null, days as 7 | 30 | 90))
  })
  app.get('/api/private/greensms/analytics', (req, res) => {
    const days = req.query.days === undefined ? 30 : Number(req.query.days)
    if (![7, 30, 90].includes(days)) { sendApiError(res,400,'Период аналитики должен быть 7, 30 или 90 дней.'); return }
    res.json(getGreenSmsAnalytics(Number(res.locals.id), days as 7 | 30 | 90))
  })


  app.get('/api/admin/greensms/costs', (req, res) => {
    const days = req.query.days === undefined ? 30 : Number(req.query.days)
    if (![7,30,90].includes(days)) { sendApiError(res,400,'Период расходов должен быть 7, 30 или 90 дней.'); return }
    res.json(getGreenSmsCostAnalytics(null, days as 7 | 30 | 90))
  })
  app.get('/api/admin/greensms/reconciliation', (_req, res) => {
    res.json(getGreenSmsReconciliation())
  })
  app.post('/api/admin/greensms/reconciliation/import', (req, res) => {
    const parsed = z.object({ csv: z.string().min(1).max(1_000_000) }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Передайте CSV детализации GreenSMS размером до 1 МБ.' }); return }
    try {
      const result = importGreenSmsStatement(parsed.data.csv)
      audit('Импортирована детализация списаний GreenSMS', 'Строк: ' + result.rows + ', новых операций: ' + result.inserted + ', дубликатов: ' + result.duplicates)
      res.json({ ok: true, ...result, reconciliation: getGreenSmsReconciliation() })
    } catch (error) {
      sendApiErrorResponse(res,400,{ error: error instanceof Error ? error.message : 'Не удалось обработать детализацию GreenSMS.' })
    }
  })
  app.get('/api/private/greensms/costs', (req, res) => {
    const days = req.query.days === undefined ? 30 : Number(req.query.days)
    if (![7,30,90].includes(days)) { sendApiError(res,400,'Период расходов должен быть 7, 30 или 90 дней.'); return }
    res.json(getGreenSmsCostAnalytics(Number(res.locals.id), days as 7 | 30 | 90))
  })
  app.get('/api/private/greensms/cost-settings', (_req, res) => {
    const account = Number(res.locals.id)
    const status = getGreenSmsBudgetStatus(account)
    const blockedMessages = sql.prepare("SELECT COUNT(*) AS count FROM greensms_outbox WHERE account=? AND status='budget_blocked'").get(account) as { count: number }
    res.json({ ...status, budgetBlockedMessages: Number(blockedMessages?.count || 0) })
  })
  app.post('/api/private/greensms/cost-settings', (req, res) => {
    const parsed = z.object({ monthlyLimitMinor: z.number().int().min(0).max(100_000_000_000).nullable(), currency: z.string().regex(/^[A-Z]{3}$/), warningPercent: z.number().int().min(1).max(100) }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res,400,'Проверьте месячный лимит, валюту и порог предупреждения.'); return }
    const account = Number(res.locals.id), now = Date.now()
    sql.prepare("INSERT INTO greensms_cost_settings(account,monthly_limit_minor,currency,warning_percent,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(account) DO UPDATE SET monthly_limit_minor=excluded.monthly_limit_minor,currency=excluded.currency,warning_percent=excluded.warning_percent,updated_at=excluded.updated_at")
      .run(account, parsed.data.monthlyLimitMinor, parsed.data.currency, parsed.data.warningPercent, now)
    sql.prepare("UPDATE greensms_outbox SET status='queued',next_attempt=?,error=NULL,updated_at=? WHERE account=? AND status='budget_blocked'")
      .run(now, now, account)
    res.json({ ok: true, ...parsed.data })
  })

  app.post('/api/admin/greensms/messages/:id/resolve', (req, res) => {
    const id = Number(req.params.id)
    const parsed = z.object({
      status: z.enum(['delivered', 'undelivered', 'failed']),
      note: z.string().trim().min(3).max(500),
    }).strict().safeParse(req.body)
    if (!Number.isSafeInteger(id) || id <= 0 || !parsed.success) {
      sendApiErrorResponse(res,400,{ error: 'Укажите корректный итоговый статус и пояснение ручной сверки.' })
      return
    }
    const resolved = resolveUnknownGreenSmsMessage(id, parsed.data.status, parsed.data.note)
    if (!resolved) {
      sendApiErrorResponse(res,409,{ error: 'Сообщение уже обработано или не требует ручной сверки. Обновите список.' })
      return
    }
    audit('Вручную разрешён неопределённый результат GreenSMS', 'Сообщение № ' + id + ' · статус: ' + parsed.data.status)
    res.json({ ok: true, id, status: parsed.data.status })
  })

  app.get('/api/admin/greensms/messages', (_req, res) => {
    const queue = sql.prepare('SELECT g.id,g.account,g.account_scope,g.channel,g.recipient,g.event_type,g.status,g.attempts,g.provider_request_id,g.error,g.created_at,g.updated_at,o.company FROM greensms_outbox g LEFT JOIN owners o ON o.id=g.account ORDER BY g.id DESC LIMIT 50').all() as any[]
    res.json({ rows: queue.map(row => ({ ...row, recipient: maskRecipient(row.recipient) })) })
  })
  app.get('/api/private/greensms/messages', (_req, res) => {
    const account = Number(res.locals.id)
    const rows = sql.prepare('SELECT id,account_scope,channel,recipient,event_type,status,attempts,provider_request_id,error,created_at,updated_at FROM greensms_outbox WHERE account=? ORDER BY id DESC LIMIT 50').all(account) as any[]
    res.json({ rows: rows.map(row => ({ ...row, recipient: maskRecipient(row.recipient) })) })
  })
  app.get('/api/admin/greensms/channels', (_req, res) => {
    res.json(readPlatformChannels())
  })
  app.post('/api/admin/greensms/channels', (req, res) => {
    const parsed = z.object({ viberEnabled: z.boolean(), whatsappEnabled: z.boolean(), hlrEnabled: z.boolean().optional(), callPasswordEnabled: z.boolean().optional(), incomingCallEnabled: z.boolean().optional() }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res,400,'Проверьте доступность сервисов общего аккаунта GreenSMS.'); return }
    const previous = readPlatformChannels()
    const hlrEnabled = parsed.data.hlrEnabled ?? previous.hlrEnabled
    const callPasswordEnabled = parsed.data.callPasswordEnabled ?? previous.callPasswordEnabled
    const incomingCallEnabled = parsed.data.incomingCallEnabled ?? previous.incomingCallEnabled
    const now = Date.now()
    sql.prepare(`INSERT INTO greensms_platform_channels(id,viber_enabled,whatsapp_enabled,hlr_enabled,call_password_enabled,call_receive_enabled,updated_at)
      VALUES(1,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      viber_enabled=excluded.viber_enabled,whatsapp_enabled=excluded.whatsapp_enabled,hlr_enabled=excluded.hlr_enabled,
      call_password_enabled=excluded.call_password_enabled,call_receive_enabled=excluded.call_receive_enabled,updated_at=excluded.updated_at`)
      .run(+parsed.data.viberEnabled, +parsed.data.whatsappEnabled, +hlrEnabled, +callPasswordEnabled, +incomingCallEnabled, now)
    audit('Изменена доступность сервисов общего GreenSMS', 'Viber: ' + (parsed.data.viberEnabled ? 'включён' : 'выключен') + ' · WhatsApp: ' + (parsed.data.whatsappEnabled ? 'включён' : 'выключен') + ' · Call Password: ' + (callPasswordEnabled ? 'включён' : 'выключен') + ' · входящие звонки: ' + (incomingCallEnabled ? 'включены' : 'выключены'))
    res.json({ ok: true, ...readPlatformChannels() })
  })

  app.get('/api/admin/greensms/hlr', (_req, res) => {
    const rows = sql.prepare('SELECT id,phone_masked,provider_request_id,status,result_json,error,provider_cost_minor,provider_cost_currency,created_at,updated_at,status_checked_at FROM greensms_hlr_requests ORDER BY id DESC LIMIT 100').all() as any[]
    res.json({ enabled: readPlatformChannels().hlrEnabled, rows: rows.map(row => ({ ...row, result: (() => { try { return row.result_json ? JSON.parse(row.result_json) : null } catch { return null } })() })) })
  })
  app.post('/api/admin/greensms/hlr/check', async (req, res) => {
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    const parsed = z.object({ phone: z.string().trim().min(1).max(30) }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Укажите номер телефона в международном формате.' }); return }
    if (!readPlatformChannels().hlrEnabled) { sendApiErrorResponse(res,403,{ error: 'HLR отключён в настройках сервисов GreenSMS.' }); return }
    const saved = readPlatform()
    if (!saved?.enabled || !saved.secret) { sendApiErrorResponse(res,409,{ error: 'Сначала включите общий аккаунт GreenSMS и сохраните API Token.' }); return }
    const phone = parsed.data.phone.replace(/\D/g, '')
    if (!/^\d{11,14}$/.test(phone)) { sendApiErrorResponse(res,400,{ error: 'Укажите номер в международном формате (11–14 цифр).' }); return }
    const now = Date.now()
    const inserted = sql.prepare("INSERT INTO greensms_hlr_requests(phone_secret,phone_masked,status,created_at,updated_at) VALUES(?,?,'sending',?,?)")
      .run(encryptPlatformSecret(phone), maskRecipient(phone), now, now)
    const id = Number(inserted.lastInsertRowid)
    try {
      const result = await sendGreenSmsHlrCheck(decryptPlatformSecret(saved.secret), phone)
      const cost = readGreenSmsHlrCost(result.provider)
      sql.prepare("UPDATE greensms_hlr_requests SET provider_request_id=?,status='accepted',result_json=?,provider_cost_minor=?,provider_cost_currency=?,updated_at=? WHERE id=?")
        .run(result.requestId, JSON.stringify(result.provider), cost?.amountMinor ?? null, cost?.currency ?? null, Date.now(), id)
      audit('Выполнен HLR-запрос GreenSMS', 'Запись № ' + id + ' · ' + maskRecipient(phone))
      res.json({ ok: true, id, requestId: result.requestId, phone: maskRecipient(phone), status: 'accepted', result: result.provider, cost })
    } catch (error) {
      const details = error as Error & { httpStatus?: number; ambiguous?: boolean }
      const status = details.ambiguous || !details.httpStatus ? 'unknown' : 'failed'
      sql.prepare('UPDATE greensms_hlr_requests SET status=?,error=?,updated_at=? WHERE id=?')
        .run(status, (error instanceof Error ? error.message : 'Не удалось выполнить HLR-запрос.').slice(0, 240), Date.now(), id)
      res.status(details.httpStatus || 502).json({ error: error instanceof Error ? error.message : 'Не удалось выполнить HLR-запрос.', id, status })
    }
  })
  app.post('/api/admin/greensms/hlr/:id/status', async (req, res) => {
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    const id = Number(req.params.id)
    if (!Number.isSafeInteger(id) || id <= 0) { sendApiErrorResponse(res,400,{ error: 'Некорректный ID HLR-запроса.' }); return }
    const row = sql.prepare('SELECT id,phone_secret,provider_request_id FROM greensms_hlr_requests WHERE id=?').get(id) as any
    if (!row || !row.provider_request_id) { sendApiErrorResponse(res,404,{ error: 'Для этой записи нет ID запроса GreenSMS.' }); return }
    const saved = readPlatform()
    if (!saved?.secret) { sendApiErrorResponse(res,409,{ error: 'API Token общего аккаунта GreenSMS не настроен.' }); return }
    try {
      const phone = decryptPlatformSecret(row.phone_secret)
      const result = await getGreenSmsHlrStatus(decryptPlatformSecret(saved.secret), phone, row.provider_request_id)
      const statusText = typeof result.status === 'string' ? result.status : ''
      const pending = result.status_code === 0 || /not ready|pending|processing|ожидает/i.test(statusText)
      const cost = readGreenSmsHlrCost(result)
      sql.prepare("UPDATE greensms_hlr_requests SET status=?,result_json=?,error=NULL,provider_cost_minor=COALESCE(provider_cost_minor,?),provider_cost_currency=COALESCE(provider_cost_currency,?),updated_at=?,status_checked_at=? WHERE id=?")
        .run(pending ? 'pending' : 'completed', JSON.stringify(result), cost?.amountMinor ?? null, cost?.currency ?? null, Date.now(), Date.now(), id)
      audit('Обновлён статус HLR-запроса GreenSMS', 'Запись № ' + id + ' · ' + (pending ? 'ожидает результата' : 'получен ответ'))
      res.json({ ok: true, id, status: pending ? 'pending' : 'completed', result, cost })
    } catch (error) {
      sql.prepare('UPDATE greensms_hlr_requests SET error=?,updated_at=?,status_checked_at=? WHERE id=?')
        .run((error instanceof Error ? error.message : 'Не удалось получить статус HLR.').slice(0, 240), Date.now(), Date.now(), id)
      res.status((error as Error & { httpStatus?: number }).httpStatus || 502).json({ error: error instanceof Error ? error.message : 'Не удалось получить статус HLR.' })
    }
  })

  app.get('/api/admin/greensms', (_req, res) => {
    const row = readPlatform()
    res.json({
      enabled: row?.enabled || false,
      sender: row?.sender || '',
      tokenSaved: !!row?.secret,
      organizationAccountsAllowed: true,
    })
  })

  app.post('/api/admin/greensms', async (req, res) => {
    const parsed = platformSchema.safeParse(req.body)
    if (!parsed.success) {
      sendApiError(res,400,'Проверьте настройки общего аккаунта GreenSMS.')
      return
    }
    const previous = readPlatform()
    const token = parsed.data.token?.trim()
    if (token && token.length > 2048) {
      sendApiError(res,400,'Некорректный API Token GreenSMS.')
      return
    }
    if (parsed.data.enabled && !token && !previous?.secret) {
      sendApiError(res,400,'Для включения общего аккаунта укажите API Token.')
      return
    }
    try {
      const effectiveToken = token || (parsed.data.enabled && previous?.secret ? decryptPlatformSecret(previous.secret) : '')
      if ((parsed.data.enabled || token) && isGreenSmsModuleEnabled()) await checkGreenSmsAccount(effectiveToken)
      const secret = token ? encryptPlatformSecret(token) : previous?.secret || ''
      sql.prepare(`INSERT INTO greensms_platform_settings(id,enabled,sender,secret,updated_at)
        VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        enabled=excluded.enabled,sender=excluded.sender,secret=excluded.secret,updated_at=excluded.updated_at`)
        .run(+parsed.data.enabled, parsed.data.sender, secret, Date.now())
      audit('Изменены настройки общего GreenSMS', 'Интеграция ' + (parsed.data.enabled ? 'включена' : 'выключена'))
      res.json({ ok: true, enabled: parsed.data.enabled, sender: parsed.data.sender, tokenSaved: !!secret })
    } catch (error) {
      sendApiError(res,502,error instanceof Error ? error.message : 'Не удалось проверить GreenSMS.')
    }
  })

  app.post('/api/admin/greensms/test-send', async (req, res) => {
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    const parsed = z.object({ token: z.string().max(2048).optional(), phone: z.string().min(1).max(30), message: z.string().min(1).max(400) }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res,400,'Проверьте номер и текст тестового SMS.'); return }
    const saved = readPlatform()
    const token = parsed.data.token?.trim() || (saved?.secret ? decryptPlatformSecret(saved.secret) : '')
    if (!token) { sendApiError(res,409,'Сначала сохраните API Token общего аккаунта GreenSMS.'); return }
    try {
      res.json(await sendGreenSmsTest(token, saved?.sender || '', parsed.data.phone, parsed.data.message, 0, 'platform'))
    } catch (error) {
      res.status((error as Error & { httpStatus?: number }).httpStatus || 502).send(error instanceof Error ? error.message : 'Не удалось отправить тестовое SMS.')
    }
  })

  app.post('/api/admin/greensms/test-channel-send', async (req, res) => {
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    const parsed = z.object({
      phone: z.string().min(1).max(30), channel: z.enum(['viber', 'whatsapp']),
      sender: z.string().trim().max(80).default(''), message: z.string().trim().min(1).max(10000),
      cascade: z.enum(['', 'sms', 'voice']).default(''), consentConfirmed: z.literal(true),
      token: z.string().max(2048).optional(),
    }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res,400,'Проверьте канал, номер, текст и подтверждение согласия получателя.'); return }
    const saved = readPlatform()
    const token = parsed.data.token?.trim() || (saved?.secret ? decryptPlatformSecret(saved.secret) : '')
    if (!token) { sendApiError(res,409,'Сначала сохраните API Token общего аккаунта GreenSMS.'); return }
    const enabledChannels = readPlatformChannels()
    if (parsed.data.channel === 'viber' && !enabledChannels.viberEnabled) { sendApiError(res,403,'Сначала разрешите Viber для общего аккаунта SlotGo.'); return }
    if (parsed.data.channel === 'whatsapp' && !enabledChannels.whatsappEnabled) { sendApiError(res,403,'Сначала разрешите WhatsApp для общего аккаунта SlotGo.'); return }
    try {
      const result = await sendGreenSmsChannelTest(token, parsed.data.channel, parsed.data.sender, parsed.data.phone, parsed.data.message, 0, 'platform', parsed.data.channel === 'viber' ? parsed.data.cascade : '')
      audit('Отправлено тестовое сообщение GreenSMS', parsed.data.channel.toUpperCase() + ', запись № ' + result.id)
      res.json(result)
    } catch (error) {
      res.status((error as Error & { httpStatus?: number }).httpStatus || 502).send(error instanceof Error ? error.message : 'Не удалось отправить тестовое сообщение.')
    }
  })

  app.post('/api/admin/greensms/test', async (req, res) => {
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    const parsed = z.object({ token: z.string().max(2048).optional() }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res,400,'Некорректный API Token.'); return }
    const saved = readPlatform()
    const token = parsed.data.token?.trim() || (saved?.secret ? decryptPlatformSecret(saved.secret) : '')
    try {
      const account = await checkGreenSmsAccount(token)
      recordGreenSmsBalanceSnapshot(account.balance ?? '', account.currency || null)
      res.json({ ok: true, ...account })
    } catch (error) {
      sendApiError(res,502,error instanceof Error ? error.message : 'Ошибка подключения GreenSMS.')
    }
  })

  const whatsappTemplateSchema = z.string().trim().min(1).max(10000).regex(
    /^@template:\s*[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\s*\{[\s\S]*\}$/i,
    'Укажите одобренный шаблон WhatsApp в формате @template.',
  )
  const channelSettingsSchema = z.object({
    preferredChannel: z.enum(['sms','viber','whatsapp']),
    viberSender: z.string().trim().max(80).default(''),
    viberCascade: z.enum(['','sms','voice']).default(''),
    whatsappSender: z.string().trim().max(14).default(''),
    whatsappTemplates: z.object({
      created: whatsappTemplateSchema.optional(),
      changed: whatsappTemplateSchema.optional(),
      cancelled: whatsappTemplateSchema.optional(),
      reminder24h: whatsappTemplateSchema.optional(),
      reminder2h: whatsappTemplateSchema.optional(),
    }).strict().default({}),
    eventChannels: z.object({
      created: z.enum(['sms','viber','whatsapp']).optional(),
      changed: z.enum(['sms','viber','whatsapp']).optional(),
      cancelled: z.enum(['sms','viber','whatsapp']).optional(),
      reminder24h: z.enum(['sms','viber','whatsapp']).optional(),
      reminder2h: z.enum(['sms','viber','whatsapp']).optional(),
    }).strict().default({}),
  }).strict()

  app.get('/api/private/greensms/channels', (_req, res) => {
    const account = Number(res.locals.id)
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    if (!hasGreenSmsAccess(account)) { sendApiError(res,403,'GreenSMS отключён в настройках организации или общий аккаунт не входит в ваш тариф.'); return }
    const payer = resolveGreenSmsAccount(account)
    if (!payer.available) { sendApiError(res,409,'Выбранный аккаунт GreenSMS недоступен. Проверьте режим и настройки.'); return }
    const settings = readChannelSettings(account)
    const platformChannels = readPlatformChannels()
    const viberConsents = sql.prepare("SELECT COUNT(*) AS total FROM greensms_channel_consents WHERE account=? AND channel='viber' AND consented=1").get(account) as { total: number }
    const whatsappConsents = sql.prepare("SELECT COUNT(*) AS total FROM greensms_channel_consents WHERE account=? AND channel='whatsapp' AND consented=1").get(account) as { total: number }
    res.json({ ...settings, platformViberEnabled: platformChannels.viberEnabled, platformWhatsappEnabled: platformChannels.whatsappEnabled, viberConsentedRecipients: viberConsents.total, whatsappConsentedRecipients: whatsappConsents.total })
  })

  app.post('/api/private/greensms/channels', (req, res) => {
    const parsed = channelSettingsSchema.safeParse(req.body)
    if (!parsed.success) { sendApiError(res,400,'Проверьте настройки каналов GreenSMS и шаблоны WhatsApp.'); return }
    const account = Number(res.locals.id)
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    if (!hasGreenSmsAccess(account)) { sendApiError(res,403,'GreenSMS отключён в настройках организации или общий аккаунт не входит в ваш тариф.'); return }
    const value = parsed.data
    const configuredChannels = GREEN_SMS_EVENTS.map(event => value.eventChannels[event] || value.preferredChannel)
    const payer = resolveGreenSmsAccount(account)
    if (!payer.available) { sendApiError(res,409,'Выбранный аккаунт GreenSMS недоступен. Сначала настройте и включите аккаунт.'); return }
    if (payer.scope === 'platform') {
      const available = readPlatformChannels()
      if (configuredChannels.includes('viber') && !available.viberEnabled) { sendApiError(res,409,'Viber отключён для общего аккаунта SlotGo.') ; return }
      if (configuredChannels.includes('whatsapp') && !available.whatsappEnabled) { sendApiError(res,409,'WhatsApp отключён для общего аккаунта SlotGo.'); return }
    }
    if (configuredChannels.includes('viber') && !value.viberSender.trim()) {
      sendApiError(res,400,'Для выбранных событий укажите согласованное имя отправителя Viber.')
      return
    }
    if (configuredChannels.includes('whatsapp')) {
      if (!/^\d{11,14}$/.test(value.whatsappSender.replace(/\D/g, ''))) {
        sendApiError(res,400,'Для WhatsApp укажите номер подключённого Business API.')
        return
      }
      const missingTemplate = GREEN_SMS_EVENTS.find(event => configuredChannels.includes('whatsapp') && (value.eventChannels[event] || value.preferredChannel) === 'whatsapp' && !value.whatsappTemplates[event])
      if (missingTemplate) {
        sendApiError(res,400,'Добавьте одобренный шаблон WhatsApp для каждого события, где выбран этот канал.')
        return
      }
    }
    const now = Date.now()
    sql.prepare(`INSERT INTO greensms_channel_settings(account,preferred_channel,viber_sender,viber_cascade,whatsapp_sender,whatsapp_templates,event_channels,updated_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(account) DO UPDATE SET
      preferred_channel=excluded.preferred_channel,viber_sender=excluded.viber_sender,
      viber_cascade=excluded.viber_cascade,whatsapp_sender=excluded.whatsapp_sender,
      whatsapp_templates=excluded.whatsapp_templates,event_channels=excluded.event_channels,updated_at=excluded.updated_at`)
      .run(account, value.preferredChannel, value.viberSender, value.viberCascade, value.whatsappSender, JSON.stringify(value.whatsappTemplates), JSON.stringify(value.eventChannels), now)
    audit('Изменены каналы GreenSMS организации', 'Организация № ' + account + ' · канал ' + value.preferredChannel)
    res.json({ ok: true, ...readChannelSettings(account) })
  })

  app.post('/api/private/greensms/consent', (req, res) => {
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    const parsed = z.object({
      phone: z.string().min(1).max(30),
      channel: z.enum(['viber','whatsapp']),
      consented: z.boolean(),
    }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res,400,'Проверьте номер, канал и статус согласия.'); return }
    const account = Number(res.locals.id)
    if (!hasGreenSmsAccess(account) || !resolveGreenSmsAccount(account).available) { sendApiError(res,409,'Выбранный аккаунт GreenSMS недоступен.'); return }
    const phone = parsed.data.phone.replace(/\D/g, '')
    if (!/^\d{11,14}$/.test(phone)) { sendApiError(res,400,'Укажите номер в международном формате.'); return }
    const now = Date.now()
    sql.prepare(`INSERT INTO greensms_channel_consents(account,recipient,channel,consented,consented_at,source,updated_at)
      VALUES(?,?,?,?,?, 'owner_attestation',?)
      ON CONFLICT(account,recipient,channel) DO UPDATE SET
      consented=excluded.consented,consented_at=excluded.consented_at,source=excluded.source,updated_at=excluded.updated_at`)
      .run(account, phone, parsed.data.channel, +parsed.data.consented, parsed.data.consented ? now : null, now)
    if (!parsed.data.consented) {
      sql.prepare("UPDATE greensms_outbox SET status='cancelled',error=?,updated_at=? WHERE account=? AND recipient=? AND channel=? AND status='queued'")
        .run('Согласие ' + parsed.data.channel.toUpperCase() + ' отозвано до отправки.', now, account, phone, parsed.data.channel)
    }
    audit('Изменено согласие ' + parsed.data.channel.toUpperCase(), 'Организация № ' + account + ' · получатель ' + maskRecipient(phone) + ' · ' + (parsed.data.consented ? 'согласие подтверждено' : 'согласие отозвано'))
    res.json({ ok: true, recipient: maskRecipient(phone), consented: parsed.data.consented })
  })

  app.get('/api/private/greensms', (req, res) => {
    const account = Number(res.locals.id)
    const setting = readOrganization(account)
    const platform = readPlatform()
    res.json({
      mode: setting.mode,
      moduleEnabled: isGreenSmsModuleEnabled(),
      sender: setting.sender,
      tokenSaved: !!setting.secret,
      planAvailable: hasOption(account, 'sms'),
      organizationAvailable: true,
      platformAvailable: isGreenSmsModuleEnabled() && !!platform?.enabled && !!platform.secret,
      channelsAvailable: isGreenSmsModuleEnabled() && resolveGreenSmsAccount(account).available && (setting.mode === 'organization' || hasOption(account, 'sms')),
      events: readGreenSmsEvents(account),
    })
  })

  app.post('/api/private/greensms', async (req, res) => {
    const parsed = organizationSchema.safeParse(req.body)
    if (!parsed.success) { sendApiError(res,400,'Проверьте настройки GreenSMS организации.'); return }
    const account = Number(res.locals.id)
    const previous = readOrganization(account)
    if (parsed.data.mode === 'platform' && !hasOption(account, 'sms')) {
      sendApiError(res,403,'SMS через GreenSMS не входит в ваш тариф. Обратитесь к администратору SlotGo.')
      return
    }
    const token = parsed.data.token?.trim()
    if (parsed.data.mode === 'organization' && !token && !previous.secret) {
      sendApiError(res,400,'Для собственного аккаунта укажите API Token GreenSMS.')
      return
    }
    if (parsed.data.mode === 'platform') {
      const platform = readPlatform()
      if (!platform?.enabled || !platform.secret) {
        sendApiError(res,409,'Общий аккаунт GreenSMS пока недоступен. Обратитесь к администратору SlotGo.')
        return
      }
    }
    try {
      if (parsed.data.mode === 'organization' && isGreenSmsModuleEnabled()) {
        const effectiveToken = token || (previous.secret ? decryptPlatformSecret(previous.secret) : '')
        await checkGreenSmsAccount(effectiveToken)
      }
      const secret = parsed.data.mode === 'organization'
        ? (token ? encryptPlatformSecret(token) : previous.secret)
        : previous.secret
      const now = Date.now()
      const save = sql.transaction(() => {
        sql.prepare(`INSERT INTO greensms_organization_settings(account,mode,sender,secret,updated_at)
          VALUES(?,?,?,?,?) ON CONFLICT(account) DO UPDATE SET
          mode=excluded.mode,sender=excluded.sender,secret=excluded.secret,updated_at=excluded.updated_at`)
          .run(account, parsed.data.mode, parsed.data.sender, secret, now)
        if (parsed.data.events) {
          const upsert = sql.prepare(`INSERT INTO greensms_organization_events(account,event_type,enabled,updated_at)
            VALUES(?,?,?,?) ON CONFLICT(account,event_type) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at`)
          for (const event of GREEN_SMS_EVENTS) upsert.run(account, event, +parsed.data.events[event], now)
        }
      })
      save()
      audit('Изменены настройки GreenSMS организации', 'Организация № ' + account + ' · ' + parsed.data.mode + ' · события обновлены')
      res.json({ ok: true, mode: parsed.data.mode, sender: parsed.data.sender, tokenSaved: !!secret, events: readGreenSmsEvents(account) })
    } catch (error) {
      sendApiError(res,502,error instanceof Error ? error.message : 'Не удалось проверить GreenSMS.')
    }
  })

  app.post('/api/private/greensms/test-send', async (req, res) => {
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    const parsed = z.object({ phone: z.string().min(1).max(30), message: z.string().min(1).max(400) }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res,400,'Проверьте номер и текст тестового SMS.'); return }
    const account = Number(res.locals.id)
    if (!hasGreenSmsAccess(account)) { sendApiError(res,403,'Общий аккаунт GreenSMS не входит в ваш тариф.'); return }
    const setting = readOrganization(account)
    const resolved = resolveGreenSmsAccount(account)
    if (!resolved.available) { sendApiError(res,409,'Выбранный аккаунт GreenSMS недоступен. Проверьте режим и настройки.'); return }
    try {
      res.json({ ...await sendGreenSmsTest(resolved.token, resolved.sender, parsed.data.phone, parsed.data.message, account, setting.mode === 'organization' ? 'organization' : 'platform'), mode: setting.mode })
    } catch (error) {
      sendApiError(res,502,error instanceof Error ? error.message : 'Не удалось отправить тестовое SMS.')
    }
  })


  app.post('/api/private/greensms/test-channel-send', async (req, res) => {
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    const parsed = z.object({
      phone: z.string().min(1).max(30),
      channel: z.enum(['viber', 'whatsapp']),
      message: z.string().max(1000).optional(),
      eventType: z.enum(GREEN_SMS_EVENTS as [GreenSmsEvent, ...GreenSmsEvent[]]),
      consentConfirmed: z.literal(true),
    }).strict().safeParse(req.body);
    if (!parsed.success) { sendApiError(res,400,'Проверьте канал, номер и подтверждение согласия получателя.'); return; }
    const account = Number(res.locals.id);
    if (!hasGreenSmsAccess(account)) { sendApiError(res,403,'Общий аккаунт GreenSMS не входит в ваш тариф.'); return; }
    const setting = readOrganization(account);
    const resolved = resolveGreenSmsAccount(account);
    if (!resolved.available) { sendApiError(res,409,'Выбранный аккаунт GreenSMS недоступен.'); return; }
    const channelSettings = readChannelSettings(account);
    const phone = parsed.data.phone.replace(/\D/g, '');
    const channel = parsed.data.channel;
    if (!hasChannelConsent(account, phone, channel)) {
      sendApiError(res,403,'Сначала зарегистрируйте фактическое согласие получателя для этого канала.');
      return;
    }
    if (resolved.scope === 'platform') {
      const platformChannels = readPlatformChannels();
      if (channel === 'viber' && !platformChannels.viberEnabled) { sendApiError(res,403,'Viber не разрешён для общего аккаунта SlotGo.'); return; }
      if (channel === 'whatsapp' && !platformChannels.whatsappEnabled) { sendApiError(res,403,'WhatsApp не разрешён для общего аккаунта SlotGo.'); return; }
    }
    const message = channel === 'viber' ? (parsed.data.message || '') : (channelSettings.whatsappTemplates[parsed.data.eventType] || '');
    const sender = channel === 'viber' ? channelSettings.viberSender : channelSettings.whatsappSender;
    if (channel === 'whatsapp' && !message) { sendApiError(res,409,'Сначала сохраните одобренный WhatsApp-шаблон для выбранного события.'); return; }
    try {
      res.json({ ...await sendGreenSmsChannelTest(
        resolved.token, channel, sender, parsed.data.phone, message, account,
        setting.mode === 'organization' ? 'organization' : 'platform',
        channel === 'viber' ? channelSettings.viberCascade : '',
      ), mode: setting.mode });
    } catch (error) {
      res.status((error as Error & { httpStatus?: number }).httpStatus || 502).send(error instanceof Error ? error.message : 'Не удалось отправить тестовое сообщение.');
    }
  })

  app.post('/api/private/greensms/test', async (req, res) => {
    if (!isGreenSmsModuleEnabled()) { sendApiErrorResponse(res,503,{ error: GREEN_SMS_DISABLED_MESSAGE }); return }
    const account = Number(res.locals.id)
    if (!hasGreenSmsAccess(account)) { sendApiError(res,403,'Общий аккаунт GreenSMS не входит в ваш тариф.'); return }
    const setting = readOrganization(account)
    const token = setting.mode === 'organization'
      ? (setting.secret ? decryptPlatformSecret(setting.secret) : '')
      : setting.mode === 'platform'
        ? (readPlatform()?.secret ? decryptPlatformSecret(readPlatform()!.secret) : '')
        : ''
    if (!token) { sendApiError(res,409,'GreenSMS не подключён для этой организации.'); return }
    try {
      const result = await checkGreenSmsAccount(token)
      res.json({ ok: true, ...result, mode: setting.mode })
    } catch (error) {
      sendApiError(res,502,error instanceof Error ? error.message : 'Ошибка подключения GreenSMS.')
    }
  })
}
