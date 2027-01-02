import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createNotificationOutbox } from '../server/notification-outbox'

async function withDatabase(run: (path: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'newslotgo-outbox-'))
  const path = join(directory, 'outbox.sqlite')
  try {
    await run(path)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function setup(db: Database.Database) {
  db.exec('CREATE TABLE owners(id INTEGER PRIMARY KEY, company TEXT NOT NULL)')
  db.prepare('INSERT INTO owners(id,company) VALUES(?,?)').run(7, 'Тестовая организация')
}

test('queued notifications survive database close and process restart', async () => {
  await withDatabase(async (path) => {
    const firstProcessDb = new Database(path)
    setup(firstProcessDb)
    const firstOutbox = createNotificationOutbox(firstProcessDb, async () => {
      throw new Error('delivery is intentionally unavailable')
    })
    firstOutbox.enqueue('created', 7, 'Новая запись', 1_000)
    assert.equal((firstProcessDb.prepare('SELECT count(*) AS count FROM notification_outbox').get() as { count: number }).count, 1)
    firstProcessDb.close()

    const delivered: string[] = []
    const restartedDb = new Database(path)
    const restartedOutbox = createNotificationOutbox(restartedDb, async (message, company) => {
      delivered.push(message.detail + ' · ' + company)
    })
    assert.equal(await restartedOutbox.processPending(2_000), 'sent')
    assert.deepEqual(delivered, ['Новая запись · Тестовая организация'])
    assert.equal((restartedDb.prepare('SELECT count(*) AS count FROM notification_outbox').get() as { count: number }).count, 0)
    restartedDb.close()
  })
})

test('SMTP failure retains the message with backoff and retries it after restart', async () => {
  await withDatabase(async (path) => {
    const firstDb = new Database(path)
    setup(firstDb)
    let calls = 0
    const failingOutbox = createNotificationOutbox(firstDb, async () => {
      calls++
      throw new Error('SMTP unavailable')
    })
    failingOutbox.enqueue('changed', 7, 'Перенос записи', 10_000)

    assert.equal(await failingOutbox.processPending(10_000), 'retry')
    const delayed = firstDb.prepare(
      'SELECT attempts,next_attempt FROM notification_outbox',
    ).get() as { attempts: number; next_attempt: number }
    assert.equal(delayed.attempts, 1)
    assert.equal(delayed.next_attempt, 40_000)
    assert.equal(await failingOutbox.processPending(39_999), 'empty')
    assert.equal(calls, 1)
    firstDb.close()

    const restartedDb = new Database(path)
    const recoveredOutbox = createNotificationOutbox(restartedDb, async () => {
      calls++
    })
    assert.equal(await recoveredOutbox.processPending(40_000), 'sent')
    assert.equal(calls, 2)
    assert.equal((restartedDb.prepare('SELECT count(*) AS count FROM notification_outbox').get() as { count: number }).count, 0)
    restartedDb.close()
  })
})

test('notification enqueue deduplicates retries using the appointment event id', async () => {
  const db = new Database(':memory:')
  setup(db)
  const outbox = createNotificationOutbox(db, async () => {})
  outbox.enqueue('created', 7, 'Новая запись', 10_000, 'appointment:event-123')
  outbox.enqueue('created', 7, 'Новая запись', 10_001, 'appointment:event-123')
  assert.equal((db.prepare('SELECT count(*) AS count FROM notification_outbox').get() as { count: number }).count, 1)
  assert.equal((db.prepare('SELECT dedupe_key FROM notification_outbox').get() as { dedupe_key: string }).dedupe_key, 'appointment:event-123')
  assert.equal(await outbox.processPending(10_001), 'sent')
  outbox.enqueue('created', 7, 'Новая запись', 10_002, 'appointment:event-123')
  assert.equal((db.prepare('SELECT count(*) AS count FROM notification_outbox').get() as { count: number }).count, 0)
  assert.equal((db.prepare('SELECT count(*) AS count FROM notification_outbox_dedupe').get() as { count: number }).count, 1)
  db.close()
})
