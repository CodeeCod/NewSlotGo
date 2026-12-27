import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('MAX service stores encrypted bot credentials and reports only safe metadata', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-max-'))
  const previousKey = process.env.SLOTGO_KEY_FILE
  process.env.SLOTGO_KEY_FILE = join(directory, 'key')
  try {
    const { createMaxService } = await import('../server/max')
    const db = new Database(':memory:')
    const service = createMaxService(db)
    const saved = service.saveBot('platform', 0, 'secret-max-token', 'SlotGo')
    assert.equal(saved?.configured, true)
    assert.equal(saved?.scope, 'platform')
    assert.equal(JSON.stringify(saved).includes('secret-max-token'), false)
    const raw = db.prepare('SELECT token_encrypted FROM max_bots WHERE scope=? AND account=0').get() as any
    assert.notEqual(raw.token_encrypted, 'secret-max-token')
    assert.equal(service.readToken('platform', 0), 'secret-max-token')
    assert.equal(service.moduleEnabled(), true)
    service.saveModule(false)
    assert.equal(service.moduleEnabled(), false)
    db.close()
  } finally {
    if (previousKey === undefined) delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE = previousKey
    await rm(directory, { recursive: true, force: true })
  }
})

test('MAX connection check handles API errors and extracts bot identity', async () => {
  const db = new Database(':memory:')
  const { createMaxService } = await import('../server/max')
  const ok = createMaxService(db, async (url, init) => {
    assert.equal(String(url), 'https://platform-api2.max.ru/me')
    assert.equal((init?.headers as any).Authorization, 'valid-token')
    return new Response(JSON.stringify({ user_id: 42, username: 'slotgo_bot', name: 'SlotGo' }), { status: 200 })
  })
  assert.deepEqual(await ok.checkToken('valid-token'), { ok: true, botId: '42', username: 'slotgo_bot', name: 'SlotGo' })

  const rejected = createMaxService(new Database(':memory:'), async () =>
    new Response(JSON.stringify({ error_code: 'TOKEN_INVALID' }), { status: 200 }))
  assert.deepEqual(await rejected.checkToken('bad-token'), { ok: false, error: 'MAX отклонил токен. Проверьте токен бота.' })
})

test('MAX organization bots are isolated by account and can be independently disabled or removed', () => {
  const db = new Database(':memory:')
  const { createMaxService } = require('../server/max') as typeof import('../server/max')
  const service = createMaxService(db)
  service.saveBot('organization', 101, 'org-a-token', 'Bot A')
  service.saveBot('organization', 202, 'org-b-token', 'Bot B')
  assert.equal(service.getBot('organization', 101)?.label, 'Bot A')
  assert.equal(service.getBot('organization', 202)?.label, 'Bot B')
  assert.equal(service.setBotEnabled('organization', 101, false), true)
  assert.equal(service.getBot('organization', 101)?.enabled, false)
  assert.equal(service.getBot('organization', 202)?.enabled, true)
  assert.equal(service.removeBot('organization', 101), true)
  assert.equal(service.getBot('organization', 101), null)
  db.close()
})
