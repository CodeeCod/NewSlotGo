import test from 'node:test'
import assert from 'node:assert/strict'
import { greenSmsRequest } from '../server/greensms-api'

test('GreenSMS request uses bearer token and accepts a JSON response', async () => {
  const originalFetch = globalThis.fetch
  let captured: { url: string; init?: RequestInit } | undefined
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    captured = { url: String(input), init }
    return new Response(JSON.stringify({ balance: 123.45 }), { status: 200 })
  }) as typeof fetch
  try {
    const result = await greenSmsRequest('test-token', '/account/balance', {}, 'GET')
    assert.equal(result.balance, 123.45)
    assert.equal(captured?.url, 'https://api3.greensms.ru/account/balance')
    assert.equal(captured?.init?.method, 'GET')
    const headers = new Headers(captured?.init?.headers)
    assert.equal(headers.get('Authorization'), 'Bearer test-token')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('GreenSMS request rejects provider errors without exposing credentials', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ error: 'Insufficient funds', code: -1 }), { status: 402 },
  )) as typeof fetch
  try {
    await assert.rejects(
      greenSmsRequest('do-not-log-this-token', '/sms/send', { to: '79990000000', txt: 'test' }, 'POST'),
      (error: Error & { providerCode?: number }) => {
        assert.match(error.message, /Insufficient funds/)
        assert.equal(error.providerCode, -1)
        assert.equal(error.message.includes('do-not-log-this-token'), false)
        return true
      },
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('GreenSMS request rejects invalid API paths and empty tokens', async () => {
  await assert.rejects(greenSmsRequest('', '/account/balance'), /Token/)
  await assert.rejects(greenSmsRequest('token', 'https://attacker.invalid/'), /метод/)
})

test('GreenSMS POST parameters are encoded in the URL as required by the official SDK', async () => {
  const originalFetch = globalThis.fetch
  let capturedUrl = ''
  let capturedMethod = ''
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input); capturedMethod = init?.method || ''
    return new Response(JSON.stringify({ request_id: 'request-123' }), { status: 200 })
  }) as typeof fetch
  try {
    const result = await greenSmsRequest('test-token', '/sms/send', {
      to: '79990000000', txt: 'Запись подтверждена', tag: 'slotgo-test',
    }, 'POST')
    const url = new URL(capturedUrl)
    assert.equal(capturedMethod, 'POST')
    assert.equal(url.pathname, '/sms/send')
    assert.equal(url.searchParams.get('to'), '79990000000')
    assert.equal(url.searchParams.get('txt'), 'Запись подтверждена')
    assert.equal(result.request_id, 'request-123')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('GreenSMS 301 response with request_id is treated as accepted by the provider', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ request_id: 'request-redirected' }), { status: 301, headers: { Location: 'https://api3.greensms.ru/sms/status' } },
  )) as typeof fetch
  try {
    const result = await greenSmsRequest('test-token', '/sms/send', { to: '79990000000', txt: 'test' }, 'POST')
    assert.equal(result.request_id, 'request-redirected')
  } finally {
    globalThis.fetch = originalFetch
  }
})


