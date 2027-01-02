import type { Express } from 'express'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { sql } from './storage'
import { encryptPlatformSecret, decryptPlatformSecret } from './secret-storage'
import { hasOption, isOptionGloballyEnabled } from './plans'
import { checkSmsTrafficAccount, sendSmsTrafficMessage, smsTrafficRequest, normalizeSmsTrafficStatus, verifySmsTrafficWebhookSecret, smsTrafficRetryDelayMs, smsTrafficStaleSendCutoff, findUniqueSmsTrafficStatusMatch, normalizeSmsTrafficMessageId, findUniqueSmsTrafficCallbackMatch, normalizeSmsTrafficIdempotencyKey, normalizeSmsTrafficDeliveryDate, buildSmsTrafficEventKey, buildSmsTrafficRequestHash, calculateSmsTrafficSegments } from './smstraffic-api'
import { registerSmsProvider } from './sms-provider'
import { getSmsProviderId } from './sms-provider-settings'
import { sendApiError } from './api-error'
import { isCurrentSmsReminder, STALE_REMINDER } from './appointments/reminder-delivery'

type Settings = { enabled: boolean; sender: string; secret: string; callbackSecret: string; updatedAt: number }
sql.exec(`
  CREATE TABLE IF NOT EXISTS smstraffic_module_settings(
    id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR IGNORE INTO smstraffic_module_settings(id,enabled,updated_at) VALUES(1,1,0);
  CREATE TABLE IF NOT EXISTS smstraffic_platform_settings(
    id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0,
    sender TEXT NOT NULL DEFAULT '', secret TEXT NOT NULL DEFAULT '', callback_secret TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS smstraffic_organization_settings(
    account INTEGER PRIMARY KEY, mode TEXT NOT NULL DEFAULT 'platform',
    sender TEXT NOT NULL DEFAULT '', secret TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS smstraffic_outbox(
    id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, account_scope TEXT NOT NULL,
    recipient TEXT NOT NULL, provider_message_id TEXT, tracking_data TEXT NOT NULL,
    status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    message TEXT NOT NULL DEFAULT '', sender TEXT NOT NULL DEFAULT '', secret_snapshot TEXT NOT NULL DEFAULT '',
    event_type TEXT NOT NULL DEFAULT 'test', event_key TEXT NOT NULL DEFAULT '', source_event_key TEXT NOT NULL DEFAULT '', account_login TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS smstraffic_outbox_status_idx ON smstraffic_outbox(status,next_attempt,created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS smstraffic_outbox_event_key_idx ON smstraffic_outbox(account,event_key) WHERE event_key<>'';
`)
const smstrafficOutboxColumns = new Set((sql.pragma('table_info(smstraffic_outbox)') as { name: string }[]).map(column => column.name))
if (!smstrafficOutboxColumns.has('delivered_at')) sql.exec('ALTER TABLE smstraffic_outbox ADD COLUMN delivered_at INTEGER')
if (!smstrafficOutboxColumns.has('request_hash')) sql.exec("ALTER TABLE smstraffic_outbox ADD COLUMN request_hash TEXT NOT NULL DEFAULT ''")
if (!smstrafficOutboxColumns.has('source_event_key')) sql.exec("ALTER TABLE smstraffic_outbox ADD COLUMN source_event_key TEXT NOT NULL DEFAULT ''")
if (!smstrafficOutboxColumns.has('poll_lease_token')) sql.exec('ALTER TABLE smstraffic_outbox ADD COLUMN poll_lease_token TEXT')
if (!smstrafficOutboxColumns.has('poll_lease_until')) sql.exec('ALTER TABLE smstraffic_outbox ADD COLUMN poll_lease_until INTEGER NOT NULL DEFAULT 0')

const platformSettingsColumns = new Set((sql.pragma('table_info(smstraffic_platform_settings)') as { name: string }[]).map(column => column.name))
if (!platformSettingsColumns.has('callback_secret')) sql.exec("ALTER TABLE smstraffic_platform_settings ADD COLUMN callback_secret TEXT NOT NULL DEFAULT ''")

function moduleEnabled() {
  const row = sql.prepare('SELECT enabled FROM smstraffic_module_settings WHERE id=1').get() as { enabled: number } | undefined
  return row ? !!row.enabled : true
}
function platformSettings(): Settings {
  const row = sql.prepare('SELECT sender,secret,callback_secret AS callbackSecret,updated_at AS updatedAt FROM smstraffic_platform_settings WHERE id=1').get() as any
  return row ? { enabled: isOptionGloballyEnabled('smstraffic'), sender: row.sender, secret: row.secret, callbackSecret: row.callbackSecret || '', updatedAt: Number(row.updatedAt) } : { enabled: isOptionGloballyEnabled('smstraffic'), sender: '', secret: '', callbackSecret: '', updatedAt: 0 }
}
function organizationSettings(account: number) {
  const row = sql.prepare('SELECT mode,sender,secret,updated_at AS updatedAt FROM smstraffic_organization_settings WHERE account=?').get(account) as any
  return row || { mode: 'platform', sender: '', secret: '', updatedAt: 0 }
}
function resolveAccount(account: number) {
  if (!moduleEnabled()) return { available: false as const, reason: 'module_disabled' as const }
  const own = organizationSettings(account)
  if (own.mode === 'disabled') return { available: false as const, reason: 'disabled' as const }
  if (own.mode === 'organization') {
    if (!own.secret) return { available: false as const, reason: 'organization_not_configured' as const }
    return { available: true as const, scope: 'organization' as const, apiKey: decryptPlatformSecret(own.secret), sender: own.sender }
  }
  const platform = platformSettings()
  if (!platform.enabled || !platform.secret) return { available: false as const, reason: 'platform_unavailable' as const }
  return { available: true as const, scope: 'platform' as const, apiKey: decryptPlatformSecret(platform.secret), sender: platform.sender }
}
export function isSmsTrafficAvailable(account: number) {
  if (!moduleEnabled()) return false
  const own = organizationSettings(account)
  return own.mode === 'organization' ? resolveAccount(account).available : own.mode === 'platform' && hasOption(account, 'smstraffic') && resolveAccount(account).available
}

