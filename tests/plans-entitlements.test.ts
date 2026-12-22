import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { createServer } from 'node:http'

const directory = await mkdtemp(join(tmpdir(), 'newslotgo-plans-'))
process.env.SLOTGO_DB = join(directory, 'plans.sqlite')
process.env.NODE_ENV = 'test'

const { registerRoutes } = await import('../server/routes')
const { sql } = await import('../server/storage')
const app = express()
app.use(express.json())
const server = createServer(app)
await registerRoutes(server, app)
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
assert.ok(address && typeof address !== 'string')
const baseUrl = `http://127.0.0.1:${address.port}`

async function api(path: string, options: RequestInit = {}) {
  return fetch(baseUrl + path, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
  })
}
const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) })

after(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  sql.close()
  await rm(directory, { recursive: true, force: true })
})

test('assigned plan options and limits are enforced by owner APIs', async t => {
  const registered = await api('/api/account/register', json({
    email: 'plans@example.test',
    password: 'Plans-integration-password-2026',
    owner: 'Владелец теста',
    company: 'Тест тарифов',
    biz: 0,
  }))
  assert.equal(registered.status, 200)
  const account = await registered.json() as { token: string }
  const headers = { 'X-Slot': account.token }

  await t.test('subscription debt pauses public booking but preserves owner cabinet access and restores after repayment', async () => {
    sql.prepare('INSERT OR REPLACE INTO booking_pages(account,slug,enabled) VALUES(1,?,1)').run('billing-debt-test')
    sql.prepare('UPDATE billing_wallets SET debt_kop=1000 WHERE account=1').run()
    assert.equal((await api('/api/book/billing-debt-test')).status, 404)
    assert.equal((await api('/api/private/me', { headers })).status, 200)
    const { credit } = await import('../server/billing')
    credit(1, 1000, 'test-admin')
    assert.equal((await api('/api/book/billing-debt-test')).status, 200)
  })

  await t.test('owner credentials cannot access superadmin manual balance top-ups', async () => {
    const response = await api('/api/admin/billing/topup', {
      ...json({ account: 1, amount: 1000 }),
      headers,
    })
    assert.equal(response.status, 401)
  })
  const setPlan = (plan: { id: string; name: string; price: number; description: string; status: 'active'; limit: number; online: boolean; options: string[] }) => {
    const document = {
      revision: 2,
      options: [
        { id: 'calendar', name: 'Календарь' },
        { id: 'services', name: 'Услуги' },
        { id: 'branches', name: 'Филиалы' },
        { id: 'reports', name: 'Отчёты' },
      ],
      plans: [plan],
    }
    sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(document))
    sql.prepare('INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,?)').run(1, plan.id)
  }

  await t.test('blocks every disabled feature on the server, even with direct API calls', async () => {
    setPlan({
      id: 'locked', name: 'Ограниченный', price: 0, description: '',
      status: 'active', limit: 1, online: true, options: [],
    })

    assert.equal((await api('/api/private/calendar', { headers })).status, 403)
    assert.equal((await api('/api/private/visits', { headers })).status, 403)
    assert.equal((await api('/api/private/visits', { ...json({}), headers })).status, 403)
    assert.equal((await api('/api/private/services', { ...json({}), headers })).status, 403)
    assert.equal((await api('/api/private/branches', { ...json({}), headers })).status, 403)
    assert.equal((await api('/api/private/services', { ...json({ id: -1, name: 'Услуга', price: 100, minutes: 30, active: true, branchIds: [2] }), headers })).status, 403)
    assert.equal((await api('/api/private/load?from=2026-12-22&to=2026-12-22', { headers })).status, 403)
    assert.equal((await api('/api/private/page', { ...json({ enabled: true }), headers })).status, 403)
  })

  await t.test('online booking cannot be enabled when calendar is excluded', async () => {
    setPlan({
      id: 'no-online', name: 'Без онлайн-записи', price: 0, description: '',
      status: 'active', limit: 1, online: false, options: ['calendar'],
    })
    assert.equal((await api('/api/private/page', { ...json({ enabled: true }), headers })).status, 403)
  })

  await t.test('allows only features explicitly included in the selected plan', async () => {
    setPlan({
      id: 'basic', name: 'Базовый', price: 0, description: '',
      status: 'active', limit: 1, online: true, options: ['calendar', 'services'],
    })

    assert.equal((await api('/api/private/calendar', { headers })).status, 200)
    assert.equal((await api('/api/private/services', { ...json({}), headers })).status, 400)
    assert.equal((await api('/api/private/branches', { ...json({}), headers })).status, 403)
    assert.equal((await api('/api/private/load?from=2026-12-22&to=2026-12-22', { headers })).status, 403)
  })

  await t.test('enforces the active employee limit from the assigned plan', async () => {
    const employee = {
      id: 0, name: 'Первый мастер', role: 'Мастер',
      days: [0, 1, 2, 3, 4, 5, 6], from: 540, to: 1200,
      active: true, branch: 0,
    }
    const first = await api('/api/private/team', { ...json(employee), headers })
    assert.equal(first.status, 200)

    const second = await api('/api/private/team', {
      ...json({ ...employee, name: 'Второй мастер' }), headers,
    })
    assert.equal(second.status, 409)
    assert.match(await second.text(), /лимит активных сотрудников/i)
  })
})
