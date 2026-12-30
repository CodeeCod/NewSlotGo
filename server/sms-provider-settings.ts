import type { Express } from 'express'
import { z } from 'zod'
import { sql } from './storage'
import { listSmsProviders } from './sms-provider'
import { hasOption } from './plans'
import { sendApiError } from './api-error'

function canConfigureSms(account: number) {
  if (hasOption(account, 'crm') || hasOption(account, 'sms') || hasOption(account, 'smstraffic')) return true
  const green = sql.prepare("SELECT 1 AS ok FROM greensms_organization_settings WHERE account=? AND mode='organization' AND secret<>''").get(account)
  const traffic = sql.prepare("SELECT 1 AS ok FROM smstraffic_organization_settings WHERE account=? AND mode='organization' AND secret<>''").get(account)
  return !!green || !!traffic
}

sql.exec(`
  CREATE TABLE IF NOT EXISTS sms_provider_settings(
    id INTEGER PRIMARY KEY CHECK(id=1),
    provider_id TEXT NOT NULL DEFAULT 'greensms',
    updated_at INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR IGNORE INTO sms_provider_settings(id,provider_id,updated_at) VALUES(1,'greensms',0);
  CREATE TABLE IF NOT EXISTS sms_organization_provider_settings(
    account INTEGER PRIMARY KEY,
    provider_id TEXT,
    updated_at INTEGER NOT NULL
  );
`)

export function getSmsProviderId(account: number) {
  const organization = sql.prepare('SELECT provider_id FROM sms_organization_provider_settings WHERE account=?').get(account) as { provider_id: string | null } | undefined
  if (organization?.provider_id) return organization.provider_id
  const platform = sql.prepare('SELECT provider_id FROM sms_provider_settings WHERE id=1').get() as { provider_id: string } | undefined
  return platform?.provider_id || 'greensms'
}

export function registerSmsProviderSettingsRoutes(app: Express, audit: (event: string, detail?: string) => void) {
  app.get('/api/admin/sms/providers', (_req, res) => {
    const selected = sql.prepare('SELECT provider_id AS providerId,updated_at AS updatedAt FROM sms_provider_settings WHERE id=1').get() as { providerId: string; updatedAt: number }
    res.json({ providers: listSmsProviders(), ...selected })
  })
  app.post('/api/admin/sms/providers', (req, res) => {
    const parsed = z.object({ providerId: z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/) }).strict().safeParse(req.body)
    if (!parsed.success || !listSmsProviders().some(provider => provider.id === parsed.data.providerId)) {
      sendApiError(res,400,'Выберите зарегистрированный SMS-провайдер.')
      return
    }
    const now = Date.now()
    sql.prepare('INSERT INTO sms_provider_settings(id,provider_id,updated_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET provider_id=excluded.provider_id,updated_at=excluded.updated_at')
      .run(parsed.data.providerId, now)
    audit('Изменён основной SMS-провайдер SlotGo', 'Провайдер: ' + parsed.data.providerId)
    res.json({ ok: true, providerId: parsed.data.providerId, updatedAt: now })
  })
  app.get('/api/private/sms/provider', (_req, res) => {
    const account = Number(res.locals.id)
    if (!canConfigureSms(account)) { sendApiError(res,403,'Для выбора SMS-провайдера подключите SMS-опцию или собственный SMS-аккаунт.'); return }
    const row = sql.prepare('SELECT provider_id AS providerId,updated_at AS updatedAt FROM sms_organization_provider_settings WHERE account=?').get(account) as { providerId: string | null; updatedAt: number } | undefined
    res.json({ providers: listSmsProviders(), providerId: getSmsProviderId(account), override: row?.providerId ?? null, updatedAt: row?.updatedAt ?? 0 })
  })
  app.put('/api/private/sms/provider', (req, res) => {
    const parsed = z.object({ providerId: z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/).nullable() }).strict().safeParse(req.body)
    if (!parsed.success || (parsed.data.providerId !== null && !listSmsProviders().some(provider => provider.id === parsed.data.providerId))) {
      sendApiError(res,400,'Выберите зарегистрированный SMS-провайдер или платформенный вариант.')
      return
    }
    const account = Number(res.locals.id), now = Date.now()
    if (!canConfigureSms(account)) { res.status(403).send('Для выбора SMS-провайдера подключите SMS-опцию или собственный SMS-аккаунт.'); return }
    if (parsed.data.providerId === null) {
      sql.prepare('DELETE FROM sms_organization_provider_settings WHERE account=?').run(account)
    } else {
      sql.prepare('INSERT INTO sms_organization_provider_settings(account,provider_id,updated_at) VALUES(?,?,?) ON CONFLICT(account) DO UPDATE SET provider_id=excluded.provider_id,updated_at=excluded.updated_at')
        .run(account, parsed.data.providerId, now)
    }
    res.json({ ok: true, providerId: getSmsProviderId(account), override: parsed.data.providerId, updatedAt: now })
  })
}