export function cancelSmsTrafficAppointmentReminders(account: number, appointmentId: number, now = Date.now()) {
  if (!Number.isSafeInteger(account) || account <= 0 || !Number.isSafeInteger(appointmentId) || appointmentId <= 0) return 0
  return sql.prepare("UPDATE smstraffic_outbox SET status='cancelled',error=?,updated_at=? WHERE account=? AND event_type IN ('reminder24h','reminder2h') AND source_event_key LIKE ? AND status='queued'")
    .run('Напоминание отменено: запись перенесена или отменена.',now,account,'appointment-'+appointmentId+'-%').changes
}

export function queueSmsTraffic(account: number, eventType: string, eventKey: string, recipient: string, message: string) {
  try {
    const resolved = resolveAccount(account)
    if (!resolved.available || (resolved.scope === 'platform' && !hasOption(account, 'smstraffic'))) return false
    const phone = recipient.replace(/\D/g, '')
    if (!/^\d{8,15}$/.test(phone) || !message.trim() || calculateSmsTrafficSegments(message).parts > 10) return false
    const namespacedEventKey = buildSmsTrafficEventKey(eventType, eventKey)
    const requestHash = buildSmsTrafficRequestHash({
      eventType, recipient: phone, message, sender: resolved.sender, accountScope: resolved.scope,
    })
    const legacy = sql.prepare('SELECT request_hash,recipient,message,sender,account_scope FROM smstraffic_outbox WHERE account=? AND event_key=? AND event_type=?').get(account,eventKey,eventType) as any
    if (legacy) {
      const legacyHash = legacy.request_hash || buildSmsTrafficRequestHash({
        eventType, recipient: legacy.recipient, message: legacy.message, sender: legacy.sender, accountScope: legacy.account_scope,
      })
      return legacyHash === requestHash
    }
    const now = Date.now()
    const login = resolved.apiKey.split('/')[0]
    const result = sql.prepare(`INSERT OR IGNORE INTO smstraffic_outbox(
      account,account_scope,recipient,tracking_data,status,error,created_at,updated_at,
      message,sender,secret_snapshot,event_type,event_key,source_event_key,account_login,attempts,next_attempt,request_hash
    ) VALUES(?,?,?,?,'queued',NULL,?,?,?,?,?,?,?,?,?,0,?,?)`)
      .run(account,resolved.scope,phone,randomUUID(),now,now,message.slice(0,4000),resolved.sender,encryptPlatformSecret(resolved.apiKey),eventType,namespacedEventKey,eventKey,login,now,requestHash)
    if (result.changes === 1) return true
    const existing = sql.prepare('SELECT request_hash FROM smstraffic_outbox WHERE account=? AND event_key=?').get(account,namespacedEventKey) as { request_hash: string } | undefined
    return Boolean(existing && existing.request_hash && existing.request_hash === requestHash)
  } catch { return false }
}

async function sendQueuedSmsTraffic(): Promise<boolean> {
  if (!moduleEnabled()) return false
  // The conditional UPDATE is the cross-process claim: only one worker can
  // transition a queued row to sending, even when several instances race.
  const row = sql.prepare("SELECT * FROM smstraffic_outbox WHERE status='queued' AND next_attempt<=? ORDER BY id LIMIT 1").get(Date.now()) as any
  if (!row) return false
  const claimed = sql.prepare("UPDATE smstraffic_outbox SET status='sending',attempts=attempts+1,updated_at=? WHERE id=? AND status='queued' AND next_attempt<=?")
    .run(Date.now(),row.id,Date.now())
  if (!claimed.changes) return false
  const sourceKey = row.source_event_key || row.event_key
  const validReminder = () => isCurrentSmsReminder(sql,row.account,row.event_type,sourceKey,row.recipient,Date.now())
  try {
    if ((row.event_type === 'reminder24h' || row.event_type === 'reminder2h') && sourceKey.startsWith('appointment-')) {
      const resolved = resolveAccount(row.account)
      if (!validReminder() || getSmsProviderId(row.account) !== 'smstraffic' || !resolved.available || resolved.scope !== row.account_scope ||
          resolved.apiKey !== decryptPlatformSecret(row.secret_snapshot) ||
          (resolved.scope === 'platform' && !hasOption(row.account,'smstraffic'))) {
        sql.prepare("UPDATE smstraffic_outbox SET status='cancelled',error=?,updated_at=? WHERE id=? AND status='sending'")
          .run(STALE_REMINDER,Date.now(),row.id)
        return true
      }
    }
    const sent = await sendSmsTrafficMessage(decryptPlatformSecret(row.secret_snapshot), {
      recipient: row.recipient, message: row.message, sender: row.sender, idempotencyKey: row.tracking_data,
    })
    sql.prepare("UPDATE smstraffic_outbox SET provider_message_id=?,status='accepted',error=NULL,updated_at=? WHERE id=? AND status='sending'")
      .run(sent.providerMessageId,Date.now(),row.id)
  } catch (error) {
    const details = error as Error & { httpStatus?: number; retryAfter?: string | null; providerRejected?: boolean }
    if (details.httpStatus === 429) {
      const retryDelayMs = smsTrafficRetryDelayMs(details.retryAfter)
      sql.prepare("UPDATE smstraffic_outbox SET status=?,next_attempt=?,error=?,updated_at=? WHERE id=? AND status='sending'")
        .run(validReminder()?'queued':'cancelled',Date.now()+retryDelayMs,(error instanceof Error?error.message:'Rate limited').slice(0,240),Date.now(),row.id)
    } else {
      const providerRejected = Boolean(details.providerRejected)
      const definitiveHttpFailure = [400,401,402,403,404,409,422].includes(details.httpStatus || 0)
      sql.prepare("UPDATE smstraffic_outbox SET status=?,error=?,updated_at=? WHERE id=? AND status='sending'")
        .run(providerRejected ? 'undelivered' : definitiveHttpFailure ? 'failed' : 'unknown',
          (error instanceof Error?error.message:'Неизвестная ошибка').slice(0,240),Date.now(),row.id)
    }
  }
  return true
}

