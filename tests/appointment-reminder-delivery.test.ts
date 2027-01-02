import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { currentReminderAppointment, isCurrentSmsReminder } from '../server/appointments/reminder-delivery'
import { moscowAppointmentTimestamp } from '../server/appointments/reminders'

test('provider reminder checks reject stale versions even when the slot and phone are unchanged', () => {
  const db = new Database(':memory:')
  try {
    db.exec('CREATE TABLE appointments(id INTEGER PRIMARY KEY, account INTEGER, details TEXT, version INTEGER)')
    const details = {day:'2030-01-05',start:600,phone:'+79990000001',staff:2}
    db.prepare('INSERT INTO appointments VALUES(?,?,?,?)').run(41,7,JSON.stringify(details),2)
    const startsAt = moscowAppointmentTimestamp(details.day,details.start)
    const now = startsAt - 60 * 60_000
    const identity = {appointmentId:41,startsAt,event:'reminder2h' as const,version:2,phone:'79990000001'}
    assert.ok(currentReminderAppointment(db,7,identity,now))
    assert.equal(currentReminderAppointment(db,7,{...identity,version:1},now),null)
    assert.equal(currentReminderAppointment(db,8,identity,now),null)
    assert.equal(currentReminderAppointment(db,7,{...identity,phone:'79990000002'},now),null)
    assert.equal(currentReminderAppointment(db,7,identity,startsAt-15*60_000),null)
    assert.equal(currentReminderAppointment(db,7,identity,startsAt-2*60*60_000-1),null)
    assert.equal(isCurrentSmsReminder(db,7,'reminder2h','appointment-41-reminder2h-2030-01-05-600-v1','79990000001',now),false)
    assert.equal(isCurrentSmsReminder(db,7,'reminder2h','appointment-41-reminder2h-2030-01-05-600-v2','79990000001',now),true)
    assert.equal(isCurrentSmsReminder(db,7,'reminder2h','appointment-41-reminder2h-2030-01-05-600','79990000001',now),true)
    db.prepare('DELETE FROM appointments WHERE id=41').run()
    assert.equal(currentReminderAppointment(db,7,identity,now),null)
    assert.equal(isCurrentSmsReminder(db,7,'reminder2h','appointment-41-reminder2h-2030-01-05-600-v2','79990000001',now),false)
    assert.equal(isCurrentSmsReminder(db,7,'created','appointment-41-created','79990000001',now),true)
  } finally { db.close() }
})

test('GreenSMS and SMS Traffic workers never send a stale provider reminder', async () => {
  const {mkdtemp,rm}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const directory=await mkdtemp(join(tmpdir(),'slotgo-provider-reminder-'))
  const previousDb=process.env.SLOTGO_DB, previousKey=process.env.SLOTGO_KEY_FILE
  const previousFetch=globalThis.fetch
  process.env.SLOTGO_DB=join(directory,'db.sqlite')
  process.env.SLOTGO_KEY_FILE=join(directory,'key')
  let db: InstanceType<typeof Database>|undefined
  try {
    db=(await import('../server/storage')).sql
    const {encryptPlatformSecret}=await import('../server/secret-storage')
    const green=await import('../server/greensms')
    const traffic=await import('../server/smstraffic')
    db.exec('CREATE TABLE IF NOT EXISTS appointments(id INTEGER PRIMARY KEY,account INTEGER,details TEXT,version INTEGER NOT NULL DEFAULT 2)')
    db.prepare("INSERT INTO greensms_organization_settings(account,mode,sender,secret,updated_at) VALUES(7,'organization','SlotGo',?,?)").run(encryptPlatformSecret('green-token'),Date.now())
    db.prepare("INSERT INTO smstraffic_organization_settings(account,mode,sender,secret,updated_at) VALUES(7,'organization','SlotGo',?,?)").run(encryptPlatformSecret('123/sms-token'),Date.now())
    const shift=new Date(Date.now()+4*60*60_000)
    const day=shift.toISOString().slice(0,10), start=shift.getUTCHours()*60+shift.getUTCMinutes()
    const phone='79990000001'
    db.prepare('INSERT INTO appointments(id,account,details,version) VALUES(41,7,?,2)').run(JSON.stringify({day,start,phone}))
    const key='appointment-41-reminder2h-'+day+'-'+start+'-v1'
    assert.equal(green.queueGreenSms(7,'reminder2h',key,phone,'Напоминание'),true)
    assert.equal(traffic.queueSmsTraffic(7,'reminder2h',key,phone,'Напоминание'),true)
    let sends=0
    globalThis.fetch=async()=>{sends++;throw new Error('stale reminder must not leave SlotGo')}
    assert.equal(await green.processGreenSmsQueue(),'cancelled')
    assert.equal(await traffic.processSmsTrafficQueue(1),1)
    assert.equal(sends,0)
    assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE event_key=?').get(key) as {status:string}).status,'cancelled')
    assert.equal((db.prepare('SELECT status FROM smstraffic_outbox WHERE source_event_key=?').get(key) as {status:string}).status,'cancelled')
    // An explicit rate-limit response can arrive after the appointment changes.
    // Such a row must not be resurrected for later automatic retry.
    const v2=key.replace(/v1$/,'v2')
    assert.equal(green.queueGreenSms(7,'reminder2h',v2,phone,'Напоминание'),true)
    globalThis.fetch=async()=>{
      db!.prepare('UPDATE appointments SET version=3 WHERE id=41').run()
      return new Response(JSON.stringify({error:'Rate limited'}),{status:429})
    }
    assert.equal(await green.processGreenSmsQueue(),'cancelled')
    assert.equal((db.prepare('SELECT status FROM greensms_outbox WHERE event_key=?').get(v2) as {status:string}).status,'cancelled')
    const v3=key.replace(/v1$/,'v3')
    db.prepare("INSERT INTO sms_organization_provider_settings(account,provider_id,updated_at) VALUES(7,'smstraffic',?)").run(Date.now())
    assert.equal(traffic.queueSmsTraffic(7,'reminder2h',v3,phone,'Напоминание'),true)
    globalThis.fetch=async()=>{
      db!.prepare('DELETE FROM appointments WHERE id=41').run()
      return new Response(JSON.stringify({error:'Rate limited'}),{status:429})
    }
    assert.equal(await traffic.processSmsTrafficQueue(1),1)
    assert.equal((db.prepare('SELECT status FROM smstraffic_outbox WHERE source_event_key=?').get(v3) as {status:string}).status,'cancelled')
  } finally {
    globalThis.fetch=previousFetch
    db?.close()
    if(previousDb===undefined)delete process.env.SLOTGO_DB;else process.env.SLOTGO_DB=previousDb
    if(previousKey===undefined)delete process.env.SLOTGO_KEY_FILE;else process.env.SLOTGO_KEY_FILE=previousKey
    await rm(directory,{recursive:true,force:true})
  }
})
