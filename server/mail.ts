import type {Express} from 'express'
import mailer from 'nodemailer'
import dns from 'node:dns/promises'
import {randomBytes,createHash,timingSafeEqual,randomUUID} from 'node:crypto'
import {encryptPlatformSecret as seal,decryptPlatformSecret as open} from './secret-storage'
import ip from 'ipaddr.js'
import {z} from 'zod'
import {sql} from './storage'
import {getSystemMessageTemplate} from './message-templates'
import {publicSite} from './config'
import {createNotificationOutbox} from './notification-outbox'
import {buildHaskimailRequestDiagnostic} from './haskimail-request'
import {recordClientInteraction} from './client-interactions'
sql.exec('CREATE TABLE IF NOT EXISTS smtp_settings(id INTEGER PRIMARY KEY, settings TEXT, secret TEXT)')
sql.exec('CREATE TABLE IF NOT EXISTS haskimail_settings(id INTEGER PRIMARY KEY, settings TEXT, secret TEXT, webhook_secret TEXT)')
try{sql.exec('ALTER TABLE haskimail_settings ADD COLUMN webhook_secret TEXT')}catch{}
sql.exec(`CREATE TABLE IF NOT EXISTS haskimail_messages(message_id TEXT PRIMARY KEY,recipient TEXT NOT NULL,subject TEXT NOT NULL,kind TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'accepted',accepted_at INTEGER NOT NULL,delivered_at INTEGER,last_event_at TEXT,account INTEGER,phone TEXT,appointment_id INTEGER)`)
for(const [column,type] of [['account','INTEGER'],['phone','TEXT'],['appointment_id','INTEGER']]){try{sql.exec('ALTER TABLE haskimail_messages ADD COLUMN '+column+' '+type)}catch{}}
sql.exec(`CREATE TABLE IF NOT EXISTS haskimail_webhook_events(id INTEGER PRIMARY KEY AUTOINCREMENT,event_key TEXT NOT NULL UNIQUE,event TEXT NOT NULL,message_id TEXT NOT NULL,recipient TEXT NOT NULL,event_time TEXT NOT NULL,payload TEXT NOT NULL,created_at INTEGER NOT NULL)`)
sql.exec("CREATE TABLE IF NOT EXISTS mail_provider_settings(id INTEGER PRIMARY KEY CHECK(id=1), provider TEXT NOT NULL CHECK(provider IN ('smtp','haskimail')))")
sql.prepare("INSERT OR IGNORE INTO mail_provider_settings(id,provider) VALUES(1,'smtp')").run()
const events={register:'Регистрация организации',created:'Новая запись',changed:'Изменение записи',cancelled:'Отмена записи',client_booking_confirmation:'Подтверждение записи клиенту'}
const schema=z.object({host:z.string().trim().toLowerCase().max(253).regex(/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/),port:z.union([z.literal(465),z.literal(587),z.literal(2525)]),user:z.string().trim().min(1).max(254),from:z.string().trim().email(),recipient:z.union([z.string().trim().email(),z.literal('')]),enabled:z.boolean(),register:z.boolean(),created:z.boolean(),changed:z.boolean(),cancelled:z.boolean()})
type Config=z.infer<typeof schema>

