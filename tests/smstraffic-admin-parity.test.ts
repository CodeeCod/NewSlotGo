import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('SMS Traffic admin analytics, journal filters and reliability endpoints expose outbox diagnostics', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-smstraffic-admin-'))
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
    const plans = await import('../server/plans')
    const planConfig = plans.pricing()
    const startPlan = planConfig.plans.find((plan: any) => plan.id === 'start')!
    startPlan.options.push('smstraffic')
    db.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(planConfig))
    assert.equal(plans.hasOption(777, 'smstraffic'), true)
    plans.setOptionGloballyEnabled('smstraffic', false)
    assert.equal(plans.isOptionGloballyEnabled('smstraffic'), false)
    assert.equal(plans.hasOption(777, 'smstraffic'), false)
    assert.equal(plans.pricing().plans.find((plan: any) => plan.id === 'start')!.options.includes('smstraffic'), true)

    // An organization-owned SMS Traffic account must remain available even
    // while the shared-account tariff option is globally disabled.
    const secrets = await import('../server/secret-storage')
    db.prepare(`INSERT INTO smstraffic_organization_settings(account,mode,sender,secret,updated_at)
      VALUES(?,?,?,?,?)`).run(777,'organization','OwnSender',secrets.encryptPlatformSecret('own-login/own-secret'),Date.now())
    assert.equal(traffic.isSmsTrafficAvailable(777), true)
    assert.equal(plans.hasOption(777, 'smstraffic'), false)

    plans.setOptionGloballyEnabled('smstraffic', true)
    assert.equal(plans.isOptionGloballyEnabled('smstraffic'), true)
    assert.equal(plans.hasOption(777, 'smstraffic'), true)
    const now = Date.now()
    const insert = db.prepare(`INSERT INTO smstraffic_outbox(
      account,account_scope,recipient,tracking_data,status,created_at,updated_at,
      message,sender,secret_snapshot,event_type,event_key,account_login,attempts,next_attempt
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    insert.run(0,'platform','79990000000','admin-delivered','delivered',now,now,'booking created','SlotGo','','created','admin-delivered','platform',0,now)
    insert.run(12,'organization','79991111111','admin-queued','queued',now-60_000,now-60_000,'reminder','OwnSender','','reminder24h','admin-queued','owner',1,now+30_000)
    insert.run(13,'organization','79992222222','admin-unknown','unknown',now-120_000,now-120_000,'changed','OwnSender','','changed','admin-unknown','owner2',0,now)

    const handlers = new Map<string, Function>()
    const app = {
      get: (path: string, handler: Function) => handlers.set('GET ' + path, handler),
      post: (path: string, handler: Function) => handlers.set('POST ' + path, handler),
      put: (path: string, handler: Function) => handlers.set('PUT ' + path, handler),
    }
    traffic.registerSmsTrafficRoutes(app as any, () => {})
    const invoke = async (path: string, query: Record<string,string> = {}) => {
      let payload: any
      const response = { json(value: unknown) { payload = value; return this }, status() { return this }, send(value: unknown) { payload = value; return this } }
      await handlers.get('GET ' + path)!({ query }, response)
      return payload
    }

    const summary = await invoke('/api/admin/smstraffic/summary', { days: '7' })
    assert.equal(summary.days, 7)
    assert.equal(summary.total, 3)
    const analytics = await invoke('/api/admin/smstraffic/analytics', { days: '30' })
    assert.equal(analytics.total, 3)
    assert.equal(analytics.byScope.find((row: any) => row.scope === 'organization').total, 2)
    const journal = await invoke('/api/admin/smstraffic/messages', { q: '79991111111', scope: 'organization' })
    assert.equal(journal.total, 1)
    assert.equal(journal.rows[0].status, 'queued')
    const filtered = await invoke('/api/admin/smstraffic/messages', { status: 'unknown' })
    assert.equal(filtered.total, 1)
    const health = await invoke('/api/admin/smstraffic/reliability')
    assert.equal(health.counts.find((row: any) => row.status === 'queued').count, 1)
    assert.equal(health.counts.find((row: any) => row.status === 'unknown').count, 1)
    assert.equal(health.retrying, 1)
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
