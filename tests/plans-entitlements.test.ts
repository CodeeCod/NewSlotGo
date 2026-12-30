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
import { registerVerifiedOwner } from './verified-owner'
const { pricingRoutes } = await import('../server/plans')
const pricingApp = express()
pricingApp.use(express.json())
pricingRoutes(pricingApp, () => {})
const pricingServer = createServer(pricingApp)
await new Promise<void>(resolve => pricingServer.listen(0, '127.0.0.1', resolve))
const pricingAddress = pricingServer.address()
assert.ok(pricingAddress && typeof pricingAddress !== 'string')
const pricingBaseUrl = `http://127.0.0.1:${pricingAddress.port}`
const app = express()
app.use(express.json())
const server = createServer(app)
await registerRoutes(server, app)
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
assert.ok(address && typeof address !== 'string')
const baseUrl = `http://127.0.0.1:${address.port}`

async function pricingApi(path: string, options: RequestInit = {}) {
  return fetch(pricingBaseUrl + path, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
  })
}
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
  await new Promise<void>((resolve, reject) => pricingServer.close(error => error ? reject(error) : resolve()))
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  sql.close()
  await rm(directory, { recursive: true, force: true })
})

test('assigned plan options and limits are enforced by owner APIs', async t => {
  const account = await registerVerifiedOwner(baseUrl,'plans@example.test','Plans-integration-password-2026','Владелец теста','Тест тарифов')
  const headers = { 'X-Slot': account.token }

  await t.test('superadmin can globally disable Telegram for every organization and restore it', async () => {
    const current = JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
    const telegram = current.options.find((option: {id:string}) => option.id === 'telegram')
    assert.ok(telegram, 'Telegram must be a built-in tariff option')
    assert.equal(telegram.enabled, true)
    telegram.enabled = false
    const disabled = await pricingApi('/api/admin/pricing', json(current))
    assert.equal(disabled.status, 200, await disabled.text())
    assert.equal((await api('/api/private/telegram-notifications', { headers })).status, 403)
    assert.equal((await api('/api/private/telegram-team', { headers })).status, 403)
    assert.equal((await api('/api/private/telegram-notifications', { ...json({enabled:true,confirmations:true,reminders24h:true,reminders2h:true}), headers })).status, 403)
    assert.equal((await api('/api/private/telegram-team', { ...json({enabled:true}), headers })).status, 403)
    const publicPlans = await api('/api/plans')
    const publicDocument = await publicPlans.json() as {options:Array<{id:string}>;plans:Array<{options:string[]}>}
    assert.equal(publicDocument.options.some(option => option.id === 'telegram'), false)
    assert.equal(publicDocument.plans.some(plan => plan.options.includes('telegram')), false)

    const restoredDocument = JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
    restoredDocument.options.find((option: {id:string}) => option.id === 'telegram').enabled = true
    const restored = await pricingApi('/api/admin/pricing', json(restoredDocument))
    assert.equal(restored.status, 200, await restored.text())
    assert.equal((await api('/api/private/telegram-notifications', { headers })).status, 200)
    assert.equal((await api('/api/private/telegram-team', { headers })).status, 200)
  })

  await t.test('VK is a global tariff option and is enforced by owner APIs', async () => {
    const current = JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
    const vk = current.options.find((option: {id:string}) => option.id === 'vk')
    assert.ok(vk, 'VK must be a built-in tariff option')
    assert.equal(vk.enabled, true)
    sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(1,'start')").run()
    assert.equal((await api('/api/private/vk', {headers})).status, 403)
    current.plans.find((plan: {id:string}) => plan.id === 'professional').options.push('vk')
    const enabled = await pricingApi('/api/admin/pricing', json(current))
    assert.equal(enabled.status, 200, await enabled.text())
    sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(1,'professional')").run()
    assert.equal((await api('/api/private/vk', {headers})).status, 200)
    const disabledDocument = JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
    disabledDocument.options.find((option: {id:string}) => option.id === 'vk').enabled = false
    const disabled = await pricingApi('/api/admin/pricing', json(disabledDocument))
    assert.equal(disabled.status, 200, await disabled.text())
    assert.equal((await api('/api/private/vk', {headers})).status, 403)
    const publicDocument = await (await api('/api/plans')).json() as {options:Array<{id:string}>;plans:Array<{options:string[]}>}
    assert.equal(publicDocument.options.some(option => option.id === 'vk'), false)
    assert.equal(publicDocument.plans.some(plan => plan.options.includes('vk')), false)
    const restoredDocument = JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
    restoredDocument.options.find((option: {id:string}) => option.id === 'vk').enabled = true
    const restored = await pricingApi('/api/admin/pricing', json(restoredDocument))
    assert.equal(restored.status, 200, await restored.text())
  })

  await t.test('superadmin can globally enable and disable SMS through GreenSMS as a tariff option', async () => {
    const current = JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
    const sms = current.options.find((option: {id:string}) => option.id === 'sms')
    assert.ok(sms, 'SMS through GreenSMS must be a built-in tariff option')
    assert.equal(sms.enabled, true)
    current.plans.find((plan: {id:string}) => plan.id === 'professional').options.push('sms')
    const assigned = await pricingApi('/api/admin/pricing', json(current))
    assert.equal(assigned.status, 200, await assigned.text())
    sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(1,'professional')").run()
    const platformUnavailable = await (await api('/api/private/greensms', { headers })).json() as {channelsAvailable:boolean}
    assert.equal(platformUnavailable.channelsAvailable, false, 'platform channels are unavailable without shared credentials')
    assert.equal((await api('/api/private/greensms/channels', { headers })).status, 409)
    const validChannels = { preferredChannel:'sms', eventChannels:{}, viberSender:'', viberCascade:'', whatsappSender:'', whatsappTemplates:{} }
    assert.equal((await api('/api/private/greensms/channels', { ...json(validChannels), headers })).status, 409)
    assert.equal((await api('/api/private/greensms/test-send', { ...json({phone:'+79990000000',message:'Проверка'}), headers })).status, 409,
      'with the global option enabled, the request passes the entitlement check and reaches provider availability')

    const disabledDocument = JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
    disabledDocument.options.find((option: {id:string}) => option.id === 'sms').enabled = false
    const disabled = await pricingApi('/api/admin/pricing', json(disabledDocument))
    assert.equal(disabled.status, 200, await disabled.text())
    assert.equal((await api('/api/private/greensms/test-send', { ...json({phone:'+79990000000',message:'Проверка'}), headers })).status, 403)

    // The global tariff switch disables only SlotGo's shared account. An
    // organization-owned GreenSMS account remains usable, including its queue.
    const { encryptPlatformSecret } = await import('../server/secret-storage')
    const { queueGreenSms } = await import('../server/greensms')
    sql.prepare(`INSERT OR REPLACE INTO greensms_organization_settings(account,mode,sender,secret,updated_at) VALUES(1,'organization','',?,?)`)
      .run(encryptPlatformSecret('own-greensms-test-token'), Date.now())
    const ownSettings = await (await api('/api/private/greensms', { headers })).json() as {mode:string;planAvailable:boolean;organizationAvailable:boolean}
    assert.equal(ownSettings.mode, 'organization')
    assert.equal(ownSettings.planAvailable, false)
    assert.equal(ownSettings.organizationAvailable, true)
    assert.equal((ownSettings as any).channelsAvailable, true, 'own credentials enable channels independently of the global SMS option')
    assert.equal((await api('/api/private/greensms/channels', { headers })).status, 200,
      'organization-owned GreenSMS channel settings remain accessible')
    assert.equal(queueGreenSms(1, 'created', 'own-account-global-option-off', '+79990000000', 'Проверка собственного GreenSMS'), true,
      'automatic notifications can be queued using the organization-owned account')

    sql.prepare("UPDATE greensms_organization_settings SET mode='disabled' WHERE account=1").run()
    const disabledSettings = await (await api('/api/private/greensms', { headers })).json() as {channelsAvailable:boolean}
    assert.equal(disabledSettings.channelsAvailable, false)
    assert.equal((await api('/api/private/greensms/channels', { headers })).status, 403)
    assert.equal((await api('/api/private/greensms/channels', { ...json(validChannels), headers })).status, 403)
    sql.prepare("UPDATE greensms_organization_settings SET mode='organization',secret='' WHERE account=1").run()
    const missingOwnCredentials = await (await api('/api/private/greensms', { headers })).json() as {channelsAvailable:boolean}
    assert.equal(missingOwnCredentials.channelsAvailable, false)
    assert.equal((await api('/api/private/greensms/channels', { headers })).status, 409)
    sql.prepare("UPDATE greensms_organization_settings SET secret=? WHERE account=1").run(encryptPlatformSecret('own-greensms-test-token'))

    sql.prepare("UPDATE greensms_organization_settings SET mode='platform' WHERE account=1").run()
    assert.equal((await api('/api/private/greensms/channels', { headers })).status, 403,
      'the shared account remains blocked while the global tariff option is disabled')
    const publicDocument = await (await api('/api/plans')).json() as {options:Array<{id:string}>;plans:Array<{options:string[]}>}
    assert.equal(publicDocument.options.some(option => option.id === 'sms'), false)
    assert.equal(publicDocument.plans.some(plan => plan.options.includes('sms')), false)

    const restoredDocument = JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
    restoredDocument.options.find((option: {id:string}) => option.id === 'sms').enabled = true
    const restored = await pricingApi('/api/admin/pricing', json(restoredDocument))
    assert.equal(restored.status, 200, await restored.text())
    assert.equal((await api('/api/private/greensms/test-send', { ...json({phone:'+79990000000',message:'Проверка'}), headers })).status, 409)
  })

  await t.test('superadmin can globally disable and restore the CRM tariff option', async () => {
    const current = JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
    const crm = current.options.find((option: {id:string}) => option.id === 'crm')
    assert.ok(crm, 'CRM must be a built-in tariff option')
    assert.equal(crm.enabled, true)
    crm.enabled = false
    const disabled = await pricingApi('/api/admin/pricing', json(current))
    assert.equal(disabled.status, 200, await disabled.text())
    assert.equal((await api('/api/private/clients', { headers })).status, 403)
    const publicPlans = await api('/api/plans')
    const publicDocument = await publicPlans.json() as {options:Array<{id:string}>;plans:Array<{options:string[]}>}
    assert.equal(publicDocument.options.some(option => option.id === 'crm'), false)
    assert.equal(publicDocument.plans.some(plan => plan.options.includes('crm')), false)

    const restoredDocument = JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
    restoredDocument.options.find((option: {id:string}) => option.id === 'crm').enabled = true
    const restored = await pricingApi('/api/admin/pricing', json(restoredDocument))
    assert.equal(restored.status, 200, await restored.text())
    assert.equal((await api('/api/private/clients', { headers })).status, 200)
  })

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
  const setPlan = (plan: { id: string; name: string; price: number; description: string; status: 'active'; limit: number; online: boolean; options: string[]; optionLimits?: {branches?:number} }) => {
    const document = JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
    document.revision++
    document.plans = [plan]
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

  await t.test('Push and Telegram are independently controlled by plan options on authenticated APIs', async () => {
    setPlan({
      id: 'locked-integrations', name: 'Без интеграций', price: 0, description: '',
      status: 'active', limit: 1, online: true, options: ['calendar', 'services'],
    })
    assert.equal((await api('/api/push/subscription', { headers })).status, 403)
    assert.equal((await api('/api/private/telegram-notifications', { headers })).status, 403)
    assert.equal((await api('/api/private/telegram-team', { headers })).status, 403)

    setPlan({
      id: 'integrations', name: 'С интеграциями', price: 0, description: '',
      status: 'active', limit: 1, online: true, options: ['calendar', 'services', 'push', 'telegram'],
    })
    assert.equal((await api('/api/push/subscription', { headers })).status, 200)
    assert.equal((await api('/api/private/telegram-notifications', { headers })).status, 200)
    assert.equal((await api('/api/private/telegram-team', { headers })).status, 200)
  })

  await t.test('enforces the active branch limit on creation and restoration', async () => {
    setPlan({
      id: 'branch-capped', name: 'С филиалами', price: 0, description: '',
      status: 'active', limit: 0, online: true, options: ['calendar', 'services', 'branches'], optionLimits: { branches: 1 },
    })
    const branch = { id: -1, name: 'Вторая точка', address: 'Тестовый адрес', active: true }
    const blocked = await api('/api/private/branches', { ...json(branch), headers })
    assert.equal(blocked.status, 409)
    assert.match(await blocked.text(), /лимит филиалов/i)

    const currentPricing = JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
    currentPricing.plans[0].optionLimits = { branches: 2 }
    sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(currentPricing))
    const created = await api('/api/private/branches', { ...json(branch), headers })
    assert.equal(created.status, 200)
    const lowered = { ...currentPricing, plans: [...currentPricing.plans.map((plan: {id:string,optionLimits?:{branches?:number}}) => plan.id === 'branch-capped' ? { ...plan, optionLimits: { branches: 1 } } : plan),
      { id: 'start', name: 'Старт', price: 0, description: '', status: 'active', limit: 0, online: true, options: ['calendar', 'services'] },
      { id: 'professional', name: 'Профессиональный', price: 1990, description: '', status: 'active', limit: 0, online: true, options: ['calendar', 'services', 'branches'], optionLimits: { branches: 1 } },
    ] }
    const refusedLimit = await pricingApi('/api/admin/pricing', json(lowered))
    assert.equal(refusedLimit.status, 409)
    assert.match(await refusedLimit.text(), /активно филиалов 2/i)
    const third = await api('/api/private/branches', { ...json({ ...branch, name: 'Третья точка' }), headers })
    assert.equal(third.status, 409)

    const archived = await api('/api/private/branches', { ...json({ ...branch, id: 1, active: false }), headers })
    assert.equal(archived.status, 200)
    const restored = await api('/api/private/branches', { ...json({ ...branch, id: 1, active: true }), headers })
    assert.equal(restored.status, 200)

    // Reset the shared account and pricing fixture so following employee-limit tests
    // do not inherit this branch-limit scenario's custom plan.
    setPlan({
      id: 'employee-capped', name: 'С лимитом сотрудников', price: 0, description: '',
      status: 'active', limit: 1, online: true, options: ['calendar', 'services'],
    })
  })

  await t.test('enforces the active employee limit, including archive restoration', async () => {
    // Give this test an isolated, explicit plan instead of relying on the previous subtest cleanup.
    setPlan({
      id: 'employee-capped', name: 'С лимитом сотрудников', price: 0, description: '',
      status: 'active', limit: 1, online: true, options: ['calendar', 'services'],
    })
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

    const me = await api('/api/private/me', { headers })
    const profile = await me.json() as { team: Array<typeof employee & { id: number }> }
    const original = profile.team.find(item => item.name === 'Первый мастер')!
    const archived = await api('/api/private/team', {
      ...json({ ...original, active: false }), headers,
    })
    assert.equal(archived.status, 200)
    const replacement = await api('/api/private/team', {
      ...json({ ...employee, name: 'Новый мастер' }), headers,
    })
    assert.equal(replacement.status, 200)
    const restore = await api('/api/private/team', {
      ...json({ ...original, active: true }), headers,
    })
    assert.equal(restore.status, 409)
    assert.match(await restore.text(), /лимит активных сотрудников/i)
  })

  await t.test('prevents plan downgrade and plan edits that would exceed active employee limits', async () => {
    const wide = {
      id: 'wide', name: 'Расширенный', price: 0, description: '',
      status: 'active' as const, limit: 2, online: true, options: ['calendar', 'services'],
    }
    const narrow = {
      id: 'narrow', name: 'Ограниченный', price: 0, description: '',
      status: 'active' as const, limit: 1, online: true, options: ['calendar', 'services'],
    }
    const document = {
      revision: 2,
      options: [
        { id: 'calendar', name: 'Календарь' },
        { id: 'services', name: 'Услуги' },
        { id: 'branches', name: 'Филиалы' },
        { id: 'reports', name: 'Отчёты' },
      ],
      plans: [
        { id: 'start', name: 'Старт', price: 0, description: '', status: 'active' as const, limit: 0, online: true, options: ['calendar', 'services'] },
        wide, narrow,
        { id: 'professional', name: 'Профессиональный', price: 1990, description: '', status: 'active' as const, limit: 0, online: true, options: ['calendar', 'services'] },
      ],
    }
    sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(document))
    sql.prepare('INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(1,?)').run('wide')

    const employee = {
      id: 0, name: 'Дополнительный мастер', role: 'Мастер',
      days: [0, 1, 2, 3, 4, 5, 6], from: 540, to: 1200,
      active: true, branch: 0,
    }
    const added = await api('/api/private/team', { ...json(employee), headers })
    assert.equal(added.status, 200)
    const me = await api('/api/private/me', { headers })
    const accountState = await me.json() as { team: Array<typeof employee & { id: number }> }
    assert.equal(accountState.team.filter(item => item.active).length, 2)

    const adminAssignment = await pricingApi('/api/admin/subscription', json({ account: 1, plan: 'narrow' }))
    assert.equal(adminAssignment.status, 409)
    assert.match(await adminAssignment.text(), /активно сотрудников 2/i)

    const loweredPricing = {
      ...document,
      plans: [
        { ...wide, limit: 1 }, narrow,
        { id: 'start', name: 'Старт', price: 0, description: '', status: 'active' as const, limit: 0, online: true, options: ['calendar', 'services'] },
        { id: 'professional', name: 'Профессиональный', price: 1990, description: '', status: 'active' as const, limit: 0, online: true, options: ['calendar', 'services'] },
      ],
    }
    const pricingUpdate = await pricingApi('/api/admin/pricing', json(loweredPricing))
    assert.equal(pricingUpdate.status, 409)
    assert.match(await pricingUpdate.text(), /активно сотрудников 2/i)

    const ownerDowngrade = await api('/api/private/plan', { ...json({ plan: 'narrow' }), headers })
    assert.equal(ownerDowngrade.status, 409)
    assert.match(await ownerDowngrade.text(), /активно сотрудников 2/i)

    const current = accountState.team.find(item => item.active)!
    const archive = await api('/api/private/team', {
      ...json({ ...current, active: false }), headers,
    })
    assert.equal(archive.status, 200)
    const allowedDowngrade = await api('/api/private/plan', { ...json({ plan: 'narrow' }), headers })
    assert.equal(allowedDowngrade.status, 200)
  })
})
