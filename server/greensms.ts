import type { Express } from 'express'
import { z } from 'zod'
import { sql } from './storage'
import { encryptPlatformSecret, decryptPlatformSecret } from './secret-storage'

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
  CREATE TABLE IF NOT EXISTS greensms_message_log(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account INTEGER NOT NULL,
    account_scope TEXT NOT NULL CHECK(account_scope IN ('platform','organization')),
    channel TEXT NOT NULL DEFAULT 'sms',
    event_type TEXT NOT NULL,
    recipient_hash TEXT NOT NULL,
    provider_request_id TEXT,
    status TEXT NOT NULL,
    error_code INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS greensms_message_log_account_created
    ON greensms_message_log(account, created_at DESC);
`)

export type GreenSmsApiResult = Record<string, unknown>

export async function greenSmsRequest(
  token: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<GreenSmsApiResult> {
  if (!token.trim()) throw new Error('GreenSMS API Token не задан.')
  if (!/^\/[a-z0-9/_-]+$/i.test(path)) throw new Error('Некорректный метод GreenSMS API.')
  const response = await fetch(API_BASE + path, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(15000),
  })
  const raw = await response.text()
  let result: GreenSmsApiResult
  try {
    result = JSON.parse(raw) as GreenSmsApiResult
  } catch {
    throw new Error('GreenSMS API вернул некорректный ответ (HTTP ' + response.status + ').')
  }
  if (!response.ok || typeof result.error === 'string') {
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
      if (token) await checkGreenSmsAccount(token)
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
      platformAvailable: !!platform?.enabled && !!platform.secret,
    })
  })

  app.post('/api/private/greensms', async (req, res) => {
    const parsed = organizationSchema.safeParse(req.body)
    if (!parsed.success) { res.status(400).send('Проверьте настройки GreenSMS организации.'); return }
    const account = Number(res.locals.id)
    const previous = readOrganization(account)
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
      if (parsed.data.mode === 'organization' && token) await checkGreenSmsAccount(token)
      const secret = parsed.data.mode === 'organization'
        ? (token ? encryptPlatformSecret(token) : previous.secret)
        : ''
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
