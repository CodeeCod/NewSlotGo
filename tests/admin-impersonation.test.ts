import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { createServer } from 'node:http'

const directory = await mkdtemp(join(tmpdir(), 'newslotgo-impersonation-'))
process.env.SLOTGO_DB = join(directory, 'impersonation.sqlite')
process.env.NODE_ENV = 'test'
process.env.SUPERADMIN_LOGIN = 'admin@example.test'
process.env.SUPERADMIN_PASSWORD = 'Admin-test-password-2026'
process.env.SUPERADMIN_URL = '/control.html'

const { registerRoutes } = await import('../server/routes')
const { sql } = await import('../server/storage')
const app = express()
app.use(express.json())
const server = createServer(app)
await registerRoutes(server, app)
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
assert.ok(address && typeof address !== 'string')
const base = `http://127.0.0.1:${address.port}`

async function api(path: string, body?: unknown, token = '') {
  const response = await fetch(base + '/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { 'X-Slot': token } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return response
}

const json = async (response: Response) => response.json() as Promise<any>

after(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  sql.close()
  await rm(directory, { recursive: true, force: true })
})

test('admin impersonation grants owner workspace access and can be explicitly ended', async () => {
  const adminLogin = await api('platform/access', {
    entry: base + '/control.html',
    email: 'admin@example.test',
    password: 'Admin-test-password-2026',
  })
  assert.equal(adminLogin.status, 200)
  const adminToken = (await json(adminLogin)).token as string

  const registration = await api('account/register', {
    owner: 'Имя владельца',
    company: 'Организация для проверки',
    email: 'impersonation-owner@example.test',
    password: 'Owner-test-password-2026',
    biz: 0,
  })
  assert.equal(registration.status, 200)
  const owner = await json(registration) as { token: string; team: any[] }
  const account = sql.prepare('SELECT id FROM owners WHERE email=?').get('impersonation-owner@example.test') as { id: number }

  const staffResponse = await api('private/team', {
    id: 0,
    name: 'Тестовый сотрудник',
    role: 'Мастер',
    days: [0, 1, 2, 3, 4, 5, 6],
    from: 540,
    to: 1200,
    active: true,
  }, owner.token)
  assert.equal(staffResponse.status, 200)
  const staff = (await json(staffResponse) as any[])[0]

  const started = await api('admin/impersonate', {
    account: account.id,
    role: 'staff',
    staff: staff.id,
  }, adminToken)
  assert.equal(started.status, 200)
  const impersonation = await json(started) as { token: string; role: string; account: number; staff: number }
  assert.equal(impersonation.role, 'staff')
  assert.equal(impersonation.account, account.id)
  assert.equal(impersonation.staff, staff.id)

  const me = await api('private/me', undefined, impersonation.token)
  assert.equal(me.status, 200)
  const profile = await json(me)
  assert.equal(profile.company, 'Организация для проверки')
  assert.ok(profile.team.some((person: any) => person.id === staff.id))

  const updated = await api('private/profile', {
    owner: 'Изменено через имперсонацию',
    company: 'Организация обновлена',
  }, impersonation.token)
  assert.equal(updated.status, 200)
  assert.equal((await json(updated)).company, 'Организация обновлена')

  const log = sql.prepare('SELECT event,detail FROM activity ORDER BY id DESC').all() as any[]
  assert.ok(log.some(item => item.event === 'Начата имперсонация'))
  assert.ok(log.some(item => item.event === 'Действие в режиме имперсонации'))
  
  const ended = await api('admin/impersonation/exit', { token: impersonation.token }, adminToken)
  assert.equal(ended.status, 200)
  const revoked = await api('private/me', undefined, impersonation.token)
  assert.equal(revoked.status, 401)
  const ownerStillWorks = await api('private/me', undefined, owner.token)
  assert.equal(ownerStillWorks.status, 200)
})

test('impersonation session is invalidated when its admin session is revoked', async () => {
  const adminLogin = await api('platform/access', {
    entry: base + '/control.html',
    email: 'admin@example.test',
    password: 'Admin-test-password-2026',
  })
  assert.equal(adminLogin.status, 200)
  const adminToken = (await json(adminLogin)).token as string
  const registration = await api('account/register', {
    owner: 'Другой владелец',
    company: 'Другая организация',
    email: 'impersonation-owner-2@example.test',
    password: 'Owner-test-password-2026',
    biz: 0,
  })
  assert.equal(registration.status, 200)
  const account = sql.prepare('SELECT id FROM owners WHERE email=?').get('impersonation-owner-2@example.test') as { id: number }
  const started = await api('admin/impersonate', { account: account.id, role: 'owner' }, adminToken)
  assert.equal(started.status, 200)
  const impersonation = await json(started) as { token: string }
  const logout = await api('admin/logout', {}, adminToken)
  assert.equal(logout.status, 200)
  const revoked = await api('private/me', undefined, impersonation.token)
  assert.equal(revoked.status, 401)
})
