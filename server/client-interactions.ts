import type Database from 'better-sqlite3'
import { sql } from './storage'
import { normalizePhone } from '../shared/phone'

export type ClientInteractionChannel = 'booking' | 'sms' | 'email' | 'max' | 'telegram' | 'push' | 'payment' | 'system'
export type ClientInteractionDirection = 'inbound' | 'outbound' | 'internal'
export type ClientInteractionStatus = 'created' | 'queued' | 'accepted' | 'delivered' | 'read' | 'opened' | 'clicked' | 'complained' | 'failed' | 'cancelled' | 'unknown' | 'completed'

const clientInteractionsTableSql = `
  CREATE TABLE IF NOT EXISTS client_interactions(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account INTEGER NOT NULL,
    client_id INTEGER,
    phone TEXT NOT NULL,
    event_type TEXT NOT NULL,
    channel TEXT NOT NULL CHECK(channel IN ('booking','sms','email','max','telegram','push','payment','system')),
    direction TEXT NOT NULL CHECK(direction IN ('inbound','outbound','internal')),
    status TEXT NOT NULL CHECK(status IN ('created','queued','accepted','delivered','read','opened','clicked','complained','failed','cancelled','unknown','completed')),
    summary TEXT NOT NULL,
    provider TEXT,
    provider_event_id TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    occurred_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(account,channel,provider,provider_event_id)
  );
`
sql.exec(clientInteractionsTableSql)
const existingInteractionSchema = (sql.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='client_interactions'").get() as {sql:string}|undefined)?.sql || ''
if (!["'opened'","'clicked'","'complained'"].every(status => existingInteractionSchema.includes(status))) {
  sql.transaction(() => {
    sql.exec('DROP INDEX IF EXISTS client_interactions_client_idx; DROP INDEX IF EXISTS client_interactions_phone_idx;')
    sql.exec('ALTER TABLE client_interactions RENAME TO client_interactions_status_v1')
    sql.exec(clientInteractionsTableSql)
    sql.exec(`INSERT INTO client_interactions(id,account,client_id,phone,event_type,channel,direction,status,summary,provider,provider_event_id,metadata,occurred_at,created_at)
      SELECT id,account,client_id,phone,event_type,channel,direction,status,summary,provider,provider_event_id,metadata,occurred_at,created_at
      FROM client_interactions_status_v1`)
    sql.exec('DROP TABLE client_interactions_status_v1')
    sql.exec('CREATE INDEX client_interactions_client_idx ON client_interactions(account,client_id,occurred_at DESC,id DESC); CREATE INDEX client_interactions_phone_idx ON client_interactions(account,phone,occurred_at DESC);')
  }).immediate()
} else {
  sql.exec('CREATE INDEX IF NOT EXISTS client_interactions_client_idx ON client_interactions(account,client_id,occurred_at DESC,id DESC); CREATE INDEX IF NOT EXISTS client_interactions_phone_idx ON client_interactions(account,phone,occurred_at DESC);')
}

const allowedMetadataKeys = new Set(['appointmentId','amountMinor','currency','service','staff','branch','template','attempt','reasonCode'])
function safeMetadata(input: Record<string, unknown> = {}) {
  const output: Record<string, string | number | boolean | null> = {}
  for (const [key, value] of Object.entries(input)) {
    if (!allowedMetadataKeys.has(key)) continue
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) output[key] = value as string | number | boolean | null
    else if (typeof value === 'string') output[key] = value.slice(0, 100)
  }
  return JSON.stringify(output)
}

export function recordClientInteraction(input: {
  account: number
  phone: string
  eventType: string
  channel: ClientInteractionChannel
  direction: ClientInteractionDirection
  status: ClientInteractionStatus
  summary: string
  provider?: string | null
  providerEventId?: string | null
  occurredAt?: number
  metadata?: Record<string, unknown>
}, db: InstanceType<typeof Database> = sql) {
  const phone = normalizePhone(input.phone)
  if (!phone || !Number.isSafeInteger(input.account) || input.account <= 0) return null
  const now = Date.now()
  const clientsTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='clients'").get()
  const client = clientsTable ? db.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(input.account, phone) as { id: number } | undefined : undefined
  const result = db.prepare(`INSERT OR IGNORE INTO client_interactions
    (account,client_id,phone,event_type,channel,direction,status,summary,provider,provider_event_id,metadata,occurred_at,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(input.account, client?.id ?? null, phone, input.eventType.slice(0, 64), input.channel, input.direction,
      input.status, input.summary.slice(0, 240), input.provider?.slice(0, 40) ?? null,
      input.providerEventId?.slice(0, 200) ?? null, safeMetadata(input.metadata), input.occurredAt ?? now, now)
  return result.changes ? Number(result.lastInsertRowid) : null
}

export function listClientInteractions(account: number, clientId: number, limit = 300) {
  return sql.prepare(`SELECT id,event_type AS eventType,channel,direction,status,summary,provider,
    metadata,occurred_at AS occurredAt FROM client_interactions
    WHERE account=? AND client_id=? AND channel<>'payment' ORDER BY occurred_at DESC,id DESC LIMIT ?`)
    .all(account, clientId, Math.max(1, Math.min(500, limit)))
    .map((row: any) => ({ ...row, metadata: JSON.parse(row.metadata || '{}') }))
}
