import type { Express, Request } from 'express'
import type Database from 'better-sqlite3'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { encryptPlatformSecret, decryptPlatformSecret } from './secret-storage'
import { hasOption, isOptionGloballyEnabled } from './plans'
import { sendApiError } from './api-error'
import { publicSite } from './config'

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
    CREATE TABLE IF NOT EXISTS vk_client_sessions(peer_id TEXT PRIMARY KEY,account INTEGER NOT NULL,slug TEXT NOT NULL,step TEXT NOT NULL,data TEXT NOT NULL,options TEXT NOT NULL,expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS vk_client_profiles(peer_id TEXT PRIMARY KEY,account INTEGER NOT NULL,slug TEXT NOT NULL,updated_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS vk_client_sessions_expiry ON vk_client_sessions(expires_at);
    CREATE TABLE IF NOT EXISTS vk_client_inbox(event_id TEXT PRIMARY KEY,created_at INTEGER NOT NULL);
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
  async function sendMessage(account:number,peerId:string,message:string,randomId:number,keyboard?:string) {
    const current=row(account)
    if(!current||!current.enabled||!globallyEnabled()||!featureEnabled(account)) throw new Error('VK integration is currently unavailable')
    const params=new URLSearchParams({access_token:decryptPlatformSecret(current.access_token_encrypted),v:'5.199',peer_id:peerId,random_id:String(randomId),message,...(keyboard?{keyboard}:{})})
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
  type ClientSession={peer_id:string;account:number;slug:string;step:string;data:string;options:string;expires_at:number}
  function getClientSession(peer:string){return db.prepare('SELECT * FROM vk_client_sessions WHERE peer_id=? AND expires_at>?').get(peer,Date.now()) as ClientSession|undefined}
  function putClientSession(peer:string,account:number,slug:string,step:string,data:any,options:any[]=[]){
    db.prepare('INSERT INTO vk_client_sessions VALUES(?,?,?,?,?,?,?) ON CONFLICT(peer_id) DO UPDATE SET account=excluded.account,slug=excluded.slug,step=excluded.step,data=excluded.data,options=excluded.options,expires_at=excluded.expires_at')
      .run(peer,account,slug,step,JSON.stringify(data),JSON.stringify(options),Date.now()+30*60_000)
  }
  function dropClientSession(peer:string){db.prepare('DELETE FROM vk_client_sessions WHERE peer_id=?').run(peer)}
  function keyboard(options:any[]){
    if(!options.length)return undefined
    const buttons=[]
    const visible=options.slice(0,40)
    for(let i=0;i<visible.length;i+=4)buttons.push(visible.slice(i,i+4).map((o:any,j:number)=>({action:{type:'text',label:(i+j+1)+'. '+String(o.label).slice(0,35),payload:JSON.stringify({slotgo:'choose',index:i+j})},color:'primary'})))
    return JSON.stringify({one_time:true,buttons})
  }
  async function sendClient(account:number,peer:string,message:string,options:any[]=[]){
    await sendMessage(account,peer,message,Number(randomBytes(4).readUInt32BE(0)%2147483647),keyboard(options))
  }
  async function publicRequest(path:string,method='GET',body?:any,key?:string,authToken?:string){
    if(!publicSite.url)throw new Error('Адрес онлайн-записи не настроен.')
    const headers:Record<string,string>={'Accept':'application/json'}
    if(body!==undefined)headers['Content-Type']='application/json'
    if(key)headers['Idempotency-Key']=key
    if(authToken)headers.Authorization='Bearer '+authToken
    const response=await fetcher(new URL(path,publicSite.url).toString(),{method,headers,body:body===undefined?undefined:JSON.stringify(body)})
    const raw=await response.text();let result:any={}
    try{result=raw?JSON.parse(raw):{}}catch{result={error:raw}}
    if(!response.ok)throw Object.assign(new Error(result.error?.message||result.message||'Запрос не выполнен.'),{code:result.error?.code,status:response.status})
    return result
  }
  function choiceIndex(message:any,options:any[]){
    let payload=message?.payload
    if(typeof payload==='string'){try{payload=JSON.parse(payload)}catch{payload=null}}
    const n=payload?.slotgo==='choose'?Number(payload.index):Number(String(message?.text||'').trim())-1
    return Number.isInteger(n)&&n>=0&&n<options.length?n:-1
  }
  async function startBooking(account:number,peer:string,slug:string){
    db.prepare('INSERT INTO vk_client_profiles(peer_id,account,slug,updated_at) VALUES(?,?,?,?) ON CONFLICT(peer_id) DO UPDATE SET account=excluded.account,slug=excluded.slug,updated_at=excluded.updated_at').run(peer,account,slug,Date.now())
    const page=db.prepare('SELECT p.slug FROM booking_pages p WHERE p.account=? AND p.slug=? AND p.enabled=1 UNION ALL SELECT p.slug FROM booking_page_aliases a JOIN booking_pages p ON p.account=a.account WHERE p.account=? AND a.slug=? AND p.enabled=1 LIMIT 1').get(account,slug,account,slug) as {slug:string}|undefined
    if(!page){await sendClient(account,peer,'Страница записи не найдена. Проверьте адрес организации.');return}
    const info=await publicRequest('/api/book/'+encodeURIComponent(page.slug))
    const branches=info.branches||[],services=info.services||[]
    if(!services.length){await sendClient(account,peer,'Сейчас нет доступных услуг.');return}
    const data:any={company:info.company,branches,services,smsVerificationEnabled:!!info.smsVerificationEnabled}
    if(branches.length>1){
      const opts=branches.map((b:any)=>({id:b.id,label:b.name}))
      putClientSession(peer,account,page.slug,'branch',data,opts)
      await sendClient(account,peer,'Выберите филиал:',opts);return
    }
    data.branch=branches.length?branches[0].id:0
    await showServices(account,peer,page.slug,data)
  }
  async function showServices(account:number,peer:string,slug:string,data:any){
    const services=(data.services||[]).filter((s:any)=>s.people?.some((p:any)=>Number(p.branch||0)===Number(data.branch||0)))
    const opts=services.map((s:any)=>({id:s.id,label:s.name+' · '+s.price+' ₽'}))
    if(!opts.length){await sendClient(account,peer,'В этом филиале нет доступных услуг.');dropClientSession(peer);return}
    putClientSession(peer,account,slug,'service',data,opts)
    await sendClient(account,peer,'Выберите услугу:',opts)
  }
  async function showStaff(session:ClientSession,peer:string,data:any){
    const service=data.services.find((s:any)=>Number(s.id)===Number(data.service))
    const opts=(service?.people||[]).filter((p:any)=>Number(p.branch||0)===Number(data.branch||0)).map((p:any)=>({id:p.id,label:p.name}))
    if(!opts.length){await sendClient(session.account,peer,'Нет доступных специалистов.');dropClientSession(peer);return}
    if(opts.length===1){data.staff=opts[0].id;await showDays(session.account,peer,session.slug,data);return}
    putClientSession(peer,session.account,session.slug,'staff',data,opts)
    await sendClient(session.account,peer,'Выберите специалиста:',opts)
  }
  async function showDays(account:number,peer:string,slug:string,data:any){
    const opts=[];const now=new Date()
    for(let i=1;i<=10;i++){const d=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+i)).toISOString().slice(0,10);opts.push({id:d,label:d})}
    putClientSession(peer,account,slug,'day',data,opts)
    await sendClient(account,peer,'Выберите дату:',opts)
  }
  async function showTimes(session:ClientSession,peer:string,data:any){
    const path='/api/book/'+encodeURIComponent(session.slug)+'/times?day='+encodeURIComponent(data.day)+'&staff='+data.staff+'&service='+data.service
    const times=await publicRequest(path)
    if(!times.length){await sendClient(session.account,peer,'На эту дату нет свободного времени. Выберите другую дату.');await showDays(session.account,peer,session.slug,data);return}
    const opts=times.map((t:number)=>({id:t,label:String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0')}))
    putClientSession(peer,session.account,session.slug,'time',data,opts)
    await sendClient(session.account,peer,'Выберите свободное время:',opts)
  }
  async function finishBooking(session:ClientSession,peer:string,data:any){
    const service=data.services.find((s:any)=>Number(s.id)===Number(data.service))
    const staff=service?.people?.find((p:any)=>Number(p.id)===Number(data.staff))
    const result=await publicRequest('/api/book/'+encodeURIComponent(session.slug),'POST',{
      name:data.name,phone:data.phone,email:'',emailConsent:false,branch:Number(data.branch||0),
      service:Number(data.service),staff:Number(data.staff),day:data.day,start:Number(data.start),
      ...(data.verificationToken?{verificationToken:data.verificationToken}:{})
    },'vk-'+randomBytes(18).toString('hex'))
    dropClientSession(peer)
    await sendClient(session.account,peer,'Запись успешно создана!\nОрганизация: '+data.company+'\nНомер: №'+result.id+
      '\nУслуга: '+service.name+'\nСпециалист: '+staff.name+'\nДата: '+data.day+' в '+
      String(Math.floor(data.start/60)).padStart(2,'0')+':'+String(data.start%60).padStart(2,'0')+
      '\n\nДля переноса или отмены обратитесь в организацию.')
  }

  function clientProfile(account:number,peer:string){return db.prepare('SELECT slug FROM vk_client_profiles WHERE peer_id=? AND account=?').get(peer,account) as {slug:string}|undefined}
  async function beginClientHistory(account:number,peer:string,slug:string){
    putClientSession(peer,account,slug,'history_phone',{})
    await sendClient(account,peer,'Чтобы открыть ваши записи, введите номер телефона, указанный при бронировании. Мы отправим SMS-код для подтверждения.')
  }
  async function showClientAppointments(account:number,peer:string,slug:string,data:any){
    const history=await publicRequest('/api/book/'+encodeURIComponent(slug)+'/client/history','GET',undefined,undefined,decryptPlatformSecret(data.sessionTokenEncrypted))
    const info=await publicRequest('/api/book/'+encodeURIComponent(slug))
    const now=Date.now()
    const appointments=(Array.isArray(history.appointments)?history.appointments:[]).filter((a:any)=>Date.parse(a.day+'T'+String(Math.floor(a.start/60)).padStart(2,'0')+':'+String(a.start%60).padStart(2,'0')+':00+03:00')>now)
    if(!appointments.length){dropClientSession(peer);await sendClient(account,peer,'По этому номеру пока нет записей.');return}
    const services=info.services||[]
    const sorted=appointments.slice().sort((a:any,b:any)=>String(a.day).localeCompare(String(b.day))||Number(a.start)-Number(b.start))
    const options=sorted.slice(0,40).map((a:any)=>({id:a.id,label:'№'+a.id+' · '+a.day+' '+String(Math.floor(a.start/60)).padStart(2,'0')+':'+String(a.start%60).padStart(2,'0')}))
    data.appointments=sorted.slice(0,40);data.services=services;data.company=info.company||'SlotGo'
    putClientSession(peer,account,slug,'history_select',data,options)
    const lines=sorted.slice(0,12).map((a:any)=>{
      const service=services.find((item:any)=>Number(item.id)===Number(a.service))
      const staff=service?.people?.find((person:any)=>Number(person.id)===Number(a.staff))
      return '№'+a.id+' · '+a.day+' в '+String(Math.floor(a.start/60)).padStart(2,'0')+':'+String(a.start%60).padStart(2,'0')+' · '+(service?.name||'Услуга')+' · '+(staff?.name||'Специалист')
    })
    await sendClient(account,peer,'Ваши записи в '+data.company+':\n'+lines.join('\n')+'\n\nВыберите запись для управления:',options)
  }
  async function requestClientHistory(account:number,peer:string,session:ClientSession,phone:string){
    const normalized=phone.replace(/[^\d+]/g,'')
    if(!/^\+?\d{10,15}$/.test(normalized)){await sendClient(account,peer,'Проверьте номер телефона и попробуйте ещё раз.');return}
    const result=await publicRequest('/api/book/'+encodeURIComponent(session.slug)+'/otp/request','POST',{phone:normalized,purpose:'client_history'})
    putClientSession(peer,account,session.slug,'history_otp',{phone:normalized,challengeId:result.challengeId||''})
    await sendClient(account,peer,'Если номер зарегистрирован в организации, на него будет отправлен SMS-код. Введите шесть цифр из сообщения.')
  }
  async function verifyClientHistory(account:number,peer:string,session:ClientSession,data:any,code:string){
    if(!/^\d{6}$/.test(code)){await sendClient(account,peer,'Введите шесть цифр из SMS.');return}
    const verified=await publicRequest('/api/book/'+encodeURIComponent(session.slug)+'/otp/verify','POST',{phone:data.phone,purpose:'client_history',challengeId:data.challengeId,code})
    data.sessionTokenEncrypted=encryptPlatformSecret(verified.sessionToken)
    await showClientAppointments(account,peer,session.slug,data)
  }
  async function showHistoryActions(account:number,peer:string,session:ClientSession,data:any,appointment:any){
    data.selectedAppointment=appointment
    const options=[{id:'cancel',label:'Отменить запись'},{id:'move',label:'Перенести запись'}]
    putClientSession(peer,account,session.slug,'history_action',data,options)
    await sendClient(account,peer,'Запись №'+appointment.id+'. Что вы хотите сделать?',options)
  }
  async function showMoveDays(account:number,peer:string,session:ClientSession,data:any){
    const options=[];const now=new Date()
    for(let i=1;i<=30;i++){const day=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+i)).toISOString().slice(0,10);options.push({id:day,label:day})}
    putClientSession(peer,account,session.slug,'history_move_day',data,options)
    await sendClient(account,peer,'Выберите новую дату:',options)
  }
  async function showMoveTimes(account:number,peer:string,session:ClientSession,data:any){
    const appointment=data.selectedAppointment
    const path='/api/book/'+encodeURIComponent(session.slug)+'/times?day='+encodeURIComponent(data.newDay)+'&staff='+appointment.staff+'&service='+appointment.service
    const times=await publicRequest(path)
    if(!Array.isArray(times)||!times.length){await sendClient(account,peer,'На эту дату нет свободного времени. Выберите другую дату.');await showMoveDays(account,peer,session,data);return}
    const options=times.slice(0,40).map((t:number)=>({id:t,label:String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0')}))
    putClientSession(peer,account,session.slug,'history_move_time',data,options)
    await sendClient(account,peer,'Выберите новое время:',options)
  }
  async function confirmClientCancellation(account:number,peer:string,session:ClientSession,data:any){
    const appointment=data.selectedAppointment
    await publicRequest('/api/book/'+encodeURIComponent(session.slug)+'/client/appointments/'+appointment.id+'/cancel','POST',{version:appointment.version},undefined,decryptPlatformSecret(data.sessionTokenEncrypted))
    dropClientSession(peer)
    await sendClient(account,peer,'Запись №'+appointment.id+' отменена.')
  }
  async function confirmClientReschedule(account:number,peer:string,session:ClientSession,data:any){
    const appointment=data.selectedAppointment
    await publicRequest('/api/book/'+encodeURIComponent(session.slug)+'/client/appointments/'+appointment.id+'/reschedule','POST',{day:data.newDay,start:Number(data.newStart),version:appointment.version},undefined,decryptPlatformSecret(data.sessionTokenEncrypted))
    dropClientSession(peer)
    await sendClient(account,peer,'Запись №'+appointment.id+' перенесена на '+data.newDay+' в '+String(Math.floor(data.newStart/60)).padStart(2,'0')+':'+String(data.newStart%60).padStart(2,'0')+'.')
  }

  async function handleClientMessage(account:number,peer:string,message:any){
    const text=String(message?.text||'').trim()
    const profile=clientProfile(account,peer)
    if(/^(?:мои записи|записи|\/appointments|\/history)$/i.test(text)){
      if(!profile){await sendClient(account,peer,'Сначала откройте страницу организации командой: запись ВАШ_SLUG');return}
      await beginClientHistory(account,peer,profile.slug);return
    }
    const command=text.match(/^(?:\/book|запись)\s+([a-z0-9-]{3,40})$/i)
    if(command){await startBooking(account,peer,command[1].toLowerCase());return}
    const session=getClientSession(peer)
    if(!session||session.account!==account){
      if(/^(?:\/start|начать|запись)$/i.test(text))await sendClient(account,peer,'Для записи отправьте адрес страницы SlotGo:\nзапись salon-name')
      else if(text)await sendClient(account,peer,'Чтобы начать запись, отправьте: запись ВАШ_АДРЕС')
      return
    }
    const data=JSON.parse(session.data),options=JSON.parse(session.options)
    if(session.step==='history_phone'){await requestClientHistory(account,peer,session,text);return}
    if(session.step==='history_otp'){await verifyClientHistory(account,peer,session,data,text);return}
    if(session.step==='history_select'){
      const index=choiceIndex(message,options)
      if(index<0){await sendClient(account,peer,'Выберите запись кнопкой или отправьте её номер.');return}
      await showHistoryActions(account,peer,session,data,data.appointments[index]);return
    }
    if(session.step==='history_action'){
      const index=choiceIndex(message,options)
      if(index<0){await sendClient(account,peer,'Выберите действие кнопкой или отправьте его номер.');return}
      if(options[index].id==='cancel'){
        const confirm=[{id:'yes',label:'Подтвердить отмену'},{id:'no',label:'Не отменять'}]
        putClientSession(peer,account,session.slug,'history_cancel_confirm',data,confirm)
        await sendClient(account,peer,'Подтвердите отмену записи №'+data.selectedAppointment.id+'.',confirm);return
      }
      await showMoveDays(account,peer,session,data);return
    }
    if(session.step==='history_cancel_confirm'){
      const index=choiceIndex(message,options)
      if(index<0){await sendClient(account,peer,'Подтвердите отмену кнопкой или отправьте её номер.');return}
      if(options[index].id==='no'){dropClientSession(peer);await sendClient(account,peer,'Отмена не выполнена.');return}
      await confirmClientCancellation(account,peer,session,data);return
    }
    if(session.step==='history_move_day'){
      const index=choiceIndex(message,options)
      if(index<0){await sendClient(account,peer,'Выберите дату кнопкой или отправьте её номер.');return}
      data.newDay=options[index].id;await showMoveTimes(account,peer,session,data);return
    }
    if(session.step==='history_move_time'){
      const index=choiceIndex(message,options)
      if(index<0){await sendClient(account,peer,'Выберите время кнопкой или отправьте его номер.');return}
      data.newStart=options[index].id
      const confirm=[{id:'yes',label:'Подтвердить перенос'},{id:'no',label:'Не переносить'}]
      putClientSession(peer,account,session.slug,'history_move_confirm',data,confirm)
      await sendClient(account,peer,'Перенести запись №'+data.selectedAppointment.id+' на '+data.newDay+' в '+String(Math.floor(data.newStart/60)).padStart(2,'0')+':'+String(data.newStart%60).padStart(2,'0')+'?',confirm);return
    }
    if(session.step==='history_move_confirm'){
      const index=choiceIndex(message,options)
      if(index<0){await sendClient(account,peer,'Подтвердите перенос кнопкой или отправьте её номер.');return}
      if(options[index].id==='no'){dropClientSession(peer);await sendClient(account,peer,'Перенос не выполнен.');return}
      await confirmClientReschedule(account,peer,session,data);return
    }
    if(['branch','service','staff','day','time'].includes(session.step)){
      const index=choiceIndex(message,options)
      if(index<0){await sendClient(account,peer,'Выберите вариант кнопкой или отправьте его номер.');return}
      const selected=options[index]
      if(session.step==='branch'){data.branch=selected.id;await showServices(account,peer,session.slug,data);return}
      if(session.step==='service'){data.service=selected.id;await showStaff(session,peer,data);return}
      if(session.step==='staff'){data.staff=selected.id;await showDays(account,peer,session.slug,data);return}
      if(session.step==='day'){data.day=selected.id;await showTimes(session,peer,data);return}
      if(session.step==='time'){data.start=selected.id;putClientSession(peer,account,session.slug,'name',data);await sendClient(account,peer,'Как вас зовут?');return}
    }
    if(session.step==='name'){
      if(text.length<2||text.length>100){await sendClient(account,peer,'Укажите имя длиной от 2 до 100 символов.');return}
      data.name=text;putClientSession(peer,account,session.slug,'phone',data);await sendClient(account,peer,'Введите номер телефона.');return
    }
    if(session.step==='phone'){
      const phone=text.replace(/[^\d+]/g,'')
      if(!/^\+?\d{10,15}$/.test(phone)){await sendClient(account,peer,'Проверьте номер телефона.');return}
      data.phone=phone
      if(data.smsVerificationEnabled){
        const otp=await publicRequest('/api/book/'+encodeURIComponent(session.slug)+'/otp/request','POST',{phone,purpose:'booking'})
        if(!otp.challengeId){await sendClient(account,peer,'Не удалось отправить SMS-код.');return}
        data.challengeId=otp.challengeId;putClientSession(peer,account,session.slug,'phone_otp',data)
        await sendClient(account,peer,'Введите шестизначный код из SMS.');return
      }
      await finishBooking(session,peer,data);return
    }
    if(session.step==='phone_otp'){
      if(!/^\d{6}$/.test(text)){await sendClient(account,peer,'Введите шесть цифр из SMS.');return}
      const verified=await publicRequest('/api/book/'+encodeURIComponent(session.slug)+'/otp/verify','POST',{
        phone:data.phone,purpose:'booking',challengeId:data.challengeId,code:text
      })
      data.verificationToken=verified.verificationToken;await finishBooking(session,peer,data);return
    }
    await sendClient(account,peer,'Сессия истекла. Начните заново: запись ВАШ_АДРЕС');dropClientSession(peer)
  }
  function handleCallback(account:number,body:any):string {
    if(!globallyEnabled()||!featureEnabled(account))return 'ok'
    const current=row(account)
    if(!current||!current.enabled||String(body?.group_id)!==String(current.group_id))return 'ok'
    const supplied=typeof body?.secret==='string'?body.secret:''
    if(!equal(supplied,decryptPlatformSecret(current.callback_secret_encrypted)))return 'ok'
    if(body?.type==='confirmation')return current.confirmation_code
    if(body?.type==='message_new') {
      const message=body?.object?.message||body?.object
      const eventId=typeof body?.event_id==='string'?body.event_id:(message?.id!==undefined?'message:'+String(body.group_id)+':'+String(message.id):'')
      if(eventId){
        const inserted=db.prepare('INSERT OR IGNORE INTO vk_client_inbox(event_id,created_at) VALUES(?,?)').run(eventId,Date.now())
        if(!inserted.changes)return 'ok'
        db.prepare('DELETE FROM vk_client_inbox WHERE created_at<?').run(Date.now()-30*24*60*60_000)
      }
      const fromId=Number(message?.from_id)
      const text=typeof message?.text==='string'?message.text.trim():''
      if(Number.isSafeInteger(fromId)&&fromId>0&&Number(message?.peer_id)===fromId){
        if(current.link_code_hash&&current.link_expires>Date.now()&&equal(hash(text),current.link_code_hash)){
          db.prepare('UPDATE vk_community_settings SET linked_user_id=?,link_code_hash=NULL,link_expires=NULL,updated_at=? WHERE account=?')
            .run(String(fromId),Date.now(),account)
          audit('Владелец привязал VK','Организация № '+account+' · VK ID '+fromId)
          void sendMessage(account,String(fromId),'Уведомления SlotGo подключены. Теперь вы будете получать сообщения о новых, изменённых и отменённых записях.',Number(Date.now()%2147483647)).catch(()=>{})
        }else{
          void handleClientMessage(account,String(fromId),message).catch(error=>{
            audit('Ошибка VK-клиентской записи','Организация № '+account+' · '+(error instanceof Error?error.message:'ошибка'))
            if(error?.code==='APPOINTMENT_VERSION_CONFLICT'||error?.status===404){dropClientSession(String(fromId));void sendClient(account,String(fromId),'Запись изменилась или уже отменена. Откройте «Мои записи» заново и проверьте актуальные данные.').catch(()=>{})}
            else void sendClient(account,String(fromId),'Не удалось выполнить запрос. Попробуйте ещё раз.').catch(()=>{})
          })
        }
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
