import type { Express } from 'express'
import { z } from 'zod'
import { sql } from './storage'
import { encryptPlatformSecret, decryptPlatformSecret } from './secret-storage'
import { hasOption } from './plans'

type AccountMode = 'platform' | 'organization' | 'disabled'
type Audit = (event: string, detail?: string) => void

const API_BASE = 'https://api3.greensms.ru'
const platformSchema = z.object({
  enabled: z.boolean(),
  sender: z.string().trim().max(11).default(''),
  token: z.string().max(2048).optional(),
}).strict()
const organizationSchema = z.object({
  mode: z.enum(['platform', 'organization', 'disabled']),
  sender: z.string().trim().max(11).default(''),
  token: z.string().max(2048).optional(),
}).strict()

sql.exec(`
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
`)

const greenSmsOutboxColumns = sql.prepare('PRAGMA table_info(greensms_outbox)').all() as { name: string }[]
if (!greenSmsOutboxColumns.some(column => column.name === 'status_checked_at')) {
  sql.exec('ALTER TABLE greensms_outbox ADD COLUMN status_checked_at INTEGER')
}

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
  }
}


export function queueGreenSms(
  account: number,
  eventType: 'created' | 'changed' | 'cancelled' | 'reminder24h' | 'reminder2h',
  eventKey: string,
  recipient: string,
  message: string,
) {
  try {
    if (!hasOption(account, 'sms')) return false
    const resolved = resolveGreenSmsAccount(account)
    if (!resolved.available) return false
    const phone = recipient.replace(/\D/g, '')
    if (!/^\d{11,14}$/.test(phone) || !message.trim()) return false
    const now = Date.now()
    const result = sql.prepare(
      "INSERT OR IGNORE INTO greensms_outbox(account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,status,attempts,next_attempt,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'queued',0,?,?,?)",
    ).run(
      account, resolved.scope, phone, message.trim().slice(0, 4000), resolved.sender,
      eventType, eventKey, encryptPlatformSecret(resolved.token), now, now, now,
    )
    return result.changes === 1
  } catch {
    // Messaging failures must never roll back or fail the booking operation.
    return false
  }
}

let lastReminderScan = 0
function enqueueDueGreenSmsReminders(now: number) {
  if (now - lastReminderScan < 60_000) return
  lastReminderScan = now
  const rows = sql.prepare('SELECT account,id,details FROM appointments').all() as { account: number; id: number; details: string }[]
  const companies = new Map<number, string>()
  for (const row of rows) {
    try {
      const details = JSON.parse(row.details) as { phone?: string; day?: string; start?: number }
      if (!details.phone || !details.day || !Number.isFinite(details.start)) continue
      // SlotGo appointment times are stored in the organization's Moscow (UTC+3) time zone.
      const target = Date.parse(details.day + 'T00:00:00+03:00') + Number(details.start) * 60_000
      const remaining = target - now
      if (remaining <= 0) continue
      let eventType: 'reminder24h' | 'reminder2h' | null = null
      if (remaining <= 24 * 60 * 60_000 && remaining > 23 * 60 * 60_000 + 50 * 60_000) eventType = 'reminder24h'
      else if (remaining <= 2 * 60 * 60_000 && remaining > 1 * 60 * 60_000 + 50 * 60_000) eventType = 'reminder2h'
      if (!eventType) continue
      let company = companies.get(row.account)
      if (!company) {
        company = (sql.prepare('SELECT company FROM owners WHERE id=?').get(row.account) as { company: string } | undefined)?.company || 'SlotGo'
        companies.set(row.account, company)
      }
      const when = details.day + ' в ' + String(Math.floor(Number(details.start) / 60)).padStart(2, '0') + ':' + String(Number(details.start) % 60).padStart(2, '0')
      const message = eventType === 'reminder24h'
        ? company + ': напоминаем о вашей записи завтра, ' + when + '.'
        : company + ': напоминаем, что через 2 часа у вас запись (' + when + ').'
      queueGreenSms(row.account, eventType, 'appointment-' + row.id + '-' + eventType, details.phone, message)
    } catch {
      // A malformed appointment must not stop reminders for other bookings.
    }
  }
}

type GreenSmsOutboxRow = {
  id: number; account: number; account_scope: 'platform' | 'organization'
  recipient: string; message: string; sender: string; event_type: string
  secret_snapshot: string; attempts: number; next_attempt: number
}

