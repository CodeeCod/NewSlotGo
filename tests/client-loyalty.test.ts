import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import express from 'express'
import {createServer} from 'node:http'

const directory=await mkdtemp(join(tmpdir(),'newslotgo-loyalty-'))
process.env.SLOTGO_DB=join(directory,'loyalty.sqlite')
process.env.NODE_ENV='test'
const {registerRoutes}=await import('../server/routes')
const {sql}=await import('../server/storage')
const {awardCompletedVisit,previewPromoForBooking,redeemPromoForBooking}=await import('../server/client-loyalty')
import {registerVerifiedOwner} from './verified-owner'
const app=express();app.use(express.json())
const server=createServer(app)
await registerRoutes(server,app)
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
const address=server.address()
assert.ok(address&&typeof address!=='string')
const base='http://127.0.0.1:'+address.port
async function api(path:string,method='GET',body?:unknown,token?:string){
 return fetch(base+path,{method,headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{'X-Slot':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})})
}
after(async()=>{
 await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))
 sql.close();await rm(directory,{recursive:true,force:true})
})

test('loyalty points, levels, discounts, promos and issued entitlements stay within tenant',async()=>{
 const owner=await registerVerifiedOwner(base,'loyalty-a@example.test','Loyalty-password-2026','Владелец А','Лояльность А')
 const other=await registerVerifiedOwner(base,'loyalty-b@example.test','Loyalty-password-2026','Владелец Б','Лояльность Б')
 const account=(sql.prepare('SELECT id FROM owners WHERE email=?').get('loyalty-a@example.test') as {id:number}).id
 const otherAccount=(sql.prepare('SELECT id FROM owners WHERE email=?').get('loyalty-b@example.test') as {id:number}).id
 for(const id of [account,otherAccount])sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,'professional')").run(id)
 const pricingRow=sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}
 const pricing=JSON.parse(pricingRow.document);const option=pricing.options.find((item:{id:string})=>item.id==='crm')
 assert.ok(option);option.enabled=true;sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing))
 const createClient=(id:number,name:string,phone:string)=>{
  const at=Date.now();sql.prepare('INSERT INTO clients(account,phone,name,notes,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id,phone,name,'',at,at)
  return (sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(id,phone) as {id:number}).id
 }
 const client=createClient(account,'Клиент А','+79990001122')
 const otherClient=createClient(otherAccount,'Клиент Б','+79990001122')
 assert.equal((await api('/api/private/loyalty','GET',undefined,owner.token)).status,200)
 assert.equal((await api('/api/private/loyalty/clients/'+otherClient+'/points','POST',{delta:5,reason:'Попытка чужого доступа'},owner.token)).status,404)
 assert.equal(awardCompletedVisit(account,client,991),true)
 assert.equal(awardCompletedVisit(account,client,991),false)
 assert.equal((await api('/api/private/loyalty/clients/'+client+'/points','POST',{delta:7,reason:'Бонус за рекомендацию'},owner.token)).status,200)
 let clients=await api('/api/private/loyalty/clients','GET',undefined,owner.token)
 let items=(await clients.json() as any).items
 assert.equal(items[0].balance,17)
 assert.equal(items[0].lifetimeEarned,17)
 assert.equal((await api('/api/private/loyalty/clients/'+client+'/points','POST',{delta:-100,reason:'Слишком большое списание'},owner.token)).status,409)
 assert.equal((await api('/api/private/loyalty/levels','POST',{name:'Золото',minPoints:10,discountPercent:10},owner.token)).status,201)
 clients=await api('/api/private/loyalty/clients','GET',undefined,owner.token)
 items=(await clients.json() as any).items
 assert.equal(items[0].level.name,'Золото')
 assert.equal((await api('/api/private/loyalty/clients/'+client+'/discount','PUT',{discountPercent:15,note:'Персональное предложение'},owner.token)).status,200)
 const otherList=await api('/api/private/loyalty/clients','GET',undefined,other.token)
 assert.equal((await otherList.json() as any).items[0].balance,0)
 const promo=await api('/api/private/loyalty/promos','POST',{code:'WELCOME15',kind:'percent',value:15,maxUses:2,active:true},owner.token)
 assert.equal(promo.status,201)
 const page=await api('/api/private/page','GET',undefined,owner.token)
 const {slug}=await page.json() as {slug:string}
 assert.equal((await api('/api/private/page','POST',{enabled:true},owner.token)).status,200)
 const validated=await api('/api/book/'+slug+'/promo/validate','POST',{code:'WELCOME15',phone:'+79990001122'})
 assert.equal(validated.status,200)
 const promoInfo=await validated.json() as {valid:boolean,kind:string,value:number}
 assert.equal(promoInfo.valid,true);assert.equal(promoInfo.value,15)
 const promoRow=previewPromoForBooking(account,'WELCOME15','+79990001122')
 assert.ok(promoRow)
 const redemption=redeemPromoForBooking(account,promoRow!,client,992,1000)
 assert.equal(redemption.discountValue,150)
 assert.equal(previewPromoForBooking(account,'WELCOME15','+79990001122'),null)
 const issued=await api('/api/private/loyalty/entitlements','POST',{clientId:client,type:'subscription',title:'5 посещений',code:'PASS-0001',totalUses:5,discountPercent:0},owner.token)
 assert.equal(issued.status,201)
 const {id}=await issued.json() as {id:number}
 assert.equal((await api('/api/private/loyalty/entitlements?clientId='+otherClient,'GET',undefined,owner.token)).status,200)
 const list=await api('/api/private/loyalty/entitlements','GET',undefined,owner.token)
 assert.equal((await list.json() as any).items.length,1)
 assert.equal((await api('/api/private/loyalty/entitlements/'+id+'/redeem','POST',{},owner.token)).status,200)
 assert.equal((await api('/api/private/loyalty/entitlements/'+id+'/redeem','POST',{},owner.token)).status,200)
 assert.equal((await api('/api/private/loyalty/entitlements/'+id+'/redeem','POST',{},owner.token)).status,200)
 assert.equal((await api('/api/private/loyalty/entitlements/'+id+'/redeem','POST',{},owner.token)).status,200)
 assert.equal((await api('/api/private/loyalty/entitlements/'+id+'/redeem','POST',{},owner.token)).status,200)
 assert.equal((await api('/api/private/loyalty/entitlements/'+id+'/redeem','POST',{},owner.token)).status,409)
})