const haskimailSchema=z.object({from:z.string().trim().email(),senderName:z.string().trim().max(120).default(''),recipient:z.string().trim().email(),messageStream:z.string().trim().max(120).optional().default(''),enabled:z.boolean(),register:z.boolean(),created:z.boolean(),changed:z.boolean(),cancelled:z.boolean()})
type HaskimailConfig=z.infer<typeof haskimailSchema>
function readHaskimail(){
 const row=sql.prepare('SELECT settings,secret,webhook_secret FROM haskimail_settings WHERE id=1').get() as any
 return row?{config:JSON.parse(row.settings) as HaskimailConfig,secret:String(row.secret),webhookSecret:String(row.webhook_secret||'')}:null
}
function activeProvider(){return (sql.prepare('SELECT provider FROM mail_provider_settings WHERE id=1').get() as {provider:'smtp'|'haskimail'}|undefined)?.provider||'smtp'}
type HaskimailFailure={httpStatus:number,errorCode?:number,providerMessage?:string}
function safeHaskimailMessage(value:unknown){
 return typeof value==='string'?value.replace(/[\r\n\t]+/g,' ').replace(/[<>]/g,'').trim().slice(0,240):''
}
async function readHaskimailAcceptance(response:Response){
 const body=await response.text()
 let result:any
 try{result=JSON.parse(body)}catch{
  const error=Error('Haskimail API вернул некорректный JSON')
  ;(error as any).haskimail={httpStatus:response.status}
  throw error
 }
 if(!response.ok||result?.ErrorCode!==0||typeof result?.MessageID!=='string'||!result.MessageID.trim()){
  const error=Error('Haskimail API отклонил запрос')
  ;(error as any).haskimail={httpStatus:response.status,errorCode:Number.isFinite(result?.ErrorCode)?result.ErrorCode:undefined,providerMessage:safeHaskimailMessage(result?.Message||result?.Error||result?.Description)}
  throw error
 }
 return result as {ErrorCode:number,MessageID:string,Message?:string}
}
function describeHaskimailFailure(error:unknown){
 const details=(error as any)?.haskimail as HaskimailFailure|undefined
 if(!details){
  const message=safeHaskimailMessage((error as any)?.message)
  return message?'Не удалось связаться с Haskimail API: '+message+'. Проверьте доступность API и сетевое соединение сервера.':'Не удалось связаться с Haskimail API. Проверьте доступность API и сетевое соединение сервера.'
 }
 const hints:Record<number,string>={
  6:'Проверьте корректность адреса получателя.',
  35:'Проверьте, разрешена ли отправка писем для аккаунта и выбранного канала.',
  52:'Подтвердите домен и адрес отправителя в Haskimail.',
  400:'Проверьте подтверждение домена и адреса отправителя в Haskimail.',
  406:'Подтвердите домен и адрес отправителя в Haskimail: подпись отправителя не прошла проверку.',
  1226:'Проверьте MessageStream: нужен существующий исходящий канал, доступный этому API Token.'
 }
 const httpHints:Record<number,string>={401:'Проверьте Server API Token: он должен быть действующим и иметь доступ к API.',403:'Проверьте ограничения доступа по IP в настройках безопасности Haskimail.',422:'Проверьте параметры отправителя, получателя и MessageStream.'}
 const parts=['Haskimail API отклонил запрос','HTTP '+details.httpStatus]
 if(details.errorCode!==undefined)parts.push('ErrorCode '+details.errorCode)
 if(details.providerMessage)parts.push('ответ Haskimail: '+details.providerMessage)
 const hint=(details.errorCode!==undefined?hints[details.errorCode]:undefined)||httpHints[details.httpStatus]||'Проверьте API Token, подтверждение отправителя, адреса и MessageStream.'
 return parts.join(' · ')+'. '+hint
}
let lastTestMail:{to:string,subject:string,text:string,kind:string}|null=null
export function getLastTestMailForTests(){return lastTestMail}
async function sendPlatformMail(to:string,subject:string,text:string,kind='system',clientContext?:{account:number,phone:string,appointmentId:number}){
 if(process.env.NODE_ENV==='test'){lastTestMail={to,subject,text,kind};return {provider:'test',providerMessageId:'test:'+kind+':'+(clientContext?.appointmentId??randomUUID())}}
 const provider=activeProvider()
 if(provider==='haskimail'){
  const setting=readHaskimail()
  if(!setting)throw Error('Haskimail API is selected but not configured')
  const payload:{From:string,To:string,Subject:string,TextBody:string,MessageStream?:string}={From:setting.config.senderName?setting.config.senderName+' <'+setting.config.from+'>':setting.config.from,To:to,Subject:subject,TextBody:text}
  if(setting.config.messageStream)payload.MessageStream=setting.config.messageStream
  const response=await fetch('https://api.haskimail.ru/email',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json','X-Haskimail-Server-Token':open(setting.secret)},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)})
  const accepted=await readHaskimailAcceptance(response)
  sql.prepare(`INSERT OR REPLACE INTO haskimail_messages(message_id,recipient,subject,kind,status,accepted_at,delivered_at,last_event_at,account,phone,appointment_id) VALUES(?,?,?,?,'accepted',?,NULL,NULL,?,?,?)`).run(accepted.MessageID,to,subject,kind,Date.now(),clientContext?.account??null,clientContext?.phone??null,clientContext?.appointmentId??null)
  record('Письмо принято Haskimail API','MessageID: '+accepted.MessageID)
  return {provider:'haskimail',providerMessageId:'haskimail:'+accepted.MessageID}
 }
 const setting=read()
 if(!setting)throw Error('SMTP is selected but not configured')
 const smtp=await transport(setting.config,setting.secret)
 try{const sent=await smtp.sendMail({from:setting.config.from,to,subject,text});return {provider:'smtp',providerMessageId:'smtp:'+(sent.messageId||randomUUID())}}finally{smtp.close()}
}
async function sendConfiguredNotification(row:any,company:string){
 if(row.event==='client_booking_confirmation'){
  const input=JSON.parse(row.detail) as {account:number;phone:string;email:string;consent:boolean;appointmentId:number;appointmentVersion:number;clientName:string;companyName:string;serviceName:string;day:string;time:string;employeeName?:string}
  const email=typeof input.email==='string'?input.email.trim().toLowerCase():''
  if(!email||!z.string().email().safeParse(email).success||!input.consent)throw Error('Invalid client booking confirmation payload')
  const current=sql.prepare('SELECT version,details FROM appointments WHERE account=? AND id=?').get(input.account,input.appointmentId) as {version:number;details:string}|undefined
  if(!current||Number(current.version)!==input.appointmentVersion)return 'skipped'
  let currentDetails:Record<string,unknown>
  try{currentDetails=JSON.parse(current.details||'{}')}catch{return 'skipped'}
  if(currentDetails.email!==email||currentDetails.emailConsent!==true||currentDetails.day!==input.day||Number(currentDetails.start)!==Number(input.time.split(':')[0])*60+Number(input.time.split(':')[1]))return 'skipped'
  const provider=activeProvider()
  const setting=provider==='haskimail'?readHaskimail():read()
  if(process.env.NODE_ENV!=='test'&&!setting?.config.enabled)return 'skipped'
  const subject=publicSite.name+' · Подтверждение записи'
  const body=['Здравствуйте, '+input.clientName+'!','',
   'Ваша запись в организации «'+input.companyName+'» подтверждена.',
   'Услуга: '+input.serviceName,
   'Специалист: '+(input.employeeName||'не указан'),
   'Дата: '+input.day,
   'Время: '+input.time,
   '', 'Если планы изменятся, свяжитесь с организацией для изменения или отмены записи.'].join('\\n')
  try{
   const sent=await sendPlatformMail(email,subject,body,'client_booking_confirmation',{account:input.account,phone:input.phone,appointmentId:input.appointmentId})
   recordClientInteraction({account:input.account,phone:input.phone,eventType:'email_booking_confirmation',channel:'email',direction:'outbound',status:'accepted',summary:'Email подтверждение записи принято почтовым провайдером',provider:sent.provider,providerEventId:sent.providerMessageId,metadata:{appointmentId:input.appointmentId}})
  }catch(error){
   recordClientInteraction({account:input.account,phone:input.phone,eventType:'email_booking_confirmation_failed',channel:'email',direction:'outbound',status:'failed',summary:'Не удалось отправить Email подтверждение записи',provider,providerEventId:'email:booking:'+input.appointmentId+':failed',metadata:{appointmentId:input.appointmentId,reasonCode:'send_failed'}})
   throw error
  }
  return
 }
 const provider=activeProvider()
 if(provider==='haskimail'){
  const setting=readHaskimail()
  if(!setting?.config.enabled||!setting.config[row.event as keyof HaskimailConfig])throw Error('Haskimail notifications are disabled')
  const title=events[row.event as keyof typeof events]
  await sendPlatformMail(setting.config.recipient,publicSite.name+' · '+title,[title,'Организация № '+row.account+': '+company,row.detail,'Подробности доступны в кабинете '+publicSite.name+'.'].join('\n'))
  return
 }
 const setting=read()
 if(!setting?.config.enabled||!setting.config[row.event as keyof Config])throw Error('SMTP notifications are disabled')
 const title=events[row.event as keyof typeof events]
 await sendPlatformMail(setting.config.recipient,publicSite.name+' · '+title,[title,'Организация № '+row.account+': '+company,row.detail,'Подробности доступны в кабинете '+publicSite.name+'.'].join('\n'))
}

function read(){
 const row=sql.prepare('SELECT settings,secret FROM smtp_settings WHERE id=1').get() as any
 return row?{config:JSON.parse(row.settings) as Config,secret:String(row.secret)}:null
}
async function transport(config:Config,secret:string){
 const result=await dns.lookup(config.host,{family:4})
 if(ip.parse(result.address).range()!=='unicast')throw Error('SMTP host unavailable')
 return mailer.createTransport({host:result.address,port:config.port,secure:config.port===465,requireTLS:true,
 tls:{servername:config.host,minVersion:'TLSv1.2',rejectUnauthorized:true},auth:{user:config.user,pass:open(secret)},
 connectionTimeout:8000,greetingTimeout:8000,socketTimeout:15000,disableFileAccess:true,disableUrlAccess:true})
}
type Log=(event:string,detail?:string)=>void
let record:Log=()=>{}
const outbox=createNotificationOutbox(sql,sendConfiguredNotification,(event,detail)=>record(event,detail))
outbox.start()
export function mailRoutes(app:Express,audit:Log){
 record=audit
 app.get('/api/admin/mail-provider',(_,res)=>res.json({provider:activeProvider()}))
 app.post('/api/admin/mail-provider',(req,res)=>{
  const provider=req.body?.provider
  if(provider!=='smtp'&&provider!=='haskimail'){res.status(400).send('Выберите SMTP или Haskimail API.');return}
  sql.prepare('INSERT OR REPLACE INTO mail_provider_settings(id,provider) VALUES(1,?)').run(provider)
  audit('Изменён почтовый провайдер',provider==='smtp'?'SMTP':'Haskimail API')
  res.json({ok:true,provider})
 })
 app.get('/api/admin/haskimail',(_,res)=>{
  const r=readHaskimail()
  res.json(r?{...r.config,saved:true,tokenSaved:true,webhookKeySaved:!!r.webhookSecret,webhookUrl:publicSite.url?publicSite.url+'/api/webhooks/haskimail':''}:{saved:false,tokenSaved:false,webhookKeySaved:false,webhookUrl:publicSite.url?publicSite.url+'/api/webhooks/haskimail':''})
 })
 app.post('/api/admin/haskimail/:action',async(req,res)=>{
  const action=req.params.action,old=readHaskimail()
  if(action==='disconnect'){sql.prepare('DELETE FROM haskimail_settings WHERE id=1').run();audit('Haskimail API отключён');res.json({ok:true});return}
  if(action==='disable'&&old){sql.prepare('UPDATE haskimail_settings SET settings=? WHERE id=1').run(JSON.stringify({...old.config,enabled:false}));audit('Уведомления Haskimail выключены');res.json({ok:true});return}
  if(!['save','test'].includes(action)){res.status(400).send('Неизвестная операция Haskimail API.');return}
  const parsed=haskimailSchema.safeParse(req.body)
  if(!parsed.success){res.status(400).send('Проверьте адрес отправителя, получателя и параметры Haskimail.');return}
  const token=req.body.token
  if((typeof token!=='string'||!token.trim())&&!old){res.status(400).send('Укажите серверный API Token Haskimail.');return}
  if(token!==undefined&&(typeof token!=='string'||token.length>2048)){res.status(400).send('Некорректный API Token.');return}
  const webhookKey=req.body.webhookKey
  if(webhookKey!==undefined&&(typeof webhookKey!=='string'||webhookKey.length>2048)){res.status(400).send('Некорректный ключ подписи вебхука.');return}
  let requestDiagnostic:any=null
  try{
   let accepted:{MessageID:string}|undefined
   const secret=token?.trim()?seal(token.trim()):old!.secret
   const webhookSecret=webhookKey?.trim()?seal(webhookKey.trim()):(old?.webhookSecret||'')
   const config=parsed.data
   if(action==='test'){
    const payload={From:config.senderName?config.senderName+' <'+config.from+'>':config.from,To:config.recipient,Subject:publicSite.name+' · Проверка Haskimail API',TextBody:'Это тестовое письмо '+publicSite.name+'. Haskimail API принял запрос.'}
    if(config.messageStream)(payload as any).MessageStream=config.messageStream
    const requestHeaders={'Content-Type':'application/json','Accept':'application/json','X-Haskimail-Server-Token':open(secret)}
    requestDiagnostic=buildHaskimailRequestDiagnostic(payload)
    const response=await fetch('https://api.haskimail.ru/email',{method:'POST',headers:requestHeaders,body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)})
    accepted=await readHaskimailAcceptance(response)
   }
   if(action==='save')sql.prepare('INSERT OR REPLACE INTO haskimail_settings(id,settings,secret,webhook_secret) VALUES(1,?,?,?)').run(JSON.stringify(config),secret,webhookSecret)
   audit(action==='test'?'Тестовое письмо принято Haskimail API':'Обновлены настройки Haskimail API',action==='test'?'MessageID: '+accepted!.MessageID:undefined)
   res.json({ok:true,...(action==='test'?{request:requestDiagnostic,response:{httpStatus:200,errorCode:0,messageId:accepted!.MessageID}}:{})})
  }catch(error){
   const details=(error as any)?.haskimail as HaskimailFailure|undefined
   const auditDetail=details?'HTTP '+details.httpStatus+(details.errorCode!==undefined?' · ErrorCode '+details.errorCode:''):'Сетевая или внутренняя ошибка'
   audit('Ошибка Haskimail API',(action==='test'?'Тестовое письмо · ':'Проверка API · ')+auditDetail)
   if(action==='test')res.status(422).json({error:describeHaskimailFailure(error),request:requestDiagnostic,response:details?{httpStatus:details.httpStatus,errorCode:details.errorCode,providerMessage:details.providerMessage}:null})
   else res.status(422).type('text/plain').send(describeHaskimailFailure(error))
  }
 })

 app.get('/api/admin/haskimail/events',(req,res)=>{
  const limit=Math.min(100,Math.max(1,Number(req.query.limit)||30))
  const rows=sql.prepare('SELECT message_id AS messageId,recipient,subject,kind,status,accepted_at AS acceptedAt,delivered_at AS deliveredAt,last_event_at AS lastEventAt FROM haskimail_messages ORDER BY accepted_at DESC LIMIT ?').all(limit)
  res.json({rows})
 })
 app.post('/api/webhooks/haskimail',(req,res)=>{
  const setting=readHaskimail()
  if(!setting?.webhookSecret){
   record('Отклонён Haskimail webhook','Причина: ключ подписи не настроен')
   res.status(503).send('Haskimail webhook signing key is not configured.')
   return
  }
  const body=req.body&&typeof req.body==='object'&&!Array.isArray(req.body)?req.body:{}
  const event=String(body.event||'').trim().toLowerCase()
  // Keep the exact recipient string for signature verification. Only normalize a
  // separate copy for database matching; trimming before hashing breaks valid signatures.
  const signedRecipient=typeof body.recipient==='string'?body.recipient:(typeof body.Recipient==='string'?body.Recipient:'')
  const messageId=String(body.message_id??body.MessageID??'').trim()
  const recipient=signedRecipient.trim().toLowerCase()
  const eventTime=String(body.event_time_utc||body.event_time||body.DeliveredAt||'').trim()
  const supplied=typeof body.secret==='string'?body.secret.toLowerCase():''
  if(!event||!recipient||!eventTime||!/^[a-f0-9]{32}$/.test(supplied)){
   record('Отклонён Haskimail webhook','Причина: некорректный формат события')
   res.status(400).send('Invalid Haskimail webhook payload.')
   return
  }
  // Haskimail signs the exact recipient + message_id + account webhook key string.
  const expected=createHash('md5').update(signedRecipient+messageId+open(setting.webhookSecret)).digest('hex')
  const a=Buffer.from(expected,'hex'),b=Buffer.from(supplied,'hex')
  if(a.length!==b.length||!timingSafeEqual(a,b)){
   // Never write the signing key, expected/supplied hashes, recipient or raw payload to logs.
   record('Отклонён Haskimail webhook','Причина: подпись не совпала · событие: '+event)
   res.status(403).send('Invalid Haskimail webhook signature.')
   return
  }
  const statuses:Record<string,string>={delivered:'delivered',opened:'opened',clicked:'clicked',bounced:'bounced',complained:'complaint',subscriptionchange:'subscription_changed'}
  const known=new Set(['delivered','opened','clicked','bounced','complained','subscriptionchange'])
  if(!known.has(event)){res.status(200).json({ok:true,ignored:true});return}
  if(!messageId&&event!=='subscriptionchange'){res.status(400).send('Haskimail message_id is required for this event.');return}
  const eventKey=createHash('sha256').update([event,messageId,recipient,eventTime].join('|')).digest('hex')
  // Persist the event and its resulting message status atomically. If anything fails,
  // Haskimail receives 500 and can retry without losing a partially processed event.
  try{
   sql.transaction(()=>{
    sql.prepare('INSERT INTO haskimail_webhook_events(event_key,event,message_id,recipient,event_time,payload,created_at) VALUES(?,?,?,?,?,?,?)')
     .run(eventKey,event,messageId,recipient,eventTime,JSON.stringify({event,message_id:messageId,recipient,event_time_utc:eventTime,code:body.code||'',description:body.description||'',error:body.error||'',bounce_category:body.bounce_category||''}),Date.now())
    const previous=sql.prepare('SELECT last_event_at,account,phone,appointment_id FROM haskimail_messages WHERE message_id=? AND lower(recipient)=?').get(messageId,recipient) as {last_event_at:string|null,account:number|null,phone:string|null,appointment_id:number|null}|undefined
    const currentTime=Date.parse(eventTime)||0,previousTime=Date.parse(previous?.last_event_at||'')||0
    const isNewer=!previous?.last_event_at||currentTime>=previousTime
    const status=statuses[event]
    if(status&&isNewer)sql.prepare("UPDATE haskimail_messages SET status=?,delivered_at=CASE WHEN ?='delivered' THEN ? ELSE delivered_at END,last_event_at=? WHERE message_id=? AND lower(recipient)=?")
     .run(status,status,Date.parse(eventTime)||Date.now(),eventTime,messageId,recipient)
    else if(isNewer)sql.prepare('UPDATE haskimail_messages SET last_event_at=? WHERE message_id=? AND lower(recipient)=?').run(eventTime,messageId,recipient)
    const interactionStatus:Record<string,string>={delivered:'delivered',opened:'opened',clicked:'clicked',bounced:'failed',complained:'complained'}
    const timelineStatus=interactionStatus[event]
    // Preserve every distinct provider receipt in the CRM timeline. A late event
    // is still historical evidence even when it must not replace the message's
    // latest status in haskimail_messages.
    if(timelineStatus&&previous?.account&&previous.phone){
     const summaries:Record<string,string>={
      delivered:'Email принято сервером получателя',
      opened:'Haskimail зафиксировал открытие Email',
      clicked:'Haskimail зафиксировал переход по ссылке Email',
      failed:'Haskimail сообщил о недоставке Email',
      complained:'Haskimail сообщил о жалобе на Email как на спам',
     }
     recordClientInteraction({
      account:previous.account,phone:previous.phone,eventType:'email_provider_'+event,
      channel:'email',direction:'outbound',status:timelineStatus as any,
      summary:summaries[timelineStatus],provider:'haskimail',
      providerEventId:'haskimail:'+messageId+':'+eventKey,
      occurredAt:Date.parse(eventTime)||Date.now(),
      metadata:previous.appointment_id?{appointmentId:previous.appointment_id}:{},
     },sql)
    }
   }).immediate()
  }catch(error:any){
   if(error?.code==='SQLITE_CONSTRAINT_UNIQUE'){res.status(200).json({ok:true,duplicate:true});return}
   record('Ошибка обработки Haskimail webhook',event+' · MessageID: '+messageId)
   res.status(500).send('Temporary Haskimail webhook processing error.')
   return
  }
  record('Событие Haskimail webhook',event+' · MessageID: '+messageId)
  res.status(200).json({ok:true})
 })
 app.get('/api/admin/mail',(_,res)=>{const r=read();res.json(r?{...r.config,saved:true}:{saved:false})})
 app.post('/api/admin/mail/:action',async(req,res)=>{
 const action=req.params.action,old=read()
 if(action==='disconnect'){
 sql.prepare('DELETE FROM smtp_settings WHERE id=1').run();audit('SMTP отключён');res.json({ok:true});return
 }
 if(action==='disable'&&old){
 sql.prepare('UPDATE smtp_settings SET settings=? WHERE id=1').run(JSON.stringify({...old.config,enabled:false}))
 audit('Уведомления отключены');res.json({ok:true});return
 }
 if(!['verify','test','save'].includes(action)){res.status(400).send('Неизвестная операция SMTP.');return}
 const parsed=schema.safeParse(req.body)
 if(!parsed.success){res.status(400).send('Проверьте SMTP-сервер, порт, логин и адрес отправителя.');return}
 const config=parsed.data
 if((action!=='verify'||config.recipient!=='')&&!z.string().email().safeParse(config.recipient).success){res.status(400).send('Укажите корректный адрес получателя уведомлений.');return}
 const password=req.body.password
 const reuse=old&&config.host===old.config.host&&config.port===old.config.port&&config.user===old.config.user
 if((!password&&!reuse)||(password!==undefined&&(typeof password!=='string'||password.length>1024))){res.status(400).send('Введите пароль SMTP для выбранного сервера и логина.');return}
 try{
 const secret=password?seal(password):old!.secret
 const smtp=await transport(config,secret)
 if(action==='test')await smtp.sendMail({from:config.from,to:config.recipient,subject:publicSite.name+' · Проверка почты',text:'Это тестовое уведомление '+publicSite.name+'. Почтовый сервер принял подключение.'})
 else await smtp.verify()
 if(action==='save')sql.prepare('INSERT OR REPLACE INTO smtp_settings VALUES(1,?,?)').run(JSON.stringify(config),secret)
 audit(action==='test'?'Тестовое письмо принято SMTP':action==='save'?'Обновлены настройки SMTP':'SMTP проверен')
 res.json({ok:true})
 }catch{
 audit('Ошибка SMTP',action==='test'?'Тестовое письмо':'Подключение')
 res.status(422).send('Не удалось выполнить операцию SMTP. Проверьте сервер, TLS, доступность порта, логин и пароль приложения.')
 }
 })
}
export function enqueueNotification(event:Exclude<keyof typeof events,'client_booking_confirmation'>,id:number,detail='',dedupeKey?:string){
 const setting=activeProvider()==='haskimail'?readHaskimail():read()
 if(!setting?.config.enabled||!setting.config[event])return
 outbox.enqueue(event,id,detail,Date.now(),dedupeKey)
 void outbox.drain()
}
export const notify=enqueueNotification