export async function processSmsTrafficQueue(concurrency = 4): Promise<number> {
  const lanes = Math.max(1, Math.min(10, Math.floor(concurrency) || 1))
  let processed = 0
  await Promise.all(Array.from({ length: lanes }, async () => {
    while (await sendQueuedSmsTraffic()) processed++
  }))
  return processed
}

async function pollSmsTrafficStatuses() {
  if (!moduleEnabled()) return
  const recoveryNow = Date.now()
  sql.prepare("UPDATE smstraffic_outbox SET status='unknown',error=COALESCE(error,?),updated_at=? WHERE status='sending' AND updated_at<=?")
    .run('Процесс отправки прервался до подтверждения SMS; выполняется сверка статуса без повторной отправки.', recoveryNow, smsTrafficStaleSendCutoff(recoveryNow))

  // Poll leases prevent multiple application instances from querying the same
  // provider account/rows concurrently. Expired leases are safe to reclaim.
  const now = Date.now()
  const candidates = sql.prepare("SELECT id,provider_message_id,tracking_data,secret_snapshot,status FROM smstraffic_outbox WHERE status IN ('accepted','unknown') AND updated_at<=? AND COALESCE(poll_lease_until,0)<=? ORDER BY updated_at LIMIT 100")
    .all(now-60_000,now) as any[]
  const groups = new Map<string,any[]>()
  for (const candidate of candidates) {
    const token = randomUUID()
    const claimed = sql.prepare("UPDATE smstraffic_outbox SET poll_lease_token=?,poll_lease_until=? WHERE id=? AND status IN ('accepted','unknown') AND COALESCE(poll_lease_until,0)<=?")
      .run(token,now+60_000,candidate.id,now)
    if (!claimed.changes) continue
    const row = { ...candidate, poll_lease_token: token }
    try {
      const apiKey = decryptPlatformSecret(row.secret_snapshot)
      const list=groups.get(apiKey)||[]
      list.push(row)
      groups.set(apiKey,list)
    } catch {
      sql.prepare("UPDATE smstraffic_outbox SET poll_lease_token=NULL,poll_lease_until=0,updated_at=? WHERE id=? AND poll_lease_token=?")
        .run(Date.now(),row.id,token)
    }
  }
  const tasks: Promise<void>[] = []
  groups.forEach((items: any[], apiKey: string) => {
    tasks.push((async () => {
      try {
        const ids=items.filter((item: any)=>item.provider_message_id).map((item: any)=>item.provider_message_id)
        const trackingData=items.filter((item: any)=>item.status==='unknown' && item.tracking_data).map((item: any)=>item.tracking_data)
        const result = await smsTrafficRequest(apiKey,'/v2/statuses/list',{
          method:'POST',body:{...(ids.length?{ids}:{}),...(trackingData.length?{trackingData}:{}),extendedInfo:true},
        })
        const data = Array.isArray(result.data) ? result.data as any[] : []
        for (const status of data) {
          const row=findUniqueSmsTrafficStatusMatch(items,status)
          if (!row || typeof status.status!=='string') continue
          const mapped=normalizeSmsTrafficStatus(status.status)
          if (mapped==='unknown') continue
          const providerMessageId=normalizeSmsTrafficMessageId(status.smsId) || row.provider_message_id
          if (!providerMessageId && mapped==='pending') continue
          const deliveredAt = mapped === 'delivered'
            ? normalizeSmsTrafficDeliveryDate(status.deliveryDate ?? status.delivery_date)
            : null
          sql.prepare("UPDATE smstraffic_outbox SET provider_message_id=?,status=?,error=?,delivered_at=COALESCE(?,delivered_at),updated_at=? WHERE id=? AND poll_lease_token=? AND status IN ('accepted','unknown')")
            .run(providerMessageId,mapped==='pending'?'accepted':mapped,status.statusExtended?.description||null,deliveredAt,Date.now(),row.id,row.poll_lease_token)
        }
        for (const item of items) sql.prepare("UPDATE smstraffic_outbox SET poll_lease_token=NULL,poll_lease_until=0,updated_at=? WHERE id=? AND poll_lease_token=?")
          .run(Date.now(),item.id,item.poll_lease_token)
      } catch (error) {
        const details = error as Error & { httpStatus?: number; retryAfter?: string | null }
        const failedAt = Date.now()
        const retryAt = details.httpStatus === 429
          ? failedAt + Math.max(0, smsTrafficRetryDelayMs(details.retryAfter) - 60_000)
          : failedAt
        for (const item of items) sql.prepare("UPDATE smstraffic_outbox SET poll_lease_token=NULL,poll_lease_until=0,updated_at=? WHERE id=? AND poll_lease_token=?")
          .run(retryAt,item.id,item.poll_lease_token)
      }
    })())
  })
  await Promise.all(tasks)
}

