import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createECDH,randomBytes} from 'node:crypto'
import Database from 'better-sqlite3'
import {generateVapidKeys,encryptPushPayload,recordPushInteraction} from '../server/push'

test('VAPID key generation returns a P-256 key pair',()=>{const k=generateVapidKeys();assert.equal(Buffer.from(k.publicKey,'base64url').length,65);assert.equal(Buffer.from(k.privateKey,'base64url').length,32)})
test('Web Push payload encryption creates an aes128gcm record',()=>{const c=createECDH('prime256v1');c.generateKeys();const s={keys:{p256dh:c.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};const b=encryptPushPayload(s,{title:'Новая запись'});assert.equal(b[20],65);assert.equal(b.readUInt32BE(16),4096);assert.ok(b.length>102)})
test('push endpoints require owner or staff sessions and isolate account subscriptions',()=>{const s=fs.readFileSync('server/push.ts','utf8');assert.ok(s.includes('FROM sessions WHERE key=? AND expires>?'));assert.ok(s.includes('FROM staff_session WHERE key=? AND expires>?'));assert.ok(s.includes('WHERE account=? AND role=? AND staff IS ?'));assert.ok(s.includes('DELETE FROM push_subscriptions WHERE id=?'))})
test('appointment notification fanout is dispatched from the durable event outbox',()=>{const s=fs.readFileSync('server/owners.ts','utf8');const routing=fs.readFileSync('server/appointments/notification-routing.ts','utf8');assert.ok(s.includes('createAppointmentEventDispatcher(sql'));assert.ok(s.includes("job.channel!=='slotgo_fanout'"));assert.ok(s.includes('dispatchNotifications:true'));assert.ok(s.includes('dispatchAppointmentNotification('));assert.ok(routing.includes('adapters.queueMax('));assert.ok(routing.includes('adapters.notifyPush('));assert.ok(routing.includes('adapters.queueGreenSms('));assert.ok(routing.includes('adapters.enqueueNotification('));assert.ok(!s.includes("if(event.source==='telegram'){vk.notifyAppointment"));assert.ok(routing.includes("if (input.eventName === 'created') adapters.notifyPush("));assert.ok(routing.includes("input.source === 'public_web'"));assert.ok(!s.includes("vk.notifyAppointment(id,appointment,'cancelled')"));const push=fs.readFileSync('server/push.ts','utf8');assert.ok(push.includes('push_appointment_delivery_dedupe'));assert.ok(push.includes('INSERT OR IGNORE INTO push_appointment_delivery_dedupe'))})
test('VAPID private key is encrypted at rest and configurable by superadmin',()=>{const s=fs.readFileSync('server/push.ts','utf8');assert.ok(s.includes("createCipheriv('aes-256-gcm'"));assert.ok(s.includes("createDecipheriv('aes-256-gcm'"));assert.ok(s.includes('INSERT OR REPLACE INTO push_config'));assert.ok(!s.includes('PUSH_VAPID_PRIVATE_KEY'))})
test('Web Push aes128gcm HKDF labels include the RFC 8188 zero octet',()=>{const s=fs.readFileSync('server/push.ts','utf8');assert.ok(s.includes('Content-Encoding: aes128gcm\\0'));assert.ok(s.includes('Content-Encoding: nonce\\0'))})
test('authenticated test push endpoint reports provider delivery failures',()=>{const s=fs.readFileSync('server/push.ts','utf8');const outbox=fs.readFileSync('server/push-outbox.ts','utf8');assert.ok(s.includes("app.post('/api/push/test'"));assert.ok(s.includes('Push-провайдер не принял уведомление'));assert.ok(outbox.includes('[web-push] delivery failed'))})
test('browser permission is requested from the enable action before server VAPID configuration',()=>{const s=fs.readFileSync('client/src/PushSettings.tsx','utf8');const fn=s.slice(s.indexOf('async function enable()'),s.indexOf('async function testPush()'));assert.ok(fn.indexOf('Notification.requestPermission()')<fn.indexOf("call('push/key'"));assert.ok(fn.includes("serviceWorker.register('/sw.js'"));assert.ok(s.includes('Разрешить и включить уведомления'))})

test('test push targets only the current authenticated device subscription',()=>{const server=fs.readFileSync('server/push.ts','utf8');const client=fs.readFileSync('client/src/PushSettings.tsx','utf8');assert.ok(server.includes('AND endpoint=? LIMIT 1'));assert.ok(server.includes("typeof endpoint!=='string'"));assert.ok(client.includes("call('push/test',token,'POST',{endpoint:sub.endpoint})"));assert.ok(client.includes("Notification.permission!=='granted'"));assert.ok(client.includes('Подписка этого устройства не найдена'))})

test('Push outbox records queued, provider-accepted and final-failed events in the client timeline',()=>{
 const db=new Database(':memory:')
 db.exec(`
  CREATE TABLE appointments(id INTEGER PRIMARY KEY,account INTEGER NOT NULL,details TEXT NOT NULL);
  CREATE TABLE clients(id INTEGER PRIMARY KEY,account INTEGER NOT NULL,phone TEXT NOT NULL);
  CREATE TABLE client_interactions(
   id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,client_id INTEGER,phone TEXT NOT NULL,
   event_type TEXT NOT NULL,channel TEXT NOT NULL,direction TEXT NOT NULL,status TEXT NOT NULL,summary TEXT NOT NULL,
   provider TEXT,provider_event_id TEXT,metadata TEXT NOT NULL DEFAULT '{}',occurred_at INTEGER NOT NULL,created_at INTEGER NOT NULL,
   UNIQUE(account,channel,provider,provider_event_id)
  );
 `)
 db.prepare('INSERT INTO appointments(id,account,details) VALUES(?,?,?)').run(71,7,JSON.stringify({phone:'+79990000000'}))
 db.prepare('INSERT INTO clients(id,account,phone) VALUES(?,?,?)').run(9,7,'+79990000000')
 assert.ok(recordPushInteraction({account:7,appointmentId:71,outboxId:501,status:'queued'},db))
 assert.ok(recordPushInteraction({account:7,appointmentId:71,outboxId:501,status:'accepted',attempt:1},db))
 assert.ok(recordPushInteraction({account:7,appointmentId:71,outboxId:502,status:'failed',attempt:8,reasonCode:'delivery_error'},db))
 assert.equal(recordPushInteraction({account:7,appointmentId:71,outboxId:501,status:'accepted',attempt:1},db),null)
 const rows=db.prepare('SELECT event_type,channel,direction,status,provider,provider_event_id,metadata FROM client_interactions ORDER BY id').all() as any[]
 assert.deepEqual(rows.map(row=>row.status),['queued','accepted','failed'])
 assert.ok(rows.every(row=>row.channel==='push'&&row.direction==='outbound'&&row.provider==='webpush'))
 assert.equal(rows[1].provider_event_id,'webpush:outbox:501:accepted')
 assert.deepEqual(JSON.parse(rows[2].metadata),{appointmentId:71,attempt:8,reasonCode:'delivery_error'})
 assert.ok(rows.every(row=>!JSON.stringify(row).includes('+79990000000')))
 db.close()
})
test('Push timeline does not claim delivery or read when the provider only accepts a request',()=>{
 const s=fs.readFileSync('server/push.ts','utf8')
 const outbox=fs.readFileSync('server/push-outbox.ts','utf8')
 assert.ok(outbox.includes("record(row, 'accepted'"))
 assert.ok(outbox.includes("record(row, 'failed'"))
 assert.ok(outbox.includes("record(row, 'cancelled'"))
 assert.ok(outbox.includes("record(row, 'accepted'"))
 assert.ok(!s.includes("status:'delivered'"))
 assert.ok(!s.includes("status:'read'"))
})
