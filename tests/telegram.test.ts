import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { createTelegramClientService, sanitizeTelegramWebhookInfo } from '../server/telegram'

function setup(syncCrm?: Parameters<typeof createTelegramClientService>[8]) {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE appointments(id INTEGER PRIMARY KEY,account INTEGER NOT NULL,details TEXT NOT NULL);
    INSERT INTO appointments(id,account,details)
      VALUES(41,7,'{"phone":"+7 999 123-45-67","name":"Клиент","biz":0,"branch":0,"service":0,"staff":1,"day":"2027-01-02","start":900}');
    CREATE TABLE owners(id INTEGER PRIMARY KEY,company TEXT);
    INSERT INTO owners(id,company) VALUES(7,'Тестовая организация');
    CREATE TABLE catalogs(account INTEGER PRIMARY KEY,items TEXT);
    INSERT INTO catalogs(account,items) VALUES(7,'[{"name":"Консультация","minutes":60,"active":true}]');
    CREATE TABLE members(id INTEGER,account INTEGER,profile TEXT);
    INSERT INTO members(id,account,profile) VALUES(1,7,'{"name":"Мастер","active":true,"days":[0,1,2,3,4,5,6],"from":540,"to":1200,"branch":0}');
  `)
  db.exec(`CREATE TABLE booking_pages(account INTEGER PRIMARY KEY,slug TEXT UNIQUE,enabled INTEGER); INSERT INTO booking_pages VALUES(7,'salon-name',1); CREATE TABLE booking_page_aliases(slug TEXT PRIMARY KEY,account INTEGER);`)
  const sent: Array<{ chatId: number; text: string; replyMarkup?: { inline_keyboard: Array<Array<{ text: string; url?: string; callback_data?: string }>> } }> = []
  const interactions: Array<Record<string, unknown>> = []
  const service = createTelegramClientService(db, { token: 'test-token', username: 'SlotGoNotifyBot', webhookSecret: 'webhook-secret', publicUrl: 'https://slotgo.ru', enabled: true }, async (chatId, text, replyMarkup) => {
    sent.push({ chatId, text, replyMarkup })
  }, undefined, undefined, () => true, (interaction) => { interactions.push(interaction); return interactions.length },undefined,syncCrm)
  return { db, service, sent, interactions }
}


test('/start opens a native inline menu instead of listing slash commands', async () => {
  const { db, service, sent } = setup()
  await service.handleUpdate({ message: { text: '/start', chat: { id: 9001, type: 'private' }, from: { id: 9001 } } }, 1_000)
  assert.match(sent[0].text, /SLOTGO/)
  assert.deepEqual(sent[0].replyMarkup?.inline_keyboard, [
    [{ text: '✍️ Онлайн-запись', callback_data: 'menu:book' }],
    [{ text: 'ℹ️ Помощь', callback_data: 'menu:help' }, { text: '⚙️ Отключить', callback_data: 'menu:stop' }],
  ])
  db.prepare('INSERT INTO telegram_team_links(account,role,staff_id,chat_id,username,first_name,consent_at,created,updated) VALUES(7,?,?,?,?,?,?,?,?)')
    .run('owner', 0, '9001', 'owner', 'Owner', 1_000, 1_000, 1_000)
  await service.handleUpdate({ message: { text: '/menu', chat: { id: 9001, type: 'private' }, from: { id: 9001 } } }, 1_000)
  const menu = sent[1].replyMarkup?.inline_keyboard.flat().map(button => button.callback_data)
  assert.ok(menu?.includes('menu:today'))
  assert.ok(menu?.includes('menu:week'))
  assert.ok(menu?.includes('menu:stats'))
  db.close()
})

test('inline menu callbacks execute existing role-protected actions', async () => {
  const hooks: string[] = []
  const { db, service, sent } = setup(({db,operation}) => {
    hooks.push(operation+'-'+String(db.inTransaction))
  })
  const now = Date.UTC(2027, 0, 2, 8)
  db.prepare('INSERT INTO telegram_team_links(account,role,staff_id,chat_id,username,first_name,consent_at,created,updated) VALUES(7,?,?,?,?,?,?,?,?)')
    .run('owner', 0, '9001', 'owner', 'Owner', now, now, now)
  await service.handleUpdate({
    callback_query: { id: 'callback-1', data: 'menu:today', from: { id: 9001 }, message: { chat: { id: 9001, type: 'private' } } },
  }, now)
  assert.match(sent[0].text, /Тестовая организация/)
  assert.match(sent[0].text, /№41/)
  await service.handleUpdate({
    callback_query: { id: 'callback-2', data: 'cancel:41', from: { id: 9001 }, message: { chat: { id: 9001, type: 'private' } } },
  }, now)
  const confirmButton = sent[1].replyMarkup?.inline_keyboard.flat().find(button => button.callback_data?.startsWith('confirm:'))
  assert.ok(confirmButton?.callback_data)
  await service.handleUpdate({
    callback_query: { id: 'callback-3', data: confirmButton.callback_data, from: { id: 9001 }, message: { chat: { id: 9001, type: 'private' } } },
  }, now)
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointments WHERE id=41').get() as { n: number }).n, 0)
  assert.match(sent[2].text, /отменена/)
  assert.deepEqual(hooks,['cancel-true'])
  assert.equal(db.prepare("SELECT * FROM appointment_delivery_outbox WHERE channel='slotgo_fanout'").all().length,1)
  db.close()
})

test('Telegram link is optional when bot username is not configured', () => {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE appointments(id INTEGER PRIMARY KEY,account INTEGER,details TEXT)')
  const service = createTelegramClientService(db, {}, async () => {})
  assert.equal(service.issueLink(7, '+7 999 123-45-67', 41), null)
  db.close()
})

test('client explicitly starts bot to bind Telegram to the booking phone and organization', async () => {
  const { db, service, sent } = setup()
  const link = service.issueLink(7, '+7 999 123-45-67', 41, 1_000)
  assert.ok(link)
  assert.match(link.url, /^https:\/\/t\.me\/SlotGoNotifyBot\?start=/)
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({
    message: { text: '/start ' + token, chat: { id: 9001 }, from: { id: 9001, username: 'client' } },
  }, 2_000)
  const row = db.prepare('SELECT account,phone,chat_id,consent_at FROM telegram_client_links').get() as {
    account: number; phone: string; chat_id: string; consent_at: number
  }
  assert.deepEqual(row, { account: 7, phone: '+7 999 123-45-67', chat_id: '9001', consent_at: 2_000 })
  assert.match(sent[0].text, /подключён/)
  db.close()
})

test('one-time link cannot be claimed by another Telegram account or reused after expiry', async () => {
  const { db, service, sent } = setup()
  const link = service.issueLink(7, '+7 999 123-45-67', 41, 10_000)!
  const token = new URL(link.url).searchParams.get('start')!
  const update = (chat: number) => ({
    message: { text: '/start ' + token, chat: { id: chat }, from: { id: chat } },
  })
  await service.handleUpdate(update(9001), 11_000)
  await service.handleUpdate(update(9002), 12_000)
  const count = (db.prepare('SELECT count(*) AS n FROM telegram_client_links').get() as { n: number }).n
  assert.equal(count, 1)
  assert.match(sent[1].text, /уже использована/)
  const expired = service.issueLink(7, '+7 999 123-45-67', 41, 20_000)!
  const expiredToken = new URL(expired.url).searchParams.get('start')!
  await service.handleUpdate({
    message: { text: '/start ' + expiredToken, chat: { id: 9003 }, from: { id: 9003 } },
  }, 20_000 + 15 * 60_000 + 1)
  assert.match(sent[2].text, /устарела/)
  db.close()
})

test('/stop revokes Telegram consent without affecting booking data', async () => {
  const { db, service, sent } = setup()
  const link = service.issueLink(7, '+7 999 123-45-67', 41, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({
    message: { text: '/start ' + token, chat: { id: 9001 }, from: { id: 9001 } },
  }, 2_000)
  await service.handleUpdate({
    message: { text: '/stop', chat: { id: 9001 }, from: { id: 9001 } },
  }, 3_000)
  assert.equal((db.prepare('SELECT count(*) AS n FROM telegram_client_links').get() as { n: number }).n, 0)
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointments').get() as { n: number }).n, 1)
  assert.equal((db.prepare('SELECT count(*) AS n FROM telegram_notification_outbox').get() as { n: number }).n, 0)
  assert.match(sent[1].text, /отключены/)
  db.close()
})

test('Telegram adapter queues both reminder kinds from the shared scheduler', async () => {
  const { db, service } = setup()
  const link = service.issueLink(7, '+7 999 123-45-67', 41, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({
    message: { text: '/start ' + token, chat: { id: 9001 }, from: { id: 9001 } },
  }, 2_000)
  const appointment = { ...JSON.parse((db.prepare('SELECT details FROM appointments WHERE id=41').get() as {details:string}).details), id: 41 }
  assert.equal(service.queueReminder(7, appointment, 'reminder24h', 3_000), true)
  assert.equal(service.queueReminder(7, appointment, 'reminder2h', 3_000), true)
  const rows = db.prepare('SELECT event,due_at FROM telegram_notification_outbox ORDER BY event').all() as {
    event: string; due_at: number
  }[]
  assert.deepEqual(rows.map(row => row.event).sort(), ['reminder_24h', 'reminder_2h'])
  assert.ok(rows.every(row => row.due_at === 3_000))
  db.close()
})

test('Telegram skips obsolete and expired provider reminders and sends the current version', async () => {
  const { db, service, sent } = setup()
  try {
    db.prepare('UPDATE appointments SET version=2 WHERE id=41').run()
    const link = service.issueLink(7, '+7 999 123-45-67', 41, 1_000)!
    await service.handleUpdate({
      message: { text: '/start ' + new URL(link.url).searchParams.get('start'), chat: { id: 9001 }, from: { id: 9001 } },
    }, 2_000)
    const appointment = { ...JSON.parse((db.prepare('SELECT details FROM appointments WHERE id=41').get() as {details:string}).details), id: 41 }
    const now = Date.UTC(2027,0,2,11)
    const before = sent.length
    assert.equal(service.queueReminder(7,appointment,'reminder2h',now,1),true)
    assert.equal(service.queueReminder(7,appointment,'reminder24h',now,2),true)
    assert.equal(service.queueReminder(7,appointment,'reminder2h',now,2),true)
    assert.equal(await service.processPending(now),'sent')
    assert.equal(await service.processPending(now),'sent')
    assert.equal(sent.length,before)
    assert.equal(await service.processPending(now),'sent')
    assert.equal(sent.length,before+1)
  } finally { db.close() }
})

test('new booking notification is queued and sent only to a linked client', async () => {
  const { db, service, sent, interactions } = setup()
  const link = service.issueLink(7, '+7 999 123-45-67', 41, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({
    message: { text: '/start ' + token, chat: { id: 9001 }, from: { id: 9001 } },
  }, 2_000)
  const appointment = JSON.parse((db.prepare('SELECT details FROM appointments WHERE id=41').get() as {details:string}).details)
  service.notifyAppointment(7, { ...appointment, id: 41 }, 'created', 3_000)
  assert.equal(await service.processPending(3_000), 'sent')
  assert.match(sent[sent.length - 1].text, /запись подтверждена/i)
  assert.match(sent[sent.length - 1].text, /Тестовая организация/)
  assert.match(sent[sent.length - 1].text, /Консультация/)
  assert.equal(interactions.length, 1)
  assert.deepEqual(interactions[0], {
    account: 7, phone: '+7 999 123-45-67', eventType: 'telegram_created',
    channel: 'telegram', direction: 'outbound', status: 'accepted',
    summary: 'Уведомление Telegram принято', provider: 'telegram',
    providerEventId: 'telegram:41:created:3000:accepted',
    occurredAt: 3000, metadata: { appointmentId: 41, template: 'created' },
  })
  assert.ok(!['delivered','read','opened','clicked'].includes(String(interactions[0].status)))
  db.close()
})

test('Telegram outbox lease prevents duplicate sends across service instances', async () => {
  const { db, service, sent } = setup()
  const secondSent: string[] = []
  const second = createTelegramClientService(db,
    { token: 'test-token', username: 'SlotGoNotifyBot', webhookSecret: 'webhook-secret', enabled: true },
    async (_chatId, text) => { secondSent.push(text) })
  const link = service.issueLink(7, '+7 999 123-45-67', 41, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + token, chat: { id: 9001 }, from: { id: 9001 } } }, 2_000)
  // Ignore the interactive /start reply; count only outbox deliveries.
  sent.length = 0
  // Linking may enqueue its own confirmation/reminders. Keep this test scoped
  // to the single row whose cross-instance claim is under test.
  db.prepare('DELETE FROM telegram_notification_outbox').run()
  const appointment = JSON.parse((db.prepare('SELECT details FROM appointments WHERE id=41').get() as { details: string }).details)
  service.notifyAppointment(7, { ...appointment, id: 41 }, 'created', 3_000)
  // Reminder rows are independently scheduled by notifyAppointment; exclude
  // them so both workers compete for the same immediate confirmation row.
  db.prepare("DELETE FROM telegram_notification_outbox WHERE event LIKE 'reminder_%'").run()

  const results = await Promise.all([service.processPending(3_000), second.processPending(3_000)])
  assert.equal(results.filter(result => result === 'sent').length, 1)
  assert.equal(sent.length + secondSent.length, 1)
  assert.equal((db.prepare('SELECT count(*) AS n FROM telegram_notification_outbox WHERE event="created"').get() as { n: number }).n, 0)
  db.close()
})

test('Telegram outbox reclaims an expired lease after a worker restart', async () => {
  const { db, service, sent } = setup()
  const link = service.issueLink(7, '+7 999 123-45-67', 41, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + token, chat: { id: 9001 }, from: { id: 9001 } } }, 2_000)
  // Ignore the interactive /start reply; count only outbox deliveries.
  sent.length = 0
  // Remove link-time notifications so the test observes only the leased row.
  db.prepare('DELETE FROM telegram_notification_outbox').run()
  const appointment = JSON.parse((db.prepare('SELECT details FROM appointments WHERE id=41').get() as { details: string }).details)
  service.notifyAppointment(7, { ...appointment, id: 41 }, 'created', 3_000)
  // Keep exactly the immediate confirmation row; the reminder scheduler is
  // deliberately outside this lease-recovery scenario.
  db.prepare("DELETE FROM telegram_notification_outbox WHERE event <> 'created'").run()
  const leasedRow = db.prepare("SELECT id FROM telegram_notification_outbox WHERE event='created'").get() as { id: number }
  assert.ok(leasedRow, 'immediate confirmation must be queued')
  db.prepare('UPDATE telegram_notification_outbox SET processing_until=? WHERE id=?').run(5_000, leasedRow.id)
  assert.equal((db.prepare('SELECT processing_until FROM telegram_notification_outbox WHERE id=?').get(leasedRow.id) as {processing_until:number}).processing_until, 5_000)

  assert.equal(await service.processPending(4_999), 'empty')
  assert.equal(await service.processPending(5_001), 'sent')
  assert.equal(sent.length, 1)
  db.close()
})

test('organization can disable Telegram and then no connection link is issued', () => {
  const { db, service } = setup()
  const saved = service.saveSettings(7, { enabled: false, confirmations: true, reminders24h: true, reminders2h: true })
  assert.equal(saved.enabled, false)
  assert.equal(service.issueLink(7, '+7 999 123-45-67', 41), null)
  db.close()
})

test('cancelling a linked appointment removes reminders and sends cancellation', async () => {
  const { db, service, sent } = setup()
  const link = service.issueLink(7, '+7 999 123-45-67', 41, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({
    message: { text: '/start ' + token, chat: { id: 9001 }, from: { id: 9001 } },
  }, 2_000)
  const appointment = JSON.parse((db.prepare('SELECT details FROM appointments WHERE id=41').get() as {details:string}).details)
  db.prepare('DELETE FROM appointments WHERE id=41').run()
  service.notifyAppointment(7, { ...appointment, id: 41 }, 'cancelled', 3_000)
  assert.equal((db.prepare("SELECT count(*) AS n FROM telegram_notification_outbox WHERE event LIKE 'reminder_%'").get() as {n:number}).n, 0)
  assert.equal(await service.processPending(3_000), 'sent')
  assert.match(sent[sent.length - 1].text, /Запись отменена/)
  db.close()
})


test('webhook diagnostics expose Telegram delivery state without URL credentials or query strings', () => {
  assert.deepEqual(sanitizeTelegramWebhookInfo({
    url: 'https://slotgo.ru/api/telegram/webhook?token=must-not-leak',
    pending_update_count: 3,
    last_error_date: 1_800_000_000,
    last_error_message: 'Wrong response from the webhook: 503 Service Unavailable',
    max_connections: 40,
    allowed_updates: ['message'],
  }), {
    url: 'https://slotgo.ru/api/telegram/webhook',
    pendingUpdateCount: 3,
    lastErrorDate: 1_800_000_000,
    lastErrorMessage: 'Wrong response from the webhook: 503 Service Unavailable',
    maxConnections: 40,
    allowedUpdates: ['message'],
  })
  assert.deepEqual(sanitizeTelegramWebhookInfo({ url: 'http://insecure.example/hook', pending_update_count: -1 }), {
    url: '', pendingUpdateCount: 0, lastErrorDate: null, lastErrorMessage: null,
    maxConnections: null, allowedUpdates: [],
  })
})

test('incoming Telegram updates are durable, deduplicated and retried after transient failures', async () => {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE appointments(id INTEGER PRIMARY KEY,account INTEGER NOT NULL,details TEXT NOT NULL);
    CREATE TABLE owners(id INTEGER PRIMARY KEY,company TEXT);
    CREATE TABLE catalogs(account INTEGER PRIMARY KEY,items TEXT);
    CREATE TABLE members(id INTEGER,account INTEGER,profile TEXT);
    CREATE TABLE booking_pages(account INTEGER PRIMARY KEY,slug TEXT UNIQUE,enabled INTEGER);
    CREATE TABLE booking_page_aliases(slug TEXT PRIMARY KEY,account INTEGER);
    INSERT INTO owners(id,company) VALUES(1,'Test company');
    INSERT INTO booking_pages(account,slug,enabled) VALUES(1,'test-salon',1);
  `)
  const service = createTelegramClientService(db,
    { token: 'test-token', username: 'SlotGoNotifyBot', webhookSecret: 'webhook-secret', enabled: true, publicUrl: 'https://slotgo.ru' },
    async () => { throw new Error('fetch failed') })
  const update = { update_id: 101, message: { text: '/book test-salon', chat: { id: 9001 }, from: { id: 9001 } } }
  assert.equal(service.enqueueIncoming(update, 1_000), true)
  assert.equal(service.enqueueIncoming(update, 1_001), false)
  assert.equal(await service.processIncoming(1_000), 'retry')
  const row = db.prepare('SELECT attempts,next_attempt,last_error FROM telegram_incoming_updates WHERE update_id=101').get() as {
    attempts: number; next_attempt: number; last_error: string
  }
  assert.equal(row.attempts, 1)
  assert.equal(row.next_attempt, 6_000)
  assert.equal(row.last_error, 'fetch failed')
  assert.deepEqual(service.getDiagnostics(2_000), {
    incoming: { pending: 1, due: 0, oldestReceivedAt: 1_000, oldestAgeMs: 1_000 },
    notifications: { pending: 0, due: 0, clientPending: 0, teamPending: 0 },
    workers: { incomingBusy: false, clientBusy: false, teamBusy: false },
  })
  assert.equal(await service.processIncoming(6_000), 'retry')
  db.close()
})