type ClientBookingConfirmationInput={account:number,phone:string,email?:string|null,consent:boolean,appointmentId:number,appointmentVersion:number,clientName:string,companyName:string,serviceName:string,day:string,time:string,employeeName?:string}
export function queueClientBookingConfirmation(input:ClientBookingConfirmationInput){
 const email=typeof input.email==='string'?input.email.trim().toLowerCase():''
 if(!input.consent||!email||!z.string().email().safeParse(email).success)return false
 const provider=activeProvider(),setting=provider==='haskimail'?readHaskimail():read()
 if(process.env.NODE_ENV!=='test'&&!setting?.config.enabled)return false
 outbox.enqueue('client_booking_confirmation',input.account,JSON.stringify({...input,email}),Date.now(),'client-booking:'+input.account+':'+input.appointmentId)
 void outbox.drain()
 return true
}
export function cancelClientBookingConfirmation(account:number,appointmentId:number){
 return sql.prepare("DELETE FROM notification_outbox WHERE event='client_booking_confirmation' AND dedupe_key=?")
  .run('client-booking:'+account+':'+appointmentId).changes
}

let lastTestVerificationLink=''
let lastTestVerificationMailBody=''
export function getLastVerificationMailBodyForTests(){return lastTestVerificationMailBody}
export function getLastVerificationLinkForTests(){return lastTestVerificationLink}
export async function sendVerificationMail(to:string,link:string){
 const fallback=['Для завершения регистрации подтвердите адрес электронной почты.','Откройте ссылку:',link,'Ссылка действует 24 часа и может быть использована один раз.','Если вы не создавали аккаунт SlotGo, проигнорируйте это письмо.'].join('\n')
 const template=getSystemMessageTemplate('email_verification','email',{verification_link:link,site_name:publicSite.name})
 const body=template?.body||fallback,subject=template?.subject||publicSite.name+' · Подтверждение электронной почты'
 if(process.env.NODE_ENV==='test'){lastTestVerificationLink=link;lastTestVerificationMailBody=body;return}
 await sendPlatformMail(to,subject,body,'email_verification')
}

