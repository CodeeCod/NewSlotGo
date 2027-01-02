import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPushOutboxDispatcher } from '../server/push-outbox'

test('Push appointment notification retries from durable outbox after database restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-push-restart-'))
  const path = join(directory, 'push.sqlite')
  let db: Database.Database | undefined
  try {
    db = new Database(path)
    db.exec(`
      CREATE TABLE push_subscriptions(
        id INTEGER PRIMARY KEY,account INTEGER NOT NULL,endpoint TEXT NOT NULL,p256dh TEXT NOT NULL,auth TEXT NOT NULL
      );
      CREATE TABLE push_outbox(
        id INTEGER PRIMARY KEY,subscription INTEGER NOT NULL,payload TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL
      );
      INSERT INTO push_subscriptions VALUES(1,7,'https://push.example.test/subscription','public-key','auth-key');
      INSERT INTO push_outbox VALUES(41,1,'{"title":"Новая запись","url":"/?id=91"}',0,0,1000);
    `)

    const firstStatuses: string[] = []
    const firstWorker = createPushOutboxDispatcher(
      db,
      async () => { throw new Error('provider temporarily unavailable') },
      () => true,
      (_row, status, attempt, reason) => firstStatuses.push([status, attempt, reason].join(':')),
      () => 1_000,
    )
    await firstWorker.drain()
    const retry = db.prepare('SELECT attempts,next_attempt FROM push_outbox WHERE id=41').get() as
      { attempts: number; next_attempt: number }
    assert.equal(retry.attempts, 1)
    assert.equal(retry.next_attempt, 31_000)
    assert.deepEqual(firstStatuses, [])
    db.close()
    db = undefined

    db = new Database(path)
    const delivered: Array<{ endpoint: string; payload: any }> = []
    const recoveredStatuses: string[] = []
    const restartedWorker = createPushOutboxDispatcher(
      db,
      async (subscription, payload) => {
        delivered.push({ endpoint: subscription.endpoint, payload })
        return true
      },
      () => true,
      (_row, status, attempt) => recoveredStatuses.push(status + ':' + attempt),
      () => 31_000,
    )
    await restartedWorker.drain()

    assert.equal(delivered.length, 1)
    assert.equal(delivered[0].endpoint, 'https://push.example.test/subscription')
    assert.deepEqual(delivered[0].payload, { title: 'Новая запись', url: '/?id=91' })
    assert.deepEqual(recoveredStatuses, ['accepted:2'])
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM push_outbox').get() as { count: number }).count, 0)
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM push_subscriptions').get() as { count: number }).count, 1)
  } finally {
    if (db?.open) db.close()
    await rm(directory, { recursive: true, force: true })
  }
})
