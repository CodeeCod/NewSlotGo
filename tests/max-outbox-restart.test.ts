import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('MAX appointment notification retries from durable outbox after database restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-max-restart-'))
  const previousKeyFile = process.env.SLOTGO_KEY_FILE
  const previousDb = process.env.SLOTGO_DB
  process.env.SLOTGO_KEY_FILE = join(directory, '.slotgo-key')
  process.env.SLOTGO_DB = join(directory, 'module.sqlite')
  const path = join(directory, 'slotgo.sqlite')
  let db: Database.Database | undefined
  try {
    const { createMaxService } = await import('../server/max')
    const { createMaxDelivery } = await import('../server/max-delivery')
    db = new Database(path)
    db.exec(`
      CREATE TABLE owners(id INTEGER PRIMARY KEY, company TEXT);
      CREATE TABLE catalogs(account INTEGER PRIMARY KEY, items TEXT);
      INSERT INTO owners VALUES(7, 'Тестовая организация');
      INSERT INTO catalogs VALUES(7, '[{"name":"Консультация"}]');
    `)
    const bots = createMaxService(db)
    const bot = bots.saveBot('organization', 7, 'test-max-token', 'Test bot')
    const firstDelivery = createMaxDelivery(db, async () =>
      new Response(JSON.stringify({ error: 'rate limited' }), { status: 429 }),
    )
    db.prepare(`INSERT INTO max_user_links(
      bot_id,account,role,ref,user_id,chat_id,consent_at,created_at,updated_at
    ) VALUES(?,7,'owner','owner','555','555',1,1,1)`).run(bot.id)

    assert.equal(firstDelivery.queueAppointment(7, {
      id: 91, phone: '+79990000000', staff: 3, service: 0, day: '2027-01-20', start: 600,
    }, 'created'), 1)
    await firstDelivery.drain()
    const failed = db.prepare('SELECT status,attempts,last_error FROM max_notification_outbox').get() as
      { status: string; attempts: number; last_error: string }
    assert.equal(failed.status, 'retry')
    assert.equal(failed.attempts, 1)
    assert.match(failed.last_error, /HTTP 429/)
    // Advance the retry clock without waiting for the production backoff interval.
    db.prepare('UPDATE max_notification_outbox SET next_attempt=0').run()
    // Simulate process death at each side of the send boundary.
    const add = db.prepare(`INSERT INTO max_notification_outbox(bot_id,account,event,recipient_user_id,payload,dedupe_key,status,locked_at,created_at)
      VALUES(?,7,'changed','556','{}',?,?,1,1)`)
    add.run(bot.id,'interrupted','sending')
    add.run(bot.id,'preflight','claimed')
    db.close()
    db = undefined

    db = new Database(path)
    createMaxService(db)
    const sent: Array<{ url: string; body: string }> = []
    const restartedDelivery = createMaxDelivery(db, async (input, init) => {
      sent.push({ url: String(input), body: String(init?.body || '') })
      return new Response(JSON.stringify({ success: true }), { status: 200 })
    })

    await restartedDelivery.drain()
    assert.equal(sent.length, 2)
    assert.equal((db.prepare("SELECT status FROM max_notification_outbox WHERE dedupe_key='interrupted'").get() as any).status,'unknown')
    assert.equal((db.prepare("SELECT status FROM max_notification_outbox WHERE dedupe_key='preflight'").get() as any).status,'sent')
    assert.match(sent[0].url, /messages\?user_id=555/)
    assert.match(JSON.parse(sent[0].body).text, /запись создана/)
    const row = db.prepare('SELECT status,attempts,sent_at FROM max_notification_outbox ORDER BY id LIMIT 1').get() as
      { status: string; attempts: number; sent_at: number | null }
    assert.equal(row.status, 'sent')
    assert.equal(row.attempts, 2)
    assert.ok(row.sent_at)
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM max_delivery_logs WHERE status='sent'").get() as { count: number }).count, 2)
    for (const status of [503,408,200,403,0]) {
      const key='ambiguous-'+status
      addAfterRestart(key)
      let calls=0
      const worker=createMaxDelivery(db,async()=>{
        calls++
        if (!status) throw new Error('timeout')
        return new Response('invalid',{status})
      })
      await worker.drain()
      db.prepare('UPDATE max_notification_outbox SET next_attempt=0').run()
      await worker.drain()
      assert.equal(calls,1)
      assert.equal((db.prepare('SELECT status FROM max_notification_outbox WHERE dedupe_key=?').get(key) as any).status,status===403?'failed':'unknown')
    }
    function addAfterRestart(key:string) {
      db!.prepare(`INSERT INTO max_notification_outbox(bot_id,account,event,recipient_user_id,payload,dedupe_key,status,created_at)
        VALUES(?,7,'changed','556','{}',?,'pending',1)`).run(bot.id,key)
    }
  } finally {
    if (db?.open) db.close()
    if (previousKeyFile === undefined) delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE = previousKeyFile
    if (previousDb === undefined) delete process.env.SLOTGO_DB
    else process.env.SLOTGO_DB = previousDb
    await rm(directory, { recursive: true, force: true })
  }
})
