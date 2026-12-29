import type { Express } from 'express'
import { sendApiError, sendApiErrorResponse } from './api-error'
import type Database from 'better-sqlite3'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { encryptPlatformSecret, decryptPlatformSecret } from './secret-storage'
import { sql } from './storage'
import { registerMaxDeliveryRoutes, registerMaxLinkRoute, ensureMaxWebhook, removeMaxWebhook, getMaxWebhookInfo, checkMaxWebhookSubscription } from './max-delivery'

const API_BASE = 'https://platform-api2.max.ru'
type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>
type BotScope = 'platform' | 'organization'

function ensureMaxTables(db: InstanceType<typeof Database>) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS max_module_settings(
      id INTEGER PRIMARY KEY CHECK(id=1),
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT NOT NULL DEFAULT 'system'
    );
    INSERT OR IGNORE INTO max_module_settings(id,enabled,updated_at,updated_by) VALUES(1,1,0,'system');
    CREATE TABLE IF NOT EXISTS max_bots(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL CHECK(scope IN ('platform','organization')),
      account INTEGER NOT NULL DEFAULT 0,
      label TEXT NOT NULL DEFAULT '',
      token_encrypted TEXT NOT NULL,
      bot_id TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(scope,account)
    );
    CREATE INDEX IF NOT EXISTS max_bots_account ON max_bots(account,scope);
  `)
}

export function createMaxService(db: InstanceType<typeof Database>, fetcher: FetchLike = fetch) {
  ensureMaxTables(db)

  function moduleEnabled() {
    const row = db.prepare('SELECT enabled FROM max_module_settings WHERE id=1').get() as { enabled: number } | undefined
    return row ? !!row.enabled : true
  }

  function saveModule(enabled: boolean, updatedBy = 'superadmin', now = Date.now()) {
    db.prepare(`INSERT INTO max_module_settings(id,enabled,updated_at,updated_by) VALUES(1,?,?,?)
      ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
      .run(+enabled, now, updatedBy)
    return { enabled, updatedAt: now }
  }

  function saveBot(scope: BotScope, account: number, token: string, label = '', now = Date.now()) {
    const normalized = token.trim()
    if (!normalized || normalized.length > 512) throw new Error('Укажите корректный токен MAX.')
    if (scope === 'platform' && account !== 0) throw new Error('Для центрального бота account должен быть равен 0.')
    if (scope === 'organization' && (!Number.isSafeInteger(account) || account <= 0)) throw new Error('Укажите организацию.')
    const encrypted = encryptPlatformSecret(normalized)
    db.prepare(`INSERT INTO max_bots(scope,account,label,token_encrypted,created_at,updated_at)
      VALUES(?,?,?,?,?,?)
      ON CONFLICT(scope,account) DO UPDATE SET label=excluded.label,token_encrypted=excluded.token_encrypted,
      enabled=1,updated_at=excluded.updated_at`)
      .run(scope, account, label.trim().slice(0, 100), encrypted, now, now)
    return getBot(scope, account)
  }

  function getBot(scope: BotScope, account: number) {
    const row = db.prepare('SELECT id,scope,account,label,token_encrypted,bot_id,username,enabled,created_at,updated_at FROM max_bots WHERE scope=? AND account=?')
      .get(scope, account) as any
    if (!row) return null
    return {
      id: row.id, scope: row.scope, account: row.account, label: row.label,
      configured: !!row.token_encrypted, enabled: !!row.enabled,
      botId: row.bot_id, username: row.username,
      createdAt: row.created_at, updatedAt: row.updated_at,
    }
  }

  function listOrganizationBots() {
    return (db.prepare("SELECT id,account,label,bot_id,username,enabled,created_at,updated_at FROM max_bots WHERE scope='organization' ORDER BY account").all() as any[])
      .map(row => ({ id: row.id, account: row.account, label: row.label, botId: row.bot_id, username: row.username,
        enabled: !!row.enabled, createdAt: row.created_at, updatedAt: row.updated_at }))
  }

  async function checkToken(token: string) {
    const value = token.trim()
    if (!value || value.length > 512) return { ok: false as const, error: 'Токен не указан или имеет неверный формат.' }
    try {
      const response = await fetcher(API_BASE + '/me', {
        method: 'GET',
        headers: { Authorization: value, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      })
      let body: any = null
      try { body = await response.json() } catch {}
      if (!response.ok || body?.error_code || body?.error) {
        const status = Number(response.status)
        return { ok: false as const, error: status === 401 || body?.error_code === 'TOKEN_INVALID' ? 'MAX отклонил токен. Проверьте токен бота.' :
          status === 429 ? 'MAX временно ограничил запросы. Повторите проверку позже.' :
          'MAX не подтвердил подключение. Проверьте токен и доступность API.' }
      }
      const botId = body?.user_id ?? body?.id
      const username = typeof body?.username === 'string' ? body.username : ''
      if (botId === undefined || botId === null) return { ok: false as const, error: 'MAX вернул неожиданный ответ: идентификатор бота отсутствует.' }
      return { ok: true as const, botId: String(botId), username, name: typeof body?.name === 'string' ? body.name : '' }
    } catch {
      return { ok: false as const, error: 'Не удалось связаться с MAX API. Проверьте сетевое подключение сервера.' }
    }
  }

  async function verifyBot(scope: BotScope, account: number, suppliedToken?: string) {
    const row = db.prepare('SELECT token_encrypted FROM max_bots WHERE scope=? AND account=?').get(scope, account) as { token_encrypted: string } | undefined
    const token = suppliedToken?.trim() || (row ? decryptPlatformSecret(row.token_encrypted) : '')
    if (!token) return { ok: false as const, error: 'Токен MAX ещё не сохранён.' }
    const result = await checkToken(token)
    if (result.ok) {
      db.prepare('UPDATE max_bots SET bot_id=?,username=?,updated_at=? WHERE scope=? AND account=?')
        .run(result.botId, result.username, Date.now(), scope, account)
    }
    return result
  }

  function setBotEnabled(scope: BotScope, account: number, enabled: boolean) {
    const result = db.prepare('UPDATE max_bots SET enabled=?,updated_at=? WHERE scope=? AND account=?')
      .run(+enabled, Date.now(), scope, account)
    return result.changes > 0
  }

  function removeBot(scope: BotScope, account: number) {
    return db.prepare('DELETE FROM max_bots WHERE scope=? AND account=?').run(scope, account).changes > 0
  }

  function readToken(scope: BotScope, account: number) {
    const row = db.prepare('SELECT token_encrypted FROM max_bots WHERE scope=? AND account=?').get(scope, account) as { token_encrypted: string } | undefined
    return row ? decryptPlatformSecret(row.token_encrypted) : null
  }

  return { moduleEnabled, saveModule, saveBot, getBot, listOrganizationBots, checkToken, verifyBot, setBotEnabled, removeBot, readToken }
}

