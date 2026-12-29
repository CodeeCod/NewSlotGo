import type { Express } from 'express'
import { sendApiError, sendApiErrorResponse } from './api-error'
import { z } from 'zod'
import { sql } from './storage'
import { encryptPlatformSecret, decryptPlatformSecret } from './secret-storage'
import {
  getGreenSmsCallStatus,
  readGreenSmsCallCost,
  requestGreenSmsIncomingCall,
  sendGreenSmsCallPassword,
} from './greensms-api'

type Audit = (event: string, detail?: string) => void
type CallKind = 'call_password' | 'incoming'

sql.exec(`
  CREATE TABLE IF NOT EXISTS greensms_call_requests(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('call_password','incoming')),
    phone_secret TEXT NOT NULL,
    phone_masked TEXT NOT NULL,
    provider_request_id TEXT UNIQUE,
    provider_number TEXT,
    status TEXT NOT NULL DEFAULT 'sending',
    result_secret TEXT,
    error TEXT,
    provider_cost_minor INTEGER,
    provider_cost_currency TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    status_checked_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS greensms_call_requests_created ON greensms_call_requests(created_at DESC);
  CREATE INDEX IF NOT EXISTS greensms_call_requests_status ON greensms_call_requests(status,updated_at);
`)
sql.prepare("UPDATE greensms_call_requests SET status='unknown',error=COALESCE(error,?),updated_at=? WHERE status='sending' AND created_at<?")
  .run('Процесс завершился до сохранения ответа GreenSMS; требуется ручная сверка. Автоматический повтор запрещён.', Date.now(), Date.now() - 10 * 60 * 1000)

function maskPhone(phone: string) {
  return phone.length > 4 ? phone.slice(0, 2) + '••••••' + phone.slice(-2) : '••••'
}
function safeProviderResult(secret: string | null) {
  if (!secret) return null
  try {
    const value = JSON.parse(decryptPlatformSecret(secret)) as Record<string, unknown>
    const safe = { ...value }
    delete safe.code
    delete safe.request_id
    return safe
  } catch {
    return null
  }
}
function listCallRequests() {
  const rows = sql.prepare(`SELECT id,kind,phone_masked,provider_request_id,provider_number,status,result_secret,error,
    provider_cost_minor,provider_cost_currency,created_at,updated_at,status_checked_at
    FROM greensms_call_requests ORDER BY id DESC LIMIT 100`).all() as any[]
  return rows.map(row => ({ ...row, result: safeProviderResult(row.result_secret), result_secret: undefined }))
}
function recordCallResult(id: number, result: Record<string, unknown>, requestId: string, providerNumber?: string) {
  const cost = readGreenSmsCallCost(result)
  sql.prepare(`UPDATE greensms_call_requests SET provider_request_id=?,provider_number=?,status='accepted',
    result_secret=?,provider_cost_minor=?,provider_cost_currency=?,error=NULL,updated_at=? WHERE id=?`)
    .run(requestId, providerNumber || null, encryptPlatformSecret(JSON.stringify(result)),
      cost?.amountMinor ?? null, cost?.currency ?? null, Date.now(), id)
  return cost
}

export function getGreenSmsCallCostSummary(since: number) {
  const totals = sql.prepare(`SELECT COUNT(*) AS total,
    SUM(CASE WHEN provider_cost_minor IS NOT NULL THEN 1 ELSE 0 END) AS priced,
    SUM(CASE WHEN provider_cost_minor IS NULL AND status NOT IN ('failed','cancelled') THEN 1 ELSE 0 END) AS unconfirmed
    FROM greensms_call_requests WHERE created_at>=?`).get(since) as any
  const currencies = sql.prepare(`SELECT provider_cost_currency AS currency,COUNT(*) AS requests,
    SUM(provider_cost_minor) AS amountMinor FROM greensms_call_requests
    WHERE created_at>=? AND provider_cost_minor IS NOT NULL GROUP BY provider_cost_currency`).all(since) as any[]
  const byKind = sql.prepare(`SELECT kind,provider_cost_currency AS currency,COUNT(*) AS requests,
    SUM(provider_cost_minor) AS amountMinor,
    SUM(CASE WHEN provider_cost_minor IS NULL AND status NOT IN ('failed','cancelled') THEN 1 ELSE 0 END) AS unconfirmed
    FROM greensms_call_requests WHERE created_at>=? GROUP BY kind,provider_cost_currency`).all(since) as any[]
  return {
    total: Number(totals?.total || 0),
    priced: Number(totals?.priced || 0),
    unconfirmed: Number(totals?.unconfirmed || 0),
    currencies,
    byKind,
  }
}

