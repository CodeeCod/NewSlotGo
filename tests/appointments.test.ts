import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppointmentService, getAvailableSlots, AppointmentRepository, createAppointmentEventDispatcher } from '../server/appointments'

function setup(dependencies: ConstructorParameters<typeof AppointmentService>[1] = {}) {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE appointments(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,details TEXT NOT NULL)')
  const service = new AppointmentService(db, dependencies)
  return { db, service }
}

const context = (idempotencyKey: string, expectedVersion?: number) => ({
  accountId: 7, source: 'owner' as const,
  actor: { role: 'owner' as const, actorId: 3 },
  idempotencyKey, expectedVersion,
})
const details = { day: '2027-01-10', start: 600, staff: 2, service: 0, name: 'Client', phone: '+79990000000' }

test('create persists appointment and its domain event atomically', () => {
  const { db, service } = setup()
  const result = service.createAppointment(context('operation-create-0001'), details)
  assert.equal(result.ok, true)
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointments').get() as { n: number }).n, 1)
  assert.equal((db.prepare('SELECT event_type FROM appointment_events').get() as { event_type: string }).event_type, 'appointment.created')
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointment_operation_results').get() as { n: number }).n, 1)
  db.close()
})

test('notification fanout job is persisted with the appointment event and dispatched after commit', async () => {
  const { db, service } = setup({ dispatchNotifications: true })
  const created = service.createAppointment(context('operation-fanout-0001'), details)
  assert.equal(created.ok, true)
  const pending = db.prepare('SELECT event_id,channel,recipient_key,payload,status FROM appointment_delivery_outbox').get() as {
    event_id: string; channel: string; recipient_key: string; payload: string; status: string
  }
  assert.equal(pending.channel, 'slotgo_fanout')
  assert.equal(pending.recipient_key, 'account:7')
  assert.equal(pending.status, 'pending')
  const seen: string[] = []
  const dispatcher = createAppointmentEventDispatcher(db, async job => {
    const event = JSON.parse(job.payload)
    seen.push(event.eventType + ':' + event.appointmentId)
  })
  assert.equal(await dispatcher.processOne(), 'sent')
  assert.deepEqual(seen, ['appointment.created:1'])
  assert.equal((db.prepare('SELECT status FROM appointment_delivery_outbox').get() as { status: string }).status, 'sent')
  db.close()
})

test('same idempotency key replays the original result without duplicate event', () => {
  const { db, service } = setup()
  const ctx = context('operation-create-0002')
  const first = service.createAppointment(ctx, details)
  const replay = service.createAppointment(ctx, details)
  assert.equal(first.ok, true)
  assert.equal(replay.ok, true)
  if (first.ok && replay.ok) {
    assert.equal(replay.replayed, true)
    assert.equal(replay.data.id, first.data.id)
  }
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointments').get() as { n: number }).n, 1)
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointment_events').get() as { n: number }).n, 1)
  db.close()
})

test('reusing an idempotency key with different payload is rejected', () => {
  const { db, service } = setup()
  const ctx = context('operation-create-0003')
  service.createAppointment(ctx, details)
  const result = service.createAppointment(ctx, { ...details, start: 660 })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'IDEMPOTENCY_CONFLICT')
  db.close()
})

test('optimistic version check rejects a stale update', () => {
  const { db, service } = setup()
  const created = service.createAppointment(context('operation-create-0004'), details)
  assert.equal(created.ok, true)
  if (created.ok) {
    const result = service.updateAppointment(context('operation-update-0004', 9), created.data.id, { name: 'Changed' })
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error.code, 'APPOINTMENT_VERSION_CONFLICT')
  }
  db.close()
})

test('CRM failure rolls back appointment, event and idempotency result', () => {
  const { db, service } = setup({ syncCrm: () => { throw new Error('CRM unavailable') } })
  const result = service.createAppointment(context('operation-create-0005'), details)
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'INTERNAL_ERROR')
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointments').get() as { n: number }).n, 0)
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointment_events').get() as { n: number }).n, 0)
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointment_operation_results').get() as { n: number }).n, 0)
  db.close()
})

