import type Database from 'better-sqlite3'

type PushDelivery = (subscription: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: unknown) => Promise<boolean>
type PushStatus = 'accepted' | 'failed' | 'cancelled'
type PushRecorder = (row: any, status: PushStatus, attempt: number, reasonCode?: string) => unknown

export function createPushOutboxDispatcher(
  db: InstanceType<typeof Database>,
  deliver: PushDelivery,
  hasOption: (account: number, option: 'push') => boolean,
  record: PushRecorder = () => {},
  now: () => number = Date.now,
) {
  let busy = false

  async function drain() {
    if (busy) return
    busy = true
    try {
      const rows = db.prepare(`
        SELECT q.id,q.subscription,q.payload,q.attempts,
          s.endpoint,s.p256dh,s.auth,s.account
        FROM push_outbox q
        JOIN push_subscriptions s ON s.id=q.subscription
        WHERE q.next_attempt<=?
        ORDER BY q.id LIMIT 30
      `).all(now()) as any[]

      for (const row of rows) {
        if (!hasOption(Number(row.account), 'push')) {
          record(row, 'cancelled', Number(row.attempts || 0), 'plan_option_disabled')
          db.prepare('DELETE FROM push_outbox WHERE id=?').run(row.id)
          continue
        }
        try {
          const accepted = await deliver(
            { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
            JSON.parse(row.payload),
          )
          if (!accepted) {
            record(row, 'failed', Number(row.attempts || 0) + 1, 'subscription_expired')
            db.prepare('DELETE FROM push_outbox WHERE subscription=?').run(row.subscription)
            db.prepare('DELETE FROM push_subscriptions WHERE id=?').run(row.subscription)
          } else {
            record(row, 'accepted', Number(row.attempts || 0) + 1)
            db.prepare('DELETE FROM push_outbox WHERE id=?').run(row.id)
          }
        } catch (error) {
          const attempts = Number((db.prepare('SELECT attempts FROM push_outbox WHERE id=?').get(row.id) as any)?.attempts || 0) + 1
          const reason = error instanceof Error ? error.message.slice(0, 200) : 'Unknown delivery error'
          console.warn('[web-push] delivery failed', { attempt: attempts, reason })
          if (attempts >= 8) {
            console.error('[web-push] delivery abandoned after retries', { attempts, reason })
            record(row, 'failed', attempts, 'delivery_error')
            db.prepare('DELETE FROM push_outbox WHERE id=?').run(row.id)
          } else {
            db.prepare('UPDATE push_outbox SET attempts=?,next_attempt=? WHERE id=?')
              .run(attempts, now() + Math.min(3_600_000, 15_000 * 2 ** attempts), row.id)
          }
        }
      }
    } finally {
      busy = false
    }
  }

  return { drain }
}
