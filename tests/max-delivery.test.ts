import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encryptPlatformSecret } from '../server/secret-storage'

test('MAX webhook requires its secret, deduplicates updates and links a recipient only after explicit consent', async () => {
  const directory=await mkdtemp(join(tmpdir(),'slotgo-max-delivery-'))
  const previous=process.env.SLOTGO_KEY_FILE
  const previousSite=process.env.SITE_URL
  process.env.SLOTGO_KEY_FILE=join(directory,'key')
  process.env.SITE_URL='https://slotgo-test.example'
  const db=new Database(':memory:')
  try {
    const {createMaxService}=await import('../server/max')
    const {createMaxDelivery}=await import('../server/max-delivery')
    const bots=createMaxService(db)
    db.exec('CREATE TABLE owners(id INTEGER PRIMARY KEY,company TEXT)')
    db.prepare('INSERT INTO owners(id,company) VALUES(7,?)').run('Test company')
    db.exec("CREATE TABLE clients(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,phone TEXT NOT NULL,name TEXT NOT NULL DEFAULT '',UNIQUE(account,phone))")
    db.exec(`CREATE TABLE client_interactions(
      id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,client_id INTEGER,phone TEXT NOT NULL,event_type TEXT NOT NULL,
      channel TEXT NOT NULL,direction TEXT NOT NULL,status TEXT NOT NULL,summary TEXT NOT NULL,provider TEXT,provider_event_id TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',occurred_at INTEGER NOT NULL,created_at INTEGER NOT NULL,
      UNIQUE(account,channel,provider,provider_event_id)
    )`)
    db.prepare("INSERT INTO clients(account,phone,name) VALUES(7,'+79990000000','Test client')").run()
    bots.saveBot('organization',7,'org-token','Org bot')
    let sends=0
    const delivery=createMaxDelivery(db,async (url,init)=>{
      sends++
      assert.ok(String(url).startsWith('https://platform-api2.max.ru'))
      assert.ok(String(url).includes('/messages?user_id=55'))
      assert.equal((init?.headers as any).Authorization,'org-token')
      return new Response(JSON.stringify({success:true}),{status:200})
    })
    db.prepare("UPDATE max_bots SET username='org_bot',webhook_key='hook-key',webhook_secret_encrypted=? WHERE scope='organization' AND account=7")
      .run(encryptPlatformSecret('webhook-secret'))
    const link=delivery.issueLink(7,'client','+79990000000')
    assert.equal(link.ok,true)
    if(!link.ok)throw new Error(link.error)
    const payload=new URL(link.url).searchParams.get('start')!
    const started={update_type:'bot_started',timestamp:1,chat_id:55,user:{user_id:55,first_name:'Test'},payload}
    assert.deepEqual(delivery.receive('hook-key','wrong-secret',started),{ok:false,status:401})
    assert.deepEqual(delivery.receive('hook-key','webhook-secret',started),{ok:true,duplicate:false})
    assert.deepEqual(delivery.receive('hook-key','webhook-secret',started),{ok:true,duplicate:true})
    const stolen={...started,timestamp:3,chat_id:66,user:{user_id:66,first_name:'Other'}}
    assert.deepEqual(delivery.receive('hook-key','webhook-secret',stolen),{ok:true,duplicate:false})
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM max_user_links').get() as any).n,0)
    await delivery.drain()
    const otherConsent={update_type:'message_created',timestamp:4,chat_id:66,user:{user_id:66},message:{body:{text:'ДА'}}}
    delivery.receive('hook-key','webhook-secret',otherConsent)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM max_user_links').get() as any).n,0)
    const consent={update_type:'message_created',timestamp:2,chat_id:55,user:{user_id:55},message:{body:{text:'ДА'}}}
    assert.deepEqual(delivery.receive('hook-key','webhook-secret',consent),{ok:true,duplicate:false})
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM max_user_links WHERE account=7 AND role='client'").get() as any).n,1)
    delivery.queueAppointment(7,{id:99,phone:'+79990000000',staff:2,service:0,day:'2027-01-02',start:600},'created')
    await delivery.drain()
    assert.equal(sends,3)
    delivery.queueAppointment(7,{id:99,phone:'+79990000000',staff:2,service:0,day:'2027-01-02',start:600},'created')
    await delivery.drain()
    assert.equal(sends,3,'replayed appointment event must not duplicate MAX messages')
    delivery.queueAppointment(7,{id:99,phone:'+79990000000',staff:2,service:1,day:'2027-01-02',start:600},'created')
    await delivery.drain()
    assert.equal(sends,4,'a changed visible service must produce a distinct MAX notification')
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM max_notification_outbox WHERE status='sent'").get() as any).n,4)
    const outbound = db.prepare("SELECT event_type,channel,direction,status,summary,provider,provider_event_id,metadata FROM client_interactions WHERE account=7 AND direction='outbound' ORDER BY id").all() as any[]
    assert.equal(outbound.length, 3) // link confirmation and two distinct appointment payloads
    const bookingNotification = outbound.find(item => item.provider_event_id === 'max:outbox:3')
    assert.ok(bookingNotification)
    assert.deepEqual({channel:bookingNotification.channel,direction:bookingNotification.direction,status:bookingNotification.status,provider:bookingNotification.provider},
      {channel:'max',direction:'outbound',status:'accepted',provider:'max'})
    assert.equal(bookingNotification.summary, 'Уведомление MAX о создании записи принято')
    assert.ok(!['delivered','read','opened','clicked'].includes(bookingNotification.status))
    assert.equal(JSON.stringify(outbound).includes('Test company:'), false)
    const inbound={update_type:'message_created',timestamp:1798370000000,chat_id:55,user:{user_id:55},message:{body:{text:'Привет'}}}
    assert.deepEqual(delivery.receive('hook-key','webhook-secret',inbound),{ok:true,duplicate:false})
    assert.deepEqual(delivery.receive('hook-key','webhook-secret',inbound),{ok:true,duplicate:true})
    const interactions=db.prepare("SELECT event_type,channel,direction,status,summary,provider_event_id FROM client_interactions WHERE account=7 ORDER BY id").all() as any[]
    assert.equal(interactions.length,4) // link confirmation, two appointment notifications and inbound message
    const inboundInteraction = interactions.find(item => item.event_type === 'max_message_received')
    assert.ok(inboundInteraction)
    assert.equal(inboundInteraction.channel,'max')
    assert.equal(inboundInteraction.direction,'inbound')
    assert.equal(inboundInteraction.status,'completed')
    assert.equal(inboundInteraction.summary,'Получено входящее сообщение MAX')
    assert.match(inboundInteraction.provider_event_id,/^max:webhook:/)
    assert.equal(JSON.stringify(interactions).includes('Привет'),false)
    db.close()
  } finally {
    if(previous===undefined)delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE=previous
    if(previousSite===undefined)delete process.env.SITE_URL
    else process.env.SITE_URL=previousSite
    await rm(directory,{recursive:true,force:true})
  }
})