test('Telegram event log records safe operational events without client identifiers', () => {
  const { db, service } = setup()
  service.logEvent('incoming', 'start', 'received')
  service.logEvent('webhook', 'secret_rejected', 'error', 'Webhook secret validation failed')
  const rows = db.prepare('SELECT category,event,status,message FROM telegram_event_logs ORDER BY id').all() as any[]
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[0], { category: 'incoming', event: 'start', status: 'received', message: null })
  assert.equal(rows[1].message, 'Webhook secret validation failed')
  db.close()
})

test('outgoing Telegram messages log attempts and success without storing message content', async () => {
  const { db, service, sent } = setup()
  const link = service.issueLink(7, '+7 999 123-45-67', 41, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + token, chat: { id: 9001 }, from: { id: 9001 } } }, 2_000)
  const rows = db.prepare("SELECT status,message FROM telegram_event_logs WHERE category='outgoing'").all() as any[]
  assert.ok(rows.some(row => row.status === 'attempt'))
  assert.ok(rows.some(row => row.status === 'success'))
  assert.ok(rows.every(row => typeof row.message === 'string'))
  assert.ok(rows.every(row => ![sent[0]?.text, '+7 999 123-45-67', 'Клиент', token, 'test-token'].some(secret => secret && row.message.includes(secret))))
  db.close()
})