test('cancellation physically deletes the row but preserves its snapshot event', () => {
  const { db, service } = setup()
  const created = service.createAppointment(context('operation-create-0006'), details)
  assert.equal(created.ok, true)
  if (created.ok) {
    const cancelled = service.cancelAppointment(context('operation-cancel-0006', created.data.version), created.data.id)
    assert.equal(cancelled.ok, true)
    assert.equal((db.prepare('SELECT count(*) AS n FROM appointments').get() as { n: number }).n, 0)
    const event = db.prepare("SELECT payload FROM appointment_events WHERE event_type='appointment.cancelled'").get() as { payload: string }
    assert.equal(JSON.parse(event.payload).previousState.details.name, 'Client')
    const replay = service.cancelAppointment(context('operation-cancel-0006', created.data.version), created.data.id)
    assert.equal(replay.ok, true)
    if (replay.ok) assert.equal(replay.replayed, true)
  }
  db.close()
})

test('CRM metadata returned by the transactional hook is persisted before event snapshot', () => {
  const { db, service } = setup({
    syncCrm: ({ current }) => current ? { clientId: 91 } : undefined,
  })
  const result = service.createAppointment(context('operation-create-0007'), details)
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.data.details.clientId, 91)
    const event = db.prepare("SELECT payload FROM appointment_events WHERE event_type='appointment.created'").get() as { payload: string }
    assert.equal(JSON.parse(event.payload).currentState.details.clientId, 91)
  }
  db.close()
})

test('shared availability excludes conflicts and can free the appointment being edited', () => {
  const db = new Database(':memory:')
  db.exec(`CREATE TABLE appointments(id INTEGER PRIMARY KEY,account INTEGER NOT NULL,details TEXT NOT NULL)`)
  db.prepare('INSERT INTO appointments(id,account,details) VALUES(?,?,?)')
    .run(41, 7, JSON.stringify({ day: '2027-01-10', staff: 2, service: 0, start: 660, duration: 60 }))
  const base = {
    accountId: 7, day: '2027-01-10', staffId: 2, serviceId: 0, durationMinutes: 60,
    nowDay: '2027-01-10', nowMinute: 600,
    isWorking: () => true, isServiceAvailable: () => true, isStaffAvailable: () => true,
    getServiceDuration: () => 60,
  }
  const withoutExclusion = getAvailableSlots(db, base)
  assert.equal(withoutExclusion.includes(660), false)
  assert.equal(withoutExclusion.includes(720), true)
  const withExclusion = getAvailableSlots(db, { ...base, excludeAppointmentId: 41 })
  assert.equal(withExclusion.includes(660), true)
  db.close()
})

test('appointment delivery dispatcher retries transient failures and marks eventual success', async () => {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE appointments(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,details TEXT NOT NULL)')
  const repository = new AppointmentRepository(db)
  repository.saveEvent({
    eventType: 'appointment.created', accountId: 7, appointmentId: 1, appointmentVersion: 1,
    source: 'owner', actorRole: 'owner', occurredAt: 1000,
  })
  const event = db.prepare('SELECT event_id FROM appointment_events').get() as { event_id: string }
  repository.enqueue(event.event_id, 'telegram', 'owner:7', { eventId: event.event_id }, 1000)
  let now = 1000
  let attempts = 0
  const dispatcher = createAppointmentEventDispatcher(db, async () => {
    attempts++
    if (attempts === 1) throw new Error('temporary provider error')
  }, { now: () => now, maxAttempts: 3 })
  assert.equal(await dispatcher.processOne(), 'retry')
  now += 30_000
  assert.equal(await dispatcher.processOne(), 'sent')
  assert.equal(attempts, 2)
  const row = db.prepare('SELECT status,attempts FROM appointment_delivery_outbox').get() as { status: string; attempts: number }
  assert.equal(row.status, 'sent')
  assert.equal(row.attempts, 1)
  db.close()
})

test('appointment delivery dispatcher dead-letters after configured retry limit', async () => {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE appointments(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,details TEXT NOT NULL)')
  const repository = new AppointmentRepository(db)
  const event = repository.saveEvent({
    eventType: 'appointment.cancelled', accountId: 7, appointmentId: 5, appointmentVersion: 3,
    source: 'telegram', actorRole: 'client', occurredAt: 2000,
  })
  repository.enqueue(event.eventId, 'telegram', 'owner:7', event, 2000)
  let now = 2000
  const dispatcher = createAppointmentEventDispatcher(db, async () => { throw new Error('permanent provider error') }, {
    now: () => now, maxAttempts: 2,
  })
  assert.equal(await dispatcher.processOne(), 'retry')
  now += 30_000
  assert.equal(await dispatcher.processOne(), 'dead')
  const row = db.prepare('SELECT status,attempts,last_error FROM appointment_delivery_outbox').get() as { status: string; attempts: number; last_error: string }
  assert.equal(row.status, 'dead')
  assert.equal(row.attempts, 2)
  assert.equal(row.last_error, 'permanent provider error')
  db.close()
})

