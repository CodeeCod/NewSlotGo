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
const {mailRoutes}=await import('../server/mail.ts')
const {sql}=await import('../server/storage.ts')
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
const makeEvent=(event:string,eventTime:string)=>({event,recipient,message_id:messageId,event_time_utc:eventTime,secret:createHash('md5').update(recipient+messageId+signingKey).digest('hex')})

after(()=>{server.close();sql.close()})

test('Haskimail webhook validates signature, deduplicates events and updates delivery states',async()=>{
 const saved=await call('/api/admin/haskimail/save',config)
 assert.equal(saved.status,200)
 const settings=await (await call('/api/admin/haskimail')).json() as any
 assert.equal(settings.webhookKeySaved,true)
 assert(!JSON.stringify(settings).includes(signingKey))
 sql.prepare("INSERT INTO haskimail_messages(message_id,recipient,subject,kind,status,accepted_at) VALUES(?,?,?,?,?,?)").run(messageId,recipient,'Test message','system','accepted',Date.now())

 const delivered=makeEvent('delivered','2026-12-24T10:00:00.000Z')
 assert.equal((await call('/api/webhooks/haskimail',delivered)).status,200)
 const duplicate=await call('/api/webhooks/haskimail',delivered)
 assert.equal((await duplicate.json() as any).duplicate,true)
 let row=sql.prepare('SELECT status,delivered_at FROM haskimail_messages WHERE message_id=?').get(messageId) as any
 assert.equal(row.status,'delivered')
 assert.ok(row.delivered_at)

 const invalid=makeEvent('bounced','2026-12-24T10:01:00.000Z')
 invalid.secret='0'.repeat(32)
 assert.equal((await call('/api/webhooks/haskimail',invalid)).status,403)
 const rejection=auditEvents.at(-1)!
 assert.equal(rejection.event,'Отклонён Haskimail webhook')
 assert.match(rejection.detail||'',/подпись не совпала/)
 assert(!JSON.stringify(rejection).includes(signingKey))
 assert(!JSON.stringify(rejection).includes(recipient))

 assert.equal((await call('/api/webhooks/haskimail',makeEvent('bounced','2026-12-24T10:02:00.000Z'))).status,200)
 row=sql.prepare('SELECT status FROM haskimail_messages WHERE message_id=?').get(messageId) as any
 assert.equal(row.status,'bounced')

 assert.equal((await call('/api/webhooks/haskimail',makeEvent('complained','2026-12-24T10:03:00.000Z'))).status,200)
 row=sql.prepare('SELECT status FROM haskimail_messages WHERE message_id=?').get(messageId) as any
 assert.equal(row.status,'complaint')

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
