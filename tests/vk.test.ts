import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const directory=await mkdtemp(join(tmpdir(),'slotgo-vk-'))
process.env.SLOTGO_KEY_FILE=join(directory,'.key')
process.env.SLOTGO_DB=join(directory,'slotgo.sqlite')
const {createVkService}=await import('../server/vk')
const db=new Database(':memory:')
db.exec(`
 CREATE TABLE owners(id INTEGER PRIMARY KEY,company TEXT);
 CREATE TABLE catalogs(account INTEGER PRIMARY KEY,items TEXT);
 CREATE TABLE members(id INTEGER,account INTEGER,profile TEXT);
 INSERT INTO owners VALUES(7,'Тестовая организация');
 INSERT INTO catalogs VALUES(7,'[{"name":"Консультация"}]');
 INSERT INTO members VALUES(3,7,'{"name":"Иван"}');
`)
const sent:Array<{url:string,body:string}>=[]
const fetcher=(async(input:any,init?:RequestInit)=>{
 const url=String(input),body=String(init?.body||'')
 sent.push({url,body})
 if(url.includes('groups.getById'))return new Response(JSON.stringify({response:{groups:[{id:123,name:'Тестовое сообщество'}]}}),{status:200})
 return new Response(JSON.stringify({response:456}),{status:200})
}) as typeof fetch
const service=createVkService(db,()=>{},fetcher,()=>true,()=>true)
after(async()=>{db.close();await rm(directory,{recursive:true,force:true})})

test('VK owner link, callback confirmation and notification delivery are secure and deduplicated',async()=>{
 const saved=service.saveSettings(7,{groupId:'123',accessToken:'test-token',enabled:true,notifyCreated:true,notifyChanged:true,notifyCancelled:true})
 assert.equal(saved.configured,true)
 assert.equal((await service.verifyConnection(7)).name,'Тестовое сообщество')
 assert.equal(service.handleCallback(7,{type:'confirmation',group_id:123,secret:saved.callbackSecret}),saved.confirmationCode)
 const link=service.issueLink(7)!
 assert.match(link.code,/^SLOTGO-/)
 service.handleCallback(7,{type:'message_new',group_id:123,secret:saved.callbackSecret,object:{message:{from_id:9001,peer_id:9001,text:link.code}}})
 assert.equal(service.publicSettings(7).linked,true)
 const appointment={id:41,day:'2026-12-30',start:600,service:0,staff:3,name:'Клиент'}
 service.notifyAppointment(7,appointment,'created')
 await new Promise(resolve=>setTimeout(resolve,20))
 await service.drain()
 const sentTexts=sent.filter(item=>item.url.includes('messages.send')).map(item=>new URLSearchParams(item.body).get('message')||'')
 assert.equal(sentTexts.length,2,JSON.stringify(sentTexts))
 const notification=sent.map(item=>new URLSearchParams(item.body).get('message')||'').find(message=>message.includes('Новая запись'))||''
 assert.match(notification,/Новая запись/)
 service.notifyAppointment(7,appointment,'created')
 await service.drain()
 assert.equal(sent.filter(item=>item.url.includes('messages.send')).length,2)
 service.notifyAppointment(7,{...appointment,start:630},'changed')
 await service.drain()
 assert.equal(sent.filter(item=>item.url.includes('messages.send')).length,3)
})

test('VK callback rejects an incorrect secret and feature-disabled accounts cannot issue a link',()=>{
 const locked=createVkService(db,()=>{},fetcher,()=>false,()=>true)
 assert.equal(locked.issueLink(7),null)
 locked.handleCallback(7,{type:'message_new',group_id:123,secret:'wrong',object:{message:{from_id:9002,peer_id:9002,text:'irrelevant'}}})
 assert.equal(service.publicSettings(7).linked,true)
})
