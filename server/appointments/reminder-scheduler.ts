import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { AppointmentSnapshot } from './types'
import { getAppointmentReminderSchedule, moscowAppointmentTimestamp } from './reminders'

export type AppointmentReminderChannel = 'telegram' | 'max' | 'sms'
export type AppointmentReminderJobStatus = 'pending' | 'processing' | 'retry' | 'dispatched' | 'skipped' | 'failed' | 'cancelled' | 'expired'
export interface AppointmentReminderJob {
  id: number
  account_id: number
  appointment_id: number
  appointment_version: number
  channel: AppointmentReminderChannel
  event: 'reminder24h' | 'reminder2h'
  due_at: number
  latest_at: number
  payload: string
  attempts: number
  lock_token: string
}

const CHANNELS: AppointmentReminderChannel[] = ['telegram', 'max', 'sms']
const LEASE_MS = 5 * 60_000
const MAX_ATTEMPTS = 8

export function ensureAppointmentReminderScheduler(db: InstanceType<typeof Database>) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS appointment_reminder_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL,
      appointment_id INTEGER NOT NULL,
      appointment_version INTEGER NOT NULL,
      channel TEXT NOT NULL CHECK(channel IN ('telegram','max','sms')),
      event TEXT NOT NULL CHECK(event IN ('reminder24h','reminder2h')),
      due_at INTEGER NOT NULL,
      latest_at INTEGER NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER NOT NULL DEFAULT 0,
      lock_token TEXT NOT NULL DEFAULT '',
      last_error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(account_id,appointment_id,appointment_version,channel,event)
    );
    CREATE INDEX IF NOT EXISTS appointment_reminder_jobs_due
      ON appointment_reminder_jobs(channel,status,due_at,next_attempt,locked_until,id);
    CREATE INDEX IF NOT EXISTS appointment_reminder_jobs_appointment
      ON appointment_reminder_jobs(account_id,appointment_id,status);
  `)
}

/** Called inside the AppointmentService transaction: a new version supersedes old pending jobs. */
export function syncAppointmentReminderJobs(
  db: InstanceType<typeof Database>,
  snapshot: AppointmentSnapshot,
  now = Date.now(),
  previousVersion?: number,
) {
  ensureAppointmentReminderScheduler(db)
  const { accountId, id, version, details } = snapshot
  if (previousVersion !== undefined && previousVersion !== version) cancelProviderReminderOutboxes(db, accountId, id, now)
  db.prepare(`UPDATE appointment_reminder_jobs
    SET status='cancelled',locked_until=0,lock_token='',updated_at=?
    WHERE account_id=? AND appointment_id=? AND status IN ('pending','retry','processing')
      AND appointment_version<>?`).run(now, accountId, id, version)

  if (typeof details.day !== 'string' || !Number.isInteger(details.start)) return 0
  let startAt: number
  try { startAt = moscowAppointmentTimestamp(details.day, Number(details.start)) } catch { return 0 }
  const schedule = getAppointmentReminderSchedule(startAt).filter(item => item.latestAt > now)
  let inserted = 0
  for (const item of schedule) {
    for (const channel of CHANNELS) {
      inserted += db.prepare(`INSERT OR IGNORE INTO appointment_reminder_jobs
        (account_id,appointment_id,appointment_version,channel,event,due_at,latest_at,payload,next_attempt,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
          accountId,id,version,channel,item.event,item.dueAt,item.latestAt,JSON.stringify(snapshot),item.dueAt,now,now,
        ).changes
    }
  }
  return inserted
}


/** Backfills durable reminder jobs for appointments created before the scheduler rollout. */
export function reconcileAppointmentReminderJobs(db: InstanceType<typeof Database>, now = Date.now()) {
  ensureAppointmentReminderScheduler(db)
  const rows = db.prepare('SELECT id,account,version,details FROM appointments').all() as Array<{
    id: number; account: number; version?: number; details: string
  }>
  let inserted = 0
  for (const row of rows) {
    try {
      const details = JSON.parse(row.details) as Record<string, unknown>
      inserted += syncAppointmentReminderJobs(db, {
        id: row.id, accountId: row.account, version: Number(row.version) || 1, details,
      }, now)
    } catch {
      // A malformed legacy appointment must not block scheduling for other accounts.
    }
  }
  return inserted
}

export function cancelAppointmentReminderJobs(
  db: InstanceType<typeof Database>, accountId: number, appointmentId: number, now = Date.now(),
) {
  ensureAppointmentReminderScheduler(db)
  cancelProviderReminderOutboxes(db, accountId, appointmentId, now)
  return db.prepare(`UPDATE appointment_reminder_jobs
    SET status='cancelled',locked_until=0,lock_token='',updated_at=?
    WHERE account_id=? AND appointment_id=? AND status IN ('pending','retry','processing')`)
    .run(now,accountId,appointmentId).changes
}

