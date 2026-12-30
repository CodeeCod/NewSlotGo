import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('global SMS Traffic switch blocks every account while preserving configuration and queued history', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-smstraffic-module-'))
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
    const traffic = await import('../server/smstraffic')
    const secrets = await import('../server/secret-storage')
    assert.equal(traffic.isSmsTrafficAvailable(7), false, 'unconfigured platform account is unavailable by default')

    db.prepare("INSERT INTO smstraffic_organization_settings(account,mode,sender,secret,updated_at) VALUES(7,'organization','OwnSender',?,?)").run(secrets.encryptPlatformSecret('owner-login/owner-secret'), Date.now())
    const now = Date.now()
    db.prepare(`INSERT INTO smstraffic_outbox(
      account,account_scope,recipient,tracking_data,status,created_at,updated_at,
      message,sender,secret_snapshot,event_type,event_key,account_login,attempts,next_attempt
    ) VALUES(7,'organization','79990000000','module-switch-test','queued',?,?, 'test','OwnSender',?,'created','module-switch-test','owner-login',0,?)`).run(now, now, secrets.encryptPlatformSecret('owner-login/owner-secret'), now)

    const handlers = new Map<string, Function>()
    const app = {
      get: (path: string, handler: Function) => handlers.set('GET ' + path, handler),
      post: (path: string, handler: Function) => handlers.set('POST ' + path, handler),
      put: (path: string, handler: Function) => handlers.set('PUT ' + path, handler),
    }
    const audit: Array<{ event: string; detail?: string }> = []
    traffic.registerSmsTrafficRoutes(app as any, (event, detail) => audit.push({ event, detail }))

    const invoke = async (method: string, path: string, body: unknown = {}, locals: Record<string, unknown> = {}) => {
      let statusCode = 200
      let payload: any
      const response = {
        locals,
        status(code: number) { statusCode = code; return this },
        json(value: unknown) { payload = value; return this },
        send(value: unknown) { payload = value; return this },
      }
      await handlers.get(method + ' ' + path)!({ body, query: {}, get: () => '' }, response)
      return { statusCode, payload }
    }

    const disabled = await invoke('PUT', '/api/admin/smstraffic/module', { enabled: false })
    assert.equal(disabled.statusCode, 200)
    assert.equal(disabled.payload.enabled, false)
    assert.equal(traffic.isSmsTrafficAvailable(7), false, 'organization-owned account is blocked by the global switch')
    assert.equal(await traffic.processSmsTrafficQueue(), 0, 'queued messages are not sent while the module is disabled')

    const privateSettings = await invoke('GET', '/api/private/smstraffic/settings', {}, { id: 7 })
    assert.equal(privateSettings.payload.moduleEnabled, false)
    assert.equal(privateSettings.payload.effectiveAvailable, false)

    const testSend = await invoke('POST', '/api/private/smstraffic/test', { phone: '+79990000000', message: 'test' }, { id: 7 })
    assert.equal(testSend.statusCode, 503, 'paid test SMS is rejected before contacting the provider')

    const queued = db.prepare("SELECT status FROM smstraffic_outbox WHERE event_key='module-switch-test'").get() as any
    assert.equal(queued.status, 'queued', 'pending work is preserved for possible re-enable')
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM smstraffic_organization_settings WHERE account=7').get().count, 1)
    assert.ok(audit.some(entry => /Глобально отключён модуль SMS Traffic/.test(entry.event)))

    const enabled = await invoke('PUT', '/api/admin/smstraffic/module', { enabled: true })
    assert.equal(enabled.statusCode, 200)
    assert.equal(enabled.payload.enabled, true)
    assert.equal(traffic.isSmsTrafficAvailable(7), true, 'organization account becomes available again without re-entering credentials')
    assert.equal(db.prepare("SELECT status FROM smstraffic_outbox WHERE event_key='module-switch-test'").get().status, 'queued')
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
