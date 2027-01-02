import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const execFileAsync = promisify(execFile)

test('SMS Traffic stale sending row is recovered as unknown after a real process restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-smstraffic-restart-'))
  const previousDb = process.env.SLOTGO_DB
  const previousKey = process.env.SLOTGO_KEY_FILE
  const previousNodeEnv = process.env.NODE_ENV
  process.env.SLOTGO_DB = join(directory, 'smstraffic.sqlite')
  process.env.SLOTGO_KEY_FILE = join(directory, 'slotgo-key')
  process.env.NODE_ENV = 'test'
  let db: any
  try {
    const storage = await import('../server/storage')
    db = storage.sql
    const { encryptPlatformSecret } = await import('../server/secret-storage')
    const { queueSmsTraffic } = await import('../server/smstraffic')

    db.prepare(`
      INSERT INTO smstraffic_organization_settings(account,mode,sender,secret,updated_at)
      VALUES(81,'organization','SlotGo',?,?)
    `).run(encryptPlatformSecret('123/test-secret'), Date.now())
    assert.equal(queueSmsTraffic(81, 'appointment', 'restart-appointment-91', '+79990000001', 'Подтверждение записи'), true)
    const queued = db.prepare('SELECT id,status,attempts,tracking_data FROM smstraffic_outbox WHERE account=81').get() as any
    assert.ok(queued)
    db.prepare("UPDATE smstraffic_outbox SET status='sending',attempts=1,updated_at=? WHERE id=?")
      .run(Date.now() - 3 * 60_000, queued.id)
    const before = db.prepare('SELECT status,attempts,tracking_data FROM smstraffic_outbox WHERE id=?').get(queued.id) as any
    assert.equal(before.status, 'sending')
    db.close()
    db = undefined

    const script = `
      const { processSmsTrafficWorkerCycle } = await import('./server/smstraffic.ts');
      const { sql } = await import('./server/storage.ts');
      await processSmsTrafficWorkerCycle();
      const row = sql.prepare('SELECT status,attempts,error,poll_lease_token FROM smstraffic_outbox WHERE account=81').get();
      process.stdout.write(JSON.stringify(row));
      sql.close();
    `
    const { stdout } = await execFileAsync(process.execPath, ['--import', 'tsx', '-e', script], {
      cwd: process.cwd(),
      env: { ...process.env },
      timeout: 20_000,
    })
    const recovered = JSON.parse(stdout)
    assert.equal(recovered.status, 'unknown')
    assert.equal(recovered.attempts, 1)
    assert.match(recovered.error, /Процесс отправки прервался/)
    assert.equal(recovered.poll_lease_token, null)
  } finally {
    try { db?.close?.() } catch {}
    if (previousDb === undefined) delete process.env.SLOTGO_DB
    else process.env.SLOTGO_DB = previousDb
    if (previousKey === undefined) delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE = previousKey
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previousNodeEnv
    await rm(directory, { recursive: true, force: true })
  }
})