/** Cancel provider jobs that have not crossed the provider's send boundary. */
function cancelProviderReminderOutboxes(db: InstanceType<typeof Database>, accountId: number, appointmentId: number, now: number) {
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{name:string}>).map(row=>row.name))
  if (tables.has('telegram_notification_outbox')) {
    db.prepare("DELETE FROM telegram_notification_outbox WHERE account=? AND appointment_id=? AND event IN ('reminder_24h','reminder_2h')")
      .run(accountId,appointmentId)
  }
  if (tables.has('max_notification_outbox')) {
    db.prepare("UPDATE max_notification_outbox SET status='cancelled',locked_at=0,last_error=?,next_attempt=? WHERE account=? AND event IN ('reminder_24h','reminder_2h') AND dedupe_key LIKE ? AND status IN ('pending','retry','claimed')")
      .run('Напоминание отменено: запись перенесена или отменена.',now,accountId,'reminder:'+accountId+':'+appointmentId+':%')
  }
  if (tables.has('greensms_outbox')) {
    db.prepare("UPDATE greensms_outbox SET status='cancelled',error=?,updated_at=? WHERE account=? AND event_type IN ('reminder24h','reminder2h') AND event_key LIKE ? AND status IN ('queued','budget_blocked')")
      .run('Напоминание отменено: запись перенесена или отменена.',now,accountId,'appointment-'+appointmentId+'-%')
  }
  if (tables.has('smstraffic_outbox')) {
    db.prepare("UPDATE smstraffic_outbox SET status='cancelled',error=?,updated_at=? WHERE account=? AND event_type IN ('reminder24h','reminder2h') AND source_event_key LIKE ? AND status='queued'")
      .run('Напоминание отменено: запись перенесена или отменена.',now,accountId,'appointment-'+appointmentId+'-%')
  }
}

export function ownsAppointmentReminderLease(
  db: InstanceType<typeof Database>, job: Pick<AppointmentReminderJob,'id'|'lock_token'>, now = Date.now(),
) {
  return !!db.prepare("SELECT 1 FROM appointment_reminder_jobs WHERE id=? AND status='processing' AND lock_token=? AND locked_until>? AND latest_at>?")
    .get(job.id,job.lock_token,now,now)
}

/** Atomic lease claim; expired leases are reclaimed by another worker after a crash. */
export function claimAppointmentReminderJob(
  db: InstanceType<typeof Database>,
  channel: AppointmentReminderChannel,
  now = Date.now(),
): AppointmentReminderJob | undefined {
  ensureAppointmentReminderScheduler(db)
  return db.transaction(() => {
    db.prepare(`UPDATE appointment_reminder_jobs SET status='expired',locked_until=0,lock_token='',updated_at=?
      WHERE channel=? AND status IN ('pending','retry','processing') AND latest_at<=?`).run(now,channel,now)
    const row = db.prepare(`SELECT * FROM appointment_reminder_jobs
      WHERE channel=? AND status IN ('pending','retry','processing') AND due_at<=? AND latest_at>?
        AND next_attempt<=? AND locked_until<=?
      ORDER BY due_at,id LIMIT 1`).get(channel,now,now,now,now) as AppointmentReminderJob | undefined
    if (!row) return undefined
    const lockToken = randomUUID()
    const changed = db.prepare(`UPDATE appointment_reminder_jobs
      SET status='processing',attempts=attempts+1,locked_until=?,lock_token=?,updated_at=?
      WHERE id=? AND locked_until<=? AND status IN ('pending','retry','processing')`)
      .run(now+LEASE_MS,lockToken,now,row.id,now).changes
    if (!changed) return undefined
    return { ...row, attempts: row.attempts+1, lock_token: lockToken }
  }).immediate()
}

export function finishAppointmentReminderJob(
  db: InstanceType<typeof Database>, job: Pick<AppointmentReminderJob,'id'|'lock_token'>,
  status: 'dispatched'|'skipped', now = Date.now(),
) {
  return db.prepare(`UPDATE appointment_reminder_jobs
    SET status=?,locked_until=0,lock_token='',updated_at=?
    WHERE id=? AND status='processing' AND lock_token=?`)
    .run(status,now,job.id,job.lock_token).changes === 1
}

export function retryAppointmentReminderJob(
  db: InstanceType<typeof Database>, job: Pick<AppointmentReminderJob,'id'|'lock_token'|'attempts'>,
  error: unknown, now = Date.now(),
) {
  const failed = job.attempts >= MAX_ATTEMPTS
  const delay = Math.min(60 * 60_000, 15_000 * 2 ** Math.min(job.attempts - 1, 8))
  const message = String(error instanceof Error ? error.message : error || 'Reminder dispatch failed')
    .replace(/[\r\n\t]/g,' ').slice(0,240)
  return db.prepare(`UPDATE appointment_reminder_jobs
    SET status=?,next_attempt=?,locked_until=0,lock_token='',last_error=?,updated_at=?
    WHERE id=? AND status='processing' AND lock_token=?`)
    .run(failed?'failed':'retry',now+delay,message,now,job.id,job.lock_token).changes === 1
}