let workerBusy = false
export async function processGreenSmsQueue(now = Date.now()) {
  if (workerBusy) return 'busy' as const
  workerBusy = true
  try {
    enqueueDueGreenSmsReminders(now)
    const accepted = sql.prepare("SELECT * FROM greensms_outbox WHERE status='accepted' AND (status_checked_at IS NULL OR status_checked_at<=?) ORDER BY id LIMIT 1")
      .get(now - 60_000) as (GreenSmsOutboxRow & { provider_request_id: string }) | undefined
    if (accepted) {
      sql.prepare('UPDATE greensms_outbox SET status_checked_at=?,updated_at=? WHERE id=?')
        .run(now, now, accepted.id)
      try {
        const status = await greenSmsRequest(
          decryptPlatformSecret(accepted.secret_snapshot),
          '/sms/status',
          { id: accepted.provider_request_id },
          'GET',
        )
        const code = Number(status.status_code)
        const mapped = code === 1 ? 'delivered' : code === 2 ? 'undelivered' : code === 16 || code === 34 ? 'failed' : 'accepted'
        const detail = mapped === 'undelivered' || mapped === 'failed'
          ? (typeof status.status === 'string' ? status.status.slice(0, 180) : null)
          : null
        sql.prepare('UPDATE greensms_outbox SET status=?,error=?,updated_at=? WHERE id=?')
          .run(mapped, detail, Date.now(), accepted.id)
        return 'polled' as const
      } catch {
        return 'poll_retry' as const
      }
    }

    const row = sql.prepare("SELECT * FROM greensms_outbox WHERE status='queued' AND next_attempt<=? ORDER BY id LIMIT 1")
      .get(now) as GreenSmsOutboxRow | undefined
    if (!row) return 'empty' as const
    const claimed = sql.prepare("UPDATE greensms_outbox SET status='sending',updated_at=? WHERE id=? AND status='queued'")
      .run(now, row.id)
    if (!claimed.changes) return 'busy' as const
    try {
      const token = decryptPlatformSecret(row.secret_snapshot)
      const params: Record<string, string> = {
        to: row.recipient,
        txt: row.message,
        tag: ('slotgo-' + row.account + '-' + row.id).slice(0, 36),
      }
      if (row.sender) params.from = row.sender
      const result = await greenSmsRequest(token, '/sms/send', params, 'POST')
      const requestId = typeof result.request_id === 'string' ? result.request_id : ''
      if (!requestId) throw new Error('GreenSMS не вернул request_id для отправленного SMS.')
      sql.prepare("UPDATE greensms_outbox SET status='accepted',provider_request_id=?,error=NULL,updated_at=? WHERE id=?")
        .run(requestId, Date.now(), row.id)
      return 'accepted' as const
    } catch (error) {
      const attempts = row.attempts + 1
      const details = error as Error & { providerCode?: number; httpStatus?: number }
      const permanent = [400, 401, 402, 403, 422].includes(details.httpStatus || 0) || attempts >= 8
      const delay = Math.min(6 * 60 * 60 * 1000, 30_000 * 2 ** Math.min(attempts - 1, 10))
      sql.prepare('UPDATE greensms_outbox SET status=?,attempts=?,next_attempt=?,error=?,updated_at=? WHERE id=?')
        .run(permanent ? 'failed' : 'queued', attempts, now + delay,
          (error instanceof Error ? error.message : 'GreenSMS delivery failed').slice(0, 240), Date.now(), row.id)
      return permanent ? 'failed' as const : 'retry' as const
    }
  } finally {
    workerBusy = false
  }
}
function startGreenSmsWorker() {
  // A process may have stopped after handing a request to GreenSMS but before persisting its ID.
  // Mark such jobs as uncertain instead of retrying blindly and sending a duplicate SMS.
  sql.prepare("UPDATE greensms_outbox SET status='failed',error='Не удалось определить результат отправки после перезапуска сервера.',updated_at=? WHERE status='sending' AND updated_at<?")
    .run(Date.now(), Date.now() - 10 * 60 * 1000)
  const timer = setInterval(() => { void processGreenSmsQueue() }, 5000)
  timer.unref()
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
    sender: organization.sender || platform.sender,
  }
}

