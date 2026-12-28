import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import express from 'express'
import {createServer} from 'node:http'

const directory=await mkdtemp(join(tmpdir(),'newslotgo-client-analytics-'))
process.env.SLOTGO_DB=join(directory,'analytics.sqlite')
process.env.NODE_ENV='test'
const {registerRoutes}=await import('../server/routes')
const {sql}=await import('../server/storage')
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

test('customer analytics calculates repeat visits, retention, LTV, lost customers and campaign results per tenant',async()=>{
 const owner=await registerVerifiedOwner(base,'analytics-a@example.test','Analytics-password-2026','Владелец А','Аналитика А')
 const other=await registerVerifiedOwner(base,'analytics-b@example.test','Analytics-password-2026','Владелец Б','Аналитика Б')
 const account=(sql.prepare('SELECT id FROM owners WHERE email=?').get('analytics-a@example.test') as {id:number}).id
 const otherAccount=(sql.prepare('SELECT id FROM owners WHERE email=?').get('analytics-b@example.test') as {id:number}).id
 for(const id of [account,otherAccount])sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,'professional')").run(id)
 const pricingRow=sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}
 const pricing=JSON.parse(pricingRow.document)
 for(const key of ['crm','reports']){const option=pricing.options.find((item:{id:string})=>item.id===key);assert.ok(option);option.enabled=true}
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing))
 const staffResponse=await api('/api/private/team','POST',{id:0,name:'Мастер аналитики',role:'Мастер',days:[0,1,2,3,4,5,6],from:540,to:1200,active:true},owner.token)
 assert.equal(staffResponse.status,200)
 const staffId=((await staffResponse.json() as any[]).find(item=>item.name==='Мастер аналитики')).id
 const createClient=(name:string,phone:string)=>{
  const at=Date.now();sql.prepare('INSERT INTO clients(account,phone,name,notes,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(account,phone,name,'',at,at)
  return (sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(account,phone) as {id:number}).id
 }
 const loyal=createClient('Постоянный клиент','+79990001001')
 const lost=createClient('Потерянный клиент','+79990001002')
 const addVisit=(clientId:number,day:string,status='completed',price=1200)=>{
  const result=sql.prepare('INSERT INTO appointments(account,details) VALUES(?,?)').run(account,JSON.stringify({clientId,day,start:600,service:0,staff:staffId,branch:0,visitStatus:status,finalPrice:price}))
  return Number(result.lastInsertRowid)
 }
 const old=addVisit(loyal,'2026-11-15')
 const first=addVisit(loyal,'2026-12-02')
 const second=addVisit(loyal,'2026-12-18')
 addVisit(lost,'2026-05-01')
 addVisit(loyal,'2026-12-20','no_show')
 const campaign=await api('/api/private/marketing-campaigns','POST',{name:'Декабрьская кампания'},owner.token)
 assert.equal(campaign.status,201)
 const campaignInfo=await campaign.json() as {id:number}
 sql.prepare('INSERT INTO qr_booking_attribution(account,appointment_id,source_type,source_id,branch,staff,created) VALUES(?,?,?,?,?,?,?)').run(account,first,'campaign',campaignInfo.id,0,staffId,Date.parse('2026-12-02T10:00:00Z'))
 sql.prepare('INSERT INTO qr_booking_attribution(account,appointment_id,source_type,source_id,branch,staff,created) VALUES(?,?,?,?,?,?,?)').run(account,second,'campaign',campaignInfo.id,0,staffId,Date.parse('2026-12-18T10:00:00Z'))
 const page=await api('/api/private/page','GET',undefined,owner.token)
 const {slug}=await page.json() as {slug:string}
 assert.equal((await api('/api/private/page','POST',{enabled:true},owner.token)).status,200)
 assert.equal((await api('/api/book/'+slug+'?sg_campaign='+campaignInfo.id+'&sg_sid=analytics-session-000003')).status,200)
 assert.equal((await api('/api/book/'+slug+'/analytics','POST',{event:'booking_start',sessionId:'analytics-session-000004',attribution:{sourceType:'campaign',sourceId:campaignInfo.id}})).status,200)
 const tracked=sql.prepare("SELECT source_type,source_id FROM qr_analytics_events WHERE account=? AND event_type='booking_start' ORDER BY occurred DESC LIMIT 1").get(account) as {source_type:string,source_id:number}
 assert.equal(tracked.source_type,'campaign');assert.equal(tracked.source_id,campaignInfo.id)
 const response=await api('/api/private/client-analytics?from=2026-12-01&to=2026-12-31&lostAfterDays=90', 'GET',undefined,owner.token)
 assert.equal(response.status,200)
 const data=await response.json() as any
 assert.equal(data.totals.completedVisits,2)
 assert.equal(data.totals.activeClients,1)
 assert.equal(data.totals.repeatClients,1)
 assert.equal(data.totals.repeatVisits,1)
 assert.equal(data.totals.returningClients,1)
 assert.equal(data.totals.previousClients,1)
 assert.equal(data.totals.retentionRate,100)
 assert.equal(data.totals.amount,2400)
 assert.equal(data.totals.averageCheck,1200)
 assert.equal(data.totals.lifetimeValueAverage,2400)
 assert.equal(data.lost.some((item:any)=>item.clientId===lost),true)
 assert.equal(data.employees[0].noShows,1)
 assert.equal(data.marketing[0].name,'Декабрьская кампания')
 assert.equal(data.marketing[0].completed,2)
 assert.equal((await api('/api/private/marketing-campaigns','GET',undefined,other.token)).status,200)
 const otherCampaigns=await api('/api/private/marketing-campaigns','GET',undefined,other.token)
 assert.deepEqual((await otherCampaigns.json() as any).items,[])
 const disabled=await api('/api/private/marketing-campaigns','POST',{name:'Чужая кампания'},other.token)
 assert.equal(disabled.status,201)
 const otherItems=(await (await api('/api/private/marketing-campaigns','GET',undefined,other.token)).json() as any).items
 assert.equal(otherItems.length,1)
 assert.equal((await api('/api/private/marketing-campaigns','GET',undefined,owner.token)).status,200)
 assert.equal(old>0,true)
})