test('help command opens the role-aware inline menu', async () => {
  const { db, service, sent } = setup()
  await service.handleUpdate({ message: { text: '/help', chat: { id: 9401 }, from: { id: 9401 } } }, 1_000)
  assert.match(sent[0].text, /SLOTGO/)
  const buttons = sent[0].replyMarkup?.inline_keyboard.flat().map(button => button.callback_data)
  assert.ok(buttons?.includes('menu:book'))
  assert.ok(buttons?.includes('menu:help'))
  assert.ok(buttons?.includes('menu:stop'))
  assert.ok(!sent[0].text.includes('/today'))
  db.close()
})

test('owner /today command lists organization bookings including client phone', async () => {
  const { db, service, sent } = setup()
  const link = service.issueTeamLink(7, 'owner', undefined, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + token, chat: { id: 9402 }, from: { id: 9402 } } }, 2_000)
  await service.handleUpdate({ message: { text: '/today', chat: { id: 9402 }, from: { id: 9402 } } }, Date.UTC(2027, 0, 1, 21))
  assert.match(sent[sent.length - 1].text, /Клиент/)
  assert.match(sent[sent.length - 1].text, /Телефон: \+7 999 123-45-67/)
  assert.match(sent[sent.length - 1].text, /Консультация/)
  db.close()
})

