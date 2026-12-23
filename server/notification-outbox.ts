import type Database from 'better-sqlite3'

export type NotificationEvent = 'register' | 'created' | 'changed' | 'cancelled'
export type OutboxMessage = {
  id: number
  event: NotificationEvent
  account: number
  detail: string
  attempts: number
  next_attempt: number
  created: number
  failed: number
}

type Delivery = (message: OutboxMessage, company: string) => Promise<void>
type Logger = (event: string, detail?: string) => void

export function createNotificationOutbox(
  db: InstanceType<typeof Database>,
  deliver: Delivery,
  record: Logger = () => {},
  options: { maxAttempts?: number } = {},
) {
  const maxAttempts = options.maxAttempts ?? 12
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) {
    throw new Error('maxAttempts must be an integer between 1 and 100')
  }

  db.exec(`CREATE TABLE IF NOT EXISTS notification_outbox(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event TEXT NOT NULL,
    account INTEGER NOT NULL,
    detail TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    failed INTEGER NOT NULL DEFAULT 0
  )`)
  const columns = db.prepare('PRAGMA table_info(notification_outbox)').all() as { name: string }[]
  if (!columns.some(column => column.name === 'failed')) {
    db.exec('ALTER TABLE notification_outbox ADD COLUMN failed INTEGER NOT NULL DEFAULT 0')
  }

  let draining = false

  function enqueue(event: NotificationEvent, account: number, detail = '', now = Date.now()) {
    db.prepare('INSERT INTO notification_outbox(event,account,detail,created) VALUES(?,?,?,?)')
      .run(event, account, detail, now)
  }

  async function processPending(now = Date.now()): Promise<'sent' | 'retry' | 'failed' | 'empty' | 'busy'> {
    if (draining) return 'busy'
    draining = true
    try {
      const row = db.prepare(
        'SELECT * FROM notification_outbox WHERE failed=0 AND next_attempt<=? ORDER BY id LIMIT 1',
      ).get(now) as OutboxMessage | undefined
      if (!row) return 'empty'

      const org = db.prepare('SELECT company FROM owners WHERE id=?')
        .get(row.account) as { company: string } | undefined
      if (!org) {
        db.prepare('DELETE FROM notification_outbox WHERE id=?').run(row.id)
        return 'sent'
      }

      try {
        await deliver(row, org.company)
        db.prepare('DELETE FROM notification_outbox WHERE id=?').run(row.id)
        record('Письмо принято SMTP', row.event + ' · № ' + row.account)
        return 'sent'
      } catch {
        const attempts = row.attempts + 1
        if (attempts >= maxAttempts) {
          db.prepare('UPDATE notification_outbox SET attempts=?,failed=1 WHERE id=?')
            .run(attempts, row.id)
          record('Доставка окончательно не выполнена', row.event + ' · № ' + row.account + ' · попыток ' + attempts)
          return 'failed'
        }
        const delay = Math.min(6 * 60 * 60 * 1000, 30_000 * 2 ** Math.min(attempts - 1, 10))
        db.prepare('UPDATE notification_outbox SET attempts=?,next_attempt=? WHERE id=?')
          .run(attempts, now + delay, row.id)
        record('Ошибка отправки', row.event + ' · № ' + row.account + ' · попытка ' + attempts)
        return 'retry'
      }
    } finally {
      draining = false
    }
  }

  async function drain() {
    for (;;) {
      const result = await processPending()
      if (result !== 'sent') return result
    }
  }

  /** Re-queue a terminally failed message after an operator has inspected the cause. */
  function retryFailed(id: number, now = Date.now()) {
    return db.prepare(
      'UPDATE notification_outbox SET failed=0,attempts=0,next_attempt=? WHERE id=? AND failed=1',
    ).run(now, id).changes > 0
  }

  function start(intervalMs = 5_000) {
    const timer = setInterval(() => { void drain() }, intervalMs)
    timer.unref()
    return timer
  }

  return { enqueue, processPending, drain, retryFailed, start }
}