test('MAX adapter queues a shared reminder occurrence for linked recipients', async () => {
  const directory=await mkdtemp(join(tmpdir(),'slotgo-max-reminder-'))
  const previousKey=process.env.SLOTGO_KEY_FILE
  const originalNow=Date.now
  process.env.SLOTGO_KEY_FILE=join(directory,'key')
  const db=new Database(':memory:')
  try {
    const {createMaxService}=await import('../server/max')
    const {createMaxDelivery}=await import('../server/max-delivery')
    const bots=createMaxService(db)
    const bot=bots.saveBot('organization',7,'org-token','Org bot')
    let sends=0
    const delivery=createMaxDelivery(db,async()=>{sends++;return new Response(JSON.stringify({success:true}),{status:200})})
    db.exec('CREATE TABLE appointments(id INTEGER PRIMARY KEY,account INTEGER,details TEXT,version INTEGER NOT NULL DEFAULT 2)')
    const visit={id:99,phone:'+79990000000',staff:2,service:0,day:'2027-01-02',start:600}
    db.prepare('INSERT INTO appointments(id,account,details) VALUES(?,?,?)').run(99,7,JSON.stringify(visit))
    db.prepare("INSERT INTO max_user_links(bot_id,account,role,ref,user_id,chat_id,consent_at,created_at,updated_at) VALUES(?,7,'owner','owner','55','55',1,1,1)").run(bot.id)
    assert.equal((db.prepare('SELECT enabled FROM max_module_settings WHERE id=1').get() as any).enabled,1)
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM max_user_links WHERE account=7 AND role='owner' AND ref='owner'").get() as any).n,1)
    const {moscowAppointmentTimestamp}=await import('../server/appointments/reminders')
    const target=Date.UTC(2027,0,2,7,0)
    assert.equal(moscowAppointmentTimestamp(visit.day,visit.start),target)
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM max_notification_settings WHERE account=7 AND role='owner' AND enabled=0").get() as any).n,0)
    Date.now=()=>target-22*60*60_000
    assert.equal(delivery.queueReminder(7,visit,'reminder24h'),1)
    const queued=db.prepare("SELECT event FROM max_notification_outbox WHERE account=7").all() as {event:string}[]
    assert.deepEqual(queued.map(row=>row.event),['reminder_24h'])
    db.prepare('DELETE FROM max_notification_outbox').run()
    assert.equal(delivery.queueReminder(7,visit,'reminder24h',1),1)
    assert.equal(delivery.queueReminder(7,visit,'reminder24h',2),1)
    // Delayed fanout must not invalidate the current provider reminder.
    db.exec('CREATE TABLE owners(id INTEGER PRIMARY KEY, company TEXT)')
    delivery.queueAppointment(7,visit,'changed',false)
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM max_notification_outbox WHERE event='reminder_24h' AND status='pending'").get() as any).n,2)
    db.prepare("DELETE FROM max_notification_outbox WHERE event='changed'").run()
    await delivery.drain()
    assert.equal(sends,1)
    assert.deepEqual((db.prepare("SELECT status FROM max_notification_outbox ORDER BY id").all() as any[]).map(row=>row.status),['cancelled','sent'])
    db.prepare('UPDATE appointments SET version=3 WHERE id=99').run()
    assert.equal(delivery.queueReminder(7,visit,'reminder24h',3),1)
    db.prepare('DELETE FROM max_user_links WHERE account=7').run()
    await delivery.drain()
    assert.equal(sends,1)
    assert.equal((db.prepare('SELECT status FROM max_notification_outbox ORDER BY id DESC LIMIT 1').get() as any).status,'cancelled')
  } finally {
    Date.now=originalNow
    if(previousKey===undefined)delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE=previousKey
    db.close()
    await rm(directory,{recursive:true,force:true})
  }
})