export function isMaxModuleEnabled() {
  const row = sql.prepare('SELECT enabled FROM max_module_settings WHERE id=1').get() as { enabled: number } | undefined
  return row ? !!row.enabled : true
}

type Audit = (event: string, detail?: string) => void

export function registerMaxRoutes(app: Express, audit: Audit) {
  const service = createMaxService(sql)
  const platformBotInput = z.object({
    enabled: z.boolean(),
    token: z.string().trim().max(512).optional().default(''),
    label: z.string().trim().max(100).optional().default('SlotGo'),
  }).strict()

  app.get('/api/admin/max', (_req, res) => {
    const platformBot = service.getBot('platform', 0)
    const platformWebhook = getMaxWebhookInfo('platform', 0)
    const organizationBots = service.listOrganizationBots().map(bot => ({
      ...bot, webhookUrl: getMaxWebhookInfo('organization', bot.account).url,
      webhookLastEventAt: getMaxWebhookInfo('organization', bot.account).lastEventAt,
    }))
    res.json({ enabled: service.moduleEnabled(),
      platformBot: platformBot ? { ...platformBot, webhookUrl: platformWebhook.url, webhookLastEventAt: platformWebhook.lastEventAt } : null,
      organizationBots, apiBase: API_BASE })
  })

  const webhookCheckInput = z.object({ scope: z.enum(['platform', 'organization']), account: z.number().int().nonnegative() }).strict()
  app.post('/api/admin/max/webhook/check', async (req, res) => {
    const parsed = webhookCheckInput.safeParse(req.body)
    if (!parsed.success || (parsed.data.scope === 'platform' && parsed.data.account !== 0) ||
      (parsed.data.scope === 'organization' && parsed.data.account <= 0)) {
      sendApiErrorResponse(res,400,{ error: 'Укажите корректного MAX-бота для проверки Webhook.' }); return
    }
    const result = await checkMaxWebhookSubscription(parsed.data.scope, parsed.data.account)
    audit('Проверена Webhook-подписка MAX', parsed.data.scope === 'platform' ? 'Центральный бот SlotGo' : 'Организация № ' + parsed.data.account)
    res.json(result)
  })
  app.post('/api/admin/max/webhook/repair', async (req, res) => {
    const parsed = webhookCheckInput.safeParse(req.body)
    if (!parsed.success || (parsed.data.scope === 'platform' && parsed.data.account !== 0) ||
      (parsed.data.scope === 'organization' && parsed.data.account <= 0)) {
      sendApiErrorResponse(res,400,{ error: 'Укажите корректного MAX-бота для восстановления Webhook.' }); return
    }
    const subscribed = await ensureMaxWebhook(parsed.data.scope, parsed.data.account)
    if (!subscribed.ok) { sendApiErrorResponse(res,502,{ ok: false, webhook: subscribed, subscription: null }); return }
    const subscription = await checkMaxWebhookSubscription(parsed.data.scope, parsed.data.account)
    audit('Восстановлена Webhook-подписка MAX', parsed.data.scope === 'platform' ? 'Центральный бот SlotGo' : 'Организация № ' + parsed.data.account)
    res.json({ ok: true, webhook: subscribed, subscription })
  })

  app.post('/api/admin/max/module', async (req, res) => {
    const parsed = z.object({ enabled: z.boolean() }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Укажите состояние модуля MAX.' }); return }
    const result = service.saveModule(parsed.data.enabled)
    const webhookResults = parsed.data.enabled ? await Promise.all([ensureMaxWebhook('platform',0), ...service.listOrganizationBots().filter(bot=>bot.enabled).map(bot=>ensureMaxWebhook('organization',bot.account))]) : await Promise.all([removeMaxWebhook('platform',0), ...service.listOrganizationBots().map(bot=>removeMaxWebhook('organization',bot.account))])
    audit(parsed.data.enabled ? 'Включён модуль MAX' : 'Полностью отключён модуль MAX',
      parsed.data.enabled ? 'Новые операции MAX разрешены.' : 'Новые отправки MAX заблокированы; токены и история настроек сохранены.')
    res.json({ ok: true, ...result, webhookResults })
  })

  app.post('/api/admin/max/platform-bot', async (req, res) => {
    const parsed = platformBotInput.safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Проверьте параметры центрального бота MAX.' }); return }
    const existing = service.getBot('platform', 0)
    if (parsed.data.token) {
      const checked = await service.checkToken(parsed.data.token)
      if (!checked.ok) { sendApiErrorResponse(res,400,{ error: checked.error }); return }
      service.saveBot('platform', 0, parsed.data.token, parsed.data.label)
      sql.prepare('UPDATE max_bots SET bot_id=?,username=?,updated_at=? WHERE scope=? AND account=?').run(checked.botId, checked.username, Date.now(), 'platform', 0)
    } else if (parsed.data.enabled && !existing) { sendApiErrorResponse(res,400,{ error: 'Для первого подключения укажите токен бота.' }); return }
    else if (existing) sql.prepare('UPDATE max_bots SET label=?,updated_at=? WHERE scope=? AND account=?').run(parsed.data.label, Date.now(), 'platform', 0)
    if (service.getBot('platform', 0)) service.setBotEnabled('platform', 0, parsed.data.enabled)
    const webhook = service.getBot('platform', 0) ? (parsed.data.enabled ? await ensureMaxWebhook('platform', 0) : await removeMaxWebhook('platform', 0)) : null
    audit(parsed.data.enabled ? 'Сохранены настройки центрального бота MAX' : 'Отключён центральный бот MAX')
    res.json({ ok: true, platformBot: service.getBot('platform', 0), webhook })
  })

  app.post('/api/admin/max/platform-bot/test', async (req, res) => {
    const parsed = z.object({ token: z.string().trim().max(512).optional() }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Некорректный токен MAX.' }); return }
    const result = await service.verifyBot('platform', 0, parsed.data.token)
    if (!result.ok) { sendApiErrorResponse(res,400,{ ok: false, error: result.error }); return }
    audit('Проверено подключение центрального бота MAX', 'MAX подтвердил доступность бота.')
    res.json({ ok: true, botId: result.botId, username: result.username, name: result.name })
  })

  app.post('/api/admin/max/organization-bots', async (req, res) => {
    const parsed = z.object({ account: z.number().int().positive(), label: z.string().trim().max(100).optional().default(''),
      token: z.string().trim().min(1).max(512), enabled: z.boolean().optional().default(true) }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Укажите организацию и токен собственного бота MAX.' }); return }
    const checked = await service.checkToken(parsed.data.token)
    if (!checked.ok) { sendApiErrorResponse(res,400,{ error: checked.error }); return }
    service.saveBot('organization', parsed.data.account, parsed.data.token, parsed.data.label)
    sql.prepare('UPDATE max_bots SET bot_id=?,username=?,updated_at=? WHERE scope=? AND account=?').run(checked.botId, checked.username, Date.now(), 'organization', parsed.data.account)
    service.setBotEnabled('organization', parsed.data.account, parsed.data.enabled)
    const webhook = parsed.data.enabled ? await ensureMaxWebhook('organization', parsed.data.account) : null
    audit('Подключён собственный бот MAX организации', 'Организация № ' + parsed.data.account)
    res.json({ ok: true, bot: service.getBot('organization', parsed.data.account), webhook })
  })

  app.post('/api/admin/max/organization-bots/status', async (req, res) => {
    const parsed = z.object({ account: z.number().int().positive(), enabled: z.boolean() }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Укажите организацию и состояние подключения.' }); return }
    const changed = service.setBotEnabled('organization', parsed.data.account, parsed.data.enabled)
    const webhook = changed ? (parsed.data.enabled ? await ensureMaxWebhook('organization', parsed.data.account) : await removeMaxWebhook('organization', parsed.data.account)) : null
    if (changed) audit(parsed.data.enabled ? 'Включён собственный бот MAX организации' : 'Отключён собственный бот MAX организации',
      'Организация № ' + parsed.data.account)
    res.json({ ok: true, changed, webhook })
  })

  app.post('/api/admin/max/organization-bots/remove', async (req, res) => {
    const parsed = z.object({ account: z.number().int().positive() }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Укажите организацию.' }); return }
    const unsubscribed = await removeMaxWebhook('organization', parsed.data.account)
    if (!unsubscribed.ok) { sendApiErrorResponse(res,502,{ error: unsubscribed.error }); return }
    const removed = service.removeBot('organization', parsed.data.account)
    if (removed) audit('Удалён собственный бот MAX организации', 'Организация № ' + parsed.data.account)
    res.json({ ok: true, removed })
  })

  registerMaxDeliveryRoutes(app)

  return service
}


/** Owner-scoped MAX bot management. Register only after the /api/private session middleware. */
export function registerMaxOwnerRoutes(app: Express, audit: Audit) {
  const service = createMaxService(sql)
  registerMaxLinkRoute(app)
  const input = z.object({
    enabled: z.boolean(),
    token: z.string().trim().max(512).optional().default(''),
    label: z.string().trim().max(100).optional().default(''),
  }).strict()

  app.get('/api/private/max', (_req, res) => {
    const account = Number(res.locals.id)
    res.json({ moduleEnabled: service.moduleEnabled(), bot: service.getBot('organization', account) })
  })

  app.post('/api/private/max/test', async (req, res) => {
    const parsed = z.object({ token: z.string().trim().min(1).max(512) }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Укажите токен собственного MAX-бота.' }); return }
    const result = await service.checkToken(parsed.data.token)
    if (!result.ok) { sendApiErrorResponse(res,400,{ ok: false, error: result.error }); return }
    res.json({ ok: true, botId: result.botId, username: result.username, name: result.name })
  })

  app.post('/api/private/max', async (req, res) => {
    const parsed = input.safeParse(req.body)
    if (!parsed.success) { sendApiErrorResponse(res,400,{ error: 'Проверьте параметры подключения MAX.' }); return }
    const account = Number(res.locals.id)
    const existing = service.getBot('organization', account)
    if (parsed.data.token) {
      const checked = await service.checkToken(parsed.data.token)
      if (!checked.ok) { sendApiErrorResponse(res,400,{ error: checked.error }); return }
      service.saveBot('organization', account, parsed.data.token, parsed.data.label)
      sql.prepare('UPDATE max_bots SET bot_id=?,username=?,updated_at=? WHERE scope=? AND account=?')
        .run(checked.botId, checked.username, Date.now(), 'organization', account)
    } else if (!existing) {
      sendApiErrorResponse(res,400,{ error: 'Для первого подключения укажите токен MAX.' }); return
    } else {
      sql.prepare('UPDATE max_bots SET label=?,updated_at=? WHERE scope=? AND account=?').run(parsed.data.label, Date.now(), 'organization', account)
    }
    service.setBotEnabled('organization', account, parsed.data.enabled)
    const webhook = parsed.data.enabled ? await ensureMaxWebhook('organization', account) : await removeMaxWebhook('organization', account)
    audit(parsed.data.enabled ? 'Сохранены настройки собственного MAX-бота' : 'Отключён собственный MAX-бот',
      'Организация № ' + account)
    res.json({ ok: true, bot: service.getBot('organization', account), moduleEnabled: service.moduleEnabled(), webhook })
  })

  app.post('/api/private/max/remove', async (_req, res) => {
    const account = Number(res.locals.id)
    const unsubscribed = await removeMaxWebhook('organization', account)
    if (!unsubscribed.ok) { sendApiErrorResponse(res,502,{ error: unsubscribed.error }); return }
    const removed = service.removeBot('organization', account)
    if (removed) audit('Удалён собственный MAX-бот', 'Организация № ' + account)
    res.json({ ok: true, removed })
  })
}