test('staff /today command hides client phone', async () => {
  const { db, service, sent } = setup()
  const link = service.issueTeamLink(7, 'staff', 1, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + token, chat: { id: 9403 }, from: { id: 9403 } } }, 2_000)
  await service.handleUpdate({ message: { text: '/today', chat: { id: 9403 }, from: { id: 9403 } } }, Date.UTC(2027, 0, 1, 21))
  assert.match(sent[sent.length - 1].text, /Клиент/)
  assert.doesNotMatch(sent[sent.length - 1].text, /Телефон:/)
  db.close()
})

test('client /next lists only the appointment linked to their phone', async () => {
  const { db, service, sent } = setup()
  const link = service.issueLink(7, '+7 999 123-45-67', 41, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + token, chat: { id: 9404 }, from: { id: 9404 } } }, 2_000)
  await service.handleUpdate({ message: { text: '/next', chat: { id: 9404 }, from: { id: 9404 } } }, Date.UTC(2027, 0, 1, 21))
  assert.match(sent[sent.length - 1].text, /Тестовая организация/)
  assert.match(sent[sent.length - 1].text, /Консультация/)
  db.close()
})

test('incoming Telegram updates are durably queued and deduplicated by update_id', async () => {
  const { db, service } = setup()
  const update = { update_id: 812345, message: { text: '/help', chat: { id: 9001 }, from: { id: 9001 } } }
  assert.equal(service.enqueueIncoming(update, 10_000), true)
  assert.equal(service.enqueueIncoming(update, 10_001), false)
  assert.equal((db.prepare('SELECT count(*) AS count FROM telegram_incoming_updates').get() as any).count, 1)
  assert.equal(await service.processIncoming(10_002), 'processed')
  assert.equal((db.prepare('SELECT count(*) AS count FROM telegram_incoming_updates').get() as any).count, 0)
  db.close()
})