test('hybrid GreenSMS routing isolates account credentials, enforces SMS entitlement and tracks delivery', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-greensms-'))
  const previousDb = process.env.SLOTGO_DB
  const previousKey = process.env.SLOTGO_KEY_FILE
  process.env.SLOTGO_DB = join(directory, 'greensms.sqlite')
  process.env.SLOTGO_KEY_FILE = join(directory, 'slotgo-key')
  let db: any
  const originalFetch = globalThis.fetch
  try {
    const storage = await import('../server/storage')
    db = storage.sql
    const plans = await import('../server/plans')
    const secrets = await import('../server/secret-storage')
    const green = await import('../server/greensms')
    db.exec('CREATE TABLE appointments(account INTEGER,id INTEGER,details TEXT)')
    db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY,account INTEGER NOT NULL,phone TEXT NOT NULL)')
    db.prepare('INSERT INTO clients(id,account,phone) VALUES(101,7,?),(102,7,?)').run('+79990000001','+79990000006')
    const config = plans.pricing()
    const professional = config.plans.find((plan: any) => plan.id === 'professional')!
    if (!professional.options.includes('sms')) professional.options.push('sms')
    db.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
    plans.assign(7, 'professional')
    db.prepare('INSERT INTO greensms_platform_settings(id,enabled,sender,secret,updated_at) VALUES(1,1,?,?,?)')
      .run('SlotGo', secrets.encryptPlatformSecret('platform-secret'), Date.now())

    // The owner account overview must distinguish an unavailable shared account
    // from a provider/API failure so the UI can show setup guidance without HTTP 409.
    assert.deepEqual(green.resolveGreenSmsAccount(8), {
      available: true, scope: 'platform', token: 'platform-secret', sender: 'SlotGo',
    })
    db.prepare('UPDATE greensms_platform_settings SET enabled=0 WHERE id=1').run()
    assert.deepEqual(green.resolveGreenSmsAccount(8), { available: false, reason: 'platform_unavailable' })
    db.prepare('UPDATE greensms_platform_settings SET enabled=1 WHERE id=1').run()
    db.prepare("INSERT INTO greensms_organization_settings(account,mode,sender,secret,updated_at) VALUES(9,'organization','','',?)").run(Date.now())
    assert.deepEqual(green.resolveGreenSmsAccount(9), { available: false, reason: 'organization_not_configured' })
    db.prepare("INSERT INTO greensms_organization_settings(account,mode,sender,secret,updated_at) VALUES(10,'disabled','','',?)").run(Date.now())
    assert.deepEqual(green.resolveGreenSmsAccount(10), { available: false, reason: 'disabled' })

    assert.equal(green.queueGreenSms(7, 'created', 'booking-1-created', '+7 (999) 000-00-00', 'Запись создана'), true)
    assert.equal(green.queueGreenSms(7, 'created', 'booking-1-created', '79990000000', 'Повтор'), false)
    const platformJob = db.prepare('SELECT * FROM greensms_outbox WHERE account=7').get() as any
    assert.equal(platformJob.account_scope, 'platform')
    assert.equal(platformJob.channel, 'sms')
    assert.equal(platformJob.recipient, '79990000000')
    assert.equal(secrets.decryptPlatformSecret(platformJob.secret_snapshot), 'platform-secret')

    // A channel can be overridden for one event without changing the default for others.
    db.prepare('INSERT INTO greensms_platform_channels(id,viber_enabled,whatsapp_enabled,updated_at) VALUES(1,1,0,?)')
      .run(Date.now())
    db.prepare('INSERT INTO greensms_channel_settings(account,preferred_channel,viber_sender,event_channels,updated_at) VALUES(7,\'sms\',\'SlotGo\',?,?)')
      .run(JSON.stringify({ cancelled: 'viber' }), Date.now())
    db.prepare("INSERT INTO greensms_channel_consents(account,recipient,channel,consented,consented_at,source,updated_at) VALUES(7,'79990000000','viber',1,?,'test',?)")
      .run(Date.now(), Date.now())
    assert.equal(green.queueGreenSms(7, 'cancelled', 'booking-1-cancelled-viber', '79990000000', 'Запись отменена'), true)
    const viberJob = db.prepare("SELECT * FROM greensms_outbox WHERE event_type='cancelled'").get() as any
    assert.equal(viberJob.channel, 'viber')
    assert.equal(viberJob.sender, 'SlotGo')
    assert.equal(green.queueGreenSms(7, 'reminder24h', 'booking-1-reminder-default', '79990000000', 'Напоминание'), true)
    const defaultJob = db.prepare("SELECT * FROM greensms_outbox WHERE event_type='reminder24h'").get() as any
    assert.equal(defaultJob.channel, 'sms')
    db.prepare("UPDATE greensms_outbox SET status='cancelled' WHERE id IN (?,?)").run(viberJob.id, defaultJob.id)

    let sendCount = 0
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/sms/send') {
        sendCount++
        assert.equal(init?.method, 'POST')
        return new Response(JSON.stringify({ request_id: '12345678-1234-1234-1234-123456789012', cost: 1.25, currency: 'RUB' }), { status: 200 })
      }
      if (url.pathname === '/sms/status') {
        assert.equal(url.searchParams.get('id'), '12345678-1234-1234-1234-123456789012')
        return new Response(JSON.stringify({ status_code: 1, status: 'delivered' }), { status: 200 })
      }
      throw new Error('Unexpected GreenSMS endpoint: ' + url.pathname)
    }) as typeof fetch
    assert.equal(await green.processGreenSmsQueue(Date.now() + 1000), 'accepted')
    assert.equal(sendCount, 1)
    assert.equal(await green.processGreenSmsQueue(Date.now() + 62_000), 'polled')
    assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(platformJob.id) as any).status, 'delivered')

    // Some GreenSMS accounts expose the charge only in the status response.
    const statusCostRequestId = '92345678-1234-4234-8234-123456789012'
    const statusCostJob = db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,provider_request_id,created_at,updated_at,channel
    ) VALUES(7,'platform','79990000006','Status cost','SlotGo','test','status-cost-test',?,'accepted',1,0,?,?,?,'sms')`)
      .run(secrets.encryptPlatformSecret('platform-secret'), statusCostRequestId, Date.now(), Date.now())
    const beforeStatusCostFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input))
      assert.equal(url.pathname, '/sms/status')
      assert.equal(url.searchParams.get('id'), statusCostRequestId)
      return new Response(JSON.stringify({ status_code: 1, status: 'delivered', cost: 0.75, currency: 'RUB' }), { status: 200 })
    }) as typeof fetch
    try {
      assert.equal(await green.processGreenSmsQueue(Date.now() + 62_000), 'polled')
      const statusCostRow = db.prepare('SELECT status,provider_cost_minor,provider_cost_currency FROM greensms_outbox WHERE id=?').get(Number(statusCostJob.lastInsertRowid)) as any
      assert.deepEqual(statusCostRow, { status: 'delivered', provider_cost_minor: 75, provider_cost_currency: 'RUB' })
      const polledInteraction = db.prepare("SELECT client_id,status,summary,provider FROM client_interactions WHERE account=7 AND phone='+79990000006'").get() as any
      assert.deepEqual(polledInteraction, { client_id: 102, status: 'delivered', summary: 'SMS доставлено', provider: 'greensms' })
    } finally {
      globalThis.fetch = beforeStatusCostFetch
    }

    const webhookRequestId = '22345678-1234-1234-1234-123456789012'
    const webhookJob = db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,provider_request_id,created_at,updated_at,channel
    ) VALUES(7,'platform','79990000001','Webhook test','SlotGo','created','webhook-test',?,'accepted',0,0,?,?,?,'sms')`)
      .run(secrets.encryptPlatformSecret('platform-secret'), webhookRequestId, Date.now(), Date.now())
    const callback = { type: 'onSMSStatus', uuid: webhookRequestId, dt: '2026-12-26T10:00:00.000Z', status: 'Delivery success', status_code: 1 }
    assert.deepEqual(green.processGreenSmsWebhook(callback), { accepted: true, matched: true, duplicate: false })
    assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(Number(webhookJob.lastInsertRowid)) as any).status, 'delivered')
    const webhookInteraction = db.prepare("SELECT account,client_id,channel,direction,status,summary,provider,provider_event_id,metadata FROM client_interactions WHERE account=7 AND phone='+79990000001'").get() as any
    assert.equal(webhookInteraction.client_id, 101)
    assert.equal(webhookInteraction.channel, 'sms')
    assert.equal(webhookInteraction.direction, 'outbound')
    assert.equal(webhookInteraction.status, 'delivered')
    assert.equal(webhookInteraction.summary, 'SMS доставлено')
    assert.equal(webhookInteraction.provider, 'greensms')
    assert.match(webhookInteraction.provider_event_id, /greensms:/)
    assert.deepEqual(JSON.parse(webhookInteraction.metadata), { reasonCode: '1' })
    assert.deepEqual(green.processGreenSmsWebhook(callback), { accepted: true, matched: true, duplicate: true })
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM client_interactions WHERE account=7 AND phone='+79990000001'").get() as any).n, 1)
    assert.deepEqual(green.processGreenSmsWebhook({ ...callback, status_code: 2, status: 'late failure' }), { accepted: true, matched: true, duplicate: false })
    assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(Number(webhookJob.lastInsertRowid)) as any).status, 'delivered')
    const readCallback={...callback,dt:'2026-12-26T10:01:00.000Z',status:'Message read',status_code:3}
    assert.deepEqual(green.processGreenSmsWebhook(readCallback),{accepted:true,matched:true,duplicate:false})
    assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(Number(webhookJob.lastInsertRowid)) as any).status,'read')
    const readInteraction=db.prepare("SELECT status,summary,provider_event_id,metadata FROM client_interactions WHERE account=7 AND phone='+79990000001' AND status='read'").get() as any
    assert.equal(readInteraction.status,'read')
    assert.equal(readInteraction.summary,'Провайдер подтвердил прочтение SMS')
    assert.equal(readInteraction.provider_event_id,'greensms:'+webhookRequestId+':read')
    assert.deepEqual(JSON.parse(readInteraction.metadata),{reasonCode:'3'})
    assert.deepEqual(green.processGreenSmsWebhook({...callback,dt:'2026-12-26T10:02:00.000Z'}),{accepted:true,matched:true,duplicate:false})
    assert.deepEqual(green.processGreenSmsWebhook({...callback,dt:'2026-12-26T10:03:00.000Z',status:'late delivery failure',status_code:2}),{accepted:true,matched:true,duplicate:false})
    assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(Number(webhookJob.lastInsertRowid)) as any).status,'read')
    const expiredRequestId='72345678-1234-4234-8234-123456789012'
    const expiredJob=db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,status,attempts,next_attempt,
      provider_request_id,created_at,updated_at,channel
    ) VALUES(7,'platform','79990000008','Expired status','SlotGo','created','expired-status-test',?,'accepted',1,0,?,?,?,'sms')`)
      .run(secrets.encryptPlatformSecret('platform-secret'),expiredRequestId,Date.now(),Date.now())
    assert.equal(green.processGreenSmsWebhook({type:'onSMSStatus',uuid:expiredRequestId,status:'Status request expired',status_code:34}).matched,true)
    assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(Number(expiredJob.lastInsertRowid)) as any).status,'unknown')
    const expiredInteraction=db.prepare("SELECT status,summary FROM client_interactions WHERE provider_event_id=?").get('greensms:'+expiredRequestId+':unknown') as any
    assert.deepEqual(expiredInteraction,{status:'unknown',summary:'GreenSMS не смог подтвердить итоговый статус SMS'})
    assert.equal(green.processGreenSmsWebhook({ ...callback, uuid: 'unknown-request-id' }).matched, false)
    assert.equal(green.processGreenSmsWebhook({ type: 'unexpected', uuid: webhookRequestId, status: 'x', status_code: 1 }).reason, 'unsupported_event')

    // A callback can finalize a message while the provider status poll is in flight.
    // A stale "pending" poll response must not downgrade the terminal callback result.
    const pollRaceRequestId = '42345678-1234-4234-8234-123456789012'
    const pollRaceJob = db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,provider_request_id,created_at,updated_at,channel
    ) VALUES(7,'platform','79990000004','Poll race','SlotGo','created','poll-race-test',?,'accepted',0,0,?,?,?,'sms')`)
      .run(secrets.encryptPlatformSecret('platform-secret'), pollRaceRequestId, Date.now(), Date.now())
    globalThis.fetch = (async (input: string | URL | Request) => {
      assert.equal(new URL(String(input)).pathname, '/sms/status')
      green.processGreenSmsWebhook({
        type: 'onSMSStatus', uuid: pollRaceRequestId, status: 'Delivery success', status_code: 1,
      })
      return new Response(JSON.stringify({ status_code: 0, status: 'pending' }), { status: 200 })
    }) as typeof fetch
    assert.equal(await green.processGreenSmsQueue(Date.now() + 61_000), 'polled')
    assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(Number(pollRaceJob.lastInsertRowid)) as any).status, 'delivered')
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/sms/send') {
        sendCount++
        assert.equal(init?.method, 'POST')
        return new Response(JSON.stringify({ request_id: '12345678-1234-1234-1234-123456789012', cost: 1.25, currency: 'RUB' }), { status: 200 })
      }
      if (url.pathname === '/sms/status') {
        return new Response(JSON.stringify({ status_code: 1, status: 'delivered' }), { status: 200 })
      }
      throw new Error('Unexpected GreenSMS endpoint: ' + url.pathname)
    }) as typeof fetch

    const readPollRequestId='62345678-1234-4234-8234-123456789012'
    const readPollNow=Date.now()
    const readPollJob=db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,status,attempts,next_attempt,
      provider_request_id,created_at,updated_at,status_checked_at,channel
    ) VALUES(9,'platform','79990000009','Read poll','SlotGo','created','read-poll-test',?,'delivered',1,0,?,?,?,?,'sms')`)
      .run(secrets.encryptPlatformSecret('platform-secret'),readPollRequestId,readPollNow-10*60_000,readPollNow-10*60_000,readPollNow-6*60_000)
    globalThis.fetch=(async(input:string|URL|Request)=>{
      assert.equal(new URL(String(input)).pathname,'/sms/status')
      return new Response(JSON.stringify({status_code:3,status:'Message read'}),{status:200})
    }) as typeof fetch
    assert.equal(await green.processGreenSmsQueue(readPollNow),'polled')
    assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(Number(readPollJob.lastInsertRowid)) as any).status,'read')
    assert.equal((db.prepare("SELECT status FROM client_interactions WHERE account=9 AND phone='+79990000009' AND provider_event_id=?").get('greensms:'+readPollRequestId+':read') as any).status,'read')
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/sms/send') {
        sendCount++
        assert.equal(init?.method, 'POST')
        return new Response(JSON.stringify({ request_id: '12345678-1234-1234-1234-123456789012', cost: 1.25, currency: 'RUB' }), { status: 200 })
      }
      if (url.pathname === '/sms/status') {
        return new Response(JSON.stringify({ status_code: 1, status: 'delivered' }), { status: 200 })
      }
      throw new Error('Unexpected GreenSMS endpoint: ' + url.pathname)
    }) as typeof fetch

    // A genuine late provider callback can settle an ambiguous send.
    const uncertainRequestId = '32345678-1234-1234-1234-123456789012'
    const uncertainJob = db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,provider_request_id,created_at,updated_at,channel
    ) VALUES(7,'platform','79990000002','Uncertain','SlotGo','created','uncertain-test',?,'unknown',1,0,?,?,?,'sms')`)
      .run(secrets.encryptPlatformSecret('platform-secret'), uncertainRequestId, Date.now(), Date.now())
    assert.equal(green.processGreenSmsWebhook({
      type: 'onSMSStatus', uuid: uncertainRequestId, status: 'Delivery success', status_code: 1,
    }).matched, true)
    assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(Number(uncertainJob.lastInsertRowid)) as any).status, 'delivered')

    const manualJob = db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,created_at,updated_at
    ) VALUES(7,'platform','79990000003','Manual','SlotGo','created','manual-test',?,'unknown',1,0,?,?)`)
      .run(secrets.encryptPlatformSecret('platform-secret'), Date.now(), Date.now())
    assert.equal(green.resolveUnknownGreenSmsMessage(Number(manualJob.lastInsertRowid), 'failed', 'Проверено в кабинете провайдера'), true)
    assert.equal(green.resolveUnknownGreenSmsMessage(Number(manualJob.lastInsertRowid), 'delivered', 'Повторная сверка'), false)
    const manualResolved = db.prepare('SELECT status,error FROM greensms_outbox WHERE id=?').get(Number(manualJob.lastInsertRowid)) as any
    assert.equal(manualResolved.status, 'failed')
    assert.match(manualResolved.error, /Ручная сверка/)

    const testSms = await green.sendGreenSmsTest('platform-secret', 'SlotGo', '+7 (999) 000-00-00', 'Проверка SlotGo', 0, 'platform')
    assert.equal(testSms.ok, true)
    assert.equal(testSms.requestId, '12345678-1234-1234-1234-123456789012')
    assert.equal(testSms.recipient, '79••••••00')
    assert.ok(testSms.id > 0)
    assert.deepEqual(testSms.cost, { amountMinor: 125, currency: 'RUB' })
    const testSmsRow = db.prepare("SELECT account,account_scope,event_type,status,provider_request_id,provider_cost_minor,provider_cost_currency,provider_cost_source FROM greensms_outbox WHERE id=?").get(testSms.id) as any
    assert.deepEqual(testSmsRow, {
      account: 0, account_scope: 'platform', event_type: 'test', status: 'accepted',
      provider_request_id: testSms.requestId, provider_cost_minor: 125,
      provider_cost_currency: 'RUB', provider_cost_source: 'provider_response',
    })
    const testCostAnalytics = green.getGreenSmsCostAnalytics(null, 30)
    assert.ok(testCostAnalytics.currencies.some((row: any) => row.currency === 'RUB' && row.amountMinor >= 125))
    assert.equal(sendCount, 2)

    // Paid Viber and WhatsApp test messages must use the same outbox and cost ledger.
    const originalChannelTestFetch = globalThis.fetch
    const channelRequestPaths: string[] = []
    const viberRequestId = '32345678-1234-4234-8234-123456789012'
    const whatsappRequestId = '42345678-1234-4234-8234-123456789012'
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input))
      channelRequestPaths.push(url.pathname)
      return new Response(JSON.stringify({
        request_id: url.pathname === '/viber/send' ? viberRequestId : whatsappRequestId,
        cost: 0.5, currency: 'RUB',
      }), { status: 200 })
    }) as typeof fetch
    try {
      const viberTest = await green.sendGreenSmsChannelTest(
        'organization-secret', 'viber', 'SlotGo Viber', '+7 999 000-00-11',
        'Проверка Viber', 7, 'organization', 'sms',
      )
      const whatsappTest = await green.sendGreenSmsChannelTest(
        'organization-secret', 'whatsapp', '79991112233', '+7 999 000-00-12',
        '@template: 2265f0d8-1481-4fb5-a236-55aa63cd4ac1 { [[client]]; [[date]] }',
        7, 'organization',
      )
      assert.deepEqual(channelRequestPaths, ['/viber/send', '/whatsapp/send'])
      assert.equal(viberTest.channel, 'viber')
      assert.equal(whatsappTest.channel, 'whatsapp')
      for (const result of [viberTest, whatsappTest]) {
        const row = db.prepare('SELECT account,account_scope,event_type,channel,status,provider_request_id,provider_cost_minor,provider_cost_currency FROM greensms_outbox WHERE id=?').get(result.id) as any
        assert.equal(row.account, 7)
        assert.equal(row.account_scope, 'organization')
        assert.equal(row.event_type, 'test')
        assert.equal(row.channel, result.channel)
        assert.equal(row.status, 'accepted')
        assert.equal(row.provider_request_id, result.requestId)
        assert.equal(row.provider_cost_minor, 50)
        assert.equal(row.provider_cost_currency, 'RUB')
      }
    } finally {
      globalThis.fetch = originalChannelTestFetch
    }

    // Hold accepted fixtures beyond the future reminder scan clock below. Otherwise the worker polls an older Viber/WhatsApp fixture here, and this test's SMS-only fetch stub turns that unrelated poll into poll_retry.
    db.prepare("UPDATE greensms_outbox SET status_checked_at=? WHERE status='accepted'").run(Date.now() + 180_000)

    // Concurrent ticks in one process cannot submit the same queue work twice.
    assert.equal(green.queueGreenSms(7, 'created', 'concurrent-worker-test', '79990000005', 'Одна отправка'), true)
    let releaseSend!: (response: Response) => void
    let concurrentSendCount = 0
    const pendingSend = new Promise<Response>(resolve => { releaseSend = resolve })
    globalThis.fetch = (async () => {
      concurrentSendCount++
      return pendingSend
    }) as typeof fetch
    const firstWorker = green.processGreenSmsQueue(Date.now() + 5_000)
    await Promise.resolve()
    assert.equal(await green.processGreenSmsQueue(Date.now() + 5_000), 'busy')
    assert.equal(concurrentSendCount, 1)
    releaseSend(new Response(JSON.stringify({ request_id: '52345678-1234-4234-8234-123456789012' }), { status: 200 }))
    assert.equal(await firstWorker, 'accepted')
    assert.equal(concurrentSendCount, 1)
    assert.equal((db.prepare("SELECT status FROM greensms_outbox WHERE event_key='concurrent-worker-test'").get() as any).status, 'accepted')
    // Keep this synthetic concurrency fixture out of the later delivery analytics; it is not part of the status-polling scenario.
    db.prepare("UPDATE greensms_outbox SET status_checked_at=? WHERE event_key='concurrent-worker-test'").run(Date.now() + 180_000)
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/sms/send') {
        sendCount++
        assert.equal(init?.method, 'POST')
        return new Response(JSON.stringify({ request_id: '12345678-1234-1234-1234-123456789012', cost: 1.25, currency: 'RUB' }), { status: 200 })
      }
      if (url.pathname === '/sms/status') {
        return new Response(JSON.stringify({ status_code: 1, status: 'delivered' }), { status: 200 })
      }
      throw new Error('Unexpected GreenSMS endpoint: ' + url.pathname)
    }) as typeof fetch

    db.prepare('INSERT INTO greensms_organization_settings(account,mode,sender,secret,updated_at) VALUES(7,?,?,?,?)')
      .run('organization', 'MyShop', secrets.encryptPlatformSecret('organization-secret'), Date.now())
    db.prepare('INSERT INTO greensms_organization_events(account,event_type,enabled,updated_at) VALUES(7,\'changed\',0,?)')
      .run(Date.now())
    assert.equal(green.queueGreenSms(7, 'changed', 'booking-1-disabled', '79990000000', 'Событие выключено'), false)
    db.prepare('UPDATE greensms_organization_events SET enabled=1 WHERE account=7 AND event_type=\'changed\'').run()
    assert.equal(green.queueGreenSms(7, 'changed', 'booking-1-changed', '79990000000', 'Запись изменена'), true)
    const ownJob = db.prepare("SELECT * FROM greensms_outbox WHERE event_type='changed'").get() as any
    assert.equal(ownJob.account_scope, 'organization')
    assert.equal(ownJob.channel, 'sms')
    assert.equal(ownJob.sender, 'MyShop')
    assert.equal(secrets.decryptPlatformSecret(ownJob.secret_snapshot), 'organization-secret')

    plans.assign(8, 'professional')
    assert.equal(green.queueGreenSms(8, 'created', 'booking-8-created', '79990000001', 'Другая организация'), true)
    const otherJob = db.prepare("SELECT * FROM greensms_outbox WHERE account=8").get() as any
    assert.equal(otherJob.account_scope, 'platform')
    assert.equal(secrets.decryptPlatformSecret(otherJob.secret_snapshot), 'platform-secret')
    db.prepare("UPDATE greensms_organization_settings SET mode='disabled' WHERE account=7").run()
    assert.equal(green.queueGreenSms(7, 'cancelled', 'booking-1-cancelled', '79990000000', 'Отмена'), false)
    db.prepare("UPDATE greensms_organization_settings SET mode='organization',secret='' WHERE account=7").run()
    assert.equal(green.queueGreenSms(7, 'cancelled', 'booking-1-no-secret', '79990000000', 'Отмена'), false)
    // Reminder scanning catches up after downtime instead of relying on a narrow 10-minute window.
    db.exec('CREATE TABLE IF NOT EXISTS owners(id INTEGER PRIMARY KEY,company TEXT)')
    db.prepare('INSERT OR IGNORE INTO owners(id,company) VALUES(8,?)').run('Тестовая организация')
    // Move beyond the previous scan interval to exercise a fresh reminder pass.
    const scanNow = Date.now() + 130_000
    const moscowParts = (timestamp: number) => {
      const shifted = new Date(timestamp + 3 * 60 * 60_000)
      return {
        day: shifted.toISOString().slice(0, 10),
        start: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
      }
    }
    const reminder24 = moscowParts(scanNow + 12 * 60 * 60_000)
    const reminder2 = moscowParts(scanNow + 60 * 60_000)
    const tooLate = moscowParts(scanNow + 10 * 60_000)
    const catchUpGap = moscowParts(scanNow + 150 * 60_000)
    db.prepare('INSERT INTO appointments(account,id,details) VALUES(?,?,?)').run(8, 101, JSON.stringify({
      phone: '79990000101', day: reminder24.day, start: reminder24.start,
    }))
    db.prepare('INSERT INTO appointments(account,id,details) VALUES(?,?,?)').run(8, 102, JSON.stringify({
      phone: '79990000102', day: reminder2.day, start: reminder2.start,
    }))
    db.prepare('INSERT INTO appointments(account,id,details) VALUES(?,?,?)').run(8, 104, JSON.stringify({
      phone: '79990000104', day: tooLate.day, start: tooLate.start,
    }))
    db.prepare('INSERT INTO appointments(account,id,details) VALUES(?,?,?)').run(8, 105, JSON.stringify({
      phone: '79990000105', day: catchUpGap.day, start: catchUpGap.start,
    }))
    db.prepare("UPDATE greensms_outbox SET status='failed' WHERE status='queued'").run()
    assert.equal(green.queueGreenSmsReminder(8, { id: 101, details: { phone: '79990000101', day: reminder24.day, start: reminder24.start } }, 'reminder24h'), true)
    assert.equal(green.queueGreenSmsReminder(8, { id: 102, details: { phone: '79990000102', day: reminder2.day, start: reminder2.start } }, 'reminder2h'), true)
    // The shared scheduler decides when these adapters are invoked; the provider worker only drains its own outbox.
    let reminderQueueResult = await green.processGreenSmsQueue(scanNow)
    while (reminderQueueResult === 'polled') {
      reminderQueueResult = await green.processGreenSmsQueue(scanNow)
    }
    assert.equal(reminderQueueResult, 'accepted')
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM greensms_outbox WHERE event_type='reminder24h' AND account=8").get() as any).count, 1)
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM greensms_outbox WHERE event_type='reminder2h' AND account=8").get() as any).count, 1)
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM greensms_outbox WHERE event_key LIKE 'appointment-104-%' OR event_key LIKE 'appointment-105-%'").get() as any).count, 0)

    db.prepare("INSERT INTO greensms_outbox(account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,status,attempts,next_attempt,created_at,updated_at) VALUES(7,'platform','79990000103','Тест','SlotGo','reminder24h','appointment-103-reminder24h-2030-01-01-10',?,'queued',0,0,?,?)")
      .run(secrets.encryptPlatformSecret('platform-secret'), Date.now(), Date.now())
    assert.equal(green.cancelPendingGreenSmsReminders(7, 103), 1)
    assert.equal((db.prepare("SELECT status FROM greensms_outbox WHERE event_key LIKE 'appointment-103-%'").get() as any).status, 'cancelled')


    db.prepare("UPDATE greensms_organization_settings SET mode='organization',secret=? WHERE account=7")
      .run(secrets.encryptPlatformSecret('organization-secret'))
    db.prepare(`UPDATE greensms_channel_settings SET preferred_channel='viber',viber_sender='SlotGo Viber',
      viber_cascade='voice',whatsapp_sender='',whatsapp_templates='{}',updated_at=? WHERE account=7`).run(Date.now())
    assert.equal(green.queueGreenSms(7, 'created', 'booking-viber-no-consent', '79990000009', 'Напоминание Viber'), false)
    db.prepare(`INSERT INTO greensms_channel_consents(account,recipient,channel,consented,consented_at,source,updated_at)
      VALUES(7,'79990000000','viber',1,?,'owner_attestation',?)
      ON CONFLICT(account,recipient,channel) DO UPDATE SET consented=1,consented_at=excluded.consented_at,source=excluded.source,updated_at=excluded.updated_at`).run(Date.now(), Date.now())
    assert.equal(green.queueGreenSms(7, 'created', 'booking-viber-consented', '79990000000', 'Напоминание Viber'), true)
    const viberConsentJob = db.prepare("SELECT * FROM greensms_outbox WHERE event_key='booking-viber-consented'").get() as any
    assert.equal(viberConsentJob.channel, 'viber')
    assert.equal(JSON.parse(viberConsentJob.channel_options).recipientConsentConfirmed, true)
    assert.equal(JSON.parse(viberConsentJob.channel_options).cascade, 'voice')
    assert.equal(viberConsentJob.account_scope, 'organization')
    assert.equal(secrets.decryptPlatformSecret(viberConsentJob.secret_snapshot), 'organization-secret')
    // Revoking consent after queue insertion but before dispatch must stop the worker.
    db.prepare("UPDATE greensms_channel_consents SET consented=0,consented_at=NULL,updated_at=? WHERE account=7 AND recipient='79990000000' AND channel='viber'").run(Date.now())
    db.prepare("UPDATE greensms_outbox SET status='cancelled' WHERE status IN ('queued','budget_blocked') AND id<>?").run(viberConsentJob.id)
    const dispatchNow = Date.now() + 1_000
    db.prepare("UPDATE greensms_outbox SET status_checked_at=? WHERE status='accepted' AND event_type<>'test' AND event_key<>'concurrent-worker-test'").run(dispatchNow)
    let channelDispatchCount = 0
    const beforeConsentFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      channelDispatchCount++
      return new Response(JSON.stringify({ request_id: '12345678-1234-1234-1234-123456789012' }), { status: 200 })
    }) as typeof fetch
    try {
      assert.equal(await green.processGreenSmsQueue(dispatchNow), 'cancelled')
      assert.equal(channelDispatchCount, 0)
      assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(viberConsentJob.id) as any).status, 'cancelled')
    } finally {
      globalThis.fetch = beforeConsentFetch
    }

    const approvedTemplate = '@template: 2265f0d8-1481-4fb5-a236-55aa63cd4ac1 { [[client]]; [[date]] }'
    db.prepare(`UPDATE greensms_channel_settings SET preferred_channel='whatsapp',whatsapp_sender='79991112233',
      whatsapp_templates=?,updated_at=? WHERE account=7`).run(JSON.stringify({ changed: approvedTemplate }), Date.now())
    assert.equal(green.queueGreenSms(7, 'changed', 'booking-whatsapp-no-consent', '79990000000', 'Без согласия не отправлять'), false)
    db.prepare(`INSERT INTO greensms_channel_consents(account,recipient,channel,consented,consented_at,source,updated_at)
      VALUES(7,'79990000000','whatsapp',1,?,'owner_attestation',?)`).run(Date.now(), Date.now())
    assert.equal(green.queueGreenSms(7, 'changed', 'booking-whatsapp-template', '79990000000', 'Не должен использоваться'), true)
    const whatsappJob = db.prepare("SELECT * FROM greensms_outbox WHERE event_key='booking-whatsapp-template'").get() as any
    assert.equal(whatsappJob.channel, 'whatsapp')
    assert.equal(whatsappJob.message, approvedTemplate)
    assert.equal(whatsappJob.sender, '79991112233')
    assert.equal(whatsappJob.account_scope, 'organization')


    db.prepare('UPDATE greensms_platform_channels SET viber_enabled=1,whatsapp_enabled=1,updated_at=? WHERE id=1').run(Date.now())
    db.prepare(`INSERT INTO greensms_channel_settings(account,preferred_channel,viber_sender,viber_cascade,whatsapp_sender,whatsapp_templates,updated_at)
      VALUES(8,'viber','Shared Sender','', '', '{}',?)`).run(Date.now())
    assert.equal(green.queueGreenSms(8, 'changed', 'booking-other-tenant-no-consent', '79990000001', 'Чужое согласие не подходит'), false)

    const accountSevenStats = green.getGreenSmsAnalytics(7, 30)
    assert.equal(accountSevenStats.total, 16)
    assert.equal(accountSevenStats.statuses.delivered, 4)
    assert.equal(accountSevenStats.statuses.read, 1)
    assert.equal(accountSevenStats.statuses.unknown, 1)
    assert.equal(accountSevenStats.delivery.delivered, 5)
    assert.equal(accountSevenStats.delivery.read, 1)
    assert.equal(accountSevenStats.statuses.cancelled, 4)
    assert.equal(accountSevenStats.events.length, 5)
    assert.deepEqual(accountSevenStats.channels.map((row: any) => row.channel).sort(), ['sms','viber','whatsapp'])
    assert.equal(accountSevenStats.daily.length, 30)
    assert.equal(accountSevenStats.delivery.rate, 71.4)
    const accountSevenCosts = green.getGreenSmsCostAnalytics(7, 30)
    assert.equal(accountSevenCosts.pricedMessages, 4)
    assert.equal(accountSevenCosts.currencies[0].currency, 'RUB')
    assert.equal(accountSevenCosts.currencies[0].amountMinor, 300)
    assert.equal(accountSevenCosts.unconfirmedMessages, 7)
    const accountEightStats = green.getGreenSmsAnalytics(8, 7)
    assert.equal(accountEightStats.total, 3)
    assert.equal(accountEightStats.daily.length, 7)
    // Global analytics also includes the superadmin's platform-scoped test message (account=0).
    assert.equal(green.getGreenSmsAnalytics(null, 30).total, 21)

    // The monthly budget guard blocks subsequent sends after provider-confirmed costs reach the limit.
    db.prepare("UPDATE greensms_outbox SET status='failed' WHERE status IN ('queued','accepted')").run()
    // Isolate this assertion from earlier priced messages in the same organization.
    db.prepare("UPDATE greensms_outbox SET provider_cost_minor=NULL,provider_cost_currency=NULL,provider_cost_source=NULL WHERE account=8").run()
    db.prepare("UPDATE greensms_outbox SET provider_cost_minor=100,provider_cost_currency='RUB',provider_cost_source='provider_response' WHERE id=?").run(otherJob.id)
    db.prepare("INSERT INTO greensms_cost_settings(account,monthly_limit_minor,currency,warning_percent,updated_at) VALUES(8,125,'RUB',80,?)")
      .run(Date.now())
    const warningState = green.getGreenSmsBudgetStatus(8)
    assert.equal(warningState.warningReached, true)
    assert.equal(warningState.limitExceeded, false)
    assert.equal(warningState.usagePercent, 80)
    db.prepare("UPDATE greensms_cost_settings SET monthly_limit_minor=100 WHERE account=8").run()
    const budgetState = green.getGreenSmsBudgetStatus(8)
    assert.equal(budgetState.limitExceeded, true)
    assert.equal(budgetState.usagePercent, 100)
    // The earlier tenant-isolation scenario leaves account 8 on Viber without consent.
    // Select SMS explicitly so this budget test exercises the budget guard, not channel consent.
    db.prepare("UPDATE greensms_channel_settings SET preferred_channel='sms',event_channels='{}',updated_at=? WHERE account=8").run(Date.now())
    assert.equal(green.queueGreenSms(8, 'created', 'budget-block-test', '79990000008', 'Не должно отправиться'), true)
    let blockedTestFetchCount = 0
    globalThis.fetch = (async () => {
      blockedTestFetchCount++
      throw new Error('Budget guard must stop before provider request')
    }) as typeof fetch
    const testRowsBeforeBudgetBlock = (db.prepare("SELECT COUNT(*) AS count FROM greensms_outbox WHERE account=8 AND event_type='test'").get() as any).count
    await assert.rejects(
      green.sendGreenSmsTest('organization-secret', 'SlotGo', '79990000008', 'Платный тест SMS', 8, 'organization'),
      (error: Error & { httpStatus?: number }) => error.httpStatus === 409 && /месячного лимита/.test(error.message),
    )
    await assert.rejects(
      green.sendGreenSmsChannelTest('organization-secret', 'viber', 'SlotGo Viber', '79990000008', 'Платный тест Viber', 8, 'organization'),
      (error: Error & { httpStatus?: number }) => error.httpStatus === 409 && /месячного лимита/.test(error.message),
    )
    await assert.rejects(
      green.sendGreenSmsChannelTest(
        'organization-secret', 'whatsapp', '79991112233', '79990000008',
        '@template: 2265f0d8-1481-4fb5-a236-55aa63cd4ac1 { [[client]]; [[date]] }', 8, 'organization',
      ),
      (error: Error & { httpStatus?: number }) => error.httpStatus === 409 && /месячного лимита/.test(error.message),
    )
    assert.equal(blockedTestFetchCount, 0)
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM greensms_outbox WHERE account=8 AND event_type='test'").get() as any).count, testRowsBeforeBudgetBlock)
    assert.equal(await green.processGreenSmsQueue(Date.now() + 2000), 'budget_blocked')
    const budgetBlockedJob = db.prepare("SELECT status,error FROM greensms_outbox WHERE event_key='budget-block-test'").get() as any
    assert.equal(budgetBlockedJob.status, 'budget_blocked')
    assert.match(budgetBlockedJob.error, /месячного лимита/)
    assert.equal(green.getGreenSmsAnalytics(8, 30).statuses.budgetBlocked, 1)
    // Raising the budget releases held messages immediately.
    db.prepare("UPDATE greensms_cost_settings SET monthly_limit_minor=200 WHERE account=8").run()
    db.prepare("UPDATE greensms_outbox SET status='queued',next_attempt=0,error=NULL WHERE account=8 AND status='budget_blocked'").run()
    globalThis.fetch = (async (input: string | URL | Request) => {
      if (new URL(String(input)).pathname === '/sms/send') return new Response(JSON.stringify({ request_id: '22345678-1234-1234-1234-123456789012' }), { status: 200 })
      throw new Error('Unexpected request after budget increase')
    }) as typeof fetch
    assert.equal(await green.processGreenSmsQueue(Date.now() + 3000), 'accepted')

    const restricted = plans.pricing()
    const restrictedProfessional = restricted.plans.find((plan: any) => plan.id === 'professional')!
    restrictedProfessional.options = restrictedProfessional.options.filter((option: string) => option !== 'sms')
    db.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(restricted))
    assert.equal(green.hasGreenSmsAccess(8), false, 'platform account requires the SMS tariff option')
    db.prepare(`INSERT INTO greensms_organization_settings(account,mode,sender,secret,updated_at)
      VALUES(8,'organization','Own Sender',?,?)
      ON CONFLICT(account) DO UPDATE SET mode='organization',sender=excluded.sender,secret=excluded.secret,updated_at=excluded.updated_at`)
      .run(secrets.encryptPlatformSecret('organization-secret'), Date.now())
    assert.equal(green.hasGreenSmsAccess(8), true, 'organization credentials remain available without the platform SMS option')
    db.prepare("UPDATE greensms_organization_settings SET mode='platform' WHERE account=8").run()
    assert.equal(green.hasGreenSmsAccess(8), false)
    assert.equal(green.queueGreenSms(8, 'changed', 'booking-8-no-sms', '79990000001', 'Нет опции'), false)

    // A transient status API failure must be rate-limited instead of polled on
    // every five-second worker tick.
    db.prepare("UPDATE greensms_outbox SET status='failed' WHERE status IN ('queued','accepted')").run()
    db.prepare("UPDATE appointments SET details='{}'").run()
    const pollNow = Date.now() + 10_000_000
    // Existing delivered messages are not part of this retry-backoff scenario.
    db.prepare("UPDATE greensms_outbox SET status_checked_at=? WHERE status='delivered'").run(pollNow + 600_000)
    db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,provider_request_id,created_at,updated_at
    ) VALUES(7,'platform','79990000999','Проверка','SlotGo','created','poll-retry-test',?,'accepted',0,0,
      '12345678-1234-1234-1234-123456789012',?,?)`)
      .run(secrets.encryptPlatformSecret('platform-secret'), pollNow, pollNow)
    let statusPollCount = 0
    globalThis.fetch = (async () => {
      statusPollCount++
      throw new Error('Temporary GreenSMS status outage')
    }) as typeof fetch
    assert.equal(await green.processGreenSmsQueue(pollNow + 61_000), 'poll_retry')
    assert.equal(statusPollCount, 1)
    assert.equal(await green.processGreenSmsQueue(pollNow + 91_000), 'empty')
    assert.equal(statusPollCount, 1)
    assert.equal(await green.processGreenSmsQueue(pollNow + 122_000), 'poll_retry')

    // Interrupted sends are never retried blindly after a worker/process restart.
    db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,created_at,updated_at,channel
    ) VALUES(8,'platform','79990000008','Восстановление','SlotGo','created','stale-sending-test',?,'sending',1,0,?,?, 'sms')`)
      .run(secrets.encryptPlatformSecret('platform-secret'), pollNow - 900_000, pollNow - 900_000)
    assert.equal(green.recoverStaleGreenSmsSending(pollNow), 1)
    const recovered = db.prepare("SELECT status,error FROM greensms_outbox WHERE event_key='stale-sending-test'").get() as any
    assert.equal(recovered.status, 'unknown')
    assert.match(recovered.error, /повторная отправка запрещена/)
    // Clear the intentionally retryable polling fixture before exercising the send path.
    db.prepare("UPDATE greensms_outbox SET status='failed' WHERE status='accepted'").run()

    // SQLite conditional claims are shared across independent connections
    // (the same primitive used by separate Amvera worker processes).
    const claimNow = pollNow + 200_000
    const claimJob = db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,created_at,updated_at
    ) VALUES(8,'platform','79990000881','Cross-process claim','SlotGo','created','cross-process-claim',?,'queued',0,0,?,?)`)
      .run(secrets.encryptPlatformSecret('platform-secret'), claimNow, claimNow)
    const secondConnection = new (await import('better-sqlite3')).default(process.env.SLOTGO_DB!)
    try {
      const claimSql = "UPDATE greensms_outbox SET status='sending',error=NULL,updated_at=? WHERE id=? AND status IN ('queued','budget_blocked') AND next_attempt<=?"
      assert.equal(db.prepare(claimSql).run(claimNow, Number(claimJob.lastInsertRowid), claimNow).changes, 1)
      assert.equal(secondConnection.prepare(claimSql).run(claimNow, Number(claimJob.lastInsertRowid), claimNow).changes, 0)
      db.prepare("UPDATE greensms_outbox SET status='failed' WHERE id=?").run(Number(claimJob.lastInsertRowid))
    } finally {
      secondConnection.close()
    }

    // If a provider request outlives the stale threshold, recovery must not
    // allow its late completion to overwrite unknown or trigger a blind retry.
    const lateRequestJob = db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,created_at,updated_at
    ) VALUES(7,'platform','79990000882','Late provider response','SlotGo','created','late-provider-response',?,'queued',0,0,?,?)`)
      .run(secrets.encryptPlatformSecret('platform-secret'), pollNow + 400_000, pollNow + 400_000)
    let releaseLateSend!: (response: Response) => void
    const lateSendResponse = new Promise<Response>(resolve => { releaseLateSend = resolve })
    globalThis.fetch = (async () => lateSendResponse) as typeof fetch
    const lateSendNow = pollNow + 400_000
    const lateWorker = green.processGreenSmsQueue(lateSendNow)
    await Promise.resolve()
    assert.equal(green.recoverStaleGreenSmsSending(lateSendNow + 11 * 60_000), 1)
    releaseLateSend(new Response(JSON.stringify({
      request_id: '62345678-1234-4234-8234-123456789012', cost: 2, currency: 'RUB',
    }), { status: 200 }))
    assert.equal(await lateWorker, 'unknown')
    const lateRecovered = db.prepare('SELECT status,provider_request_id FROM greensms_outbox WHERE id=?')
      .get(Number(lateRequestJob.lastInsertRowid)) as any
    assert.equal(lateRecovered.status, 'unknown')
    assert.equal(lateRecovered.provider_request_id, '62345678-1234-4234-8234-123456789012')
    assert.equal(green.processGreenSmsWebhook({
      type: 'onSMSStatus', uuid: lateRecovered.provider_request_id, status: 'Delivery success', status_code: 1,
    }).matched, true)
    assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE id=?').get(Number(lateRequestJob.lastInsertRowid)) as any).status, 'delivered')

    // HTTP 408 is ambiguous and must be reconciled, while an explicit 429
    // remains safe to retry with exponential backoff.
    const timeoutJob = db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,created_at,updated_at
    ) VALUES(7,'platform','79990000883','Timeout','SlotGo','created','http-408-unknown',?,'queued',0,0,?,?)`)
      .run(secrets.encryptPlatformSecret('platform-secret'), pollNow + 500_000, pollNow + 500_000)
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'Request timeout' }), { status: 408 })) as typeof fetch
    assert.equal(await green.processGreenSmsQueue(pollNow + 500_000), 'unknown')
    assert.equal((db.prepare('SELECT status,attempts FROM greensms_outbox WHERE id=?').get(Number(timeoutJob.lastInsertRowid)) as any).status, 'unknown')
    const rateLimitJob = db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,created_at,updated_at
    ) VALUES(7,'platform','79990000884','Rate limited','SlotGo','created','http-429-retry',?,'queued',0,0,?,?)`)
      .run(secrets.encryptPlatformSecret('platform-secret'), pollNow + 600_000, pollNow + 600_000)
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'Rate limited' }), { status: 429 })) as typeof fetch
    assert.equal(await green.processGreenSmsQueue(pollNow + 600_000), 'retry')
    const rateLimited = db.prepare('SELECT status,attempts,next_attempt FROM greensms_outbox WHERE id=?')
      .get(Number(rateLimitJob.lastInsertRowid)) as any
    assert.equal(rateLimited.status, 'queued')
    assert.equal(rateLimited.attempts, 1)
    assert.ok(rateLimited.next_attempt > pollNow + 600_000)
    db.prepare("UPDATE greensms_outbox SET status='failed' WHERE id=?").run(Number(rateLimitJob.lastInsertRowid))

    const lateAmbiguousJob = db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,created_at,updated_at
    ) VALUES(7,'platform','79990000885','Ambiguous after retries','SlotGo','created','http-408-after-retries',?,'queued',7,0,?,?)`)
      .run(secrets.encryptPlatformSecret('platform-secret'), pollNow + 700_000, pollNow + 700_000)
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'Request timeout' }), { status: 408 })) as typeof fetch
    assert.equal(await green.processGreenSmsQueue(pollNow + 700_000), 'unknown')
    const lateAmbiguous = db.prepare('SELECT status,attempts FROM greensms_outbox WHERE id=?')
      .get(Number(lateAmbiguousJob.lastInsertRowid)) as any
    assert.equal(lateAmbiguous.status, 'unknown')
    assert.equal(lateAmbiguous.attempts, 8)

    const reliability = green.getGreenSmsReliability(8, pollNow)
    assert.ok(reliability.requiresReview >= 1)
    assert.ok(green.getGreenSmsReliability(7, pollNow).requiresReview >= 2)
    assert.equal(statusPollCount, 2)

  } finally {
    globalThis.fetch = originalFetch
    if (db && db.open) db.close()
    if (previousDb === undefined) delete process.env.SLOTGO_DB
    else process.env.SLOTGO_DB = previousDb
    if (previousKey === undefined) delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE = previousKey
    await rm(directory, { recursive: true, force: true })
  }
})
