// Run only in this isolated process; no real network or SMTP traffic.
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {mock} from 'node:test'
import {syncBuiltinESMExports} from 'node:module'
import dns from 'node:dns/promises'
import nodemailer from 'nodemailer'
import assert from 'node:assert/strict'
import express from 'express'
process.env.HOME=mkdtempSync(join(tmpdir(),'slotgo-mail-test-'))
process.env.SLOTGO_DB=':memory:'
const messages=[],password=randomUUID(),apiMessages=[]
let rejectNextApiResponse=false
const waitFor=async(check,label)=>{const until=Date.now()+5000;while(!check()&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,20));assert(check(),typeof label==='function'?label():label)}
let verified=0
const realFetch=globalThis.fetch.bind(globalThis)
mock.method(globalThis,'fetch',async(input,init)=>{if(String(input).startsWith('https://api.haskimail.ru/')){apiMessages.push({url:String(input),init});const result=rejectNextApiResponse?(rejectNextApiResponse=false,{ErrorCode:406,Message:'Sender signature is not verified'}):{ErrorCode:0,Message:'OK',MessageID:randomUUID()};return new Response(JSON.stringify(result),{status:200,headers:{'Content-Type':'application/json'}})}return realFetch(input,init)})
mock.method(dns,'lookup',async()=>({address:'1.1.1.1',family:4}))
syncBuiltinESMExports()
mock.method(nodemailer,'createTransport',cfg=>{
 assert(cfg.auth.pass===password&&cfg.requireTLS&&cfg.tls.rejectUnauthorized)
 return {verify:async()=>{verified++},sendMail:async mail=>{messages.push(mail);return {messageId:'mock-'+randomUUID()}},close:()=>{}}
})
const {mailRoutes,notify,sendRecoveryMail,sendStaffInvitationMail}=await import('../server/mail.ts')
const {sql}=await import('../server/storage.ts')
sql.exec("CREATE TABLE owners(id INTEGER PRIMARY KEY,company TEXT);INSERT INTO owners VALUES(1,'Тест')")
const app=express();app.use(express.json())
mailRoutes(app,()=>{})
const server=app.listen(0,'127.0.0.1')
await new Promise(resolve=>server.once('listening',resolve))
const call=(path,body)=>fetch('http://127.0.0.1:'+server.address().port+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});const api=(path='',body)=>call('/api/admin/mail'+path,body)
try{
 const config={host:'smtp.example.com',port:587,user:'demo',from:'from@example.com',recipient:'to@example.com',enabled:true,register:true,changed:true,created:true,cancelled:true,password}
 const verifyWithoutRecipient=await api('/verify',{...config,recipient:''})
 assert(verifyWithoutRecipient.ok,'SMTP verification must not require a notification recipient')
 assert.equal((await api('/save',{...config,recipient:''})).status,400,'saving must require a valid notification recipient')
 assert.equal((await api('/test',{...config,recipient:''})).status,400,'test email must require a valid recipient')
 assert((await api('/verify',config)).ok)
 assert((await api('/save',config)).ok)
 assert.equal(verified,3);assert.equal(messages.length,0)
 assert(!JSON.stringify(sql.prepare('SELECT * FROM smtp_settings').get()).includes(password))
 const saved=await (await api()).json()
 assert(!('password' in saved)&&!('secret' in saved))
 assert((await api('/test',saved)).ok)
 for(const e of ['register','created','changed','cancelled'])notify(e,1)
 await waitFor(()=>messages.length===5,'SMTP outbox must finish all four queued event emails')
 assert(messages.every(mail=>mail.to===config.recipient))
 assert((await api('/disable',{})).ok)
 notify('created',1)
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(messages.length,5)
 assert((await api('/disconnect',{})).ok)
 assert(!(await (await api()).json()).saved)
 const haskimail={from:'robot@example.com',senderName:'SlotGo',recipient:'ops@example.com',messageStream:'outbound',enabled:true,register:true,created:true,changed:true,cancelled:true,token:randomUUID()}
 assert((await call('/api/admin/haskimail/save',haskimail)).ok,'Haskimail settings must save')
 const haskimailSaved=await (await call('/api/admin/haskimail')).json()
 assert(haskimailSaved.saved&&haskimailSaved.tokenSaved)
 assert(!JSON.stringify(haskimailSaved).includes(haskimail.token),'API must never return Haskimail token')
 rejectNextApiResponse=true
 const rejectedTest=await call('/api/admin/haskimail/test',{...haskimail,token:''})
 assert.equal(rejectedTest.status,422,'HTTP 200 with nonzero Haskimail ErrorCode must be rejected')
 const rejectedMessage=await rejectedTest.text()
 assert.match(rejectedMessage,/HTTP 200/,'diagnostics must include the provider HTTP status')
 assert.match(rejectedMessage,/ErrorCode 406/,'diagnostics must include the Haskimail application error code')
 assert.match(rejectedMessage,/Sender signature is not verified/,'diagnostics must preserve the provider error message')
 assert.match(rejectedMessage,/подтвердите домен|подтверждение домена/i,'diagnostics must recommend verifying the sender domain')
 assert((await call('/api/admin/mail-provider',{provider:'haskimail'})).ok,'provider selection must persist')
 assert.equal((await (await call('/api/admin/mail-provider')).json()).provider,'haskimail')
 assert((await call('/api/admin/haskimail/test',{...haskimail,token:''})).ok,'test email must use stored token')
 for(const e of ['register','created','changed','cancelled'])notify(e,1)
 await waitFor(()=>apiMessages.length===6,()=>`Haskimail outbox expected 6 API calls (two test attempts: rejected + accepted, plus four events), got ${apiMessages.length}; pending outbox: ${JSON.stringify(sql.prepare('SELECT id,event,attempts,next_attempt FROM notification_outbox ORDER BY id').all())}`)
 await sendRecoveryMail('user@example.com','https://slotgo.ru/reset/test')
 await sendStaffInvitationMail('staff@example.com','Тест','Сотрудник','123456')
 assert.equal(apiMessages.length,8,'Haskimail should receive two test attempts, four event notices, recovery and invitation')
 const first=apiMessages[0],firstPayload=JSON.parse(first.init.body)
 assert.equal(firstPayload.From,'SlotGo <robot@example.com>')
 assert.equal(firstPayload.MessageStream,'outbound')
 assert.equal(first.init.headers['X-Haskimail-Server-Token'],haskimail.token)
 assert(apiMessages.every(x=>x.url==='https://api.haskimail.ru/email'))
 assert((await call('/api/admin/haskimail/disable',{})).ok)
 notify('created',1)
 await new Promise(resolve=>setTimeout(resolve,100))
 assert.equal(apiMessages.length,8,'disabled Haskimail notifications must not enqueue')
 assert((await call('/api/admin/mail-provider',{provider:'smtp'})).ok)
 assert.equal((await (await call('/api/admin/mail-provider')).json()).provider,'smtp')
 assert((await call('/api/admin/haskimail/disconnect',{})).ok)
 assert(!(await (await call('/api/admin/haskimail')).json()).saved)
 console.log('OK: SMTP and Haskimail settings, encrypted token omission, provider routing, notifications, recovery and invitations')
}finally{server.close();mock.restoreAll()}
