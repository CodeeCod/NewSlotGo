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
process.env.SUPERADMIN_LOGIN='admin@example.test'
process.env.SUPERADMIN_PASSWORD='Admin-test-password-2026'
process.env.SUPERADMIN_URL='/control.html'

const {registerRoutes}=await import('../server/routes')
const {sql}=await import('../server/storage')
import {registerVerifiedOwner} from './verified-owner'
const app=express()
app.use(express.json())
const server=createServer(app)
await registerRoutes(server,app)
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
const address=server.address()
assert.ok(address&&typeof address!=='string')
const base=`http://127.0.0.1:${address.port}`
const digest=(value:string)=>createHash('sha256').update(value).digest('hex')

async function api(path:string,body?:unknown,token=''){
 const response=await fetch(base+'/api/'+path,{
  method:body===undefined?'GET':'POST',
  headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{'X-Slot':token}:{})},
  ...(body===undefined?{}:{body:JSON.stringify(body)})
 })
 return response
}
const json=async(response:Response)=>response.json() as Promise<any>
async function adminLogin(){
 const response=await api('platform/access',{entry:base+'/control.html',email:'admin@example.test',password:'Admin-test-password-2026'})
 assert.equal(response.status,200)
 return (await json(response)).token as string
}
async function registerOwner(email:string){
 return await registerVerifiedOwner(base,email,'Owner-test-password-2026','Имя владельца','Организация для проверки')
}
async function addTeamMember(token:string){
 const response=await api('private/team',{id:0,name:'Тестовый сотрудник',role:'Мастер',days:[0,1,2,3,4,5,6],from:540,to:1200,active:true},token)
 assert.equal(response.status,200)
 const member=(await json(response) as Array<{id:number,name:string}>).find(row=>row.name==='Тестовый сотрудник')
 assert.ok(member)
 return member.id
}
async function addVisit(token:string,staff:number){
 const date=new Date()
 date.setUTCDate(date.getUTCDate()+21)
 const day=date.toISOString().slice(0,10)
 const response=await api('private/visits',{id:0,biz:0,staff,service:0,start:600,day,name:'Клиент до изменения',phone:'+79991234567',cancel:false},token)
 assert.equal(response.status,200)
 return await json(response) as {id:number,day:string,staff:number,version:number}
}
after(async()=>{
 await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))
 sql.close()
 await rm(directory,{recursive:true,force:true})
})

test('superadmin impersonates an owner only, performs full workspace actions, and exits safely',async()=>{
 const adminToken=await adminLogin()
 const owner=await registerOwner('impersonation-owner@example.test')
 const account=sql.prepare('SELECT id FROM owners WHERE email=?').get('impersonation-owner@example.test') as {id:number}

 const denied=await api('admin/impersonate',{account:account.id,role:'staff',staff:1},adminToken)
 assert.equal(denied.status,400)
 const started=await api('admin/impersonate',{account:account.id},adminToken)
 assert.equal(started.status,200)
 const impersonation=await json(started) as {token:string,role:string,account:number,expires:number}
 assert.equal(impersonation.role,'owner')
 assert.equal(impersonation.account,account.id)
 assert.ok(impersonation.expires>Date.now())

 const me=await api('private/me',undefined,impersonation.token)
 assert.equal(me.status,200)
 assert.equal((await json(me)).company,'Организация для проверки')

 const profile=await api('private/profile',{owner:'Изменено через имперсонацию',company:'Организация обновлена'},impersonation.token)
 assert.equal(profile.status,200)
 assert.equal((await json(profile)).company,'Организация обновлена')

 const staff=await addTeamMember(impersonation.token)
 const visit=await addVisit(impersonation.token,staff)
 const updated=await api('private/visits',{id:visit.id,version:visit.version,biz:0,staff,service:0,start:630,day:visit.day,name:'Клиент после изменения',phone:'+79991234567',cancel:false},impersonation.token)
 assert.equal(updated.status,200)
 const updatedVisit=await json(updated) as {name:string,version:number}
  assert.equal(updatedVisit.name,'Клиент после изменения')

 const cancelled=await api('private/visits',{id:visit.id,version:updatedVisit.version,biz:0,staff,service:0,start:630,day:visit.day,name:'Клиент после изменения',phone:'+79991234567',cancel:true},impersonation.token)
 assert.equal(cancelled.status,200)
 const visits=await api('private/visits',undefined,impersonation.token)
 assert.equal(visits.status,200)
 assert.ok(!(await json(visits) as Array<{id:number}>).some(row=>row.id===visit.id))

 const log=sql.prepare('SELECT event,detail FROM activity ORDER BY id DESC').all() as Array<{event:string,detail:string}>
 assert.ok(log.some(row=>row.event==='Начата имперсонация'))
 assert.ok(log.some(row=>row.event==='Действие в режиме имперсонации'&&row.detail.includes('/api/private/profile')))

 const ended=await api('admin/impersonation/exit',{token:impersonation.token},adminToken)
 assert.equal(ended.status,200)
 const revoked=await api('private/me',undefined,impersonation.token)
 assert.equal(revoked.status,401)
 const ownerStillWorks=await api('private/me',undefined,owner.token)
 assert.equal(ownerStillWorks.status,200)
})

test('owner impersonation expires and is revoked when the admin session ends',async()=>{
 const adminToken=await adminLogin()
 const owner=await registerOwner('impersonation-owner-2@example.test')
 const account=sql.prepare('SELECT id FROM owners WHERE email=?').get('impersonation-owner-2@example.test') as {id:number}

 const started=await api('admin/impersonate',{account:account.id},adminToken)
 assert.equal(started.status,200)
 const expiredToken=(await json(started) as {token:string}).token
 sql.prepare('UPDATE admin_impersonations SET expires=? WHERE session_key=?').run(Date.now()-1,digest(expiredToken))
 const expired=await api('private/me',undefined,expiredToken)
 assert.equal(expired.status,401)

 const second=await api('admin/impersonate',{account:account.id},adminToken)
 assert.equal(second.status,200)
 const activeToken=(await json(second) as {token:string}).token
 const logout=await api('admin/logout',{},adminToken)
 assert.equal(logout.status,200)
 const revoked=await api('private/me',undefined,activeToken)
 assert.equal(revoked.status,401)
 const originalOwnerStillWorks=await api('private/me',undefined,owner.token)
 assert.equal(originalOwnerStillWorks.status,200)
})
