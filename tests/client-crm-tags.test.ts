import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import express from 'express'
import {createServer} from 'node:http'
const directory=await mkdtemp(join(tmpdir(),'newslotgo-client-tags-'))
process.env.SLOTGO_DB=join(directory,'clients.sqlite');process.env.NODE_ENV='test'
const {registerRoutes}=await import('../server/routes')
const {sql}=await import('../server/storage')
const {recordClientInteraction}=await import('../server/client-interactions')
import {registerVerifiedOwner} from './verified-owner'
const app=express();app.use(express.json());const server=createServer(app);await registerRoutes(server,app)
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
const address=server.address();assert.ok(address&&typeof address!=='string')
const base='http://127.0.0.1:'+address.port
async function api(path:string,method='GET',body?:unknown,token?:string){return fetch(base+path,{method,headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{'X-Slot':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})})}
after(async()=>{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));sql.close();await rm(directory,{recursive:true,force:true})})
test('client tags are tenant-scoped, deduplicated and limited',async()=>{
 const a=await registerVerifiedOwner(base,'tags-a@example.test','Client-tags-password-2026','Владелец А','Организация А')
 const b=await registerVerifiedOwner(base,'tags-b@example.test','Client-tags-password-2026','Владелец Б','Организация Б')
 const aid=(sql.prepare('SELECT id FROM owners WHERE email=?').get('tags-a@example.test') as {id:number}).id
 const bid=(sql.prepare('SELECT id FROM owners WHERE email=?').get('tags-b@example.test') as {id:number}).id
 sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,'professional')").run(aid);sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,'professional')").run(bid)
 const pricingRow=sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string};const pricing=JSON.parse(pricingRow.document);const option=pricing.options.find((item:{id:string})=>item.id==='crm');assert.ok(option);option.enabled=false;sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing));assert.equal((await api('/api/private/client-categories','GET',undefined,a.token)).status,403);option.enabled=true;sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing))
 const create=(account:number,phone:string,name:string)=>{const now=Date.now();sql.prepare('INSERT INTO clients(account,phone,name,created_at,updated_at) VALUES(?,?,?,?,?)').run(account,phone,name,now,now);return (sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(account,phone) as {id:number}).id}
 const ca=create(aid,'+79990000001','Клиент А'),cb=create(bid,'+79990000001','Клиент Б')
 recordClientInteraction({account:aid,phone:'+79990000001',eventType:'payment_recorded',channel:'payment',direction:'internal',status:'completed',summary:'Платёж клиента компании'})
 const saved=await api('/api/private/clients/'+ca+'/tags','PUT',{tags:[' VIP ','vip','Постоянный']},a.token)
 assert.equal(saved.status,200);assert.deepEqual((await saved.json() as any).items.map((x:any)=>x.name),['vip','постоянный'])
 assert.equal((await api('/api/private/clients/'+cb+'/tags','GET',undefined,a.token)).status,404)
 assert.equal((await api('/api/private/clients/'+ca+'/tags','PUT',{tags:Array.from({length:11},(_,i)=>'tag'+i)},a.token)).status,400)
 const clientList=await api('/api/private/clients','GET',undefined,a.token)
 assert.equal((await clientList.json() as any).items[0].interactions,0)
 const clientDetail=await api('/api/private/clients/'+ca,'GET',undefined,a.token)
 assert.equal(((await clientDetail.json() as any).interactions).length,0)
 const timeline=await api('/api/private/clients/'+ca+'/timeline','GET',undefined,a.token)
 assert.equal(((await timeline.json() as any).items).some((item:any)=>item.channel==='payment'),false)
 const list=await api('/api/private/client-tags','GET',undefined,a.token)
 assert.equal(list.status,200);assert.equal(((await list.json() as any).items).length,2)
 const categorySave=await api('/api/private/clients/'+ca+'/category','PUT',{category:' VIP '},a.token)
 assert.equal(categorySave.status,200);assert.equal((await categorySave.json() as any).category.name,'VIP')
 assert.equal((await api('/api/private/clients/'+ca+'/category','GET',undefined,a.token)).status,200)
 assert.equal((await api('/api/private/clients/'+ca+'/category','GET',undefined,b.token)).status,404)
 const categories=await api('/api/private/client-categories','GET',undefined,a.token)
 assert.equal(((await categories.json() as any).items).length,1)
 const preferenceSave=await api('/api/private/clients/'+ca+'/preferences','PUT',{preferences:{preferredTime:'morning',preferredDays:[1,3,5],preferredServices:['Стрижка','Окрашивание'],preferredStaff:'Мастер А'}},a.token)
 assert.equal(preferenceSave.status,200)
 const prefs=(await preferenceSave.json() as any).preferences
 assert.deepEqual(prefs.preferredDays,[1,3,5]);assert.equal(prefs.preferredTime,'morning');assert.equal(prefs.preferredStaff,'Мастер А')
 const preferenceRead=await api('/api/private/clients/'+ca+'/preferences','GET',undefined,a.token)
 assert.equal((await preferenceRead.json() as any).preferences.preferredServices.length,2)
 assert.equal((await api('/api/private/clients/'+ca+'/preferences','PUT',{preferences:{preferredDays:[8]}},a.token)).status,400)
})