let smsTrafficWorkerCycleRunning = false
export async function processSmsTrafficWorkerCycle() {
  if (smsTrafficWorkerCycleRunning) return
  smsTrafficWorkerCycleRunning = true
  try {
    await processSmsTrafficQueue(4)
    await pollSmsTrafficStatuses()
  } finally {
    smsTrafficWorkerCycleRunning = false
  }
}

function startSmsTrafficWorker() {
  if (process.env.NODE_ENV === 'test') return
  const timer=setInterval(()=>{ void processSmsTrafficWorkerCycle().catch(()=>{}) },5000)
  timer.unref()
}
registerSmsProvider({
  id: 'smstraffic',
  name: 'SMS Traffic',
  async send({ account, recipient, message, idempotencyKey }) {
    const resolved = resolveAccount(account)
    if (!resolved.available) throw Object.assign(new Error('Аккаунт SMS Traffic организации недоступен.'), { httpStatus: 503 })
    if (resolved.scope === 'platform' && !hasOption(account, 'smstraffic')) {
      throw Object.assign(new Error('SMS Traffic не входит в тариф организации.'), { httpStatus: 403 })
    }
    if (!idempotencyKey || idempotencyKey.length > 128) {
      throw Object.assign(new Error('Некорректный ключ идемпотентности SMS Traffic.'), { httpStatus: 400 })
    }
    const now = Date.now()
    const eventKey = buildSmsTrafficEventKey('otp', idempotencyKey)
    const trackingData = normalizeSmsTrafficIdempotencyKey(idempotencyKey)
    const phone = recipient.replace(/\D/g, '')
    const requestHash = buildSmsTrafficRequestHash({
      eventType: 'otp', recipient: phone, message, sender: resolved.sender, accountScope: resolved.scope,
    })
    const legacyTrackingData = idempotencyKey.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 36)
    const legacy = sql.prepare("SELECT provider_message_id,status,request_hash,recipient,message,sender,account_scope FROM smstraffic_outbox WHERE account=? AND event_type='otp' AND tracking_data IN (?,?) ORDER BY CASE WHEN tracking_data=? THEN 0 ELSE 1 END,id DESC LIMIT 1")
      .get(account,trackingData,legacyTrackingData,trackingData) as any
    const existing = legacy || sql.prepare("SELECT provider_message_id,status,request_hash,recipient,message,sender,account_scope FROM smstraffic_outbox WHERE account=? AND event_type='otp' AND event_key=?")
      .get(account,eventKey) as any
    if (existing) {
      const existingHash = existing.request_hash || buildSmsTrafficRequestHash({
        eventType: 'otp', recipient: existing.recipient, message: existing.message,
        sender: existing.sender, accountScope: existing.account_scope,
      })
      if (existingHash !== requestHash) {
        throw Object.assign(new Error('Ключ OTP уже использован для другого SMS-запроса.'), { httpStatus: 409 })
      }
      if (existing.provider_message_id && ['accepted','delivered'].includes(existing.status)) {
        return { providerId: 'smstraffic', providerMessageId: existing.provider_message_id, status: 'accepted' as const }
      }
      throw Object.assign(new Error('Результат предыдущей отправки OTP не подтверждён; повторная отправка запрещена.'), { httpStatus: 409 })
    }
    const inserted = sql.prepare("INSERT OR IGNORE INTO smstraffic_outbox(account,account_scope,recipient,tracking_data,status,created_at,updated_at,message,sender,secret_snapshot,event_type,event_key,account_login,attempts,next_attempt,request_hash) VALUES(?,?,?,?,'sending',?,?,?,?,?,?,?,?,0,?,?)")
      .run(account,resolved.scope,phone,trackingData,now,now,message.slice(0,4000),resolved.sender,encryptPlatformSecret(resolved.apiKey),'otp',eventKey,resolved.apiKey.split('/')[0],now,requestHash)
    if (!inserted.changes) {
      const raced = sql.prepare("SELECT provider_message_id,status,request_hash FROM smstraffic_outbox WHERE account=? AND event_key=?").get(account,eventKey) as any
      if (raced?.request_hash === requestHash && raced.provider_message_id && raced.status === 'accepted') {
        return { providerId: 'smstraffic', providerMessageId: raced.provider_message_id, status: 'accepted' as const }
      }
      throw Object.assign(new Error('Запрос OTP с таким ключом уже обрабатывается или был обработан.'), { httpStatus: 409 })
    }
    const rowId = Number(inserted.lastInsertRowid)
    try {
      const sent = await sendSmsTrafficMessage(resolved.apiKey, { recipient, message, sender: resolved.sender, idempotencyKey })
      sql.prepare("UPDATE smstraffic_outbox SET provider_message_id=?,status='accepted',updated_at=? WHERE id=? AND status='sending'")
        .run(sent.providerMessageId, Date.now(), rowId)
      return { providerId: 'smstraffic', providerMessageId: sent.providerMessageId, status: 'accepted' as const }
    } catch (error) {
      const details = error as Error & { httpStatus?: number; providerRejected?: boolean }
      const providerRejected = Boolean(details.providerRejected)
      const definitiveHttpFailure = [400,401,402,403,404,409,422,429].includes(details.httpStatus || 0)
      sql.prepare("UPDATE smstraffic_outbox SET status=?,error=?,updated_at=? WHERE id=? AND status='sending'")
        .run(providerRejected ? 'undelivered' : definitiveHttpFailure ? 'failed' : 'unknown',
          (error instanceof Error ? error.message : 'Неизвестная ошибка').slice(0, 240), Date.now(), rowId)
      throw error
    }
  },
})

