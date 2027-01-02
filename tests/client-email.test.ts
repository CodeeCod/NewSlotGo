import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const directory=await mkdtemp(join(tmpdir(),'newslotgo-client-email-'))
process.env.SLOTGO_DB=join(directory,'client-email.sqlite')
process.env.NODE_ENV='test'
const {sql}=await import('../server/storage')
const {sendClientBookingConfirmation,queueClientBookingConfirmation,getLastTestMailForTests}=await import('../server/mail')

sql.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY,account INTEGER NOT NULL,phone TEXT NOT NULL,name TEXT NOT NULL,notes TEXT NOT NULL DEFAULT \'\',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(account,phone))')
sql.exec('CREATE TABLE appointments(id INTEGER PRIMARY KEY,account INTEGER NOT NULL,version INTEGER NOT NULL,details TEXT NOT NULL)')
sql.exec('CREATE TABLE owners(id INTEGER PRIMARY KEY,company TEXT NOT NULL)')
sql.prepare('INSERT INTO owners(id,company) VALUES(7,?)').run('Тестовая организация')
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
 assert.match(getLastTestMailForTests()?.text||'',/Ваша запись/)
})

test('client confirmation is queued durably and deduplicated by account and appointment',async()=>{
 assert.equal(queueClientBookingConfirmation({...details,email:'client@example.test',consent:false}),false)
 sql.prepare('INSERT INTO appointments(id,account,version,details) VALUES(?,?,?,?)').run(41,7,1,JSON.stringify({...details,email:'client@example.test',emailConsent:true,start:600}))
 assert.equal(queueClientBookingConfirmation({...details,email:' Client@Example.Test ',consent:true,appointmentVersion:1}),true)
 await new Promise(resolve=>setTimeout(resolve,0))
 assert.equal(getLastTestMailForTests()?.to,'client@example.test')
 assert.equal((sql.prepare("SELECT count(*) AS count FROM notification_outbox_dedupe WHERE dedupe_key='client-booking:7:41'").get() as {count:number}).count,1)
 assert.equal((sql.prepare("SELECT count(*) AS count FROM client_interactions WHERE event_type='email_booking_confirmation'").get() as {count:number}).count,1)
 assert.equal(queueClientBookingConfirmation({...details,email:'client@example.test',consent:true,appointmentVersion:1}),true)
 await new Promise(resolve=>setTimeout(resolve,0))
 assert.equal((sql.prepare("SELECT count(*) AS count FROM client_interactions WHERE event_type='email_booking_confirmation'").get() as {count:number}).count,1)
})

test('stale client confirmation is skipped after appointment version changes',async()=>{
 sql.prepare('INSERT INTO appointments(id,account,version,details) VALUES(?,?,?,?)').run(42,7,2,JSON.stringify({...details,appointmentId:42,email:'client@example.test',emailConsent:true,start:660}))
 const previousMail=getLastTestMailForTests()
 assert.equal(queueClientBookingConfirmation({...details,appointmentId:42,email:'client@example.test',consent:true,appointmentVersion:1}),true)
 await new Promise(resolve=>setTimeout(resolve,0))
 assert.equal(getLastTestMailForTests(),previousMail)
 assert.equal((sql.prepare("SELECT count(*) AS count FROM client_interactions WHERE event_type='email_booking_confirmation' AND metadata LIKE '%42%'").get() as {count:number}).count,0)
})
