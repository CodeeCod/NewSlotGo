import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('global GreenSMS switch blocks provider work and cancels pending sends without deleting history', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-greensms-module-'))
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
    const green = await import('../server/greensms')

    assert.equal(green.isGreenSmsModuleEnabled(), true, 'existing installations remain enabled by default')

    const now = Date.now()
    db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,created_at,updated_at,channel,channel_options
    ) VALUES(7,'organization','79990000000','test','','created','module-disable-test','encrypted',
      'queued',0,0,?,?, 'sms','{}')`).run(now, now)

    const handlers = new Map<string, Function>()
    const app = {
      get: (path: string, handler: Function) => handlers.set('GET ' + path, handler),
      post: (path: string, handler: Function) => handlers.set('POST ' + path, handler),
    }
    const audit: Array<{ event: string; detail?: string }> = []
    green.registerGreenSmsRoutes(app as any, (event, detail) => audit.push({ event, detail }))

    const invoke = (path: string, body: unknown) => {
      let statusCode = 200
      let payload: any
      const response = {
        status(code: number) { statusCode = code; return this },
        json(value: unknown) { payload = value; return this },
        send(value: unknown) { payload = value; return this },
      }
      handlers.get('POST ' + path)!({ body }, response)
      return { statusCode, payload }
    }

    const disabled = invoke('/api/admin/greensms/module', { enabled: false })
    assert.equal(disabled.statusCode, 200)
    assert.equal(disabled.payload.enabled, false)
    assert.equal(green.isGreenSmsModuleEnabled(), false)
    assert.equal(await green.processGreenSmsQueue(), 'disabled')
    assert.equal(green.queueGreenSms(7, 'created', 'blocked-by-module', '79990000000', 'test'), false)

    await assert.rejects(
      green.sendGreenSmsTest('token', '', '79990000000', 'test', 0, 'platform'),
      (error: Error & { httpStatus?: number }) => error.httpStatus === 503,
    )

    const callAttempt = invoke('/api/admin/greensms/calls/password', { phone: '+79990000000', language: 'ru' })
    assert.equal(callAttempt.statusCode, 503, 'Call Password is blocked before any provider call')

    const pending = db.prepare("SELECT status,error FROM greensms_outbox WHERE event_key='module-disable-test'").get() as any
    assert.equal(pending.status, 'cancelled')
    assert.match(pending.error, /полностью отключён/i)
    assert.ok(audit.some(entry => /Полностью отключён модуль GreenSMS/.test(entry.event)))

    const enabled = invoke('/api/admin/greensms/module', { enabled: true })
    assert.equal(enabled.statusCode, 200)
    assert.equal(enabled.payload.enabled, true)
    assert.equal(green.isGreenSmsModuleEnabled(), true)
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM greensms_outbox WHERE event_key='module-disable-test'").get().count, 1)
  } finally {
    db?.close()
    if (previousDb === undefined) delete process.env.SLOTGO_DB
    else process.env.SLOTGO_DB = previousDb
    if (previousKey === undefined) delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE = previousKey
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previousNodeEnv
    await rm(directory, { recursive: true, force: true })
  }
})