test('incoming Telegram update failures remain queued for retry', async () => {
  const { db, service } = setup()
  const update = { update_id: 812346, message: { text: '/stop', chat: { id: 9002 }, from: { id: 9002 } } }
  service.enqueueIncoming(update, 20_000)
  // Force a real processing failure inside handleUpdate without replacing its closure.
  db.exec('DROP TABLE telegram_client_links')
  assert.equal(await service.processIncoming(20_001), 'retry')
  const row = db.prepare('SELECT attempts,next_attempt,last_error FROM telegram_incoming_updates WHERE update_id=?').get(812346) as any
  assert.equal(row.attempts, 1)
  assert.match(row.last_error, /telegram_client_links/)
  assert.ok(row.next_attempt > 20_001)
  db.close()
})


test('owner and staff can connect separately and receive only their authorized booking alerts', async () => {
  const { db, service, sent } = setup()
  const ownerLink = service.issueTeamLink(7, 'owner', undefined, 1_000)!
  const staffLink = service.issueTeamLink(7, 'staff', 1, 1_000)!
  const ownerToken = new URL(ownerLink.url).searchParams.get('start')!
  const staffToken = new URL(staffLink.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + ownerToken, chat: { id: 9101 }, from: { id: 9101 } } }, 2_000)
  await service.handleUpdate({ message: { text: '/start ' + staffToken, chat: { id: 9102 }, from: { id: 9102 } } }, 2_001)
  assert.deepEqual(service.getTeamSettings(7, 'owner'), { enabled: true, linked: true, configured: true, role: 'owner' })
  assert.deepEqual(service.getTeamSettings(7, 'staff', 1), { enabled: true, linked: true, configured: true, role: 'staff' })
  const appointment = JSON.parse((db.prepare('SELECT details FROM appointments WHERE id=41').get() as { details: string }).details)
  service.notifyTeamAppointment(7, { ...appointment, id: 41 }, 'created', 3_000)
  assert.equal(await service.processTeamPending(3_000), 'sent')
  assert.equal(await service.processTeamPending(3_001), 'sent')
  assert.deepEqual(sent.slice(-2).map(item => item.chatId).sort(), [9101, 9102])
  assert.ok(sent.slice(-2).every(item => /Новая запись/.test(item.text)))
  assert.ok(sent.slice(-2).every(item => /Телефон: \+7 999 123-45-67/.test(item.text)))
  db.close()
})

