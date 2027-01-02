import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const execFileAsync = promisify(execFile)

test('GreenSMS queued appointment notification survives database restart and is sent by new process', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-greensms-restart-'))
  const previousDb = process.env.SLOTGO_DB
  const previousKey = process.env.SLOTGO_KEY_FILE
  const previousNodeEnv = process.env.NODE_ENV
  process.env.SLOTGO_DB = join(directory, 'greensms.sqlite')
  process.env.SLOTGO_KEY_FILE = join(directory, 'slotgo-key')
  process.env.NODE_ENV = 'test'
  let db: any
  try {
    const storage = await import('../server/storage')
    db = storage.sql
    const { encryptPlatformSecret } = await import('../server/secret-storage')
    const green = await import('../server/greensms')
    db.exec('CREATE TABLE IF NOT EXISTS appointments(id INTEGER PRIMARY KEY,account INTEGER,details TEXT)')
    db.prepare(`
      INSERT INTO greensms_organization_settings(account,mode,sender,secret,updated_at)
      VALUES(81,'organization','SlotGo',?,?)
    `).run(encryptPlatformSecret('greensms-own-account-token'), Date.now())
    assert.equal(green.queueGreenSms(81, 'created', 'appointment-91-created', '+79990000001', 'Запись создана'), true)
    const queued = db.prepare('SELECT status,attempts,event_key FROM greensms_outbox WHERE account=81').get() as any
    assert.deepEqual({ status: queued.status, attempts: queued.attempts }, { status: 'queued', attempts: 0 })
    db.close()
    db = undefined

    const script = `
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        if (url.pathname !== '/sms/send') throw new Error('Unexpected GreenSMS endpoint: ' + url.pathname);
        return new Response(JSON.stringify({ request_id: '12345678-1234-4234-8234-123456789012' }), { status: 200 });
      };
      const { processGreenSmsQueue } = await import('./server/greensms.ts');
      const { sql } = await import('./server/storage.ts');
      const result = await processGreenSmsQueue(Date.now() + 1000);
      const row = sql.prepare('SELECT status,attempts,provider_request_id FROM greensms_outbox WHERE account=81').get();
      process.stdout.write(JSON.stringify({ result, row }));
      sql.close();
    `
    const { stdout } = await execFileAsync(process.execPath, ['--import', 'tsx', '-e', script], {
      cwd: process.cwd(),
      env: { ...process.env },
      timeout: 20_000,
    })
    const recovered = JSON.parse(stdout)
    assert.equal(recovered.result, 'accepted')
    assert.deepEqual(recovered.row, {
      status: 'accepted', attempts: 0, provider_request_id: '12345678-1234-4234-8234-123456789012',
    })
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
