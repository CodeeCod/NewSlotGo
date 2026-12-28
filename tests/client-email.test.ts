import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const directory=await mkdtemp(join(tmpdir(),'newslotgo-client-email-'))
process.env.SLOTGO_DB=join(directory,'client-email.sqlite')
process.env.NODE_ENV='test'
const {sql}=await import('../server/storage')
const {sendClientBookingConfirmation,getLastTestMailForTests}=await import('../server/mail')

sql.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY,account INTEGER NOT NULL,phone TEXT NOT NULL,name TEXT NOT NULL,notes TEXT NOT NULL DEFAULT \'\',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(account,phone))')
sql.prepare('INSERT INTO clients(id,account,phone,name,created_at,updated_at) VALUES(1,7,?,?,?,?)').run('+79991234567','Клиент',Date.now(),Date.now())

after(async()=>{sql.close();await rm(directory,{recursive:true,force:true})})

const details={account:7,phone:'+79991234567',appointmentId:41,clientName:'Клиент',companyName:'Тестовая организация',serviceName:'Стрижка',day:'2027-01-20',time:'10:00'}

test('client email is skipped when address is absent or consent is not explicit',async()=>{
 assert.equal(await sendClientBookingConfirmation({...details,email:'',consent:true}),false)
 assert.equal(await sendClientBookingConfirmation({...details,email:'client@example.test',consent:false}),false)
 assert.equal((sql.prepare("SELECT count(*) AS count FROM client_interactions WHERE channel='email'").get() as {count:number}).count,0)
 assert.equal(getLastTestMailForTests(),null)
})

test('client email is accepted and recorded in CRM only with address and explicit consent',async()=>{
 assert.equal(await sendClientBookingConfirmation({...details,email:' Client@Example.Test ',consent:true}),true)
 const rows=sql.prepare("SELECT channel,direction,status,summary,provider,provider_event_id,metadata FROM client_interactions WHERE account=7").all() as any[]
 assert.equal(rows.length,1)
 assert.equal(rows[0].channel,'email')
 assert.equal(rows[0].direction,'outbound')
 assert.equal(rows[0].status,'accepted')
 assert.equal(rows[0].provider,'test')
 assert.match(rows[0].summary,/принято/)
 assert.equal(rows[0].metadata,'{"appointmentId":41}')
 assert.equal(getLastTestMailForTests()?.to,'client@example.test')
 assert.match(getLastTestMailForTests()?.text||/./,/Ваша запись/)
})
