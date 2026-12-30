import type { Express } from 'express'
import { z } from 'zod'
import { sql } from './storage'
import { encryptPlatformSecret, decryptPlatformSecret } from './secret-storage'
import { hasOption } from './plans'
import { checkSmsTrafficAccount, sendSmsTrafficMessage } from './smstraffic-api'
import { registerSmsProvider } from './sms-provider'
import { sendApiError } from './api-error'

type Scope = 'platform' | 'organization'
type Settings = { enabled: boolean; sender: string; secret: string; updatedAt: number }
sql.exec(`
  CREATE TABLE IF NOT EXISTS smstraffic_platform_settings(
    id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0,
    sender TEXT NOT NULL DEFAULT '', secret TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS smstraffic_organization_settings(
    account INTEGER PRIMARY KEY, mode TEXT NOT NULL DEFAULT 'platform',
    sender TEXT NOT NULL DEFAULT '', secret TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS smstraffic_outbox(
    id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, account_scope TEXT NOT NULL,
    recipient TEXT NOT NULL, provider_message_id TEXT, tracking_data TEXT NOT NULL,
    status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS smstraffic_outbox_status_idx ON smstraffic_outbox(status,created_at);
`)

function platformSettings(): Settings {
  const row = sql.prepare('SELECT enabled,sender,secret,updated_at AS updatedAt FROM smstraffic_platform_settings WHERE id=1').get() as any
  return row ? { enabled: !!row.enabled, sender: row.sender, secret: row.secret, updatedAt: Number(row.updatedAt) } : { enabled: false, sender: '', secret: '', updatedAt: 0 }
}
function organizationSettings(account: number) {
  const row = sql.prepare('SELECT mode,sender,secret,updated_at AS updatedAt FROM smstraffic_organization_settings WHERE account=?').get(account) as any
  return row || { mode: 'platform', sender: '', secret: '', updatedAt: 0 }
}
function resolveAccount(account: number) {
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
  const own = organizationSettings(account)
  return own.mode === 'organization' ? !!own.secret : own.mode === 'platform' && hasOption(account, 'smstraffic') && resolveAccount(account).available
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
    const now = Date.now()
    const trackingData = idempotencyKey.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)
    const existing = sql.prepare('SELECT provider_message_id,status FROM smstraffic_outbox WHERE account=? AND tracking_data=?').get(account, trackingData) as { provider_message_id: string | null; status: string } | undefined
    if (existing) {
      if (existing.provider_message_id && existing.status !== 'unknown') return { providerId: 'smstraffic', providerMessageId: existing.provider_message_id, status: 'accepted' as const }
      throw Object.assign(new Error('Результат предыдущей отправки SMS Traffic не подтверждён; повторная отправка запрещена.'), { httpStatus: 409 })
    }
    const inserted = sql.prepare("INSERT INTO smstraffic_outbox(account,account_scope,recipient,tracking_data,status,created_at,updated_at) VALUES(?,?,?,?,'sending',?,?)")
      .run(account, resolved.scope, recipient, trackingData, now, now)
    const rowId = Number(inserted.lastInsertRowid)
    try {
      const sent = await sendSmsTrafficMessage(resolved.apiKey, { recipient, message, sender: resolved.sender, idempotencyKey })
      sql.prepare("UPDATE smstraffic_outbox SET provider_message_id=?,status='accepted',updated_at=? WHERE id=?").run(sent.providerMessageId, Date.now(), rowId)
      return { providerId: 'smstraffic', providerMessageId: sent.providerMessageId, status: 'accepted' as const }
    } catch (error) {
      sql.prepare("UPDATE smstraffic_outbox SET status='unknown',error=?,updated_at=? WHERE id=?").run((error instanceof Error ? error.message : 'Неизвестная ошибка').slice(0, 240), Date.now(), rowId)
      throw error
    }
  },
})

export function registerSmsTrafficRoutes(app: Express, audit: (event: string, detail?: string) => void) {
  app.get('/api/admin/smstraffic/settings', (_req, res) => {
    const value = platformSettings()
    res.json({ enabled: value.enabled, sender: value.sender, configured: !!value.secret, updatedAt: value.updatedAt })
  })
  app.put('/api/admin/smstraffic/settings', async (req, res) => {
    const parsed = z.object({ enabled: z.boolean(), sender: z.string().trim().max(11).default(''), apiKey: z.string().trim().max(200).optional() }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res, 400, 'Проверьте настройки SMS Traffic.'); return }
    const previous = platformSettings()
    const apiKey = parsed.data.apiKey || (previous.secret ? decryptPlatformSecret(previous.secret) : '')
    if (parsed.data.enabled && !apiKey) { sendApiError(res, 409, 'Для включения SMS Traffic сначала укажите API Key.'); return }
    if (parsed.data.apiKey) {
      try { await checkSmsTrafficAccount(parsed.data.apiKey) }
      catch (error) { sendApiError(res, 400, error instanceof Error ? error.message : 'Не удалось проверить API Key SMS Traffic.'); return }
    }
    const now = Date.now()
    sql.prepare('INSERT INTO smstraffic_platform_settings(id,enabled,sender,secret,updated_at) VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,sender=excluded.sender,secret=excluded.secret,updated_at=excluded.updated_at')
      .run(+parsed.data.enabled, parsed.data.sender, apiKey ? encryptPlatformSecret(apiKey) : '', now)
    audit(parsed.data.enabled ? 'Включён глобальный SMS Traffic' : 'Отключён глобальный SMS Traffic', 'Настройки сохранены; собственные аккаунты организаций не затронуты.')
    res.json({ ok: true, enabled: parsed.data.enabled, configured: !!apiKey, updatedAt: now })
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
      mode: own.mode, sender: own.sender, configured: hasOwn,
      platformAvailable: platform.enabled && !!platform.secret && hasOption(account, 'smstraffic'),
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
  app.post('/api/private/smstraffic/test', async (req, res) => {
    const parsed = z.object({ phone: z.string().trim().min(8).max(22), message: z.string().trim().min(1).max(400) }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res, 400, 'Укажите номер и текст тестового SMS.'); return }
    const account = Number(res.locals.id)
    const resolved = resolveAccount(account)
    if (!resolved.available || (resolved.scope === 'platform' && !hasOption(account, 'smstraffic'))) {
      sendApiError(res, 503, 'SMS Traffic для организации не настроен или недоступен.')
      return
    }
    try {
      const sent = await sendSmsTrafficMessage(resolved.apiKey, { recipient: parsed.data.phone, message: parsed.data.message, sender: resolved.sender, idempotencyKey: 'test-' + cryptoRandomId() })
      res.json({ ok: true, providerMessageId: sent.providerMessageId, status: 'accepted' })
    } catch (error) { sendApiError(res, 502, error instanceof Error ? error.message : 'Тестовое SMS не отправлено.') }
  })
}
function cryptoRandomId() { return Math.random().toString(36).slice(2) + Date.now().toString(36) }