test('expired delivery lease fences a stale worker from marking a reclaimed job sent', async () => {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE appointments(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,details TEXT NOT NULL)')
  const repository = new AppointmentRepository(db)
  const event = repository.saveEvent({
    eventType: 'appointment.created', accountId: 7, appointmentId: 8, appointmentVersion: 1,
    source: 'owner', actorRole: 'owner', occurredAt: 3000,
  })
  repository.enqueue(event.eventId, 'push', 'client:8', { eventId: event.eventId }, 3000)
  let now = 3000
  let releaseFirst!: () => void
  let firstStarted!: () => void
  const started = new Promise<void>(resolve => { firstStarted = resolve })
  const blocked = new Promise<void>(resolve => { releaseFirst = resolve })
  const staleWorker = createAppointmentEventDispatcher(db, async () => {
    firstStarted()
    await blocked
  }, { now: () => now, leaseMs: 100 })
  const currentWorker = createAppointmentEventDispatcher(db, async () => {}, { now: () => now, leaseMs: 100 })
  const staleAttempt = staleWorker.processOne()
  await started
  now += 101
  assert.equal(await currentWorker.processOne(), 'sent')
  releaseFirst()
  assert.equal(await staleAttempt, 'busy')
  const row = db.prepare('SELECT status,attempts FROM appointment_delivery_outbox').get() as { status: string; attempts: number }
  assert.equal(row.status, 'sent')
  assert.equal(row.attempts, 0)
  db.close()
})

test('service rejects client and staff contexts without their trusted identity', () => {
  const { db, service } = setup()
  const client = service.createAppointment({
    accountId: 7, source: 'public_web', actor: { role: 'client' }, idempotencyKey: 'invalid-client-context-01',
  }, details)
  assert.equal(client.ok, false)
  if (!client.ok) assert.equal(client.error.code, 'OPERATION_NOT_ALLOWED')
  const staff = service.createAppointment({
    accountId: 7, source: 'staff', actor: { role: 'staff' }, idempotencyKey: 'invalid-staff-context-01',
  }, details)
  assert.equal(staff.ok, false)
  if (!staff.ok) assert.equal(staff.error.code, 'OPERATION_NOT_ALLOWED')
  assert.equal((db.prepare('SELECT count(*) AS n FROM appointments').get() as { n: number }).n, 0)
  const telegramClient = service.createAppointment({
    accountId: 7, source: 'telegram', actor: { role: 'client' }, idempotencyKey: 'telegram-client-context-01',
  }, details)
  assert.equal(telegramClient.ok, true)
  db.close()
})

test('service validation uses the same availability policy and reports typed errors', () => {
  const { db, service } = setup({ isAvailable: () => false })
  const valid = service.validateAppointment(context('validation-0001'), details)
  assert.equal(valid.ok, false)
  if (!valid.ok) assert.equal(valid.error.code, 'SLOT_NOT_AVAILABLE')
  const invalidDate = service.validateAppointment(context('validation-0002'), { ...details, day: 'not-a-day' })
  assert.equal(invalidDate.ok, false)
  if (!invalidDate.ok) assert.equal(invalidDate.error.code, 'INVALID_DATE')
  db.close()
})