test('MAX admin diagnostics exposes the unique webhook URL and verifies the live subscription', async () => {
  const directory=await mkdtemp(join(tmpdir(),'slotgo-max-webhook-check-'))
  const previousKey=process.env.SLOTGO_KEY_FILE
  const previousSite=process.env.SITE_URL
  process.env.SLOTGO_KEY_FILE=join(directory,'key')
  process.env.SITE_URL='https://slotgo-test.example'
  const db=new Database(':memory:')
  try {
    const {createMaxService}=await import('../server/max')
    const {createMaxDelivery}=await import('../server/max-delivery')
    const bots=createMaxService(db)
    bots.saveBot('platform',0,'platform-token','SlotGo')
    let requestedUrl=''
    const delivery=createMaxDelivery(db,async(url,init)=>{
      requestedUrl=String(url)
      assert.equal(init?.method,'GET')
      assert.equal((init?.headers as any).Authorization,'platform-token')
      return new Response(JSON.stringify({subscriptions:[{
        url:'https://slotgo-test.example/api/max/webhook/unique-hook-key',
        time:1798370000000,
        update_types:['bot_started','bot_stopped','dialog_removed','message_created'],
      }]}),{status:200})
    })
    db.prepare("UPDATE max_bots SET webhook_key='unique-hook-key' WHERE scope='platform' AND account=0").run()
    const info=delivery.webhookInfo('platform',0)
    assert.equal(info.url,'https://slotgo-test.example/api/max/webhook/unique-hook-key')
    assert.equal(info.lastEventAt,null)
    const checked=await delivery.checkSubscription('platform',0)
    assert.equal(requestedUrl,'https://platform-api2.max.ru/subscriptions')
    assert.equal(checked.ok,true)
    assert.equal(checked.subscribed,true)
    assert.equal(checked.createdAt,1798370000000)
    assert.deepEqual(checked.missingUpdateTypes,[])
  } finally {
    if(previousKey===undefined)delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE=previousKey
    if(previousSite===undefined)delete process.env.SITE_URL
    else process.env.SITE_URL=previousSite
    db.close()
    await rm(directory,{recursive:true,force:true})
  }
})

