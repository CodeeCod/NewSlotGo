import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('SMS Traffic workers send different outbox rows concurrently without duplicate claims', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-smstraffic-workers-'))
  const previousDb = process.env.SLOTGO_DB
  const previousKey = process.env.SLOTGO_KEY_FILE
  const previousNodeEnv = process.env.NODE_ENV
  const previousFetch = globalThis.fetch
  process.env.SLOTGO_DB = join(directory, 'smstraffic.sqlite')
  process.env.SLOTGO_KEY_FILE = join(directory, 'slotgo-key')
  process.env.NODE_ENV = 'test'
  let db: any
  try {
    const storage = await import('../server/storage')
    db = storage.sql
    const { encryptPlatformSecret } = await import('../server/secret-storage')
    const { queueSmsTraffic, processSmsTrafficQueue } = await import('../server/smstraffic')

    const encryptedKey = encryptPlatformSecret('123/test-secret')
    db.prepare("INSERT INTO smstraffic_organization_settings(account,mode,sender,secret,updated_at) VALUES(81,'organization','SlotGo',?,?)")
      .run(encryptedKey, Date.now())

    const messageCount = 8
    for (let index = 0; index < messageCount; index++) {
      assert.equal(queueSmsTraffic(81, 'booking', 'parallel-event-' + index, '+79990000001', 'Уведомление ' + index), true)
    }

    let active = 0
    let maxActive = 0
    let fetchCalls = 0
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      active++
      const callId = ++fetchCalls
      maxActive = Math.max(maxActive, active)
      const body = JSON.parse(String(init?.body || '{}'))
      await new Promise(resolve => setTimeout(resolve, 30))
      active--
      const destination = body.destinations?.[0]
      return new Response(JSON.stringify({
        success: true,
        destinations: [{ phone: destination?.to, id: String(90000000000000000000n + BigInt(callId)) }],
      }), { status: 200 })
    }) as typeof fetch

    // Two independent worker loops share the same SQLite database. The DB
    // conditional claim must prevent both loops from sending the same row.
    await Promise.all([processSmsTrafficQueue(4), processSmsTrafficQueue(4)])

    const rows = db.prepare("SELECT status,attempts,provider_message_id FROM smstraffic_outbox WHERE account=81 ORDER BY id").all() as any[]
    assert.equal(fetchCalls, messageCount)
    assert.ok(maxActive > 1, 'worker pool should perform parallel provider requests')
    assert.ok(maxActive <= 8)
    assert.equal(rows.length, messageCount)
    assert.ok(rows.every(row => row.status === 'accepted'))
    assert.ok(rows.every(row => row.attempts === 1))
    assert.equal(new Set(rows.map(row => row.provider_message_id)).size, messageCount)
  } finally {
    globalThis.fetch = previousFetch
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
