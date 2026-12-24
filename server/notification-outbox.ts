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
}

type Delivery = (message: OutboxMessage, company: string) => Promise<void>
type Logger = (event: string, detail?: string) => void

export function createNotificationOutbox(
  db: InstanceType<typeof Database>,
  deliver: Delivery,
  record: Logger = () => {},
) {
  db.exec(`CREATE TABLE IF NOT EXISTS notification_outbox(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event TEXT NOT NULL,
    account INTEGER NOT NULL,
    detail TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL
  )`)

  let draining = false
  let drainPromise: Promise<'sent' | 'retry' | 'empty' | 'busy'> | null = null
  let drainRequested = false

  function enqueue(event: NotificationEvent, account: number, detail = '', now = Date.now()) {
    db.prepare('INSERT INTO notification_outbox(event,account,detail,created) VALUES(?,?,?,?)')
      .run(event, account, detail, now)
  }

  async function processPending(now = Date.now()): Promise<'sent' | 'retry' | 'empty' | 'busy'> {
    if (draining) return 'busy'
    draining = true
    try {
      const row = db.prepare(
        'SELECT * FROM notification_outbox WHERE next_attempt<=? ORDER BY id LIMIT 1',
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
        record('Письмо принято почтовым провайдером', row.event + ' · № ' + row.account)
        return 'sent'
      } catch {
        const attempts = row.attempts + 1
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

  async function drain(): Promise<'sent' | 'retry' | 'empty' | 'busy'> {
    if (drainPromise) {
      drainRequested = true
      return drainPromise
    }
    drainPromise = (async () => {
      let finalResult: 'sent' | 'retry' | 'empty' | 'busy' = 'empty'
      do {
        drainRequested = false
        for (;;) {
          finalResult = await processPending()
          if (finalResult !== 'sent') break
        }
      } while (drainRequested)
      return finalResult
    })()
    try {
      return await drainPromise
    } finally {
      drainPromise = null
      if (drainRequested) {
        drainRequested = false
        queueMicrotask(() => { void drain() })
      }
    }
  }

  function start(intervalMs = 5_000) {
    const timer = setInterval(() => { void drain() }, intervalMs)
    timer.unref()
    return timer
  }

  return { enqueue, processPending, drain, start }
}
