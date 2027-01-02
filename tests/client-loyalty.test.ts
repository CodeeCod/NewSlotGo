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
async function api(path:string,method='GET',body?:unknown,token?:string,extraHeaders:Record<string,string>={}){
 return fetch(base+path,{method,headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{'X-Slot':token}:{}),...extraHeaders},...(body===undefined?{}:{body:JSON.stringify(body)})})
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
 const autoPass=await api('/api/private/loyalty/entitlements','POST',{clientId:client,type:'subscription',title:'2 посещения',code:'PASS-AUTO',totalUses:2,discountPercent:0},owner.token)
 assert.equal(autoPass.status,201)
 const autoId=(await autoPass.json() as {id:number}).id
 awardCompletedVisit(account,client,993)
 let autoRows=await api('/api/private/loyalty/entitlements','GET',undefined,owner.token)
 let autoItems=(await autoRows.json() as any).items as any[]
 assert.equal(autoItems.find((item:any)=>item.id===autoId).remainingUses,1)
 const bookingPromo=await api('/api/private/loyalty/promos','POST',{code:'BOOK10',kind:'percent',value:10,maxUses:2,active:true},owner.token)
 assert.equal(bookingPromo.status,201)
 const staffResponse=await api('/api/private/team','POST',{id:0,name:'Мастер лояльности',role:'Мастер',days:[0,1,2,3,4,5,6],from:540,to:1200,active:true},owner.token)
 assert.equal(staffResponse.status,200)
 const staffId=((await staffResponse.json() as any[]).find((item:any)=>item.name==='Мастер лояльности')).id
 const bookingDay=new Date();bookingDay.setUTCDate(bookingDay.getUTCDate()+21)
 while([0,6].includes(bookingDay.getUTCDay()))bookingDay.setUTCDate(bookingDay.getUTCDate()+1)
 const day=bookingDay.toISOString().slice(0,10)
 const otherVisibility=await api('/api/private/marketing/promo-visibility','GET',undefined,other.token)
 assert.equal((await otherVisibility.json() as {promoEnabled:boolean}).promoEnabled,true,'visibility setting is isolated by organization')
 const disablePromo=await api('/api/private/marketing/promo-visibility','PUT',{promoEnabled:false},owner.token)
 assert.equal(disablePromo.status,200)
 assert.equal((await disablePromo.json() as {promoEnabled:boolean}).promoEnabled,false)
 const hiddenInfo=await api('/api/book/'+slug)
 assert.equal((await hiddenInfo.json() as {promoEnabled:boolean}).promoEnabled,false)
 const hiddenValidation=await api('/api/book/'+slug+'/promo/validate','POST',{code:'BOOK10',phone:'+79990002233'})
 assert.equal(hiddenValidation.status,404,'hidden promo codes cannot be validated through the public API')
 const hiddenBooking=await api('/api/book/'+slug,'POST',{day,staff:staffId,service:0,start:600,name:'Клиент с отключённым промокодом',phone:'+79990002233',branch:0,promoCode:'BOOK10'},undefined,{'Idempotency-Key':'loyalty-hidden-promo-0001'})
 assert.equal(hiddenBooking.status,409,'hidden promo codes cannot be submitted with a booking')
 const enablePromo=await api('/api/private/marketing/promo-visibility','PUT',{promoEnabled:true},owner.token)
 assert.equal(enablePromo.status,200)
 const publicInfo=await api('/api/book/'+slug)
 const bookingInfo=await publicInfo.json() as {services:Array<{price:number}>,promoEnabled:boolean}
 assert.equal(bookingInfo.promoEnabled,true)
 const booking=await api('/api/book/'+slug,'POST',{day,staff:staffId,service:0,start:600,name:'Клиент с промокодом',phone:'+79990002233',branch:0,promoCode:'BOOK10'},undefined,{'Idempotency-Key':'loyalty-booking-idempotency-0001'})
 assert.equal(booking.status,201)
 const bookingId=(await booking.json() as {id:number}).id
 const details=JSON.parse((sql.prepare('SELECT details FROM appointments WHERE account=? AND id=?').get(account,bookingId) as {details:string}).details)
 assert.equal(details.promo.code,'BOOK10')
 assert.equal(details.promo.discountValue,Math.floor(bookingInfo.services[0].price*0.1))
 const quote=await api('/api/book/'+slug+'/loyalty/quote','POST',{phone:'+79990001122'})
 assert.equal(quote.status,200)
 assert.equal(((await quote.json() as any).discount.discountPercent),15)
 const personalBooking=await api('/api/book/'+slug,'POST',{day,staff:staffId,service:0,start:720,name:'Клиент с персональной скидкой',phone:'+79990001122',branch:0},undefined,{'Idempotency-Key':'loyalty-personal-booking-0001'})
 assert.equal(personalBooking.status,201)
 const personalId=(await personalBooking.json() as {id:number}).id
 const personalDetails=JSON.parse((sql.prepare('SELECT details FROM appointments WHERE account=? AND id=?').get(account,personalId) as {details:string}).details)
 assert.equal(personalDetails.loyaltyDiscount.discountPercent,15)


 const issued=await api('/api/private/loyalty/entitlements','POST',{clientId:client,type:'subscription',title:'5 посещений',code:'PASS-0001',totalUses:5,discountPercent:0},owner.token)
 assert.equal(issued.status,201)
 const {id}=await issued.json() as {id:number}
 assert.equal((await api('/api/private/loyalty/entitlements?clientId='+otherClient,'GET',undefined,owner.token)).status,200)
 const list=await api('/api/private/loyalty/entitlements','GET',undefined,owner.token)
 assert.equal((await list.json() as any).items.length,2)
 assert.equal((await api('/api/private/loyalty/entitlements/'+id+'/redeem','POST',{},owner.token)).status,200)
 assert.equal((await api('/api/private/loyalty/entitlements/'+id+'/redeem','POST',{},owner.token)).status,200)
 assert.equal((await api('/api/private/loyalty/entitlements/'+id+'/redeem','POST',{},owner.token)).status,200)
 assert.equal((await api('/api/private/loyalty/entitlements/'+id+'/redeem','POST',{},owner.token)).status,200)
 assert.equal((await api('/api/private/loyalty/entitlements/'+id+'/redeem','POST',{},owner.token)).status,200)
 assert.equal((await api('/api/private/loyalty/entitlements/'+id+'/redeem','POST',{},owner.token)).status,409)
})

