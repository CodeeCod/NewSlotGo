import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import express from 'express'
import {createServer} from 'node:http'

const directory=await mkdtemp(join(tmpdir(),'newslotgo-client-segments-'))
process.env.SLOTGO_DB=join(directory,'clients.sqlite')
process.env.NODE_ENV='test'
const {registerRoutes}=await import('../server/routes')
const {sql}=await import('../server/storage')
import {registerVerifiedOwner} from './verified-owner'
const app=express();app.use(express.json())
const server=createServer(app);await registerRoutes(server,app)
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
const address=server.address();assert.ok(address&&typeof address!=='string')
const base='http://127.0.0.1:'+address.port
async function api(path:string,method='GET',body?:unknown,token?:string){return fetch(base+path,{method,headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{'X-Slot':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})})}
after(async()=>{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));sql.close();await rm(directory,{recursive:true,force:true})})

test('saved CRM segments filter by tags and categories and remain tenant-scoped',async()=>{
 const a=await registerVerifiedOwner(base,'segments-a@example.test','Client-segments-password-2026','Владелец А','Организация А')
 const b=await registerVerifiedOwner(base,'segments-b@example.test','Client-segments-password-2026','Владелец Б','Организация Б')
 const aid=(sql.prepare('SELECT id FROM owners WHERE email=?').get('segments-a@example.test') as {id:number}).id
 const bid=(sql.prepare('SELECT id FROM owners WHERE email=?').get('segments-b@example.test') as {id:number}).id
 for(const account of [aid,bid])sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,'professional')").run(account)
 const pricingRow=sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}
 const pricing=JSON.parse(pricingRow.document);const option=pricing.options.find((item:{id:string})=>item.id==='crm');assert.ok(option);option.enabled=false
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing));assert.equal((await api('/api/private/client-tags','GET',undefined,a.token)).status,403);assert.equal((await api('/api/private/client-segments','GET',undefined,a.token)).status,403);option.enabled=true
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing))
 const now=Date.now()
 sql.prepare('INSERT INTO clients(account,phone,name,created_at,updated_at) VALUES(?,?,?,?,?)').run(aid,'+79990000001','VIP клиент',now,now)
 const client=(sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(aid,'+79990000001') as {id:number}).id
 const tags=await api('/api/private/clients/'+client+'/tags','PUT',{tags:['vip']},a.token)
 assert.equal(tags.status,200)
 const category=await api('/api/private/clients/'+client+'/category','PUT',{category:'Постоянный'},a.token)
 assert.equal(category.status,200)
 const categoryId=(await category.json() as any).category.id
 const byTag=await api('/api/private/clients?tag=vip','GET',undefined,a.token)
 assert.equal((await byTag.json() as any).total,1)
 const byCategory=await api('/api/private/clients?category='+categoryId,'GET',undefined,a.token)
 assert.equal((await byCategory.json() as any).total,1)
 const saved=await api('/api/private/client-segments','POST',{name:'VIP клиенты',filters:{q:'VIP',branch:null,staff:null,category:categoryId,tag:'vip'}},a.token)
 assert.equal(saved.status,201)
 const segment=await saved.json() as {id:number,name:string,filters:{tag:string,category:number}}
 assert.equal(segment.filters.tag,'vip');assert.equal(segment.filters.category,categoryId)
 const segments=await api('/api/private/client-segments','GET',undefined,a.token)
 assert.equal(((await segments.json() as any).items).length,1)
 assert.equal(((await (await api('/api/private/client-segments','GET',undefined,b.token)).json() as any).items).length,0)
 assert.equal((await api('/api/private/client-segments/'+segment.id,'DELETE',undefined,b.token)).status,404)
 assert.equal((await api('/api/private/client-segments','POST',{name:'VIP клиенты',filters:{tag:'vip'}},a.token)).status,409)
 assert.equal((await api('/api/private/client-segments/'+segment.id,'DELETE',undefined,a.token)).status,200)
})

test('manual calls and messages are recorded without sending and without false delivery claims',async()=>{
 const owner=await registerVerifiedOwner(base,'interactions@example.test','Client-interactions-password-2026','Владелец','Организация')
 const other=await registerVerifiedOwner(base,'interactions-other@example.test','Client-interactions-password-2026','Другой владелец','Другая организация')
 const account=(sql.prepare('SELECT id FROM owners WHERE email=?').get('interactions@example.test') as {id:number}).id
 sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,'professional')").run(account)
 const pricingRow=sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}
 const pricing=JSON.parse(pricingRow.document);const option=pricing.options.find((item:{id:string})=>item.id==='crm');assert.ok(option);option.enabled=true
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing))
 const now=Date.now()
 sql.prepare('INSERT INTO clients(account,phone,name,created_at,updated_at) VALUES(?,?,?,?,?)').run(account,'+79990000002','Клиент',now,now)
 const client=(sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(account,'+79990000002') as {id:number}).id
 assert.equal((await api('/api/private/clients/'+client+'/interactions','POST',{kind:'call',channel:'system',direction:'outbound',summary:'Чужая карточка'},other.token)).status,404)
 const call=await api('/api/private/clients/'+client+'/interactions','POST',{kind:'call',channel:'system',direction:'outbound',summary:'Согласовали дату следующего визита'},owner.token)
 assert.equal(call.status,201);assert.equal((await call.json() as any).status,'completed')
 const message=await api('/api/private/clients/'+client+'/interactions','POST',{kind:'message',channel:'sms',direction:'outbound',summary:'Вручную отметили отправку напоминания'},owner.token)
 assert.equal(message.status,201);assert.equal((await message.json() as any).status,'unknown')
 const timeline=await api('/api/private/clients/'+client+'/timeline','GET',undefined,owner.token)
 const items=(await timeline.json() as any).items
 assert.equal(items.length,2)
 assert.ok(items.some((item:any)=>item.type==='manual_call'&&item.status==='completed'))
 assert.ok(items.some((item:any)=>item.type==='manual_message'&&item.status==='unknown'))
 assert.equal((await api('/api/private/clients/'+client+'/interactions','POST',{kind:'message',channel:'payment',direction:'outbound',summary:'Оплата'},owner.token)).status,400)
})
