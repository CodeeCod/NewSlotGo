import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { createTelegramClientService } from '../server/telegram'

function setup() {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE appointments(id INTEGER PRIMARY KEY,account INTEGER NOT NULL,details TEXT NOT NULL);
    INSERT INTO appointments(id,account,details)
      VALUES(41,7,'{"phone":"+7 999 123-45-67","name":"Клиент"}');
  `)
  const sent: Array<{ chatId: number; text: string }> = []
  const service = createTelegramClientService(db, { token: 'test-token', username: 'SlotGoNotifyBot' }, async (chatId, text) => {
    sent.push({ chatId, text })
  })
  return { db, service, sent }
}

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
  assert.match(sent[1].text, /отключены/)
  db.close()
})