test('staff Telegram settings disable only that staff member notifications', async () => {
  const { db, service, sent } = setup()
  const ownerLink = service.issueTeamLink(7, 'owner', undefined, 1_000)!
  const staffLink = service.issueTeamLink(7, 'staff', 1, 1_000)!
  for (const [token, chat] of [
    [new URL(ownerLink.url).searchParams.get('start')!, 9201],
    [new URL(staffLink.url).searchParams.get('start')!, 9202],
  ] as const) {
    await service.handleUpdate({ message: { text: '/start ' + token, chat: { id: chat }, from: { id: chat } } }, 2_000)
  }
  service.saveTeamSettings(7, 'staff', 1, false)
  const appointment = JSON.parse((db.prepare('SELECT details FROM appointments WHERE id=41').get() as { details: string }).details)
  service.notifyTeamAppointment(7, { ...appointment, id: 41 }, 'changed', 3_000)
  assert.equal(await service.processTeamPending(3_000), 'sent')
  assert.deepEqual(sent.filter(item => /Запись изменена/.test(item.text)).map(item => item.chatId), [9201])
  assert.equal(service.getTeamSettings(7, 'staff', 1).enabled, false)
  db.close()
})

test('/stop disconnects owner and staff Telegram links without deleting appointments', async () => {
  const { db, service } = setup()
  const link = service.issueTeamLink(7, 'owner', undefined, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + token, chat: { id: 9301 }, from: { id: 9301 } } }, 2_000)
  await service.handleUpdate({ message: { text: '/stop', chat: { id: 9301 }, from: { id: 9301 } } }, 3_000)
  assert.equal(service.getTeamSettings(7, 'owner').linked, false)
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointments').get() as { n: number }).n, 1)
  db.close()
})


test('client must explicitly confirm cancellation and can cancel only their linked booking', async () => {
  const { db, service, sent } = setup()
  const now = Date.UTC(2027, 0, 1, 21)
  const link = service.issueLink(7, '+7 999 123-45-67', 41, now - 2_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + token, chat: { id: 9501 }, from: { id: 9501 } } }, now - 1_000)
  await service.handleUpdate({ message: { text: '/cancel 41', chat: { id: 9501 }, from: { id: 9501 } } }, now)
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointments').get() as { n: number }).n, 1)
  const code = sent[sent.length - 1].replyMarkup?.inline_keyboard.flat().find(button => button.callback_data?.startsWith('confirm:'))?.callback_data?.slice('confirm:'.length)
  assert.ok(code)
  await service.handleUpdate({ callback_query: { id: 'confirm-client-cancel', data: 'confirm:' + code, from: { id: 9501 }, message: { chat: { id: 9501, type: 'private' } } } }, now + 1_000)
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointments').get() as { n: number }).n, 0)
  assert.equal((db.prepare("SELECT count(*) AS n FROM telegram_event_logs WHERE category='action' AND event='booking_cancelled' AND status='success'").get() as { n: number }).n, 1)
  assert.match(sent[sent.length - 1].text, /отменена/)
  await new Promise(resolve => setImmediate(resolve))
  db.close()
})

test('Telegram cancellation is denied when chat is not linked to the appointment client', async () => {
  const { db, service, sent } = setup()
  await service.handleUpdate({ message: { text: '/cancel 41', chat: { id: 9502 }, from: { id: 9502 } } }, 3_000)
  assert.equal((db.prepare('SELECT count(*) AS n FROM telegram_pending_actions').get() as { n: number }).n, 0)
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointments').get() as { n: number }).n, 1)
  assert.match(sent[sent.length - 1].text, /нет прав/)
  db.close()
})

test('client reschedule validates availability and changes booking only after confirmation', async () => {
  const { db, service, sent } = setup()
  const link = service.issueLink(7, '+7 999 123-45-67', 41, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + token, chat: { id: 9503 }, from: { id: 9503 } } }, 2_000)
  const now = Date.UTC(2027, 0, 1, 21)
  db.prepare('UPDATE appointments SET version=4 WHERE id=41').run()
  await service.handleUpdate({ message: { text: '/move 41 2027-01-03 10:00', chat: { id: 9503 }, from: { id: 9503 } } }, now)
  const code = sent[sent.length - 1].replyMarkup?.inline_keyboard.flat().find(button => button.callback_data?.startsWith('confirm:'))?.callback_data?.slice('confirm:'.length)
  assert.ok(code)
  const before = JSON.parse((db.prepare('SELECT details FROM appointments WHERE id=41').get() as { details: string }).details)
  assert.equal(before.day, '2027-01-02')
  await service.handleUpdate({ callback_query: { id: 'confirm-client-move', data: 'confirm:' + code, from: { id: 9503 }, message: { chat: { id: 9503, type: 'private' } } } }, now + 1)
  const after = JSON.parse((db.prepare('SELECT details FROM appointments WHERE id=41').get() as { details: string }).details)
  assert.equal(after.day, '2027-01-03')
  assert.equal(after.start, 600)
  // The service may also emit a queued notification; assert the move reply itself was sent, not that it was the final outbound message.
  assert.ok(sent.some(message => /перенесена/.test(message.text)))
  await new Promise(resolve => setImmediate(resolve))
  db.close()
})

