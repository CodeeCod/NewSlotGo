import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import express from 'express'

const dir=mkdtempSync(join(tmpdir(),'slotgo-haskimail-webhook-'))
process.env.SLOTGO_DB=':memory:'
process.env.SLOTGO_KEY_FILE=join(dir,'mail-key')
const {sql}=await import('../server/storage.ts')
// Simulate a database created by the earlier CRM release: new provider-specific
// statuses must be added without losing existing timeline rows.
sql.exec(`
 CREATE TABLE client_interactions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,client_id INTEGER,phone TEXT NOT NULL,event_type TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('booking','sms','email','max','telegram','push','payment','system')),
  direction TEXT NOT NULL CHECK(direction IN ('inbound','outbound','internal')),
  status TEXT NOT NULL CHECK(status IN ('created','queued','accepted','delivered','read','failed','cancelled','unknown','completed')),
  summary TEXT NOT NULL,provider TEXT,provider_event_id TEXT,metadata TEXT NOT NULL DEFAULT '{}',
  occurred_at INTEGER NOT NULL,created_at INTEGER NOT NULL,UNIQUE(account,channel,provider,provider_event_id)
 );
 CREATE INDEX client_interactions_client_idx ON client_interactions(account,client_id,occurred_at DESC,id DESC);
 CREATE INDEX client_interactions_phone_idx ON client_interactions(account,phone,occurred_at DESC);
`)
sql.prepare(`INSERT INTO client_interactions(account,phone,event_type,channel,direction,status,summary,provider,provider_event_id,metadata,occurred_at,created_at)
 VALUES(7,'+79990000000','legacy_note','system','internal','completed','Существующая CRM-запись','system','legacy:1','{}',?,?)`).run(Date.now(),Date.now())
