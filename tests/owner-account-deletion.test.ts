import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { createServer } from 'node:http'

const directory=await mkdtemp(join(tmpdir(),'newslotgo-account-deletion-'))
process.env.SLOTGO_DB=join(directory,'account-deletion.sqlite')
process.env.NODE_ENV='test'

const {registerRoutes}=await import('../server/routes')
const {sql}=await import('../server/storage')
const app=express()
app.use(express.json())
const server=createServer(app)
await registerRoutes(server,app)
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
const address=server.address()
assert.ok(address&&typeof address!=='string')
const base=`http://127.0.0.1:${address.port}`

async function api(path:string,body?:unknown,token=''){
 const response=await fetch(base+'/api/'+path,{
  method:body===undefined?'GET':'POST',
  headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{'X-Slot':token}:{})},
  ...(body===undefined?{}:{body:JSON.stringify(body)})
 })
 return response
}
const json=async(response:Response)=>response.json() as Promise<any>
async function registerOwner(email:string,company:string){
 const response=await api('account/register',{owner:'Тестовый владелец',company,email,password:'Owner-delete-test-password-2026',biz:0})
 assert.equal(response.status,200)
 return await json(response) as {token:string}
}
async function addStaff(token:string){
 const response=await api('private/team',{id:0,name:'Сотрудник для удаления',role:'Мастер',days:[0,1,2,3,4,5,6],from:540,to:1200,active:true},token)
 assert.equal(response.status,200)
 const rows=await json(response) as Array<{id:number,name:string}>
 const staff=rows.find(row=>row.name==='Сотрудник для удаления')
 assert.ok(staff)
 return staff.id
}
async function addVisit(token:string,staff:number){
 const date=new Date()
 date.setUTCDate(date.getUTCDate()+21)
 const day=date.toISOString().slice(0,10)
 const response=await api('private/visits',{id:0,biz:0,staff,service:0,start:600,day,name:'Клиент для удаления',phone:'+79991234567',cancel:false},token)
 assert.equal(response.status,200)
 return await json(response) as {id:number}
}

after(async()=>{
 await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))
 sql.close()
 await rm(directory,{recursive:true,force:true})
})

test('owner account deletion requires the exact company name and a valid password',async()=>{
 const company='Организация для удаления'
 const owner=await registerOwner('owner-delete@example.test',company)
 const wrongCompany=await api('private/delete-account',{company:'Другое название',password:'Owner-delete-test-password-2026'},owner.token)
 assert.equal(wrongCompany.status,400)
 assert.ok(sql.prepare('SELECT 1 FROM owners WHERE email=?').get('owner-delete@example.test'))

 const wrongPassword=await api('private/delete-account',{company,password:'Wrong-owner-password-2026'},owner.token)
 assert.equal(wrongPassword.status,400)
 assert.ok(sql.prepare('SELECT 1 FROM owners WHERE email=?').get('owner-delete@example.test'))

 const missingConfirmation=await api('private/delete-account',{company},owner.token)
 assert.equal(missingConfirmation.status,400)
 assert.ok(sql.prepare('SELECT 1 FROM owners WHERE email=?').get('owner-delete@example.test'))
})

test('successful owner deletion removes workspace data and revokes the active session',async()=>{
 const email='owner-delete-success@example.test'
 const company='Удаляемая организация'
 const owner=await registerOwner(email,company)
 const ownerRow=sql.prepare('SELECT id FROM owners WHERE email=?').get(email) as {id:number}
 const staff=await addStaff(owner.token)
 const visit=await addVisit(owner.token,staff)

 assert.ok(sql.prepare('SELECT 1 FROM members WHERE account=?').get(ownerRow.id))
 assert.ok(sql.prepare('SELECT 1 FROM appointments WHERE account=? AND id=?').get(ownerRow.id,visit.id))
 assert.ok(sql.prepare('SELECT 1 FROM sessions WHERE account=?').get(ownerRow.id))

 const deleted=await api('private/delete-account',{company,password:'Owner-delete-test-password-2026'},owner.token)
 assert.equal(deleted.status,200)
 assert.deepEqual(await json(deleted),{ok:true})

 assert.equal(sql.prepare('SELECT 1 FROM owners WHERE id=?').get(ownerRow.id),undefined)
 for(const table of ['members','appointments','sessions','catalogs','booking_pages']){
  const exists=sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
  if(exists)assert.equal(sql.prepare(`SELECT count(*) AS count FROM "${table}" WHERE account=?`).get(ownerRow.id)?.count,0,table)
 }
 const oldSession=await api('private/me',undefined,owner.token)
 assert.equal(oldSession.status,401)
 const secondAttempt=await api('private/delete-account',{company,password:'Owner-delete-test-password-2026'},owner.token)
 assert.equal(secondAttempt.status,401)
})
