import type { Express, Request } from 'express'
import type Database from 'better-sqlite3'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { encryptPlatformSecret, decryptPlatformSecret } from './secret-storage'
import { hasOption, isOptionGloballyEnabled } from './plans'
import { sendApiError } from './api-error'

type Appointment = { id:number; day:string; start:number; service:number; staff:number; name:string; biz?:number; branch?:number }
type VkFetch = typeof fetch
const hash = (value:string) => createHash('sha256').update(value).digest('hex')
const equal = (left:string,right:string) => { const a=Buffer.from(left); const b=Buffer.from(right); return a.length===b.length && timingSafeEqual(a,b) }

export function createVkService(
  db: InstanceType<typeof Database>,
  audit: (event:string,detail?:string)=>void = ()=>{},
  fetcher: VkFetch = fetch,
  featureEnabled: (account:number)=>boolean = account=>hasOption(account,'vk'),
  globallyEnabled: ()=>boolean = ()=>isOptionGloballyEnabled('vk'),
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vk_community_settings(
      account INTEGER PRIMARY KEY, group_id TEXT NOT NULL, access_token_encrypted TEXT NOT NULL,
      callback_secret_encrypted TEXT NOT NULL, confirmation_code TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, linked_user_id TEXT,
      notify_created INTEGER NOT NULL DEFAULT 1, notify_changed INTEGER NOT NULL DEFAULT 1,
      notify_cancelled INTEGER NOT NULL DEFAULT 1, link_code_hash TEXT, link_expires INTEGER,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vk_notification_outbox(
      id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, peer_id TEXT NOT NULL,
      message TEXT NOT NULL, dedupe_key TEXT NOT NULL UNIQUE, attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vk_notification_dedupe(
      dedupe_key TEXT PRIMARY KEY, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS vk_notification_outbox_due ON vk_notification_outbox(next_attempt,id);
  `)
  function row(account:number):any { return db.prepare('SELECT * FROM vk_community_settings WHERE account=?').get(account) }
  function publicSettings(account:number) {
    const current=row(account)
    return {
      configured:!!current, enabled:!!current?.enabled, groupId:current?.group_id||'',
      linked:!!current?.linked_user_id, notifyCreated:current?!!current.notify_created:true,
      notifyChanged:current?!!current.notify_changed:true, notifyCancelled:current?!!current.notify_cancelled:true,
      callbackUrl:'/api/vk/callback/'+account,
      confirmationCode:current?.confirmation_code||'',
      callbackSecret:current?decryptPlatformSecret(current.callback_secret_encrypted):'',
    }
  }
  function saveSettings(account:number,input:{groupId:string;accessToken:string;enabled:boolean;notifyCreated:boolean;notifyChanged:boolean;notifyCancelled:boolean}) {
    const previous=row(account)
    const token=input.accessToken.trim() || (previous?decryptPlatformSecret(previous.access_token_encrypted):'')
    if(!/^\d{1,15}$/.test(input.groupId)||!token) throw new Error('Укажите ID сообщества VK и ключ доступа сообщества.')
    const callbackSecret=previous?decryptPlatformSecret(previous.callback_secret_encrypted):randomBytes(24).toString('hex')
    const confirmationCode=previous?.confirmation_code||randomBytes(12).toString('hex').toUpperCase()
    db.prepare(`INSERT INTO vk_community_settings(
      account,group_id,access_token_encrypted,callback_secret_encrypted,confirmation_code,enabled,
      linked_user_id,notify_created,notify_changed,notify_cancelled,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(account) DO UPDATE SET group_id=excluded.group_id,
      access_token_encrypted=excluded.access_token_encrypted,enabled=excluded.enabled,
      notify_created=excluded.notify_created,notify_changed=excluded.notify_changed,
      notify_cancelled=excluded.notify_cancelled,updated_at=excluded.updated_at`)
      .run(account,input.groupId,encryptPlatformSecret(token),encryptPlatformSecret(callbackSecret),
        confirmationCode,+input.enabled,previous?.linked_user_id||null,+input.notifyCreated,+input.notifyChanged,+input.notifyCancelled,Date.now())
    audit('Сохранены настройки VK-сообщества','Организация № '+account+' · сообщество '+input.groupId)
    return publicSettings(account)
  }
  async function verifyConnection(account:number) {
    const current=row(account)
    if(!current) throw new Error('Сначала сохраните настройки сообщества VK.')
    const params=new URLSearchParams({access_token:decryptPlatformSecret(current.access_token_encrypted),v:'5.199',group_id:current.group_id})
    const response=await fetcher('https://api.vk.com/method/groups.getById?'+params.toString())
    const body=await response.json() as any
    const groups=Array.isArray(body.response)?body.response:body.response?.groups
    if(!response.ok||body.error||!groups?.length) throw new Error(body.error?.error_msg||'VK не подтвердил доступ к сообществу. Проверьте ключ и ID.')
    if(String(groups[0].id)!==String(current.group_id)) throw new Error('ID сообщества не совпадает с ответом VK.')
    return {ok:true,groupId:String(groups[0].id),name:groups[0].name||''}
  }
  function issueLink(account:number) {
    const current=row(account)
    if(!current||!current.enabled||!featureEnabled(account)||!globallyEnabled()) return null
    const code='SLOTGO-'+randomBytes(5).toString('hex').toUpperCase()
    db.prepare('UPDATE vk_community_settings SET link_code_hash=?,link_expires=?,updated_at=? WHERE account=?')
      .run(hash(code),Date.now()+15*60_000,Date.now(),account)
    return {code,expiresInMinutes:15}
  }
  function messageFor(account:number,appointment:Appointment,event:'created'|'changed'|'cancelled') {
    const org=db.prepare('SELECT company FROM owners WHERE id=?').get(account) as {company:string}|undefined
    const company=org?.company||'Ваша организация'
    const catalog=db.prepare('SELECT items FROM catalogs WHERE account=?').get(account) as {items:string}|undefined
    const services=catalog?JSON.parse(catalog.items):[]
    const service=services[appointment.service]?.name||'услуга'
    const member=db.prepare('SELECT profile FROM members WHERE account=? AND id=?').get(account,appointment.staff) as {profile:string}|undefined
    let employee='Сотрудник'
    if(member){try{employee=JSON.parse(member.profile).name||employee}catch{}}
    const title=event==='created'?'Новая запись':event==='changed'?'Изменение записи':'Отмена записи'
    const client=appointment.name?.trim()? '\nКлиент: '+appointment.name.trim().slice(0,80):''
    return 'SlotGo · '+company+'\n'+title+' №'+appointment.id+'\nДата: '+appointment.day+' в '+String(Math.floor(appointment.start/60)).padStart(2,'0')+':'+String(appointment.start%60).padStart(2,'0')+' МСК\nУслуга: '+service+'\nСотрудник: '+employee+client
  }
  function notifyAppointment(account:number,appointment:Appointment,event:'created'|'changed'|'cancelled') {
    if(!globallyEnabled()||!featureEnabled(account)) return
    const current=row(account)
    if(!current||!current.enabled||!current.linked_user_id) return
    const allowed=event==='created'?current.notify_created:event==='changed'?current.notify_changed:current.notify_cancelled
    if(!allowed) return
    const message=messageFor(account,appointment,event)
    const fingerprint=hash([event,appointment.id,appointment.day,appointment.start,appointment.service,appointment.staff].join(':')).slice(0,24)
    const dedupeKey='vk:'+account+':'+appointment.id+':'+fingerprint
    const now=Date.now()
    db.transaction(()=>{
      db.prepare('DELETE FROM vk_notification_dedupe WHERE created_at<?').run(now-30*24*60*60_000)
      const claimed=db.prepare('INSERT OR IGNORE INTO vk_notification_dedupe(dedupe_key,created_at) VALUES(?,?)').run(dedupeKey,now)
      if(!claimed.changes)return
      db.prepare('INSERT INTO vk_notification_outbox(account,peer_id,message,dedupe_key,created_at) VALUES(?,?,?,?,?)')
        .run(account,current.linked_user_id,message,dedupeKey,now)
    }).immediate()
    void drain()
  }
  async function sendMessage(account:number,peerId:string,message:string,randomId:number) {
    const current=row(account)
    if(!current||!current.enabled||!globallyEnabled()||!featureEnabled(account)) throw new Error('VK integration is currently unavailable')
    const params=new URLSearchParams({access_token:decryptPlatformSecret(current.access_token_encrypted),v:'5.199',peer_id:peerId,random_id:String(randomId),message})
    const response=await fetcher('https://api.vk.com/method/messages.send',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:params.toString()})
    const body=await response.json() as any
    if(!response.ok||body.error||typeof body.response!=='number') throw new Error(body.error?.error_msg||'VK messages.send failed')
  }
  let draining=false
  async function processPending(now=Date.now()) {
    if(draining)return 'busy' as const
    draining=true
    try {
      const pending=db.prepare('SELECT * FROM vk_notification_outbox WHERE next_attempt<=? ORDER BY id LIMIT 1').get(now) as any
      if(!pending)return 'empty' as const
      if(now-pending.created_at>24*60*60_000){db.prepare('DELETE FROM vk_notification_outbox WHERE id=?').run(pending.id);return 'expired' as const}
      const current=row(pending.account)
      if(!current||!current.enabled||!globallyEnabled()||!featureEnabled(pending.account)){
        db.prepare('DELETE FROM vk_notification_outbox WHERE id=?').run(pending.id)
        return 'skipped' as const
      }
      try {
        await sendMessage(pending.account,pending.peer_id,pending.message,Number(pending.id)%2147483647)
        db.prepare('DELETE FROM vk_notification_outbox WHERE id=?').run(pending.id)
        audit('VK принял уведомление','Организация № '+pending.account+' · очередь № '+pending.id)
        return 'sent' as const
      } catch(error) {
        const attempts=pending.attempts+1,delay=Math.min(6*60*60_000,30_000*2**Math.min(attempts-1,10))
        db.prepare('UPDATE vk_notification_outbox SET attempts=?,next_attempt=? WHERE id=?').run(attempts,now+delay,pending.id)
        audit('Ошибка отправки VK','Организация № '+pending.account+' · попытка '+attempts+' · '+(error instanceof Error?error.message:'ошибка'))
        return 'retry' as const
      }
    } finally {draining=false}
  }
  async function drain() { for(let i=0;i<50;i++){const result=await processPending();if(result!=='sent'&&result!=='expired')break} }
  function start(intervalMs=5_000) {const timer=setInterval(()=>{void drain()},intervalMs);timer.unref();return timer}
  function handleCallback(account:number,body:any):string {
    if(!globallyEnabled()||!featureEnabled(account))return 'ok'
    const current=row(account)
    if(!current||!current.enabled||String(body?.group_id)!==String(current.group_id))return 'ok'
    const supplied=typeof body?.secret==='string'?body.secret:''
    if(!equal(supplied,decryptPlatformSecret(current.callback_secret_encrypted)))return 'ok'
    if(body?.type==='confirmation')return current.confirmation_code
    if(body?.type==='message_new') {
      const message=body?.object?.message||body?.object
      const fromId=Number(message?.from_id)
      const text=typeof message?.text==='string'?message.text.trim():''
      if(Number.isSafeInteger(fromId)&&fromId>0&&Number(message?.peer_id)===fromId&&current.link_code_hash&&current.link_expires>Date.now()&&equal(hash(text),current.link_code_hash)) {
        db.prepare('UPDATE vk_community_settings SET linked_user_id=?,link_code_hash=NULL,link_expires=NULL,updated_at=? WHERE account=?')
          .run(String(fromId),Date.now(),account)
        audit('Владелец привязал VK','Организация № '+account+' · VK ID '+fromId)
        void sendMessage(account,String(fromId),'Уведомления SlotGo подключены. Теперь вы будете получать сообщения о новых, изменённых и отменённых записях.',Number(Date.now()%2147483647)).catch(()=>{})
      }
    }
    return 'ok'
  }
  return { publicSettings, saveSettings, issueLink, verifyConnection, notifyAppointment, handleCallback, processPending, drain, start }
}

export function registerVkRoutes(app:Express,db:InstanceType<typeof Database>,audit:(event:string,detail?:string)=>void) {
  const service=createVkService(db,audit)
  service.start()
  app.post('/api/vk/callback/:account',(req:Request,res)=>{
    const account=Number(req.params.account)
    if(!Number.isSafeInteger(account)||account<=0){res.type('text/plain').send('ok');return}
    const response=service.handleCallback(account,req.body)
    res.type('text/plain').send(response)
  })
  app.get('/api/private/vk', (_req,res)=>{
    const account=Number(res.locals.id)
    if(!hasOption(account,'vk')){sendApiError(res,403,'Интеграция VK недоступна на платформе или не входит в ваш тариф.');return}
    res.json(service.publicSettings(account))
  })
  app.post('/api/private/vk',(req,res)=>{
    const account=Number(res.locals.id)
    if(!hasOption(account,'vk')){sendApiError(res,403,'Интеграция VK недоступна на платформе или не входит в ваш тариф.');return}
    const parsed=z.object({groupId:z.string().trim().regex(/^\d{1,15}$/),accessToken:z.string().trim().max(4096).optional().default(''),enabled:z.boolean(),notifyCreated:z.boolean(),notifyChanged:z.boolean(),notifyCancelled:z.boolean()}).strict().safeParse(req.body)
    if(!parsed.success){sendApiError(res,400,'Проверьте ID сообщества и настройки уведомлений.');return}
    try{res.json(service.saveSettings(account,parsed.data))}
    catch(error){sendApiError(res,400,error instanceof Error?error.message:'Не удалось сохранить настройки VK.')}
  })
  app.post('/api/private/vk/link',(req,res)=>{
    const account=Number(res.locals.id)
    if(!hasOption(account,'vk')){sendApiError(res,403,'Интеграция VK недоступна на платформе или не входит в ваш тариф.');return}
    const link=service.issueLink(account)
    if(!link){sendApiError(res,409,'Сначала включите и сохраните интеграцию VK.');return}
    res.json(link)
  })
  app.post('/api/private/vk/test',async(_req,res)=>{
    const account=Number(res.locals.id)
    if(!hasOption(account,'vk')){sendApiError(res,403,'Интеграция VK недоступна на платформе или не входит в ваш тариф.');return}
    try{res.json(await service.verifyConnection(account))}
    catch(error){sendApiError(res,422,error instanceof Error?error.message:'Не удалось проверить подключение VK.')}
  })
  return service
}