test('pending Telegram booking actions expire and cannot be confirmed later', async () => {
  const { db, service, sent } = setup()
  const link = service.issueLink(7, '+7 999 123-45-67', 41, 1_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + token, chat: { id: 9504 }, from: { id: 9504 } } }, 2_000)
  await service.handleUpdate({ message: { text: '/cancel 41', chat: { id: 9504 }, from: { id: 9504 } } }, 3_000)
  const code = sent[sent.length - 1].replyMarkup?.inline_keyboard.flat().find(button => button.callback_data?.startsWith('confirm:'))?.callback_data?.slice('confirm:'.length)
  assert.ok(code)
  await service.handleUpdate({ callback_query: { id: 'confirm-expired', data: 'confirm:' + code, from: { id: 9504 }, message: { chat: { id: 9504, type: 'private' } } } }, 3_000 + 5 * 60_000 + 1)
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointments').get() as { n: number }).n, 1)
  assert.match(sent[sent.length - 1].text, /срок действия истёк/)
  db.close()
})


test('Telegram cancellation confirmation is rejected after the appointment has started', async () => {
  const { db, service, sent } = setup()
  const now = Date.UTC(2027, 0, 2, 11, 58)
  const link = service.issueLink(7, '+7 999 123-45-67', 41, now - 2_000)!
  const token = new URL(link.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + token, chat: { id: 9505 }, from: { id: 9505 } } }, now - 1_000)
  await service.handleUpdate({ message: { text: '/cancel 41', chat: { id: 9505 }, from: { id: 9505 } } }, now)
  const code = sent[sent.length - 1].replyMarkup?.inline_keyboard.flat().find(button => button.callback_data?.startsWith('confirm:'))?.callback_data?.slice('confirm:'.length)
  assert.ok(code)
  await service.handleUpdate({ callback_query: { id: 'confirm-started', data: 'confirm:' + code, from: { id: 9505 }, message: { chat: { id: 9505, type: 'private' } } } }, Date.UTC(2027, 0, 2, 12, 1))
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointments').get() as { n: number }).n, 1)
  assert.match(sent[sent.length - 1].text, /уже началась/)
  db.close()
})


test('Telegram /week shows seven-day schedule with owner and staff access boundaries', async () => {
  const { db, service, sent } = setup()
  db.exec(`
    INSERT INTO appointments(id,account,details)
      VALUES(42,7,'{"phone":"+7 999 000-00-00","name":"Другой клиент","biz":0,"branch":0,"service":0,"staff":2,"day":"2027-01-03","start":660}');
    INSERT INTO members(id,account,profile)
      VALUES(2,7,'{"name":"Другой мастер","active":true,"days":[0,1,2,3,4,5,6],"from":540,"to":1200,"branch":0}');
  `)
  const ownerLink = service.issueTeamLink(7, 'owner', undefined, 1_000)!
  const staffLink = service.issueTeamLink(7, 'staff', 1, 1_000)!
  const ownerToken = new URL(ownerLink.url).searchParams.get('start')!
  const staffToken = new URL(staffLink.url).searchParams.get('start')!
  await service.handleUpdate({ message: { text: '/start ' + ownerToken, chat: { id: 9601 }, from: { id: 9601 } } }, 2_000)
  await service.handleUpdate({ message: { text: '/start ' + staffToken, chat: { id: 9602 }, from: { id: 9602 } } }, 2_001)
  const now = Date.UTC(2027, 0, 1, 21)
  await service.handleUpdate({ message: { text: '/week', chat: { id: 9601 }, from: { id: 9601 } } }, now)
  const ownerMessage = sent[sent.length - 1].text
  assert.match(ownerMessage, /расписание на 7 дней/)
  assert.match(ownerMessage, /№41/)
  assert.match(ownerMessage, /№42/)
  assert.match(ownerMessage, /Другой клиент/)
  await service.handleUpdate({ message: { text: '/week', chat: { id: 9602 }, from: { id: 9602 } } }, now)
  const staffMessage = sent[sent.length - 1].text
  assert.match(staffMessage, /№41/)
  assert.doesNotMatch(staffMessage, /№42|Другой клиент|Телефон:/)
  db.close()
})


test("/book opens the selected organization's public booking page with a Telegram button", async () => {
  const { db, service, sent } = setup()
  await service.handleUpdate({
    message: { text: '/book salon-name', chat: { id: 9001 }, from: { id: 9001 } },
  }, 5_000)
  assert.match(sent[0].text, /Тестовая организация/)
  assert.deepEqual(sent[0].replyMarkup, {
    inline_keyboard: [[{ text: 'Открыть онлайн-запись', url: 'https://slotgo.ru/book/salon-name' }]],
  })
  db.close()
})

test('/book rejects unknown or malformed organization addresses', async () => {
  const { db, service, sent } = setup()
  await service.handleUpdate({
    message: { text: '/book unknown-salon', chat: { id: 9001 }, from: { id: 9001 } },
  }, 5_000)
  assert.match(sent[0].text, /не удалось открыть онлайн-запись/i)
  await service.handleUpdate({
    message: { text: '/book', chat: { id: 9001 }, from: { id: 9001 } },
  }, 6_000)
  assert.match(sent[1].text, /АДРЕС_ЗАПИСИ/)
  db.close()
})