function callStatusIsPending(result: Record<string, unknown>) {
  const status = String(result.status ?? result.state ?? '').toLowerCase()
  return result.status_code === 0 || result.statusCode === 0 || /pending|processing|accepted|queued|not ready|ожидает/i.test(status)
}

export function registerGreenSmsCallRoutes(
  app: Express,
  audit: Audit,
  options: {
    readPlatform: () => { enabled: boolean; secret: string } | null
    callPasswordEnabled: () => boolean
    incomingCallEnabled: () => boolean
    moduleEnabled?: () => boolean
  },
) {
  app.get('/api/admin/greensms/calls', (_req, res) => {
    res.json({ rows: listCallRequests() })
  })

  app.post('/api/admin/greensms/calls/password', async (req, res) => {
    if (options.moduleEnabled?.() === false) { sendApiErrorResponse(res,503,{ error: 'Модуль GreenSMS полностью отключён суперадминистратором SlotGo.' }); return }
    const parsed = z.object({
      phone: z.string().trim().min(1).max(30),
      language: z.enum(['ru','en']).default('ru'),
    }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Укажите номер телефона и язык звонка.' }); return }
    if (!options.callPasswordEnabled()) { sendApiErrorResponse(res,403,{ error: 'Call Password отключён в настройках сервисов GreenSMS.' }); return }
    const saved = options.readPlatform()
    if (!saved?.enabled || !saved.secret) { sendApiErrorResponse(res,409,{ error: 'Сначала включите общий аккаунт GreenSMS и сохраните API Token.' }); return }
    const phone = parsed.data.phone.replace(/\D/g, '')
    if (!/^\d{11,14}$/.test(phone)) { sendApiErrorResponse(res,400,{ error: 'Укажите номер в международном формате (11–14 цифр).' }); return }
    const now = Date.now()
    const inserted = sql.prepare("INSERT INTO greensms_call_requests(kind,phone_secret,phone_masked,status,created_at,updated_at) VALUES('call_password',?,?, 'sending',?,?)")
      .run(encryptPlatformSecret(phone), maskPhone(phone), now, now)
    const id = Number(inserted.lastInsertRowid)
    try {
      const result = await sendGreenSmsCallPassword(decryptPlatformSecret(saved.secret), phone, parsed.data.language, ('slotgo-call-' + id).slice(0,36))
      const cost = recordCallResult(id, result.provider, result.requestId)
      audit('Выполнен Call Password GreenSMS', 'Запись № ' + id + ' · ' + maskPhone(phone))
      res.json({ ok: true, id, requestId: result.requestId, phone: maskPhone(phone), status: 'accepted', cost })
    } catch (error) {
      const details = error as Error & { httpStatus?: number; ambiguous?: boolean }
      const status = details.ambiguous || !details.httpStatus ? 'unknown' : 'failed'
      sql.prepare('UPDATE greensms_call_requests SET status=?,error=?,updated_at=? WHERE id=?')
        .run(status, (error instanceof Error ? error.message : 'Не удалось выполнить Call Password.').slice(0,240), Date.now(), id)
      res.status(details.httpStatus || 502).json({ error: error instanceof Error ? error.message : 'Не удалось выполнить Call Password.', id, status })
    }
  })

  app.post('/api/admin/greensms/calls/incoming', async (req, res) => {
    if (options.moduleEnabled?.() === false) { sendApiErrorResponse(res,503,{ error: 'Модуль GreenSMS полностью отключён суперадминистратором SlotGo.' }); return }
    const parsed = z.object({
      phone: z.string().trim().min(1).max(30),
      tollFree: z.boolean().default(false),
    }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Укажите номер телефона для входящего звонка.' }); return }
    if (!options.incomingCallEnabled()) { sendApiErrorResponse(res,403,{ error: 'Приём входящих звонков отключён в настройках сервисов GreenSMS.' }); return }
    const saved = options.readPlatform()
    if (!saved?.enabled || !saved.secret) { sendApiErrorResponse(res,409,{ error: 'Сначала включите общий аккаунт GreenSMS и сохраните API Token.' }); return }
    const phone = parsed.data.phone.replace(/\D/g, '')
    if (!/^\d{11,14}$/.test(phone)) { sendApiErrorResponse(res,400,{ error: 'Укажите номер в международном формате (11–14 цифр).' }); return }
    const now = Date.now()
    const inserted = sql.prepare("INSERT INTO greensms_call_requests(kind,phone_secret,phone_masked,status,created_at,updated_at) VALUES('incoming',?,?, 'sending',?,?)")
      .run(encryptPlatformSecret(phone), maskPhone(phone), now, now)
    const id = Number(inserted.lastInsertRowid)
    try {
      const result = await requestGreenSmsIncomingCall(decryptPlatformSecret(saved.secret), phone, parsed.data.tollFree, ('slotgo-in-' + id).slice(0,36))
      const cost = recordCallResult(id, result.provider, result.requestId, result.number)
      audit('Запрошен входящий звонок GreenSMS', 'Запись № ' + id + ' · ' + maskPhone(phone))
      res.json({ ok: true, id, requestId: result.requestId, phone: maskPhone(phone), number: result.number, status: 'accepted', cost })
    } catch (error) {
      const details = error as Error & { httpStatus?: number; ambiguous?: boolean }
      const status = details.ambiguous || !details.httpStatus ? 'unknown' : 'failed'
      sql.prepare('UPDATE greensms_call_requests SET status=?,error=?,updated_at=? WHERE id=?')
        .run(status, (error instanceof Error ? error.message : 'Не удалось запросить входящий звонок.').slice(0,240), Date.now(), id)
      res.status(details.httpStatus || 502).json({ error: error instanceof Error ? error.message : 'Не удалось запросить входящий звонок.', id, status })
    }
  })

  app.post('/api/admin/greensms/calls/:id/status', async (req, res) => {
    if (options.moduleEnabled?.() === false) { sendApiErrorResponse(res,503,{ error: 'Модуль GreenSMS полностью отключён суперадминистратором SlotGo.' }); return }
    const id = Number(req.params.id)
    if (!Number.isSafeInteger(id) || id <= 0) { sendApiErrorResponse(res,400,{ error: 'Некорректный ID звонка.' }); return }
    const row = sql.prepare('SELECT id,phone_secret,provider_request_id,status FROM greensms_call_requests WHERE id=?').get(id) as any
    if (!row || !row.provider_request_id) { sendApiErrorResponse(res,404,{ error: 'Для этой записи нет подтверждённого ID звонка GreenSMS.' }); return }
    const saved = options.readPlatform()
    if (!saved?.secret) { sendApiErrorResponse(res,409,{ error: 'API Token общего аккаунта GreenSMS не настроен.' }); return }
    try {
      const result = await getGreenSmsCallStatus(decryptPlatformSecret(saved.secret), row.provider_request_id)
      const pending = callStatusIsPending(result)
      const cost = readGreenSmsCallCost(result)
      sql.prepare(`UPDATE greensms_call_requests SET status=?,result_secret=?,provider_cost_minor=COALESCE(provider_cost_minor,?),
        provider_cost_currency=COALESCE(provider_cost_currency,?),error=NULL,updated_at=?,status_checked_at=? WHERE id=?`)
        .run(pending ? 'pending' : 'completed', encryptPlatformSecret(JSON.stringify(result)),
          cost?.amountMinor ?? null, cost?.currency ?? null, Date.now(), Date.now(), id)
      audit('Обновлён статус звонка GreenSMS', 'Запись № ' + id + ' · ' + (pending ? 'ожидает результата' : 'получен ответ'))
      res.json({ ok: true, id, status: pending ? 'pending' : 'completed', result: safeProviderResult(encryptPlatformSecret(JSON.stringify(result))), cost })
    } catch (error) {
      sql.prepare('UPDATE greensms_call_requests SET error=?,updated_at=?,status_checked_at=? WHERE id=?')
        .run((error instanceof Error ? error.message : 'Не удалось получить статус звонка.').slice(0,240), Date.now(), Date.now(), id)
      res.status((error as Error & { httpStatus?: number }).httpStatus || 502).json({ error: error instanceof Error ? error.message : 'Не удалось получить статус звонка.' })
    }
  })
}
