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
const messages=[],password=randomUUID()
let verified=0
mock.method(dns,'lookup',async()=>({address:'1.1.1.1',family:4}))
syncBuiltinESMExports()
mock.method(nodemailer,'createTransport',cfg=>{
 assert(cfg.auth.pass===password&&cfg.requireTLS&&cfg.tls.rejectUnauthorized)
 return {verify:async()=>{verified++},sendMail:async mail=>{messages.push(mail)}}
})
const {mailRoutes,notify}=await import('../server/mail.ts')
const {sql}=await import('../server/storage.ts')
sql.exec("CREATE TABLE owners(id INTEGER PRIMARY KEY,company TEXT);INSERT INTO owners VALUES(1,'Тест')")
const app=express();app.use(express.json())
mailRoutes(app,()=>{})
const server=app.listen(0,'127.0.0.1')
await new Promise(resolve=>server.once('listening',resolve))
const api=(path='',body)=>fetch('http://127.0.0.1:'+server.address().port+'/api/admin/mail'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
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
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(messages.length,5)
 assert(messages.every(mail=>mail.to===config.recipient))
 assert((await api('/disable',{})).ok)
 notify('created',1)
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(messages.length,5)
 assert((await api('/disconnect',{})).ok)
 assert(!(await (await api()).json()).saved)
 console.log('OK: simulated SMTP verification, settings, 4 events, test, stop and disconnect')
}finally{server.close();mock.restoreAll()}