test('/stats returns organization-wide monthly aggregates to owners and only assigned bookings to staff', async () => {
  const { db, service, sent } = setup()
  db.prepare('UPDATE catalogs SET items=? WHERE account=?').run(JSON.stringify([
    { name: 'Консультация', minutes: 60, price: 2500, active: true },
  ]), 7)
  db.prepare('INSERT INTO members(id,account,profile) VALUES(2,7,?)').run(JSON.stringify({
    name: 'Второй мастер', active: true, days: [0,1,2,3,4,5,6], from: 540, to: 1200, branch: 0,
  }))
  db.prepare('INSERT INTO appointments(id,account,details) VALUES(42,7,?)').run(JSON.stringify({
    phone: '+7 999 222-33-44', name: 'Другой клиент', biz: 0, branch: 0,
    service: 0, staff: 2, day: '2027-01-10', start: 960,
  }))
  const now = Date.parse('2027-01-15T12:00:00.000Z')
  db.prepare('INSERT INTO telegram_team_links(account,role,staff_id,chat_id,username,first_name,consent_at,created,updated) VALUES(7,?,?,?,?,?,?,?,?)')
    .run('owner', 0, '9001', 'owner', 'Owner', now, now, now)
  await service.handleUpdate({ message: { text: '/stats', chat: { id: 9001 }, from: { id: 9001 } } }, now)
  assert.match(sent[sent.length - 1].text, /Записей: 2/)
  assert.match(sent[sent.length - 1].text, /5[\s\u00a0\u202f]?000 ₽/)
  db.prepare('DELETE FROM telegram_team_links WHERE chat_id=?').run('9001')
  db.prepare('INSERT INTO telegram_team_links(account,role,staff_id,chat_id,username,first_name,consent_at,created,updated) VALUES(7,?,?,?,?,?,?,?,?)')
    .run('staff', 1, '9001', 'staff', 'Staff', now, now, now)
  await service.handleUpdate({ message: { text: '/stats', chat: { id: 9001 }, from: { id: 9001 } } }, now)
  assert.match(sent[sent.length - 1].text, /Записей: 1/)
  assert.match(sent[sent.length - 1].text, /2[\s\u00a0\u202f]?500 ₽/)
  db.close()
})


test('Telegram diagnostics log meaningful delivery details without exposing message content', async () => {
  const { db, service } = setup()
  service.logEvent('incoming', 'today', 'received', 'Команда /today получена')
  service.logEvent('outgoing', 'team_schedule', 'attempt', 'Вызов Telegram Bot API sendMessage')
  const rows = db.prepare('SELECT category,event,status,message FROM telegram_event_logs ORDER BY id').all() as Array<{category:string;event:string;status:string;message:string}>
  assert.deepEqual(rows.map(row => [row.category,row.event,row.status]), [
    ['incoming','today','received'], ['outgoing','team_schedule','attempt'],
  ])
  assert.equal(rows[0].message, 'Команда /today получена')
  assert.equal(rows[1].message, 'Вызов Telegram Bot API sendMessage')
  assert.deepEqual(service.getDiagnostics().incoming, { pending: 0, due: 0, oldestReceivedAt: null, oldestAgeMs: 0 })
  db.close()
})

test('Telegram outboxes stop ambiguous sends, recover only unsent claims and retry 429', async () => {
  const {db}=setup()
  try {
    const visit={...JSON.parse((db.prepare('SELECT details FROM appointments WHERE id=41').get() as any).details),id:41}
    db.prepare("INSERT INTO telegram_client_links(account,phone,chat_id,consent_at,created,updated) VALUES(7,?,'55',1,1,1)").run(visit.phone)
    db.exec("INSERT INTO telegram_team_links(account,role,staff_id,chat_id,consent_at,created,updated) VALUES(7,'owner',0,'56',1,1,1)")
    let calls=0
    const worker=createTelegramClientService(db,{enabled:true,token:'test'},async()=>{
      calls++
      if(calls===1) throw new Error('lost response')
      if(calls===2) throw Object.assign(new Error('rate limit'),{httpStatus:429})
    },undefined,undefined,()=>true,()=>{throw new Error('CRM unavailable')})
    worker.notifyAppointment(7,visit,'created',1000)
    assert.equal(await worker.processPending(1000),'unknown')
    assert.equal(await worker.processPending(500000),'empty')
    assert.equal(calls,1)
    worker.notifyAppointment(7,visit,'changed',2000)
    assert.equal(await worker.processPending(2000),'retry')
    assert.equal(await worker.processPending(31999),'empty')
    assert.equal(await worker.processPending(32000),'sent')
    assert.equal(await worker.processPending(500000),'empty')
    assert.equal(calls,3)
    worker.notifyTeamAppointment(7,visit,'created')
    db.exec("UPDATE telegram_team_notification_outbox SET processing_until=5,delivery_state='sending'")
    assert.equal(await worker.processTeamPending(Date.now()+1),'empty')
    for (const table of ['telegram_notification_outbox','telegram_team_notification_outbox']) {
      assert.equal((db.prepare('SELECT delivery_state FROM '+table).get() as any).delivery_state,'unknown')
    }
    assert.equal(calls,3)
  } finally { db.close() }
})
