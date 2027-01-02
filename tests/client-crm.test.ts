import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import express from 'express'
import {createServer} from 'node:http'

const directory=await mkdtemp(join(tmpdir(),'newslotgo-client-crm-'))
process.env.SLOTGO_DB=join(directory,'clients.sqlite')
process.env.NODE_ENV='test'
const {registerRoutes}=await import('../server/routes')
const {sql}=await import('../server/storage')
import {registerVerifiedOwner} from './verified-owner'
import {today} from '../shared/model'
const app=express();app.use(express.json())
const server=createServer(app)
await registerRoutes(server,app)
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
const address=server.address()
assert.ok(address&&typeof address!=='string')
const base='http://127.0.0.1:'+address.port
async function api(path:string,method='GET',body?:unknown,token?:string,headers:Record<string,string>={}){
 return fetch(base+path,{method,headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{'X-Slot':token}:{}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})})
}
after(async()=>{
 await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))
 sql.close();await rm(directory,{recursive:true,force:true})
})

test('client profiles and append-only booking history are isolated by organization',async()=>{
 const first=await registerVerifiedOwner(base,'crm-a@example.test','Client-crm-password-2026','Владелец А','CRM организация А')
 const second=await registerVerifiedOwner(base,'crm-b@example.test','Client-crm-password-2026','Владелец Б','CRM организация Б')
 const addStaff=async(token:string,name:string)=>{
  const response=await api('/api/private/team','POST',{id:0,name,role:'Мастер',days:[0,1,2,3,4,5,6],from:540,to:1200,active:true},token)
  assert.equal(response.status,200)
  const team=await response.json() as Array<{id:number,name:string}>
  const member=team.find(item=>item.name===name);assert.ok(member);return member.id
 }
 const firstAccount=(sql.prepare('SELECT id FROM owners WHERE email=?').get('crm-a@example.test') as {id:number}).id
 const secondAccount=(sql.prepare('SELECT id FROM owners WHERE email=?').get('crm-b@example.test') as {id:number}).id
 const setPlan=(account:number,plan:string)=>sql.prepare('INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,?)').run(account,plan)
 // New organizations start with a Professional trial; explicitly downgrade to verify the entitlement gate.
 setPlan(firstAccount,'start')
 assert.equal((await api('/api/private/clients','GET',undefined,first.token)).status,403)
 setPlan(firstAccount,'professional');setPlan(secondAccount,'professional')
 const pricingRow=sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}
 const pricing=JSON.parse(pricingRow.document);const crmOption=pricing.options.find((item:{id:string})=>item.id==='crm')
 assert.ok(crmOption);crmOption.enabled=false
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing))
 assert.equal((await api('/api/private/clients','GET',undefined,first.token)).status,403)
 crmOption.enabled=true
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing))
 assert.equal((await api('/api/private/clients','GET',undefined,first.token)).status,200)
 const staffA=await addStaff(first.token,'Мастер А')
 const staffB=await addStaff(second.token,'Мастер Б')
 const page=await api('/api/private/page','GET',undefined,first.token)
 assert.equal(page.status,200)
 const {slug}=await page.json() as {slug:string}
 assert.equal((await api('/api/private/page','POST',{enabled:true},first.token)).status,200)
 const dayDate=new Date();dayDate.setUTCDate(dayDate.getUTCDate()+21)
 while([0,6].includes(dayDate.getUTCDay()))dayDate.setUTCDate(dayDate.getUTCDate()+1)
 const day=dayDate.toISOString().slice(0,10)
 const phone='8 (999) 123-45-67'
 const created=await api('/api/book/'+slug,'POST',{day,staff:staffA,service:0,start:600,name:'Клиент CRM',phone,branch:0},undefined,{'Idempotency-Key':'crm-booking-idempotency-0001'})
 assert.equal(created.status,201)
 const booking=await created.json() as {id:number}
 const list=await api('/api/private/clients','GET',undefined,first.token)
 assert.equal(list.status,200)
 const clientsPage=await list.json() as {items:Array<{id:number,name:string,phone:string,interactions:number}>,total:number,page:number,pageSize:number,pages:number}
 const clients=clientsPage.items
 assert.equal(clientsPage.total,1)
 assert.equal(clientsPage.page,1)
 assert.equal(clients.length,1)
 assert.equal(clients[0].phone,'+79991234567')
 assert.equal(clients[0].interactions,1)
 const phoneSearch=await api('/api/private/clients?q=999123&page=1&pageSize=1','GET',undefined,first.token)
 const phoneSearchPage=await phoneSearch.json() as {items:Array<{id:number}>,total:number,pageSize:number}
 assert.equal(phoneSearchPage.total,1);assert.equal(phoneSearchPage.pageSize,1)
 const branchFilters=await api('/api/private/clients?branch=0&staff='+staffA,'GET',undefined,first.token)
 const branchPage=await branchFilters.json() as {items:Array<{id:number}>,total:number}
 assert.equal(branchPage.total,1);assert.equal(branchPage.items[0].id,clients[0].id)
 const detail=await api('/api/private/clients/'+clients[0].id,'GET',undefined,first.token)
 assert.equal(detail.status,200)
 const history=await detail.json() as {client:{phone:string};events:Array<{type:string,appointmentId:number|null}>;appointments:Array<{id:number}>}
 assert.equal(history.client.phone,'+79991234567')
 assert.ok(history.events.some(event=>event.type==='booking_created'&&event.appointmentId===booking.id))
 assert.ok(history.appointments.some(item=>item.id===booking.id))
 const saved=await api('/api/private/clients/'+clients[0].id+'/notes','PUT',{notes:'Предпочитает утренние часы.'},first.token)
 assert.equal(saved.status,200)
 const updated=await api('/api/private/clients/'+clients[0].id,'GET',undefined,first.token)
 const updatedDetail=await updated.json() as {client:{notes:string};events:Array<{type:string}>}
 assert.equal(updatedDetail.client.notes,'Предпочитает утренние часы.')
 assert.ok(updatedDetail.events.some(event=>event.type==='note_updated'))

 const timelinePage1=await api('/api/private/clients/'+clients[0].id+'/timeline?page=1&pageSize=1','GET',undefined,first.token)
 const timeline1=await timelinePage1.json() as {items:Array<{kind:string,type:string}>,total:number,page:number,pages:number}
 assert.equal(timeline1.items.length,1);assert.equal(timeline1.total,2);assert.equal(timeline1.page,1);assert.equal(timeline1.pages,2)
 const timelinePage2=await api('/api/private/clients/'+clients[0].id+'/timeline?page=2&pageSize=1','GET',undefined,first.token)
 const timeline2=await timelinePage2.json() as {items:Array<{kind:string,type:string}>,total:number,page:number,pages:number}
 assert.equal(timeline2.items.length,1);assert.equal(timeline2.total,2);assert.equal(timeline2.page,2);assert.equal(timeline2.pages,2)
 assert.notEqual(timeline1.items[0].type,timeline2.items[0].type)

 const ownerCreated=await api('/api/private/visits','POST',{id:0,biz:0,staff:staffA,service:0,start:660,day,name:'Клиент CRM',phone,cancel:false},first.token)
 assert.equal(ownerCreated.status,200)
 const ownerAppointment=await ownerCreated.json() as {id:number}
 const moved=await api('/api/private/visits','POST',{id:ownerAppointment.id,version:1,biz:0,staff:staffA,service:0,start:690,day,name:'Клиент CRM',phone,cancel:false},first.token)
 assert.equal(moved.status,200)
 const attendanceCreated=await api('/api/private/visits','POST',{id:0,biz:0,staff:staffA,service:0,start:840,day,name:'Клиент CRM',phone,cancel:false},first.token)
 assert.equal(attendanceCreated.status,200)
 const attendance=await attendanceCreated.json() as {id:number}
 assert.equal((await api('/api/private/visits/'+attendance.id+'/status','PUT',{status:'arrived',version:1},first.token)).status,409)
 const pastDay=new Date(today()+'T00:00:00.000Z');pastDay.setUTCDate(pastDay.getUTCDate()-1)
 const pastDate=pastDay.toISOString().slice(0,10)
 const attendanceRow=sql.prepare('SELECT details FROM appointments WHERE account=? AND id=?').get(firstAccount,attendance.id) as {details:string}
 sql.prepare('UPDATE appointments SET details=? WHERE account=? AND id=?').run(JSON.stringify({...JSON.parse(attendanceRow.details),day:pastDate,start:840}),firstAccount,attendance.id)
 assert.equal((await api('/api/private/visits/'+attendance.id+'/status','PUT',{status:'arrived',version:1},first.token)).status,200)
 assert.equal((await api('/api/private/visits/'+attendance.id+'/status','PUT',{status:'completed',version:2},first.token)).status,200)
 assert.equal((await api('/api/private/visits/'+attendance.id+'/status','PUT',{status:'completed',version:3},first.token)).status,200)
 assert.equal((await api('/api/private/visits/'+attendance.id+'/status','PUT',{status:'arrived',version:1},second.token)).status,404)

 const noShowCreated=await api('/api/private/visits','POST',{id:0,biz:0,staff:staffA,service:0,start:900,day,name:'Клиент CRM',phone,cancel:false},first.token)
 assert.equal(noShowCreated.status,200)
 const noShow=await noShowCreated.json() as {id:number}
 const noShowRow=sql.prepare('SELECT details FROM appointments WHERE account=? AND id=?').get(firstAccount,noShow.id) as {details:string}
 assert.equal((await api('/api/private/visits/'+noShow.id+'/status','PUT',{status:'no_show',version:1},first.token)).status,409)
 const noShowPastRow=sql.prepare('SELECT details FROM appointments WHERE account=? AND id=?').get(firstAccount,noShow.id) as {details:string}
 sql.prepare('UPDATE appointments SET details=? WHERE account=? AND id=?').run(JSON.stringify({...JSON.parse(noShowPastRow.details),day:pastDate}),firstAccount,noShow.id)
 assert.equal((await api('/api/private/visits/'+noShow.id+'/status','PUT',{status:'no_show',version:1},first.token)).status,200)
 assert.equal((await api('/api/private/visits/'+noShow.id+'/status','PUT',{status:'no_show',version:2},first.token)).status,200)
 assert.equal((await api('/api/private/visits/'+noShow.id+'/status','PUT',{status:'arrived',version:1},first.token)).status,409)

 const cancelled=await api('/api/private/visits','POST',{id:ownerAppointment.id,version:2,biz:0,staff:staffA,service:0,start:690,day,name:'Клиент CRM',phone,cancel:true},first.token)
 assert.equal(cancelled.status,200)
 const finalDetail=await api('/api/private/clients/'+clients[0].id,'GET',undefined,first.token)
 const finalHistory=await finalDetail.json() as {events:Array<{type:string}>}
 assert.ok(finalHistory.events.some(event=>event.type==='booking_updated'))
 assert.ok(finalHistory.events.some(event=>event.type==='booking_cancelled'))
 assert.ok(finalHistory.events.some(event=>event.type==='visit_arrived'))
 assert.ok(finalHistory.events.some(event=>event.type==='visit_completed'))
 assert.ok(finalHistory.events.some(event=>event.type==='visit_no_show'))

 const otherBooking=await api('/api/private/visits','POST',{id:0,biz:0,staff:staffB,service:0,start:600,day,name:'Тот же телефон',phone,cancel:false},second.token)
 assert.equal(otherBooking.status,200)
 const secondList=await api('/api/private/clients','GET',undefined,second.token)
 const secondClientsPage=await secondList.json() as {items:Array<{name:string,phone:string}>,total:number}
 const secondClients=secondClientsPage.items
 assert.equal(secondClientsPage.total,1)
 assert.equal(secondClients.length,1)
 assert.equal(secondClients[0].name,'Тот же телефон')
 assert.equal((await api('/api/private/clients/'+clients[0].id,'GET',undefined,second.token)).status,404)
})
