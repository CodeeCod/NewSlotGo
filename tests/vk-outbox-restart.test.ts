import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('VK appointment notification retries from durable outbox after database restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-vk-restart-'))
  const previousKeyFile = process.env.SLOTGO_KEY_FILE
  const previousDb = process.env.SLOTGO_DB
  process.env.SLOTGO_KEY_FILE = join(directory, '.slotgo-key')
  process.env.SLOTGO_DB = join(directory, 'module.sqlite')
  const path = join(directory, 'slotgo.sqlite')
  let db: Database.Database | undefined
  try {
    const { createVkService } = await import('../server/vk')
    db = new Database(path)
    db.exec(`
      CREATE TABLE owners(id INTEGER PRIMARY KEY, company TEXT);
      CREATE TABLE catalogs(account INTEGER PRIMARY KEY, items TEXT);
      CREATE TABLE members(id INTEGER, account INTEGER, profile TEXT);
      INSERT INTO owners VALUES(7, 'Тестовая организация');
      INSERT INTO catalogs VALUES(7, '[{"name":"Консультация"}]');
      INSERT INTO members VALUES(3, 7, '{"name":"Иван"}');
    `)

    let firstAttempt = 0
    const failingFetch = (async () => {
      firstAttempt++
      throw new Error('VK временно недоступен')
    }) as typeof fetch
    const firstService = createVkService(db, () => {}, failingFetch, () => true, () => true)
    firstService.saveSettings(7, {
      groupId: '123', accessToken: 'test-community-token', enabled: true,
      notifyCreated: true, notifyChanged: true, notifyCancelled: true,
    })
    db.prepare('UPDATE vk_community_settings SET linked_user_id=? WHERE account=?').run('555', 7)

    const message = 'SlotGo · Тестовая организация\\nНовая запись №91\\nДата: 2027-01-20 в 10:00 МСК\\nУслуга: Консультация\\nСотрудник: Иван'
    db.prepare('INSERT INTO vk_notification_dedupe(dedupe_key,created_at) VALUES(?,?)').run('vk:7:91:restart-test', Date.now())
    db.prepare('INSERT INTO vk_notification_outbox(account,peer_id,message,dedupe_key,created_at) VALUES(?,?,?,?,?)')
      .run(7, '555', message, 'vk:7:91:restart-test', Date.now())
    assert.equal(await firstService.processPending(Date.now()), 'retry')
    const queued = db.prepare('SELECT attempts,next_attempt,message FROM vk_notification_outbox').get() as
      { attempts: number; next_attempt: number; message: string } | undefined
    assert.equal(firstAttempt, 1)
    assert.ok(queued)
    assert.equal(queued.attempts, 1)
    assert.ok(queued.next_attempt > Date.now())
    assert.match(queued.message, /Новая запись №91/)
    db.close()
    db = undefined

    // A new SQLite connection and service instance model the application process restarting.
    db = new Database(path)
    const sent: Array<{ url: string; body: string }> = []
    const recoveredFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(input), body: String(init?.body || '') })
      return new Response(JSON.stringify({ response: 123456 }), { status: 200 })
    }) as typeof fetch
    const restartedService = createVkService(db, () => {}, recoveredFetch, () => true, () => true)

    assert.equal(await restartedService.processPending(Date.now() + 60_000), 'sent')
    assert.equal(sent.length, 1)
    assert.match(sent[0].url, /messages\.send/)
    assert.match(new URLSearchParams(sent[0].body).get('message') || '', /Новая запись №91/)
    assert.match(new URLSearchParams(sent[0].body).get('message') || '', /Новая запись №91/)
    assert.equal((db.prepare('SELECT count(*) AS count FROM vk_notification_outbox').get() as { count: number }).count, 0)
    assert.equal((db.prepare('SELECT count(*) AS count FROM vk_notification_dedupe').get() as { count: number }).count, 1)
  } finally {
    if (db?.open) db.close()
    if (previousKeyFile === undefined) delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE = previousKeyFile
    if (previousDb === undefined) delete process.env.SLOTGO_DB
    else process.env.SLOTGO_DB = previousDb
    await rm(directory, { recursive: true, force: true })
  }
})
