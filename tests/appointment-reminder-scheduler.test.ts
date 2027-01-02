import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import {
  cancelAppointmentReminderJobs, claimAppointmentReminderJob, ensureAppointmentReminderScheduler,
  finishAppointmentReminderJob, retryAppointmentReminderJob, syncAppointmentReminderJobs,
} from '../server/appointments/reminder-scheduler'

function fixture() {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE appointments(id INTEGER PRIMARY KEY,account INTEGER,details TEXT,version INTEGER NOT NULL DEFAULT 1)')
  ensureAppointmentReminderScheduler(db)
  const snapshot = {
    id: 41, accountId: 7, version: 1,
    details: { day: '2027-01-05', start: 600, phone: '79990000000', name: 'Client' },
  }
  return { db, snapshot }
}

test('shared reminder scheduler creates idempotent jobs for Telegram, MAX and SMS adapters', () => {
  const { db, snapshot } = fixture()
  try {
    assert.equal(syncAppointmentReminderJobs(db, snapshot, Date.UTC(2027,0,1)), 6)
    assert.equal(syncAppointmentReminderJobs(db, snapshot, Date.UTC(2027,0,1)), 0)
    const rows = db.prepare('SELECT channel,event,due_at,latest_at,status FROM appointment_reminder_jobs ORDER BY channel,event').all() as any[]
    assert.equal(rows.length, 6)
    assert.deepEqual([...new Set(rows.map(row => row.channel))].sort(), ['max','sms','telegram'])
    assert.ok(rows.every(row => row.status === 'pending' && row.latest_at > row.due_at))
  } finally { db.close() }
})

test('appointment version changes cancel stale jobs and create a fresh schedule', () => {
  const { db, snapshot } = fixture()
  try {
    syncAppointmentReminderJobs(db, snapshot, Date.UTC(2027,0,1))
    const changed = { ...snapshot, version: 2, details: { ...snapshot.details, start: 660 } }
    assert.equal(syncAppointmentReminderJobs(db, changed, Date.UTC(2027,0,1)), 6)
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM appointment_reminder_jobs WHERE appointment_version=1 AND status='cancelled'").get() as any).n, 6)
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM appointment_reminder_jobs WHERE appointment_version=2 AND status='pending'").get() as any).n, 6)
    assert.equal(cancelAppointmentReminderJobs(db, 7, 41, Date.UTC(2027,0,1)), 6)
  } finally { db.close() }
})

test('scheduler leases due work once and fences completion from an expired worker', () => {
  const { db, snapshot } = fixture()
  try {
    const now = Date.UTC(2027,0,4,8)
    syncAppointmentReminderJobs(db, snapshot, now - 60_000)
    const first = claimAppointmentReminderJob(db, 'telegram', now + 1)
    assert.ok(first)
    assert.equal(claimAppointmentReminderJob(db, 'telegram', now + 2), undefined)
    const expiredLease = { ...first!, lock_token: 'stale-worker-token' }
    assert.equal(finishAppointmentReminderJob(db, expiredLease, 'dispatched', now + 3), false)
    assert.equal(finishAppointmentReminderJob(db, first!, 'dispatched', now + 3), true)
    assert.equal((db.prepare("SELECT status FROM appointment_reminder_jobs WHERE id=?").get(first!.id) as any).status, 'dispatched')
  } finally { db.close() }
})

test('scheduler retries with backoff and expires jobs after their reminder window', () => {
  const { db, snapshot } = fixture()
  try {
    const now = Date.UTC(2027,0,4,8)
    syncAppointmentReminderJobs(db, snapshot, now - 60_000)
    const first = claimAppointmentReminderJob(db, 'max', now + 1)!
    assert.equal(retryAppointmentReminderJob(db, first, new Error('temporary provider error'), now + 2), true)
    assert.equal(claimAppointmentReminderJob(db, 'max', now + 3), undefined)
    const second = claimAppointmentReminderJob(db, 'sms', now + 1)!
    const latestAt = db.prepare('SELECT latest_at FROM appointment_reminder_jobs WHERE id=?').get(second.id) as {latest_at:number}
    assert.equal(claimAppointmentReminderJob(db, 'sms', latestAt.latest_at), undefined)
    assert.equal((db.prepare("SELECT status FROM appointment_reminder_jobs WHERE id=?").get(second.id) as any).status, 'expired')
  } finally { db.close() }
})
