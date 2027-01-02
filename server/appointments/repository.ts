import { randomUUID } from 'node:crypto'
import type { AppointmentDatabase, AppointmentEvent, AppointmentSnapshot } from './types'

const initializedDatabases = new WeakSet<object>()

export class AppointmentRepository {
  constructor(private readonly db: AppointmentDatabase) {
    if (initializedDatabases.has(db)) return
    db.exec(`
      CREATE TABLE IF NOT EXISTS appointment_events (
        event_id TEXT PRIMARY KEY, event_type TEXT NOT NULL, account_id INTEGER NOT NULL,
        appointment_id INTEGER NOT NULL, appointment_version INTEGER NOT NULL,
        source TEXT NOT NULL, actor_role TEXT NOT NULL, occurred_at INTEGER NOT NULL,
        payload TEXT NOT NULL, correlation_id TEXT
      );
      CREATE INDEX IF NOT EXISTS appointment_events_aggregate
        ON appointment_events(account_id, appointment_id, appointment_version);
      CREATE TABLE IF NOT EXISTS appointment_operation_results (
        account_id INTEGER NOT NULL, operation_id TEXT NOT NULL, request_hash TEXT NOT NULL,
        response TEXT NOT NULL, created_at INTEGER NOT NULL,
        PRIMARY KEY(account_id, operation_id)
      );
      CREATE TABLE IF NOT EXISTS appointment_delivery_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL,
        channel TEXT NOT NULL, recipient_key TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL DEFAULT 0,
        locked_until INTEGER, last_error TEXT, created_at INTEGER NOT NULL,
        UNIQUE(event_id, channel, recipient_key),
        FOREIGN KEY(event_id) REFERENCES appointment_events(event_id)
      );
      CREATE INDEX IF NOT EXISTS appointment_delivery_due
        ON appointment_delivery_outbox(status, next_attempt, locked_until, id);
    `)
    const columns = db.prepare('PRAGMA table_info(appointments)').all() as Array<{ name: string }>
    if (!columns.some(column => column.name === 'version')) {
      db.exec('ALTER TABLE appointments ADD COLUMN version INTEGER NOT NULL DEFAULT 1')
    }
    db.exec('CREATE INDEX IF NOT EXISTS appointments_account_id_idx ON appointments(account,id)')
    initializedDatabases.add(db)
  }

  get(accountId: number, appointmentId: number): AppointmentSnapshot | null {
    const row = this.db.prepare('SELECT id,account,details,version FROM appointments WHERE account=? AND id=?')
      .get(accountId, appointmentId) as { id: number; account: number; details: string; version: number } | undefined
    if (!row) return null
    try {
      const details: unknown = JSON.parse(row.details)
      if (!details || typeof details !== 'object' || Array.isArray(details)) return null
      return { id: row.id, accountId: row.account, version: row.version, details: details as Record<string, unknown> }
    } catch { return null }
  }

  insert(accountId: number, details: Record<string, unknown>): AppointmentSnapshot {
    const id = Number(this.db.prepare('INSERT INTO appointments(account,details,version) VALUES(?,?,1)')
      .run(accountId, JSON.stringify(details)).lastInsertRowid)
    return { id, accountId, version: 1, details }
  }

  update(snapshot: AppointmentSnapshot, details: Record<string, unknown>): AppointmentSnapshot | null {
    const result = this.db.prepare('UPDATE appointments SET details=?,version=version+1 WHERE account=? AND id=? AND version=?')
      .run(JSON.stringify(details), snapshot.accountId, snapshot.id, snapshot.version)
    return result.changes === 1
      ? { id: snapshot.id, accountId: snapshot.accountId, version: snapshot.version + 1, details }
      : null
  }

  replaceDetails(snapshot: AppointmentSnapshot, details: Record<string, unknown>): boolean {
    return this.db.prepare('UPDATE appointments SET details=? WHERE account=? AND id=? AND version=?')
      .run(JSON.stringify(details), snapshot.accountId, snapshot.id, snapshot.version).changes === 1
  }

  delete(snapshot: AppointmentSnapshot): boolean {
    return this.db.prepare('DELETE FROM appointments WHERE account=? AND id=? AND version=?')
      .run(snapshot.accountId, snapshot.id, snapshot.version).changes === 1
  }

  saveEvent(event: Omit<AppointmentEvent, 'eventId'>): AppointmentEvent {
    const full: AppointmentEvent = { ...event, eventId: randomUUID() }
    this.db.prepare(`INSERT INTO appointment_events
      (event_id,event_type,account_id,appointment_id,appointment_version,source,actor_role,occurred_at,payload,correlation_id)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(full.eventId, full.eventType, full.accountId, full.appointmentId,
        full.appointmentVersion, full.source, full.actorRole, full.occurredAt, JSON.stringify(full), full.correlationId ?? null)
    return full
  }

  enqueue(eventId: string, channel: string, recipientKey: string, payload: unknown, now: number): void {
    this.db.prepare(`INSERT OR IGNORE INTO appointment_delivery_outbox
      (event_id,channel,recipient_key,payload,next_attempt,created_at) VALUES(?,?,?,?,?,?)`)
      .run(eventId, channel, recipientKey, JSON.stringify(payload), now, now)
  }

  saveOperation(accountId: number, operationId: string, requestHash: string, response: unknown, now: number): void {
    this.db.prepare('INSERT INTO appointment_operation_results(account_id,operation_id,request_hash,response,created_at) VALUES(?,?,?,?,?)')
      .run(accountId, operationId, requestHash, JSON.stringify(response), now)
  }

  getOperation(accountId: number, operationId: string): { requestHash: string; response: string } | null {
    const row = this.db.prepare('SELECT request_hash AS requestHash,response FROM appointment_operation_results WHERE account_id=? AND operation_id=?')
      .get(accountId, operationId) as { requestHash: string; response: string } | undefined
    return row ?? null
  }
}