const {mailRoutes}=await import('../server/mail.ts')
const migratedSchema=(sql.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='client_interactions'").get() as any).sql
assert.ok(migratedSchema.includes("'opened'")&&migratedSchema.includes("'clicked'")&&migratedSchema.includes("'complained'"))
assert.equal((sql.prepare("SELECT summary FROM client_interactions WHERE provider_event_id='legacy:1'").get() as any).summary,'Существующая CRM-запись')
const app=express()
app.use(express.json())
const auditEvents:Array<{event:string,detail?:string}>=[]
mailRoutes(app,(event,detail)=>auditEvents.push({event,detail}))
const server=app.listen(0,'127.0.0.1')
await new Promise<void>(resolve=>server.once('listening',resolve))
const call=(path:string,body?:unknown)=>fetch('http://127.0.0.1:'+server.address()!.port+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
const signingKey='slotgo-webhook-signing-key-'+randomUUID()
const messageId=randomUUID()
const recipient='client@example.com'
const config={from:'robot@example.com',senderName:'SlotGo',recipient:'admin@example.com',messageStream:'',enabled:false,register:false,created:true,changed:true,cancelled:true,token:'server-api-token-'+randomUUID(),webhookKey:signingKey}
const makeEvent=(event:string,eventTime:string,id=messageId)=>({event,recipient,message_id:id,event_time_utc:eventTime,secret:createHash('md5').update(recipient+id+signingKey).digest('hex')})

after(()=>{server.close();sql.close()})

test('Haskimail webhook validates signature, deduplicates events and updates delivery states',async()=>{
 const saved=await call('/api/admin/haskimail/save',config)
 assert.equal(saved.status,200)
 const settings=await (await call('/api/admin/haskimail')).json() as any
 assert.equal(settings.webhookKeySaved,true)
 assert(!JSON.stringify(settings).includes(signingKey))
 sql.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY,account INTEGER NOT NULL,phone TEXT NOT NULL,name TEXT NOT NULL,notes TEXT NOT NULL DEFAULT \'\',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(account,phone))')
 const clientPhone='+79991234567'
 sql.prepare('INSERT INTO clients(id,account,phone,name,created_at,updated_at) VALUES(1,7,?,?,?,?)').run(clientPhone,'Клиент',Date.now(),Date.now())
 sql.prepare(`INSERT INTO client_interactions(account,client_id,phone,event_type,channel,direction,status,summary,provider,provider_event_id,metadata,occurred_at,created_at) VALUES(?,1,?,'email_booking_confirmation','email','outbound','accepted','Email подтверждение записи принято почтовым провайдером','haskimail',?,'{}',?,?)`).run(7,clientPhone,'haskimail:'+messageId,Date.now(),Date.now())
 sql.prepare("INSERT INTO haskimail_messages(message_id,recipient,subject,kind,status,accepted_at,account,phone,appointment_id) VALUES(?,?,?,?,?,?,?,?,?)").run(messageId,recipient,'Test message','client_booking_confirmation','accepted',Date.now(),7,clientPhone,41)

 const delivered=makeEvent('delivered','2026-12-24T10:00:00.000Z')
 assert.equal((await call('/api/webhooks/haskimail',delivered)).status,200)
 const duplicate=await call('/api/webhooks/haskimail',delivered)
 assert.equal((await duplicate.json() as any).duplicate,true)
 let row=sql.prepare('SELECT status,delivered_at FROM haskimail_messages WHERE message_id=?').get(messageId) as any
 assert.equal(row.status,'delivered')
 assert.ok(row.delivered_at)
 const timelineRows=()=>sql.prepare("SELECT status,summary,event_type AS eventType FROM client_interactions WHERE account=7 AND provider='haskimail' AND provider_event_id LIKE ? ORDER BY occurred_at,id").all('haskimail:'+messageId+':%') as any[]
 assert.equal(timelineRows().length,1)
 assert.deepEqual(timelineRows()[0],{status:'delivered',summary:'Email принято сервером получателя',eventType:'email_provider_delivered'})

 assert.equal((await call('/api/webhooks/haskimail',makeEvent('opened','2026-12-24T10:00:30.000Z'))).status,200)
 assert.equal((await call('/api/webhooks/haskimail',makeEvent('clicked','2026-12-24T10:00:40.000Z'))).status,200)
 assert.equal((await call('/api/webhooks/haskimail',makeEvent('complained','2026-12-24T10:03:00.000Z'))).status,200)
 assert.deepEqual(timelineRows().map((item:any)=>item.status),['delivered','opened','clicked','complained'])
 assert.deepEqual(timelineRows().map((item:any)=>item.eventType),['email_provider_delivered','email_provider_delivered','email_provider_opened','email_provider_clicked','email_provider_complained'])
 assert.equal((sql.prepare("SELECT status FROM client_interactions WHERE provider_event_id=?").get('haskimail:'+messageId) as any).status,'accepted','the original acceptance event must remain intact')
 // A late receipt is retained as history but cannot roll back the latest message state.
 assert.equal((await call('/api/webhooks/haskimail',makeEvent('delivered','2026-12-24T09:59:00.000Z'))).status,200)
 assert.deepEqual(timelineRows().map((item:any)=>item.status),['delivered','delivered','opened','clicked','complained'])
 row=sql.prepare('SELECT status FROM haskimail_messages WHERE message_id=?').get(messageId) as any
 assert.equal(row.status,'complaint','late older receipt must not replace the latest provider state')

 const bouncedMessageId=randomUUID()
 sql.prepare("INSERT INTO client_interactions(account,client_id,phone,event_type,channel,direction,status,summary,provider,provider_event_id,metadata,occurred_at,created_at) VALUES(?,1,?,'email_booking_confirmation','email','outbound','accepted','Email подтверждение записи принято почтовым провайдером','haskimail',?,'{}',?,?)").run(7,clientPhone,'haskimail:'+bouncedMessageId,Date.now(),Date.now())
 sql.prepare("INSERT INTO haskimail_messages(message_id,recipient,subject,kind,status,accepted_at,account,phone,appointment_id) VALUES(?,?,?,?,?,?,?,?,?)").run(bouncedMessageId,recipient,'Bounce test','client_booking_confirmation','accepted',Date.now(),7,clientPhone,42)
 const invalid=makeEvent('bounced','2026-12-24T10:01:00.000Z',bouncedMessageId)
 invalid.secret='0'.repeat(32)
 assert.equal((await call('/api/webhooks/haskimail',invalid)).status,403)
 const rejection=auditEvents.at(-1)!
 assert.equal(rejection.event,'Отклонён Haskimail webhook')
 assert.match(rejection.detail||'',/подпись не совпала/)
 assert(!JSON.stringify(rejection).includes(signingKey))
 assert(!JSON.stringify(rejection).includes(recipient))

 assert.equal((await call('/api/webhooks/haskimail',makeEvent('bounced','2026-12-24T10:02:00.000Z',bouncedMessageId))).status,200)
 row=sql.prepare('SELECT status FROM haskimail_messages WHERE message_id=?').get(bouncedMessageId) as any
 assert.equal(row.status,'bounced')
 const bouncedTimeline=sql.prepare("SELECT status,summary FROM client_interactions WHERE provider_event_id LIKE ?").get('haskimail:'+bouncedMessageId+':%') as any
 assert.deepEqual(bouncedTimeline,{status:'failed',summary:'Haskimail сообщил о недоставке Email'})

 assert.equal((await call('/api/webhooks/haskimail',makeEvent('subscriptionchange','2026-12-24T10:04:00.000Z'))).status,200)
 row=sql.prepare('SELECT status FROM haskimail_messages WHERE message_id=?').get(messageId) as any
 assert.equal(row.status,'subscription_changed')

 const subscriptionWithoutMessage={event:'subscriptionchange',recipient,message_id:'',event_time_utc:'2026-12-24T10:05:00.000Z',secret:createHash('md5').update(recipient+signingKey).digest('hex')}
 assert.equal((await call('/api/webhooks/haskimail',subscriptionWithoutMessage)).status,200,'subscription changes without a message ID must be acknowledged')
 const feed=await (await call('/api/admin/haskimail/events?limit=30')).json() as any
 assert(feed.rows.some((item:any)=>item.messageId===messageId&&item.status==='subscription_changed'))
})

test('Haskimail webhook refuses requests when no signing key is configured',async()=>{
 sql.prepare('DELETE FROM haskimail_settings WHERE id=1').run()
 assert.equal((await call('/api/webhooks/haskimail',makeEvent('delivered','2026-12-24T11:00:00.000Z'))).status,503)
 assert.match(auditEvents.at(-1)?.detail||'',/ключ подписи не настроен/)
})

test('Haskimail webhook reports malformed payloads without exposing signed data',async()=>{
 const config={from:'robot@example.com',senderName:'SlotGo',recipient:'admin@example.com',messageStream:'',enabled:false,register:false,created:true,changed:true,cancelled:true,token:'server-api-token-'+randomUUID(),webhookKey:signingKey}
 assert.equal((await call('/api/admin/haskimail/save',config)).status,200)
 const response=await call('/api/webhooks/haskimail',{event:'delivered',recipient:'client@example.com',message_id:messageId,event_time_utc:'2026-12-24T11:30:00.000Z',secret:'not-a-signature'})
 assert.equal(response.status,400)
 assert.match(auditEvents.at(-1)?.detail||'',/некорректный формат/)
 assert(!JSON.stringify(auditEvents.at(-1)).includes(signingKey))
})