export async function sendRecoveryMail(to:string,link:string){
 const fallback=['Получен запрос на восстановление пароля.','Чтобы задать новый пароль, откройте ссылку:',link,'Ссылка действует 30 минут и может быть использована один раз. Если вы не запрашивали восстановление, просто проигнорируйте это письмо.'].join('\n')
 const template=getSystemMessageTemplate('password_recovery','email',{recovery_link:link,site_name:publicSite.name})
 await sendPlatformMail(to,template?.subject||publicSite.name+' · Восстановление пароля',template?.body||fallback,'password_recovery')
}

export async function sendStaffInvitationMail(to:string,company:string,employee:string,code:string){
 const fallback=['Здравствуйте, '+employee+'!','',
  'Организация «'+company+'» приглашает вас в команду.',
  'Код для первого входа: '+code,'',
  'Чтобы активировать доступ: откройте '+publicSite.name+', выберите «Я сотрудник» и укажите свою почту, придумайте пароль и введите код приглашения.',
  'Код действует 24 часа и может быть использован один раз.','',
  'Если вы не ожидали приглашение, проигнорируйте это письмо.'].join('\n')
 const template=getSystemMessageTemplate('staff_invitation','email',{employee_name:employee,company_name:company,invite_code:code,site_name:publicSite.name})
 await sendPlatformMail(to,template?.subject||publicSite.name+' · Приглашение в команду',template?.body||fallback,'staff_invitation')
}