test('MAX admin diagnostics reports a missing subscription event type', async () => {
  const directory=await mkdtemp(join(tmpdir(),'slotgo-max-webhook-missing-'))
  const previousKey=process.env.SLOTGO_KEY_FILE
  process.env.SLOTGO_KEY_FILE=join(directory,'key')
  const db=new Database(':memory:')
  try {
    const {createMaxService}=await import('../server/max')
    const {createMaxDelivery}=await import('../server/max-delivery')
    const bots=createMaxService(db)
    bots.saveBot('organization',9,'org-token','Org')
    const delivery=createMaxDelivery(db,async()=>new Response(JSON.stringify({subscriptions:[{
      url:'https://slotgo-test.example/api/max/webhook/org-hook-key',
      update_types:['bot_started','message_created'],
    }]}),{status:200}))
    db.prepare("UPDATE max_bots SET webhook_key='org-hook-key' WHERE scope='organization' AND account=9").run()
    const checked=await delivery.checkSubscription('organization',9)
    assert.equal(checked.ok,true)
    assert.equal(checked.subscribed,false)
    assert.deepEqual(checked.missingUpdateTypes,['bot_stopped','dialog_removed'])
  } finally {
    if(previousKey===undefined)delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE=previousKey
    db.close()
    await rm(directory,{recursive:true,force:true})
  }
})

test('MAX webhook URL remains available when MAX rejects subscription registration', async () => {
  const directory=await mkdtemp(join(tmpdir(),'slotgo-max-webhook-url-'))
  const previousKey=process.env.SLOTGO_KEY_FILE
  const previousSite=process.env.SITE_URL
  process.env.SLOTGO_KEY_FILE=join(directory,'key')
  process.env.SITE_URL='https://slotgo-test.example'
  const db=new Database(':memory:')
  try {
    const {createMaxService}=await import('../server/max')
    const {createMaxDelivery}=await import('../server/max-delivery')
    const bots=createMaxService(db)
    bots.saveBot('platform',0,'platform-token','SlotGo')
    const delivery=createMaxDelivery(db,async()=>new Response(JSON.stringify({error:'subscription rejected'}),{status:400}))
    const result=await delivery.subscribe('platform',0)
    assert.equal(result.ok,false)
    const info=delivery.webhookInfo('platform',0)
    assert.ok(info.url.startsWith('https://slotgo-test.example/api/max/webhook/'))
    assert.match(info.url.split('/').at(-1)??'',/^[a-f0-9]{48}$/)
    const stored=db.prepare("SELECT webhook_key,webhook_secret_encrypted FROM max_bots WHERE scope='platform' AND account=0").get() as any
    assert.ok(stored.webhook_key)
    assert.ok(stored.webhook_secret_encrypted)
  } finally {
    if(previousKey===undefined)delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE=previousKey
    if(previousSite===undefined)delete process.env.SITE_URL
    else process.env.SITE_URL=previousSite
    db.close()
    await rm(directory,{recursive:true,force:true})
  }
})
