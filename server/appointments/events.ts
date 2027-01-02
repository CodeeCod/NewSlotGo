import type Database from 'better-sqlite3'

type Db = InstanceType<typeof Database>
export interface AppointmentDeliveryJob {
  id: number
  event_id: string
  channel: string
  recipient_key: string
  payload: string
  attempts: number
}

export type AppointmentDelivery = (job: AppointmentDeliveryJob) => Promise<void>

export function createAppointmentEventDispatcher(db: Db, deliver: AppointmentDelivery, options: {
  maxAttempts?: number; leaseMs?: number; now?: () => number
} = {}) {
  const maxAttempts = options.maxAttempts ?? 8
  const leaseMs = options.leaseMs ?? 60_000
  const now = options.now ?? Date.now
  let draining = false

  async function processOne(): Promise<'sent' | 'retry' | 'dead' | 'empty' | 'busy'> {
    if (draining) return 'busy'
    draining = true
    let job: AppointmentDeliveryJob | undefined
    let leaseUntil: number | undefined
    try {
      const timestamp = now()
      const claimed = db.transaction(() => {
        const row = db.prepare(`SELECT id,event_id,channel,recipient_key,payload,attempts
          FROM appointment_delivery_outbox
          WHERE (status='pending' AND next_attempt<=?) OR (status='processing' AND locked_until<=?)
          ORDER BY id LIMIT 1`).get(timestamp, timestamp) as AppointmentDeliveryJob | undefined
        if (!row) return undefined
        const nextLease = timestamp + leaseMs
        const result = db.prepare(`UPDATE appointment_delivery_outbox
          SET status='processing',locked_until=? WHERE id=? AND
          ((status='pending' AND next_attempt<=?) OR (status='processing' AND locked_until<=?))`)
          .run(nextLease, row.id, timestamp, timestamp)
        return result.changes === 1 ? { row, leaseUntil: nextLease } : undefined
      }).immediate()
      if (!claimed) return 'empty'
      job = claimed.row
      leaseUntil = claimed.leaseUntil
      await deliver(job)
      const marked = db.prepare("UPDATE appointment_delivery_outbox SET status='sent',locked_until=NULL,last_error=NULL WHERE id=? AND status='processing' AND locked_until=?")
        .run(job.id, leaseUntil)
      // A newer worker reclaimed an expired lease. A stale worker must never
      // overwrite the newer worker's state, even if its provider call completed.
      return marked.changes === 1 ? 'sent' : 'busy'
    } catch (error) {
      if (!job || leaseUntil === undefined) return 'empty'
      const attempts = job.attempts + 1
      const dead = attempts >= maxAttempts
      const delay = Math.min(6 * 60 * 60_000, 30_000 * 2 ** Math.min(attempts - 1, 10))
      const message = error instanceof Error ? error.message.slice(0, 300) : 'Delivery failed'
      const updated = db.prepare(`UPDATE appointment_delivery_outbox
        SET status=?,attempts=?,next_attempt=?,locked_until=NULL,last_error=? WHERE id=? AND status='processing' AND locked_until=?`)
        .run(dead ? 'dead' : 'pending', attempts, now() + delay, message, job.id, leaseUntil)
      return updated.changes === 1 ? (dead ? 'dead' : 'retry') : 'busy'
    } finally {
      draining = false
    }
  }

  async function drain(limit = 50): Promise<number> {
    let processed = 0
    while (processed < limit) {
      const result = await processOne()
      if (result !== 'sent') break
      processed++
    }
    return processed
  }

  return { processOne, drain }
}