test('appointment fanout recovers an expired processing lease after a real database restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-appointment-restart-'))
  const path = join(directory, 'appointments.sqlite')
  let db = new Database(path)
  try {
    db.exec('CREATE TABLE appointments(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,details TEXT NOT NULL)')
    const repository = new AppointmentRepository(db)
    const event = repository.saveEvent({
      eventType: 'appointment.updated', accountId: 7, appointmentId: 91, appointmentVersion: 4,
      source: 'owner', actorRole: 'owner', occurredAt: 4000,
    })
    repository.enqueue(event.eventId, 'slotgo_fanout', 'account:7', event, 4000)
    db.prepare("UPDATE appointment_delivery_outbox SET status='processing',locked_until=? WHERE event_id=?")
      .run(4100, event.eventId)
    db.close()

    // Reopen the file-backed database, as a new process would after a crash.
    db = new Database(path)
    new AppointmentRepository(db)
    let delivered = 0
    const restartedWorker = createAppointmentEventDispatcher(db, async job => {
      delivered++
      assert.equal(job.event_id, event.eventId)
      assert.equal(job.channel, 'slotgo_fanout')
      assert.equal(JSON.parse(job.payload).eventId, event.eventId)
    }, { now: () => 4101, leaseMs: 100 })

    assert.equal(await restartedWorker.processOne(), 'sent')
    assert.equal(delivered, 1)
    const row = db.prepare('SELECT status,locked_until FROM appointment_delivery_outbox WHERE event_id=?')
      .get(event.eventId) as { status: string; locked_until: number | null }
    assert.equal(row.status, 'sent')
    assert.equal(row.locked_until, null)
  } finally {
    if (db.open) db.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('CRM version conflict rolls back both appointment and CRM writes', () => {
  const { db, service } = setup({
    syncCrm: ({db,current}) => {
      db.prepare('INSERT INTO crm_probe VALUES(?)').run(current!.id)
      db.prepare('UPDATE appointments SET version=version+1 WHERE id=?').run(current!.id)
      return {clientId: 55}
    },
  })
  try {
    db.exec('CREATE TABLE crm_probe(id INTEGER)')
    const result = service.createAppointment(context('crm-conflict-create'),details)
    assert.equal(result.ok,false)
    if (!result.ok) assert.equal(result.error.code,'APPOINTMENT_VERSION_CONFLICT')
    for (const table of ['appointments','crm_probe','appointment_events','appointment_operation_results']) {
      assert.equal(db.prepare('SELECT * FROM '+table).all().length,0)
    }
  } finally { db.close() }
})

test('preflight and writes reject invalid calendar dates, client and service fields consistently',()=>{
  const {db,service}=setup()
  try {
    for(const [field,value,code] of [
      ['day','2030-02-29','INVALID_DATE'],['start',1440,'INVALID_TIME'],['staff',0,'STAFF_UNAVAILABLE'],
      ['service',-1,'SERVICE_UNAVAILABLE'],['branch',-1,'BRANCH_UNAVAILABLE'],
      ['phone','123','INVALID_APPOINTMENT'],['name','  ','INVALID_APPOINTMENT'],
    ] as const){
      const input={...details,[field]:value}
      for(const result of [service.validateAppointment(context('check-'+field),input),service.createAppointment(context('create-'+field),input)]){
        assert.equal(result.ok,false)
        if(!result.ok)assert.equal(result.error.code,code)
      }
    }
    assert.equal(db.prepare('SELECT * FROM appointments').all().length,0)
  } finally {db.close()}
})

test('current organization permissions and actor identity gate writes, reads and replay',()=>{
  const flags={blocked:false,online:true,calendar:true,crm:true,telegram:true,staffActive:()=>true}
  const {db,service}=setup({access:()=>flags})
  try {
    const owner=context('actor-check-0001')
    const created=service.createAppointment(owner,{...details,clientId:11})
    assert.ok(created.ok)
    const id=created.data.id
    const staff={...owner,source:'staff' as const,actor:{role:'staff' as const,staffId:3}}
    assert.equal(service.getAppointment(staff,id),null)
    assert.equal(service.createAppointment(staff,{...details,clientId:11}).ok,false)
    assert.equal(service.updateAppointment({...staff,idempotencyKey:'update-wrong-staff',expectedVersion:1},id,{staff:3}).ok,false)
    const client={...owner,source:'public_web' as const,actor:{role:'client' as const,clientId:12},idempotencyKey:'cancel-other-client',expectedVersion:1}
    assert.equal(service.getAppointment(client,id),null)
    assert.equal(service.cancelAppointment(client,id).ok,false)
    flags.blocked=true
    assert.equal(service.createAppointment(owner,{...details,clientId:11}).ok,false)
    flags.blocked=false
    flags.calendar=false
    assert.equal(service.cancelAppointment(context('blocked-calendar',1),id).ok,false)
    assert.equal(db.prepare('SELECT * FROM appointment_events').all().length,1)
  } finally {db.close()}
})

test('verification runs once after availability and never during preview or replay',()=>{
  let free=false,consumed=0
  const {db,service}=setup({isAvailable:()=>free,phoneVerification:{required:()=>true,consume:(_account,phone)=>{
    consumed++
    assert.equal(phone,'+79990000000')
    return true
  }}})
  try {
    const guest={accountId:7,actor:{role:'guest' as const},source:'public_web' as const,idempotencyKey:'guest-booking-key-001'}
    const input={...details,phone:'8 (999) 000-00-00'}
    assert.equal(service.createAppointment(guest,input).ok,false)
    free=true
    assert.equal(service.validateAppointment(guest,input).ok,true)
    assert.equal(consumed,0)
    assert.equal(service.createAppointment(guest,input).ok,true)
    assert.equal(service.createAppointment(guest,input).ok,true)
    assert.equal(consumed,1)
  } finally {db.close()}
})

test('client cannot cancel after start or change identity during a move',()=>{
  let clock=Date.UTC(2027,0,9)
  const {db,service}=setup({now:()=>clock})
  try {
    const result=service.createAppointment(context('client-policy-create'),{...details,clientId:11})
    assert.ok(result.ok)
    const client={accountId:7,actor:{role:'client' as const,clientId:11},source:'public_web' as const,idempotencyKey:'client-policy-move',expectedVersion:1}
    assert.equal(service.rescheduleAppointment(client,result.data.id,{day:'2027-01-11',start:600,clientId:22}).ok,false)
    clock=Date.UTC(2027,0,10,7)
    const cancelled=service.cancelAppointment(client,result.data.id)
    assert.equal(cancelled.ok,false)
    if(!cancelled.ok)assert.equal(cancelled.error.code,'APPOINTMENT_ALREADY_STARTED')
  } finally {db.close()}
})

test('shared schedule checks branch, assignment, shift boundaries and 90-day horizon',async()=>{
  const {scheduledSlots}=await import('../server/appointments/availability')
  const {db}=setup()
  try {
    const employee={id:2,active:true,name:'Иван',role:'Мастер',days:[0,1,2,3,4,5,6],from:600,to:660,branch:1}
    const item={id:0,name:'Услуга',minutes:60,price:100,active:true,staffIds:[2],branchIds:[1]}
    const input={accountId:7,staffId:2,serviceId:0,branchId:1,branchActive:true,employee,items:[item],now:Date.UTC(2030,0,1,5),day:'2030-04-01'}
    assert.deepEqual(scheduledSlots(db,input),[600])
    assert.deepEqual(scheduledSlots(db,{...input,day:'2030-04-02'}),[])
    assert.deepEqual(scheduledSlots(db,{...input,branchActive:false}),[])
    assert.deepEqual(scheduledSlots(db,{...input,employee:{...employee,branch:2}}),[])
    assert.deepEqual(scheduledSlots(db,{...input,items:[{...item,staffIds:[3]}]}),[])
    assert.deepEqual(scheduledSlots(db,{...input,items:[{...item,active:false}]}),[])
    assert.deepEqual(scheduledSlots(db,{...input,allowInactiveCurrent:true,excludeAppointmentId:41,items:[{...item,active:false}]}),[600])
  } finally {db.close()}
})

test('legacy appointments allow only valid status transitions without new contact details',()=>{
  const {db,service}=setup()
  try {
    db.prepare('INSERT INTO appointments(id,account,details) VALUES(41,7,?)').run(JSON.stringify({
      day:'2020-01-01',start:600,staff:1,service:0,clientId:11,
    }))
    assert.equal(service.updateAppointment(context('skip-arrival',1),41,{visitStatus:'completed'}).ok,false)
    assert.equal(service.updateAppointment(context('change-fields',1),41,{visitStatus:'arrived',phone:'123'}).ok,false)
    assert.equal(service.updateAppointment(context('arrive',1),41,{visitStatus:'arrived'}).ok,true)
    assert.equal(service.updateAppointment(context('complete',2),41,{visitStatus:'completed'}).ok,true)
    assert.equal(service.updateAppointment(context('undo-complete',3),41,{visitStatus:'arrived'}).ok,false)
  } finally {db.close()}
})

 test('a stale owner, Telegram or client snapshot cannot overwrite a newer appointment',()=>{
  const {db,service}=setup()
  try {
   const initial=service.createAppointment(context('cross-create'),{...details,clientId:11});assert.ok(initial.ok)
   const id=initial.data.id,version=initial.data.version
   const owner=service.updateAppointment(context('cross-owner',version),id,{name:'Новое имя'});assert.ok(owner.ok)
   const telegram={...context('cross-telegram',version),source:'telegram' as const,actor:{role:'client' as const,clientId:11}}
   const publicClient={...telegram,source:'public_web' as const,idempotencyKey:'cross-public'}
   for(const result of [service.cancelAppointment(telegram,id),service.rescheduleAppointment(publicClient,id,{day:details.day,start:details.start+30}),service.updateAppointment(context('cross-blind'),id,{name:'Устаревшее имя'})]){
    assert.equal(result.ok,false);if(!result.ok)assert.equal(result.error.code,'APPOINTMENT_VERSION_CONFLICT')
   }
   assert.equal(service.getAppointment(context('cross-read'),id)?.details.name,'Новое имя')
   assert.equal(db.prepare('SELECT * FROM appointment_events').all().length,2)
  }finally{db.close()}
 })