export function registerSmsTrafficRoutes(app: Express, audit: (event: string, detail?: string) => void) {
  startSmsTrafficWorker()
  app.post('/api/smstraffic/webhook', (req, res) => {
    const encryptedSecret = platformSettings().callbackSecret
    const configuredSecret = encryptedSecret ? decryptPlatformSecret(encryptedSecret) : ''
    if (!configuredSecret || configuredSecret.length < 32) {
      res.status(503).send('SMS Traffic callback authentication is not configured')
      return
    }
    const suppliedSecret = typeof req.query.token === 'string' ? req.query.token : req.get('x-smstraffic-secret') || ''
    if (!verifySmsTrafficWebhookSecret(configuredSecret, suppliedSecret)) {
      res.status(401).send('Unauthorized')
      return
    }
    const payload = z.array(z.object({
      login:z.string().min(1).max(120),
      sms_id:z.union([z.string().regex(/^\d{1,40}$/),z.number().int().nonnegative()]),
      phone_number:z.string().min(8).max(22), channel:z.literal('sms'),
      tracking_data:z.string().max(40).optional(), status:z.string().max(80),
      delivery_date:z.string().max(80).optional(), error_code:z.number().optional(), err_code:z.number().optional(),
    }).passthrough()).max(50).safeParse(req.body)
    if (!payload.success) { res.status(400).send('Invalid callback'); return }
    const findWithTracking = sql.prepare("SELECT id FROM smstraffic_outbox WHERE tracking_data=? AND account_login=? AND recipient=? AND (provider_message_id IS NULL OR provider_message_id=?) AND status IN ('accepted','sending','unknown')")
    const findByMessageId = sql.prepare("SELECT id FROM smstraffic_outbox WHERE provider_message_id=? AND account_login=? AND recipient=? AND status IN ('accepted','sending','unknown')")
    const updateCallbackStatus = sql.prepare("UPDATE smstraffic_outbox SET provider_message_id=COALESCE(provider_message_id,?),status=?,error=?,delivered_at=COALESCE(?,delivered_at),updated_at=? WHERE id=? AND status IN ('accepted','sending','unknown')")
    for (const item of payload.data) {
      const mapped=normalizeSmsTrafficStatus(item.status)
      if (mapped==='unknown'||mapped==='pending') continue
      const smsId=normalizeSmsTrafficMessageId(item.sms_id)
      if (!smsId) continue
      const errorCode=item.error_code ?? item.err_code ?? 0
      const phone=item.phone_number.replace(/\D/g,'')
      const matches = (item.tracking_data
        ? findWithTracking.all(item.tracking_data,item.login,phone,smsId)
        : findByMessageId.all(smsId,item.login,phone)) as {id:number}[]
      const match=findUniqueSmsTrafficCallbackMatch(matches)
      if (!match) continue
      const deliveredAt = mapped === 'delivered' ? normalizeSmsTrafficDeliveryDate(item.delivery_date) : null
      updateCallbackStatus.run(smsId,mapped,errorCode?('SMS Traffic callback error '+errorCode):null,deliveredAt,Date.now(),match.id)
    }
    res.status(200).send('OK')
  })
  app.get('/api/admin/smstraffic/module', (_req, res) => {
    const row = sql.prepare('SELECT enabled,updated_at AS updatedAt FROM smstraffic_module_settings WHERE id=1').get() as any
    res.json({ enabled: moduleEnabled(), updatedAt: Number(row?.updatedAt || 0) })
  })
  app.put('/api/admin/smstraffic/module', (req, res) => {
    const parsed = z.object({ enabled: z.boolean() }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res, 400, 'Укажите состояние глобального модуля SMS Traffic.'); return }
    const now = Date.now()
    sql.prepare('INSERT INTO smstraffic_module_settings(id,enabled,updated_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at')
      .run(+parsed.data.enabled, now)
    audit(parsed.data.enabled ? 'Включён модуль SMS Traffic' : 'Глобально отключён модуль SMS Traffic', parsed.data.enabled ? 'Разрешена отправка через все аккаунты SMS Traffic.' : 'Отправка через платформенный и собственные аккаунты организаций заблокирована; настройки и ключи сохранены.')
    res.json({ ok: true, enabled: parsed.data.enabled, updatedAt: now })
  })
  app.get('/api/admin/smstraffic/settings', (_req, res) => {
    const value = platformSettings()
    res.json({ enabled: value.enabled, moduleEnabled: moduleEnabled(), sender: value.sender, configured: !!value.secret, callbackConfigured: !!value.callbackSecret, callbackToken: value.callbackSecret ? decryptPlatformSecret(value.callbackSecret) : '', updatedAt: value.updatedAt })
  })
  app.put('/api/admin/smstraffic/settings', async (req, res) => {
    const parsed = z.object({ sender: z.string().trim().max(11).default(''), apiKey: z.string().trim().max(200).optional(), callbackSecret: z.string().trim().min(32).max(256).optional() }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res, 400, 'Проверьте настройки SMS Traffic.'); return }
    const previous = platformSettings()
    const apiKey = parsed.data.apiKey || (previous.secret ? decryptPlatformSecret(previous.secret) : '')
    if (parsed.data.apiKey) {
      try { await checkSmsTrafficAccount(parsed.data.apiKey) }
      catch (error) { sendApiError(res, 400, error instanceof Error ? error.message : 'Не удалось проверить API Key SMS Traffic.'); return }
    }
    const now = Date.now()
    const callbackSecret = parsed.data.callbackSecret ? encryptPlatformSecret(parsed.data.callbackSecret) : previous.callbackSecret
    sql.prepare('INSERT INTO smstraffic_platform_settings(id,enabled,sender,secret,callback_secret,updated_at) VALUES(1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,sender=excluded.sender,secret=excluded.secret,callback_secret=excluded.callback_secret,updated_at=excluded.updated_at')
      .run(+previous.enabled, parsed.data.sender, apiKey ? encryptPlatformSecret(apiKey) : '', callbackSecret, now)
    audit('Обновлены настройки общего аккаунта SMS Traffic', 'API Key и имя отправителя сохранены; глобальная доступность управляется в разделе «Тарифы и опции».')
    res.json({ ok: true, enabled: previous.enabled, configured: !!apiKey, callbackConfigured: !!callbackSecret, callbackToken: callbackSecret ? decryptPlatformSecret(callbackSecret) : '', updatedAt: now })
  })
  app.get('/api/admin/smstraffic/summary', (req,res) => {
    const parsedDays = Number(req.query?.days || 30)
    const days = [7,30,90].includes(parsedDays) ? parsedDays : 30
    const rows=sql.prepare("SELECT status,account_scope AS scope,COUNT(*) AS count FROM smstraffic_outbox WHERE created_at>=? GROUP BY status,account_scope ORDER BY status,account_scope").all(Date.now()-days*24*60*60_000) as any[]
    res.json({days,rows,total:rows.reduce((sum,row)=>sum+Number(row.count),0)})
  })
  app.get('/api/admin/smstraffic/analytics', (req,res) => {
    const parsedDays = Number(req.query?.days || 30)
    const days = [7,30,90].includes(parsedDays) ? parsedDays : 30
    const since = Date.now()-days*24*60*60_000
    const daily = sql.prepare("SELECT date(created_at/1000,'unixepoch') AS day,COUNT(*) AS total,SUM(CASE WHEN status='delivered' THEN 1 ELSE 0 END) AS delivered,SUM(CASE WHEN status='undelivered' THEN 1 ELSE 0 END) AS undelivered,SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,SUM(CASE WHEN status='unknown' THEN 1 ELSE 0 END) AS unknown,SUM(CASE WHEN status IN ('queued','sending','accepted') THEN 1 ELSE 0 END) AS pending FROM smstraffic_outbox WHERE created_at>=? GROUP BY day ORDER BY day").all(since)
    const byScope = sql.prepare("SELECT account_scope AS scope,COUNT(*) AS total,SUM(CASE WHEN status='delivered' THEN 1 ELSE 0 END) AS delivered,SUM(CASE WHEN status IN ('undelivered','failed') THEN 1 ELSE 0 END) AS failed,SUM(CASE WHEN status='unknown' THEN 1 ELSE 0 END) AS unknown FROM smstraffic_outbox WHERE created_at>=? GROUP BY account_scope").all(since)
    const statusRows = sql.prepare("SELECT status,COUNT(*) AS count FROM smstraffic_outbox WHERE created_at>=? GROUP BY status ORDER BY status").all(since)
    res.json({days,daily,byScope,statusRows,total:statusRows.reduce((sum:any,row:any)=>sum+Number(row.count),0)})
  })
  app.get('/api/admin/smstraffic/messages', (req,res) => {
    const status = typeof req.query?.status === 'string' ? req.query.status.trim().slice(0,40) : ''
    const scope = typeof req.query?.scope === 'string' ? req.query.scope : ''
    const search = typeof req.query?.q === 'string' ? req.query.q.trim().slice(0,100) : ''
    const limitValue = Number(req.query?.limit || 250)
    const limit = Number.isFinite(limitValue) ? Math.max(1,Math.min(500,Math.floor(limitValue))) : 250
    const clauses:string[]=[]
    const params:any[]=[]
    if (status) { clauses.push('status=?'); params.push(status) }
    if (scope==='platform'||scope==='organization') { clauses.push('account_scope=?'); params.push(scope) }
    if (search) { clauses.push("(recipient LIKE ? OR provider_message_id LIKE ? OR message LIKE ? OR error LIKE ? OR CAST(account AS TEXT)=?)"); const q='%'+search+'%'; params.push(q,q,q,q,search) }
    const where=clauses.length?' WHERE '+clauses.join(' AND '):''
    const rows=sql.prepare("SELECT id,account,account_scope AS scope,recipient,provider_message_id AS providerMessageId,tracking_data AS trackingData,status,error,created_at AS createdAt,updated_at AS updatedAt,delivered_at AS deliveredAt,event_type AS eventType,message,sender,attempts,next_attempt AS nextAttempt FROM smstraffic_outbox"+where+" ORDER BY id DESC LIMIT ?").all(...params,limit)
    res.json({rows,total:rows.length,limit})
  })
  app.get('/api/admin/smstraffic/reliability', (_req,res) => {
    const counts=sql.prepare("SELECT status,COUNT(*) AS count FROM smstraffic_outbox GROUP BY status").all() as any[]
    const now=Date.now()
    const staleSending=sql.prepare("SELECT COUNT(*) AS count FROM smstraffic_outbox WHERE status='sending' AND updated_at<?").get(now-2*60*1000) as any
    const staleAccepted=sql.prepare("SELECT COUNT(*) AS count FROM smstraffic_outbox WHERE status='accepted' AND updated_at<?").get(now-10*60*1000) as any
    const oldestQueued=sql.prepare("SELECT MIN(created_at) AS value FROM smstraffic_outbox WHERE status='queued'").get() as any
    const retrying=sql.prepare("SELECT COUNT(*) AS count FROM smstraffic_outbox WHERE status='queued' AND next_attempt>?").get(now) as any
    res.json({counts,staleSending:Number(staleSending?.count||0),staleAccepted:Number(staleAccepted?.count||0),oldestQueuedAt:oldestQueued?.value??null,retrying:Number(retrying?.count||0),checkedAt:now,moduleEnabled:moduleEnabled()})
  })
  app.post('/api/admin/smstraffic/test-send', async (req,res) => {
    if (!moduleEnabled()) { sendApiError(res,503,'Модуль SMS Traffic глобально отключён суперадминистратором.'); return }
    const parsed=z.object({phone:z.string().trim().min(8).max(22),message:z.string().trim().min(1).max(400)}).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res,400,'Укажите номер и текст тестового SMS.'); return }
    const platform=platformSettings()
    if (!platform.enabled||!platform.secret) { sendApiError(res,409,'Сначала настройте и включите общий аккаунт SMS Traffic.'); return }
    const apiKey=decryptPlatformSecret(platform.secret)
    const trackingData=randomUUID()
    const now=Date.now()
    const inserted=sql.prepare("INSERT INTO smstraffic_outbox(account,account_scope,recipient,tracking_data,status,created_at,updated_at,message,sender,secret_snapshot,event_type,event_key,account_login,attempts,next_attempt) VALUES(0,'platform',?,?,'sending',?,?,?,?,?,'test',?,?,0,?)")
      .run(parsed.data.phone.replace(/\D/g,''),trackingData,now,now,parsed.data.message,platform.sender,encryptPlatformSecret(apiKey),'admin-test-'+trackingData,apiKey.split('/')[0],now)
    try {
      const sent=await sendSmsTrafficMessage(apiKey,{recipient:parsed.data.phone,message:parsed.data.message,sender:platform.sender,idempotencyKey:trackingData})
      sql.prepare("UPDATE smstraffic_outbox SET provider_message_id=?,status='accepted',updated_at=? WHERE id=? AND status='sending'").run(sent.providerMessageId,Date.now(),Number(inserted.lastInsertRowid))
      res.json({ok:true,id:Number(inserted.lastInsertRowid),providerMessageId:sent.providerMessageId,status:'accepted',recipient:parsed.data.phone})
    } catch(error) {
      const details=error as Error & {httpStatus?:number;providerRejected?:boolean}
      const status=details.providerRejected?'undelivered':[400,401,402,403,404,409,422,429].includes(details.httpStatus||0)?'failed':'unknown'
      sql.prepare("UPDATE smstraffic_outbox SET status=?,error=?,updated_at=? WHERE id=? AND status='sending'").run(status,error instanceof Error?error.message:'Неизвестная ошибка',Date.now(),Number(inserted.lastInsertRowid))
      sendApiError(res,502,error instanceof Error?error.message:'Тестовое SMS не отправлено.')
    }
  })
  app.get('/api/admin/smstraffic/account-info', async (_req, res) => {
    const value = platformSettings()
    if (!value.secret) { sendApiError(res, 409, 'Сначала сохраните API Key глобального SMS Traffic.'); return }
    try { res.json({ checkedAt: new Date().toISOString(), ...(await checkSmsTrafficAccount(decryptPlatformSecret(value.secret))) }) }
    catch (error) { sendApiError(res, 502, error instanceof Error ? error.message : 'Не удалось проверить баланс SMS Traffic.') }
  })
  app.get('/api/private/smstraffic/settings', (_req, res) => {
    const account = Number(res.locals.id)
    const own = organizationSettings(account)
    const platform = platformSettings()
    const hasOwn = own.mode === 'organization' && !!own.secret
    res.json({
      mode: own.mode, sender: own.sender, configured: hasOwn, moduleEnabled: moduleEnabled(),
      platformAvailable: moduleEnabled() && platform.enabled && !!platform.secret && hasOption(account, 'smstraffic'),
      platformEntitled: hasOption(account, 'smstraffic'),
      effectiveAvailable: isSmsTrafficAvailable(account),
      updatedAt: Number(own.updatedAt || 0),
    })
  })
  app.put('/api/private/smstraffic/settings', async (req, res) => {
    const parsed = z.object({ mode: z.enum(['platform', 'organization', 'disabled']), sender: z.string().trim().max(11).default(''), apiKey: z.string().trim().max(200).optional() }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res, 400, 'Проверьте настройки SMS Traffic организации.'); return }
    const account = Number(res.locals.id)
    const previous = organizationSettings(account)
    const apiKey = parsed.data.apiKey || (previous.secret ? decryptPlatformSecret(previous.secret) : '')
    if (parsed.data.mode === 'organization' && !apiKey) { sendApiError(res, 409, 'Для собственного режима укажите API Key SMS Traffic.'); return }
    if (parsed.data.apiKey) {
      try { await checkSmsTrafficAccount(parsed.data.apiKey) }
      catch (error) { sendApiError(res, 400, error instanceof Error ? error.message : 'Не удалось проверить API Key SMS Traffic.'); return }
    }
    if (parsed.data.mode === 'platform' && !hasOption(account, 'smstraffic')) {
      sendApiError(res, 403, 'Общий SMS Traffic SlotGo не входит в ваш тариф. Подключите собственный аккаунт или выберите тариф с этой опцией.')
      return
    }
    const now = Date.now()
    sql.prepare('INSERT INTO smstraffic_organization_settings(account,mode,sender,secret,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(account) DO UPDATE SET mode=excluded.mode,sender=excluded.sender,secret=excluded.secret,updated_at=excluded.updated_at')
      .run(account, parsed.data.mode, parsed.data.sender, parsed.data.mode === 'organization' && apiKey ? encryptPlatformSecret(apiKey) : '', now)
    audit('Изменены настройки SMS Traffic организации', 'Организация #' + account + '; режим: ' + parsed.data.mode)
    res.json({ ok: true, mode: parsed.data.mode, configured: parsed.data.mode === 'organization' && !!apiKey, updatedAt: now })
  })
  app.get('/api/private/smstraffic/history', (_req,res) => {
    const account=Number(res.locals.id)
    const rows=sql.prepare('SELECT id,recipient,provider_message_id,status,error,created_at AS createdAt,updated_at AS updatedAt,delivered_at AS deliveredAt,event_type AS eventType FROM smstraffic_outbox WHERE account=? ORDER BY id DESC LIMIT 100').all(account)
    res.json({rows})
  })
  app.post('/api/private/smstraffic/test', async (req, res) => {
    if (!moduleEnabled()) { sendApiError(res, 503, 'Модуль SMS Traffic глобально отключён суперадминистратором.'); return }
    const parsed = z.object({ phone: z.string().trim().min(8).max(22), message: z.string().trim().min(1).max(400) }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res, 400, 'Укажите номер и текст тестового SMS.'); return }
    const account = Number(res.locals.id)
    const resolved = resolveAccount(account)
    if (!resolved.available || (resolved.scope === 'platform' && !hasOption(account, 'smstraffic'))) {
      sendApiError(res, 503, 'SMS Traffic для организации не настроен или недоступен.')
      return
    }
    const trackingData=randomUUID()
    const now=Date.now()
    const inserted=sql.prepare("INSERT INTO smstraffic_outbox(account,account_scope,recipient,tracking_data,status,created_at,updated_at,message,sender,secret_snapshot,event_type,event_key,account_login,attempts,next_attempt) VALUES(?,?,?,?,'sending',?,?,?,?,?,?,?,?,0,?)")
      .run(account,resolved.scope,parsed.data.phone.replace(/\D/g,''),trackingData,now,now,parsed.data.message,resolved.sender,encryptPlatformSecret(resolved.apiKey),'test','test-'+trackingData,resolved.apiKey.split('/')[0],now)
    try {
      const sent = await sendSmsTrafficMessage(resolved.apiKey, { recipient: parsed.data.phone, message: parsed.data.message, sender: resolved.sender, idempotencyKey: trackingData })
      sql.prepare("UPDATE smstraffic_outbox SET provider_message_id=?,status='accepted',updated_at=? WHERE id=? AND status='sending'").run(sent.providerMessageId,Date.now(),Number(inserted.lastInsertRowid))
      res.json({ ok: true, providerMessageId: sent.providerMessageId, status: 'accepted' })
    } catch (error) {
      const details = error as Error & { httpStatus?: number; providerRejected?: boolean }
      const providerRejected = Boolean(details.providerRejected)
      const definitiveHttpFailure = [400,401,402,403,404,409,422,429].includes(details.httpStatus || 0)
      const status = providerRejected ? 'undelivered' : definitiveHttpFailure ? 'failed' : 'unknown'
      sql.prepare("UPDATE smstraffic_outbox SET status=?,error=?,updated_at=? WHERE id=? AND status='sending'")
        .run(status,(error instanceof Error?error.message:'Неизвестная ошибка').slice(0,240),Date.now(),Number(inserted.lastInsertRowid))
      sendApiError(res, 502, error instanceof Error ? error.message : 'Тестовое SMS не отправлено.')
    }
  })
}
