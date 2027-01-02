import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const directory=await mkdtemp(join(tmpdir(),'slotgo-vk-'))
process.env.SLOTGO_KEY_FILE=join(directory,'.key')
process.env.SLOTGO_DB=join(directory,'slotgo.sqlite')
process.env.SITE_URL='https://slotgo.test'
const {createVkService}=await import('../server/vk')
const db=new Database(':memory:')
db.exec(`
 CREATE TABLE owners(id INTEGER PRIMARY KEY,company TEXT);
 CREATE TABLE booking_pages(account INTEGER,slug TEXT,enabled INTEGER);
 CREATE TABLE booking_page_aliases(account INTEGER,slug TEXT);
 INSERT INTO booking_pages VALUES(7,'salon',1);
 CREATE TABLE catalogs(account INTEGER PRIMARY KEY,items TEXT);
 CREATE TABLE members(id INTEGER,account INTEGER,profile TEXT);
 INSERT INTO owners VALUES(7,'Тестовая организация');
 INSERT INTO catalogs VALUES(7,'[{"name":"Консультация"}]');
 INSERT INTO members VALUES(3,7,'{"name":"Иван"}');
`)
const sent:Array<{url:string,body:string,headers:Record<string,string>}>=[]
const fetcher=(async(input:any,init?:RequestInit)=>{
 const url=String(input),body=String(init?.body||'')
 sent.push({url,body,headers:Object.fromEntries(new Headers(init?.headers).entries())})
 if(url.includes('groups.getById'))return new Response(JSON.stringify({response:{groups:[{id:123,name:'Тестовое сообщество'}]}}),{status:200})
 if(url.endsWith('/api/book/salon/otp/request'))return new Response(JSON.stringify({ok:true,challengeId:'123e4567-e89b-12d3-a456-426614174000'}),{status:200})
 if(url.endsWith('/api/book/salon/otp/verify'))return new Response(JSON.stringify({ok:true,sessionToken:'client-history-session-token-012345678901234567890123456789'}),{status:200})
 if(url.endsWith('/api/book/salon/client/history'))return new Response(JSON.stringify({client:{name:'Клиент'},appointments:[{id:99,version:3,day:new Date(Date.now()+3*86400000).toISOString().slice(0,10),start:600,service:0,staff:3,branch:0}]}),{status:200})
 if(url.endsWith('/api/book/salon/client/appointments/99/cancel'))return new Response(JSON.stringify({ok:true,id:99}),{status:200})
 if(url.endsWith('/api/book/salon/client/appointments/99/reschedule'))return new Response(JSON.stringify({ok:true,id:99}),{status:200})
 if(url.includes('/api/book/salon/times'))return new Response(JSON.stringify([600]),{status:200})
 if(url.endsWith('/api/book/salon')&&init?.method==='POST')return new Response(JSON.stringify({ok:true,id:99}),{status:201})
 if(url.endsWith('/api/book/salon'))return new Response(JSON.stringify({company:'Тестовый салон',biz:0,smsVerificationEnabled:false,branches:[{id:0,name:'Основной'}],services:[{id:0,name:'Консультация',price:1000,people:[{id:3,name:'Иван',branch:0}]}]}),{status:200})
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


test('VK client can complete a public booking through the community conversation',async()=>{
 const saved=service.saveSettings(7,{groupId:'123',accessToken:'test-token',enabled:true,notifyCreated:true,notifyChanged:true,notifyCancelled:true})
 const send=async(text:string,payload?:any,eventId?:string)=>{
  service.handleCallback(7,{type:'message_new',group_id:123,secret:saved.callbackSecret,event_id:eventId,object:{message:{from_id:7001,peer_id:7001,text,payload:payload?JSON.stringify(payload):undefined}}})
  await new Promise(resolve=>setTimeout(resolve,30))
 }
 await send('запись salon',undefined,'duplicate-event-1')
 const afterFirstPrompt=sent.filter(item=>item.url.includes('messages.send')).length
 await send('запись salon',undefined,'duplicate-event-1')
 assert.equal(sent.filter(item=>item.url.includes('messages.send')).length,afterFirstPrompt,'duplicate Callback API event must not be processed twice')
 await send('1',{slotgo:'choose',index:0})
 await send('1',{slotgo:'choose',index:0})
 await send('1',{slotgo:'choose',index:0})
 await send('Клиент')
 await send('+79000000000')
 const bookingRequest=sent.find(item=>item.url.endsWith('/api/book/salon')&&item.body.includes('"name":"Клиент"'))
 assert.ok(bookingRequest,'VK conversation should submit a booking to the public booking API')
 assert.match(bookingRequest.body,/Консультация|\"service\":0/)
 assert.ok(sent.some(item=>item.url.includes('/api/book/salon/times')),'available times must be loaded from SlotGo')
 assert.ok(sent.some(item=>item.url.includes('messages.send')&&new URLSearchParams(item.body).get('message')?.includes('Запись успешно создана')),'client should receive booking confirmation')
})


test('VK client can verify phone, view upcoming bookings, reschedule and cancel only through its verified history session',async()=>{
 const saved=service.saveSettings(7,{groupId:'123',accessToken:'test-token',enabled:true,notifyCreated:true,notifyChanged:true,notifyCancelled:true})
 const send=async(text:string,index?:number,eventId?:string)=>{
  const payload=index===undefined?undefined:{slotgo:'choose',index}
  service.handleCallback(7,{type:'message_new',group_id:123,secret:saved.callbackSecret,event_id:eventId||'management-'+Math.random(),object:{message:{from_id:7100,peer_id:7100,text,payload:payload?JSON.stringify(payload):undefined}}})
  await new Promise(resolve=>setTimeout(resolve,35))
 }
 await send('запись salon',undefined,'management-start')
 await send('мои записи')
 await send('+79000000000')
 await send('123456')
 await send('1',0)
 await send('2',1)
 await send('1',0)
 await send('1',0)
 await send('1',0)
 const move=sent.find(item=>item.url.endsWith('/api/book/salon/client/appointments/99/reschedule'))
 assert.ok(move,'VK should request rescheduling through the authenticated SlotGo endpoint')
 assert.equal(move.headers.authorization,'Bearer client-history-session-token-012345678901234567890123456789')
 assert.match(move.body,/"day":/)
 assert.equal(JSON.parse(move.body).version,3)
 await send('мои записи')
 await send('+79000000000')
 await send('123456')
 await send('1',0)
 await send('1',0)
 await send('1',0)
 const cancel=sent.find(item=>item.url.endsWith('/api/book/salon/client/appointments/99/cancel'))
 assert.ok(cancel,'VK should request cancellation through the authenticated SlotGo endpoint')
 assert.equal(JSON.parse(cancel.body).version,3)
 assert.equal(cancel.headers.authorization,'Bearer client-history-session-token-012345678901234567890123456789')
})
