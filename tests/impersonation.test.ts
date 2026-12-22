import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { createServer } from 'node:http'

const directory=await mkdtemp(join(tmpdir(),'newslotgo-impersonation-'))
process.env.SLOTGO_DB=join(directory,'impersonation.sqlite')
process.env.NODE_ENV='test'
process.env.SUPERADMIN_LOGIN='impersonation-admin@example.test'
process.env.SUPERADMIN_PASSWORD='Impersonation-admin-password-2026'
process.env.SUPERADMIN_URL='/control.html'

const {registerRoutes}=await import('../server/routes')
const {sql}=await import('../server/storage')
const app=express()
app.use(express.json())
const server=createServer(app)
await registerRoutes(server,app)
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
const address=server.address()
assert.ok(address&&typeof address!=='string')
const baseUrl='http://127.0.0.1:'+address.port
const digest=(value:string)=>createHash('sha256').update(value).digest('hex')

async function api(path:string,options:RequestInit={}){
 return fetch(baseUrl+path,{...options,headers:{...(options.body?{'content-type':'application/json'}:{}),...options.headers}})
}
const post=(body:unknown):RequestInit=>({method:'POST',body:JSON.stringify(body)})
async function registerOwner(){
 const response=await api('/api/account/register',post({email:'owner-impersonation@example.test',password:'Owner-account-password-2026',owner:'Владелец до входа',company:'Организация для impersonation',biz:0}))
 assert.equal(response.status,200)
 return await response.json() as {token:string}
}
async function adminLogin(){
 const entry=baseUrl+'/control.html'
 const response=await api('/api/platform/access',post({email:process.env.SUPERADMIN_LOGIN,password:process.env.SUPERADMIN_PASSWORD,entry}))
 assert.equal(response.status,200)
 return (await response.json() as {token:string}).token
}
async function addTeamMember(token:string){
 const response=await api('/api/private/team',{...post({id:0,name:'Мастер для теста',role:'Мастер',days:[0,1,2,3,4,5,6],from:540,to:1200,active:true}),headers:{'X-Slot':token}})
 assert.equal(response.status,200)
 const list=await response.json() as Array<{id:number,name:string}>
 const member=list.find(row=>row.name==='Мастер для теста')
 assert.ok(member)
 return member.id
}
async function addVisit(token:string,staff:number){
 const date=new Date()
 date.setUTCDate(date.getUTCDate()+21)
 const day=date.toISOString().slice(0,10)
 const response=await api('/api/private/visits',{...post({id:0,biz:0,staff,service:0,start:600,day,name:'Клиент до изменения',phone:'+79991234567',cancel:false}),headers:{'X-Slot':token}})
 assert.equal(response.status,200)
 return await response.json() as {id:number,day:string,staff:number}
}
after(async()=>{
 await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))
 sql.close()
 await rm(directory,{recursive:true,force:true})
})

test('superadmin can enter owner cabinet, perform full owner actions, and exit safely',async()=>{
 const owner=await registerOwner()
 const adminToken=await adminLogin()
 const forbidden=await api('/api/admin/impersonate',post({account:1}))
 assert.equal(forbidden.status,401)

 const start=await api('/api/admin/impersonate',{...post({account:1}),headers:{'X-Slot':adminToken}})
 assert.equal(start.status,200)
 const impersonation=await start.json() as {token:string,targetName:string,company:string,expires:number}
 assert.equal(impersonation.targetName,'Владелец до входа')
 assert.ok(impersonation.expires>Date.now())

 const me=await api('/api/private/me',{headers:{'X-Slot':impersonation.token}})
 assert.equal(me.status,200)
 assert.equal((await me.json() as {company:string}).company,'Организация для impersonation')

 const profile=await api('/api/private/profile',{...post({owner:'Изменённый владелец',company:'Изменённая организация'}),headers:{'X-Slot':impersonation.token}})
 assert.equal(profile.status,200)
 assert.deepEqual(await profile.json(),{owner:'Изменённый владелец',company:'Изменённая организация'})

 const staff=await addTeamMember(impersonation.token)
 const visit=await addVisit(impersonation.token,staff)
 const update=await api('/api/private/visits',{...post({id:visit.id,biz:0,staff,service:0,start:630,day:visit.day,name:'Клиент после изменения',phone:'+79991234567',cancel:false}),headers:{'X-Slot':impersonation.token}})
 assert.equal(update.status,200)
 assert.equal((await update.json() as {name:string}).name,'Клиент после изменения')

 const cancel=await api('/api/private/visits',{...post({id:visit.id,biz:0,staff,service:0,start:630,day:visit.day,name:'Клиент после изменения',phone:'+79991234567',cancel:true}),headers:{'X-Slot':impersonation.token}})
 assert.equal(cancel.status,200)
 const visits=await api('/api/private/visits',{headers:{'X-Slot':impersonation.token}})
 assert.equal(visits.status,200)
 assert.ok(!(await visits.json() as Array<{id:number}>).some(row=>row.id===visit.id))

 const log=sql.prepare("SELECT event,detail FROM activity WHERE event LIKE '%impersonation%' OR event LIKE '%impersonation%' OR event LIKE '%Действие суперадминистратора%'").all() as Array<{event:string,detail:string}>
 assert.ok(log.some(row=>row.event==='Начат режим impersonation'))
 assert.ok(log.some(row=>row.event==='Действие суперадминистратора в режиме impersonation'&&row.detail.includes('/api/private/profile')))

 const exit=await api('/api/private/impersonation/exit',{...post({}),headers:{'X-Slot':impersonation.token}})
 assert.equal(exit.status,200)
 const afterExit=await api('/api/private/me',{headers:{'X-Slot':impersonation.token}})
 assert.equal(afterExit.status,401)
 const ownerSession=await api('/api/private/me',{headers:{'X-Slot':owner.token}})
 assert.equal(ownerSession.status,200)
})

test('impersonation expires with the admin session and is revoked when admin logs out',async()=>{
 await registerOwner()
 const adminToken=await adminLogin()
 const started=await api('/api/admin/impersonate',{...post({account:1}),headers:{'X-Slot':adminToken}})
 assert.equal(started.status,200)
 const token=(await started.json() as {token:string}).token
 sql.prepare('UPDATE impersonation_sessions SET expires=? WHERE key=?').run(Date.now()-1,digest(token))
 const expired=await api('/api/private/me',{headers:{'X-Slot':token}})
 assert.equal(expired.status,401)

 const second=await api('/api/admin/impersonate',{...post({account:1}),headers:{'X-Slot':adminToken}})
 assert.equal(second.status,200)
 const secondToken=(await second.json() as {token:string}).token
 const logout=await api('/api/admin/logout',{...post({}),headers:{'X-Slot':adminToken}})
 assert.equal(logout.status,200)
 const revoked=await api('/api/private/me',{headers:{'X-Slot':secondToken}})
 assert.equal(revoked.status,401)
})