export async function sendClientBookingConfirmation(input:{account:number,phone:string,email?:string|null,consent:boolean,appointmentId:number,clientName:string,companyName:string,serviceName:string,day:string,time:string,employeeName?:string}){
 const email=typeof input.email==='string'?input.email.trim().toLowerCase():''
 if(!email||!input.consent||!z.string().email().safeParse(email).success)return false
 const provider=activeProvider(),setting=provider==='haskimail'?readHaskimail():read()
 if(process.env.NODE_ENV!=='test'&&(!setting?.config.enabled))return false
 const subject=publicSite.name+' · Подтверждение записи'
 const body=['Здравствуйте, '+input.clientName+'!','',
  'Ваша запись в организации «'+input.companyName+'» подтверждена.',
  'Услуга: '+input.serviceName,
  'Специалист: '+(input.employeeName||'не указан'),
  'Дата: '+input.day,
  'Время: '+input.time,
  '', 'Если планы изменятся, свяжитесь с организацией для изменения или отмены записи.'].join('\n')
 try{
  const sent=await sendPlatformMail(email,subject,body,'client_booking_confirmation',{account:input.account,phone:input.phone,appointmentId:input.appointmentId})
  recordClientInteraction({account:input.account,phone:input.phone,eventType:'email_booking_confirmation',channel:'email',direction:'outbound',status:'accepted',summary:'Email подтверждение записи принято почтовым провайдером',provider:sent.provider,providerEventId:sent.providerMessageId,metadata:{appointmentId:input.appointmentId}})
  return true
 }catch{
  recordClientInteraction({account:input.account,phone:input.phone,eventType:'email_booking_confirmation_failed',channel:'email',direction:'outbound',status:'failed',summary:'Не удалось отправить Email подтверждение записи',provider,providerEventId:'email:booking:'+input.appointmentId+':failed',metadata:{appointmentId:input.appointmentId,reasonCode:'send_failed'}})
  return false
 }
}