export function registerGreenSmsRoutes(app: Express, audit: Audit) {
  startGreenSmsWorker()
  app.get('/api/admin/greensms/messages', (_req, res) => {
    const queue = sql.prepare('SELECT id,account,account_scope,recipient,event_type,status,attempts,provider_request_id,error,created_at,updated_at FROM greensms_outbox ORDER BY id DESC LIMIT 50').all() as any[]
    res.json({ rows: queue.map(row => ({ ...row, recipient: maskRecipient(row.recipient) })) })
  })
  app.get('/api/private/greensms/messages', (_req, res) => {
    const account = Number(res.locals.id)
    const rows = sql.prepare('SELECT id,account_scope,recipient,event_type,status,attempts,provider_request_id,error,created_at,updated_at FROM greensms_outbox WHERE account=? ORDER BY id DESC LIMIT 50').all(account) as any[]
    res.json({ rows: rows.map(row => ({ ...row, recipient: maskRecipient(row.recipient) })) })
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
      res.status(400).send('Проверьте настройки общего аккаунта GreenSMS.')
      return
    }
    const previous = readPlatform()
    const token = parsed.data.token?.trim()
    if (token && token.length > 2048) {
      res.status(400).send('Некорректный API Token GreenSMS.')
      return
    }
    if (parsed.data.enabled && !token && !previous?.secret) {
      res.status(400).send('Для включения общего аккаунта укажите API Token.')
      return
    }
    try {
      const effectiveToken = token || (parsed.data.enabled && previous?.secret ? decryptPlatformSecret(previous.secret) : '')
      if (parsed.data.enabled || token) await checkGreenSmsAccount(effectiveToken)
      const secret = token ? encryptPlatformSecret(token) : previous?.secret || ''
      sql.prepare(`INSERT INTO greensms_platform_settings(id,enabled,sender,secret,updated_at)
        VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        enabled=excluded.enabled,sender=excluded.sender,secret=excluded.secret,updated_at=excluded.updated_at`)
        .run(+parsed.data.enabled, parsed.data.sender, secret, Date.now())
      audit('Изменены настройки общего GreenSMS', 'Интеграция ' + (parsed.data.enabled ? 'включена' : 'выключена'))
      res.json({ ok: true, enabled: parsed.data.enabled, sender: parsed.data.sender, tokenSaved: !!secret })
    } catch (error) {
      res.status(502).send(error instanceof Error ? error.message : 'Не удалось проверить GreenSMS.')
    }
  })

  app.post('/api/admin/greensms/test', async (req, res) => {
    const parsed = z.object({ token: z.string().max(2048).optional() }).strict().safeParse(req.body)
    if (!parsed.success) { res.status(400).send('Некорректный API Token.'); return }
    const saved = readPlatform()
    const token = parsed.data.token?.trim() || (saved?.secret ? decryptPlatformSecret(saved.secret) : '')
    try {
      const account = await checkGreenSmsAccount(token)
      res.json({ ok: true, ...account })
    } catch (error) {
      res.status(502).send(error instanceof Error ? error.message : 'Ошибка подключения GreenSMS.')
    }
  })

  app.get('/api/private/greensms', (req, res) => {
    const account = Number(res.locals.id)
    const setting = readOrganization(account)
    const platform = readPlatform()
    res.json({
      mode: setting.mode,
      sender: setting.sender,
      tokenSaved: !!setting.secret,
      planAvailable: hasOption(account, 'sms'),
      platformAvailable: !!platform?.enabled && !!platform.secret,
    })
  })

  app.post('/api/private/greensms', async (req, res) => {
    const parsed = organizationSchema.safeParse(req.body)
    if (!parsed.success) { res.status(400).send('Проверьте настройки GreenSMS организации.'); return }
    const account = Number(res.locals.id)
    const previous = readOrganization(account)
    if (parsed.data.mode !== 'disabled' && !hasOption(account, 'sms')) {
      res.status(403).send('SMS через GreenSMS не входит в ваш тариф. Обратитесь к администратору SlotGo.')
      return
    }
    const token = parsed.data.token?.trim()
    if (parsed.data.mode === 'organization' && !token && !previous.secret) {
      res.status(400).send('Для собственного аккаунта укажите API Token GreenSMS.')
      return
    }
    if (parsed.data.mode === 'platform') {
      const platform = readPlatform()
      if (!platform?.enabled || !platform.secret) {
        res.status(409).send('Общий аккаунт GreenSMS пока недоступен. Обратитесь к администратору SlotGo.')
        return
      }
    }
    try {
      if (parsed.data.mode === 'organization') {
        const effectiveToken = token || (previous.secret ? decryptPlatformSecret(previous.secret) : '')
        await checkGreenSmsAccount(effectiveToken)
      }
      const secret = parsed.data.mode === 'organization'
        ? (token ? encryptPlatformSecret(token) : previous.secret)
        : previous.secret
      sql.prepare(`INSERT INTO greensms_organization_settings(account,mode,sender,secret,updated_at)
        VALUES(?,?,?,?,?) ON CONFLICT(account) DO UPDATE SET
        mode=excluded.mode,sender=excluded.sender,secret=excluded.secret,updated_at=excluded.updated_at`)
        .run(account, parsed.data.mode, parsed.data.sender, secret, Date.now())
      audit('Изменён режим GreenSMS организации', 'Организация № ' + account + ' · ' + parsed.data.mode)
      res.json({ ok: true, mode: parsed.data.mode, sender: parsed.data.sender, tokenSaved: !!secret })
    } catch (error) {
      res.status(502).send(error instanceof Error ? error.message : 'Не удалось проверить GreenSMS.')
    }
  })

  app.post('/api/private/greensms/test', async (req, res) => {
    const account = Number(res.locals.id)
    if (!hasOption(account, 'sms')) { res.status(403).send('SMS через GreenSMS не входит в ваш тариф.'); return }
    const setting = readOrganization(account)
    const token = setting.mode === 'organization'
      ? (setting.secret ? decryptPlatformSecret(setting.secret) : '')
      : setting.mode === 'platform'
        ? (readPlatform()?.secret ? decryptPlatformSecret(readPlatform()!.secret) : '')
        : ''
    if (!token) { res.status(409).send('GreenSMS не подключён для этой организации.'); return }
    try {
      const result = await checkGreenSmsAccount(token)
      res.json({ ok: true, ...result, mode: setting.mode })
    } catch (error) {
      res.status(502).send(error instanceof Error ? error.message : 'Ошибка подключения GreenSMS.')
    }
  })
}