test('completion rolls back with loyalty failure and can safely be retried',async()=>{
 const email='loyalty-rollback@example.test'
 const owner=await registerVerifiedOwner(base,email,'Loyalty-password-2026','Владелец','Проверка')
 const account=(sql.prepare('SELECT id FROM owners WHERE email=?').get(email) as {id:number}).id
 sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,'professional')").run(account)
 const phone='+79994440001', now=Date.now()
 const clientId=Number(sql.prepare("INSERT INTO clients(account,phone,name,notes,created_at,updated_at) VALUES(?,?,'Клиент','',?,?)").run(account,phone,now,now).lastInsertRowid)
 const details={clientId,phone,day:'2020-01-01',start:600,service:0,staff:1,visitStatus:'arrived'}
 const id=Number(sql.prepare('INSERT INTO appointments(account,details) VALUES(?,?)').run(account,JSON.stringify(details)).lastInsertRowid)
 const complete=(version=1)=>api('/api/private/visits/'+id+'/status','PUT',{status:'completed',version},owner.token)
 const status=()=>JSON.parse((sql.prepare('SELECT details FROM appointments WHERE id=?').get(id) as {details:string}).details).visitStatus
 sql.exec("CREATE TEMP TRIGGER fail_loyalty BEFORE INSERT ON loyalty_processed_visits BEGIN SELECT RAISE(ABORT,'loyalty failure'); END")
 try {
  assert.equal((await complete()).status,409)
  assert.equal(status(),'arrived')
  assert.equal(sql.prepare("SELECT * FROM client_events WHERE appointment_id=? AND type='visit_completed'").all(id).length,0)
 } finally {sql.exec('DROP TRIGGER fail_loyalty')}
 assert.equal((await complete()).status,200)
 assert.equal((await complete(2)).status,200)
 assert.equal(status(),'completed')
 assert.equal(sql.prepare('SELECT * FROM loyalty_processed_visits WHERE account=? AND appointment_id=?').all(account,id).length,1)
 assert.equal(sql.prepare("SELECT * FROM client_events WHERE appointment_id=? AND type='visit_completed'").all(id).length,1)
})
