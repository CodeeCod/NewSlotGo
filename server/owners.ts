import type {Express} from 'express'
import {z} from 'zod'
import {randomBytes,scrypt,timingSafeEqual,createHash} from 'node:crypto'
import {promisify} from 'node:util'
import {sql} from './storage'
import {branches,workspace,revoke} from './workspace'
import {profiles,today,minute,initialCatalog,assigned,serviceOrder,type Service} from '../shared/model'
import {working,type Employee} from '../shared/team'
import type {Visit} from '../shared/schema'
import {adminRoutes,access,audit} from './admin'
import {registerMaxOwnerRoutes} from './max'
import {queueMaxAppointment,queueMaxReminder} from './max-delivery'
import {ownerMessageTemplateRoutes} from './message-templates'
import {notify,enqueueNotification,sendVerificationMail,queueClientBookingConfirmation,cancelClientBookingConfirmation} from './mail'
import {telegramRoutes} from './telegram'
import {registerVkRoutes} from './vk'
import {publicSite,avatarDir} from './config'
import fs from 'node:fs/promises'
import path from 'node:path'
import {assignedPlan,hasOption} from './plans'
import {startProfessionalTrial,billingSummary,ledger,prorationEvents,changeOwnerPlan} from './billing'
import {registerYooKassaOwnerRoutes} from './yookassa'
import {time} from '../shared/model'
import {legalDetailsSchema} from '../shared/legal'
import {normalizePhone} from '../shared/phone'
import {scheduledSlots} from './appointments/availability'
import type {AppointmentAccess} from './appointments/policies'
import {AppointmentService, createAppointmentEventDispatcher} from './appointments'
import {claimAppointmentReminderJob,finishAppointmentReminderJob,retryAppointmentReminderJob,reconcileAppointmentReminderJobs,ownsAppointmentReminderLease,type AppointmentReminderChannel} from './appointments/reminder-scheduler'
import {dispatchAppointmentNotification} from './appointments/notification-routing'
import {upsertClient,attachLegacyClients,registerClientCrmRoutes} from './client-crm'
import {registerClientLoyaltyRoutes,awardCompletedVisit,previewPromoForBooking,redeemPromoForBooking,clientDiscountSnapshot} from './client-loyalty'
import {registerClientCrmTransferRoutes} from './client-crm-transfer'
import {requestClientOtp,verifyClientOtp,consumeClientPhoneVerification,getClientHistorySession,getClientCrmSettings} from './client-otp'
import {notifyNewAppointment} from './push'
import {queueGreenSms,queueGreenSmsReminder} from './greensms'
import {requestRecovery,resetPassword} from './recovery'
import {sendApiError} from './api-error'
const derive=promisify(scrypt)
const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
let appointmentNotificationDispatcherStarted=false
type AnalyticsSource={sourceType:'direct'|'organization'|'branch'|'staff'|'campaign',sourceId:number,branch:number|null,staff:number|null}
function analyticsSource(account:number,raw:any):AnalyticsSource{
 const type=raw?.sourceType??(raw?.sg_campaign!==undefined||raw?.campaignId!==undefined?'campaign':raw?.sg_source==='qr'?raw?.sg_qr:raw?.staff!==undefined?'staff':raw?.branch!==undefined?'branch':'direct')
 if(type==='campaign'){
  const id=Number(raw?.campaignId??raw?.sg_campaign??raw?.sourceId)
  if(Number.isSafeInteger(id)&&id>0&&sql.prepare('SELECT 1 FROM marketing_campaigns WHERE account=? AND id=? AND active=1').get(account,id))return {sourceType:'campaign',sourceId:id,branch:null,staff:null}
 }
 if(type==='organization')return {sourceType:'organization',sourceId:0,branch:null,staff:null}
 if(type==='branch'){
  const id=Number(raw?.sourceId??raw?.branch)
  if(Number.isSafeInteger(id)&&branches(account).some(b=>b.id===id&&b.active))return {sourceType:'branch',sourceId:id,branch:id,staff:null}
 }
 if(type==='staff'){
  const id=Number(raw?.sourceId??raw?.staff),person=team(account).find(e=>e.id===id&&e.active)
  if(Number.isSafeInteger(id)&&person)return {sourceType:'staff',sourceId:id,branch:person.branch??0,staff:id}
 }
 return {sourceType:'direct',sourceId:0,branch:null,staff:null}
}
function analyticsSessionHash(value:unknown){
 return typeof value==='string'&&/^[A-Za-z0-9._:-]{16,128}$/.test(value)?digest(value):''
}
function recordAnalyticsEvent(account:number,eventType:'qr_open'|'page_view'|'booking_start'|'booking_created',source:AnalyticsSource,sessionHash:string,appointmentId:number|null=null){
 sql.prepare('INSERT OR IGNORE INTO qr_analytics_events(account,event_type,source_type,source_id,branch,staff,session_hash,appointment_id,occurred) VALUES(?,?,?,?,?,?,?,?,?)')
  .run(account,eventType,source.sourceType,source.sourceId,source.branch,source.staff,sessionHash,appointmentId,Date.now())
}
const name=z.string().trim().min(1).max(60)
const credentials=z.object({email:z.string().trim().toLowerCase().email().max(200),password:z.string().min(8).max(128)})
const registration=credentials.extend({owner:name,company:name,biz:z.number().int().min(0).max(profiles.length-1)})
const hour=z.number().int().min(540).max(1200).multipleOf(30)
const weeklyShift=z.object({day:z.number().int().min(0).max(6),from:hour,to:hour}).refine(u=>u.to>u.from)
const member=z.object({id:z.number().int().nonnegative(),name,role:name,days:z.array(z.number().int().min(0).max(6)).min(1).max(7),from:hour,to:hour,active:z.boolean(),version:z.number().int().positive().optional(),schedule:z.array(weeklyShift).min(1).max(7).optional()}).superRefine((u,ctx)=>{if(u.to<=u.from)ctx.addIssue({code:'custom',message:'Конец смены должен быть позже начала.'});if(u.schedule){const days=u.schedule.map(s=>s.day);if(new Set(days).size!==days.length)ctx.addIssue({code:'custom',message:'Для каждого дня недели можно задать только одну смену.'});if(days.length!==u.days.length||days.some(day=>!u.days.includes(day)))ctx.addIssue({code:'custom',message:'Рабочие дни должны совпадать с днями индивидуального расписания.'})}})
sql.exec(`CREATE TABLE IF NOT EXISTS owners(id INTEGER PRIMARY KEY,email TEXT UNIQUE,owner TEXT,company TEXT,biz INTEGER,salt TEXT,pass BLOB);
CREATE TABLE IF NOT EXISTS sessions(key TEXT PRIMARY KEY,account INTEGER,expires INTEGER);
CREATE TABLE IF NOT EXISTS members(id INTEGER PRIMARY KEY,account INTEGER,profile TEXT,version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS appointments(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER,details TEXT);
CREATE TABLE IF NOT EXISTS booking_idempotency(account INTEGER NOT NULL,key TEXT NOT NULL,request_hash TEXT NOT NULL,response TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(account,key));
CREATE TABLE IF NOT EXISTS organization_legal_details(account INTEGER PRIMARY KEY,details TEXT NOT NULL,updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS qr_analytics_events(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,event_type TEXT NOT NULL,source_type TEXT NOT NULL,source_id INTEGER NOT NULL DEFAULT 0,branch INTEGER,staff INTEGER,session_hash TEXT NOT NULL DEFAULT '',appointment_id INTEGER,occurred INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS qr_analytics_session_event_unique ON qr_analytics_events(account,event_type,session_hash,source_type,source_id) WHERE session_hash<>'';
CREATE UNIQUE INDEX IF NOT EXISTS qr_analytics_booking_unique ON qr_analytics_events(account,appointment_id) WHERE appointment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS qr_analytics_period_idx ON qr_analytics_events(account,occurred);
CREATE TABLE IF NOT EXISTS qr_booking_attribution(account INTEGER NOT NULL,appointment_id INTEGER NOT NULL,source_type TEXT NOT NULL,source_id INTEGER NOT NULL DEFAULT 0,branch INTEGER,staff INTEGER,created INTEGER NOT NULL,PRIMARY KEY(account,appointment_id));`)
const memberColumns=sql.prepare('PRAGMA table_info(members)').all() as {name:string}[]
if(!memberColumns.some(column=>column.name==='version'))sql.exec('ALTER TABLE members ADD COLUMN version INTEGER NOT NULL DEFAULT 1')
for(const row of sql.prepare('SELECT id,details FROM appointments').all() as {id:number,details:string}[]){
 try{const details=JSON.parse(row.details) as {phone?:string};const normalized=details.phone?normalizePhone(details.phone):null;if(normalized&&normalized!==details.phone)sql.prepare('UPDATE appointments SET details=? WHERE id=?').run(JSON.stringify({...details,phone:normalized}),row.id)}catch{}
}
sql.exec(`CREATE TABLE IF NOT EXISTS owner_email_verifications(account INTEGER PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,expires INTEGER NOT NULL,last_sent INTEGER NOT NULL)`)
const ownerColumns=sql.prepare('PRAGMA table_info(owners)').all() as {name:string}[]
if(!ownerColumns.some(c=>c.name==='email_verified'))sql.exec('ALTER TABLE owners ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 1')
async function issueOwnerEmailVerification(account:number,email:string,minInterval=0){
 const token=randomBytes(32).toString('hex'),now=Date.now()
 const claimed=sql.transaction(()=>{
  const previous=sql.prepare('SELECT last_sent FROM owner_email_verifications WHERE account=?').get(account) as {last_sent:number}|undefined
  if(previous&&now-previous.last_sent<minInterval)return false
  sql.prepare(`INSERT INTO owner_email_verifications(account,token_hash,expires,last_sent) VALUES(?,?,?,?) ON CONFLICT(account) DO UPDATE SET token_hash=excluded.token_hash,expires=excluded.expires,last_sent=excluded.last_sent`).run(account,digest(token),now+24*60*60*1000,now)
  return true
 }).immediate()
 if(!claimed)return false
 const origin=publicSite.url||(process.env.NODE_ENV==='test'?'http://localhost':'')
 if(!origin)throw Error('SITE_URL is required to send email verification links')
 try{await sendVerificationMail(email,origin+'/api/account/email/verify?token='+encodeURIComponent(token))}
 catch(error){sql.prepare('UPDATE owner_email_verifications SET last_sent=0 WHERE account=?').run(account);throw error}
 return true
}
const ownerProfileColumns=[['yandex_login','TEXT'],['yandex_first_name','TEXT'],['yandex_last_name','TEXT'],['yandex_sex','TEXT'],['yandex_phone','TEXT'],['yandex_avatar','TEXT'],['yandex_email','TEXT']] as const
const existingOwnerColumns=sql.prepare('PRAGMA table_info(owners)').all() as {name:string}[]
for(const [column,type] of ownerProfileColumns)if(!existingOwnerColumns.some(c=>c.name===column))sql.exec('ALTER TABLE owners ADD COLUMN '+column+' '+type)
function load<T>(table:string,col:string,id:number):T[]{
 return (sql.prepare('SELECT id,'+col+' AS val FROM '+table+' WHERE account=? ORDER BY id').all(id) as any[]).map(r=>({...JSON.parse(r.val),id:r.id}))
}
const team=(id:number)=>(sql.prepare('SELECT m.id,m.profile,m.version,a.filename AS avatar_filename FROM members m LEFT JOIN staff_avatars a ON a.account=m.account AND a.staff=m.id WHERE m.account=? ORDER BY m.id').all(id) as {id:number,profile:string,version:number,avatar_filename:string|null}[]).map(row=>({branch:0,...JSON.parse(row.profile),id:row.id,version:row.version,avatar:row.avatar_filename?'/avatars/'+row.avatar_filename:null}))
const visits=(id:number):Visit[]=>(sql.prepare('SELECT id,details,version FROM appointments WHERE account=? ORDER BY id').all(id) as {id:number,details:string,version:number}[]).map(row=>({...JSON.parse(row.details),id:row.id,version:row.version}))
for(const row of sql.prepare('SELECT DISTINCT account FROM appointments').all() as {account:number}[])attachLegacyClients(row.account)
sql.exec('CREATE TABLE IF NOT EXISTS catalogs(account INTEGER PRIMARY KEY,items TEXT NOT NULL)')
function catalog(id:number,biz:number):Service[]{
 const result=sql.prepare('SELECT items FROM catalogs WHERE account=?').get(id) as {items:string}|undefined
 return result?JSON.parse(result.items):initialCatalog(biz)
}
const serviceSchema=z.object({id:z.number().int().min(-1),name,price:z.number().int().min(0).max(9999999),minutes:z.number().int().min(30).max(660).multipleOf(15),active:z.boolean(),staffIds:z.array(z.number().int().positive()).min(1).optional(),branchIds:z.array(z.number().int().nonnegative()).min(1).optional()})
const priceBatch=z.object({prices:z.array(serviceSchema.pick({price:true,minutes:true}).extend({id:z.number().int().nonnegative()})).min(1)})
function storeCatalog(id:number,items:Service[],admin:boolean){
 sql.prepare('INSERT INTO catalogs(account,items) VALUES(?,?) ON CONFLICT(account) DO UPDATE SET items=excluded.items').run(id,JSON.stringify(items))
}
function serviceIsValid(input:Visit,id:number,biz:number){
 const items=catalog(id,biz),service=items[input.service],employee=team(id).find(e=>e.id===input.staff)
 return !!service&&!!employee?.active&&assigned(service,input.staff,input.branch??employee.branch)&&input.biz===biz
}
export function ownerRoutes(app:Express,booking:z.ZodType<Visit & {cancel:boolean}>){
 const appointmentService=new AppointmentService(sql)
 sql.exec('CREATE TABLE IF NOT EXISTS booking_pages(account INTEGER PRIMARY KEY,slug TEXT UNIQUE NOT NULL,enabled INTEGER NOT NULL DEFAULT 0)')
  const bookingPageColumns=sql.prepare('PRAGMA table_info(booking_pages)').all() as {name:string}[]
  if(!bookingPageColumns.some(column=>column.name==='promo_enabled'))sql.exec('ALTER TABLE booking_pages ADD COLUMN promo_enabled INTEGER NOT NULL DEFAULT 1')
 sql.exec('CREATE TABLE IF NOT EXISTS booking_page_aliases(slug TEXT PRIMARY KEY,account INTEGER NOT NULL)')
 adminRoutes(app,catalog,team)
 const slugify=(value:string)=>value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[а-яё]/g,c=>({'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'e','ж':'zh','з':'z','и':'i','й':'y','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r','с':'s','т':'t','у':'u','ф':'f','х':'h','ц':'ts','ч':'ch','ш':'sh','щ':'sch','ъ':'','ы':'y','ь':'','э':'e','ю':'yu','я':'ya'}[c]??c)).replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,40).replace(/-+$/g,'')
 const uniqueSlug=(company:string)=>{
  const base=slugify(company)||'salon'
  let candidate=base
  let suffix=1
  while(sql.prepare('SELECT 1 FROM booking_pages WHERE slug=? UNION ALL SELECT 1 FROM booking_page_aliases WHERE slug=? LIMIT 1').get(candidate,candidate)){
   const tail='-'+(++suffix)
   candidate=base.slice(0,40-tail.length).replace(/-+$/g,'')+tail
  }
  return candidate
 }
 const legacyPages=sql.prepare('SELECT booking_pages.account,booking_pages.slug,owners.company FROM booking_pages JOIN owners ON owners.id=booking_pages.account').all() as {account:number,slug:string,company:string}[]
 for(const legacy of legacyPages){
  if(!/^[a-f0-9]{24}$/.test(legacy.slug))continue
  const next=uniqueSlug(legacy.company)
  sql.transaction(()=>{
   sql.prepare('INSERT OR IGNORE INTO booking_page_aliases(slug,account) VALUES(?,?)').run(legacy.slug,legacy.account)
   sql.prepare('UPDATE booking_pages SET slug=? WHERE account=?').run(next,legacy.account)
  })()
 }
 const page=(id:number)=>{
 const company=(sql.prepare('SELECT company FROM owners WHERE id=?').get(id) as {company:string}|undefined)?.company||'salon'
 const existing=sql.prepare('SELECT slug FROM booking_pages WHERE account=?').get(id) as {slug:string}|undefined
 if(!existing)sql.prepare('INSERT OR IGNORE INTO booking_pages(account,slug) VALUES(?,?)').run(id,uniqueSlug(company))
 let row=sql.prepare('SELECT slug,enabled,promo_enabled FROM booking_pages WHERE account=?').get(id) as any
 if(/^[a-f0-9]{24}$/.test(row.slug)){
  const old=row.slug,next=uniqueSlug(company)
  sql.transaction(()=>{sql.prepare('INSERT OR IGNORE INTO booking_page_aliases(slug,account) VALUES(?,?)').run(old,id);sql.prepare('UPDATE booking_pages SET slug=? WHERE account=?').run(next,id)})()
  row=sql.prepare('SELECT slug,enabled,promo_enabled FROM booking_pages WHERE account=?').get(id) as any
 }
 const billingPaused=billingSummary(id).overdue
 const restricted=!assignedPlan(id).online||!hasOption(id,'calendar')
 const paused=!!access(id).paused||restricted||billingPaused
 return {slug:row.slug,enabled:!!row.enabled&&!paused,paused,restricted,billingPaused,promoEnabled:row.promo_enabled!==0}
 }
 const appointmentAccess:AppointmentAccess=(account)=>{
  const controls=access(account)
  return {
   blocked:!!controls.blocked||!sql.prepare('SELECT 1 FROM owners WHERE id=?').get(account),
   get calendar(){return hasOption(account,'calendar')},
   get crm(){return hasOption(account,'crm')},
   get telegram(){return hasOption(account,'telegram')},
   get online(){return !controls.paused&&assignedPlan(account).online&&!billingSummary(account).overdue&&
    !!sql.prepare('SELECT 1 FROM booking_pages WHERE account=? AND enabled=1').get(account)},
   staffActive:staffId=>team(account).some(member=>member.id===staffId&&member.active),
  }
 }
 function available(id:number,biz:number,day:string,staff:number,service:number,excludeAppointmentId?:number,allowInactiveCurrent=false,branchId?:number){
  const employee=team(id).find(e=>e.id===staff),branch=branchId??employee?.branch??0
  return scheduledSlots(sql,{accountId:id,day,staffId:staff,serviceId:service,branchId:branch,
   employee,items:catalog(id,biz),branchActive:branches(id).some(b=>b.id===branch&&b.active),
   excludeAppointmentId,allowInactiveCurrent,now:Date.now()})
 }
 app.use('/api/book/:slug',(req,res,next)=>{
 const org=sql.prepare('SELECT id,company,biz FROM owners JOIN booking_pages ON account=id WHERE (slug=? OR EXISTS (SELECT 1 FROM booking_page_aliases a WHERE a.account=owners.id AND a.slug=?)) AND enabled=1').get(req.params.slug,req.params.slug)
 if(!org||access((org as any).id).paused||!assignedPlan((org as any).id).online||!hasOption((org as any).id,'calendar')||billingSummary((org as any).id).overdue){sendApiError(res,404,'Запись по этой ссылке недоступна. Свяжитесь с организацией.');return}
 res.locals.org=org;next()
 })
 app.get('/api/book/:slug',(req,res)=>{
 const {id,company,biz}=res.locals.org
 const source=analyticsSource(id,req.query),sessionHash=analyticsSessionHash(req.query.sg_sid)
 recordAnalyticsEvent(id,'page_view',source,sessionHash)
 if(source.sourceType!=='direct')recordAnalyticsEvent(id,'qr_open',source,sessionHash)
 const people=team(id).filter(e=>e.active)
 const services=catalog(id,biz).filter(s=>s.active).sort(serviceOrder).map(s=>({id:s.id,name:s.name,price:s.price,minutes:s.minutes,people:people.filter(e=>assigned(s,e.id,e.branch)).map(({id,name,role,branch})=>({id,name,role,branch}))})).filter(s=>s.people.length)
 const bookingPage=sql.prepare('SELECT promo_enabled FROM booking_pages WHERE account=?').get(id) as {promo_enabled:number}|undefined
  res.json({company,biz,services,branches:branches(id).filter(b=>b.active&&services.some(s=>s.people.some(e=>e.branch===b.id))),crmEnabled:hasOption(id,'crm'),smsVerificationEnabled:hasOption(id,'crm')&&getClientCrmSettings(id).smsVerificationEnabled,promoEnabled:bookingPage?.promo_enabled!==0})
 })
 app.post('/api/book/:slug/otp/request',async(req,res)=>{
  const {id}=res.locals.org
  const parsed=z.object({phone:z.string().min(1).max(30),purpose:z.enum(['booking','client_history'])}).strict().safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Проверьте номер телефона и назначение кода.');return}
  if(!hasOption(id,'crm')){sendApiError(res,403,'CRM не входит в тариф организации.');return}
  if(parsed.data.purpose==='booking'&&!getClientCrmSettings(id).smsVerificationEnabled){sendApiError(res,409,'Подтверждение телефона для записи отключено.');return}
  if(parsed.data.purpose==='client_history'){
   const phone=normalizePhone(parsed.data.phone)
   const exists=phone&&sql.prepare('SELECT 1 FROM clients WHERE account=? AND phone=?').get(id,phone)
   if(!exists){res.json({ok:true});return}
  }
  try{
   const result=await requestClientOtp(id,parsed.data.phone,parsed.data.purpose,req.ip||'')
   res.json({ok:true,...result})
  }catch(error){
   const details=error as Error&{httpStatus?:number}
   sendApiError(res,details.httpStatus||502,error instanceof Error?error.message:'Не удалось отправить SMS-код.')
  }
 })
 app.post('/api/book/:slug/otp/verify',(req,res)=>{
  const {id}=res.locals.org
  const parsed=z.object({phone:z.string().min(1).max(30),purpose:z.enum(['booking','client_history']),challengeId:z.string().uuid(),code:z.string().regex(/^\\d{6}$/)}).strict().safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Проверьте номер, код и идентификатор подтверждения.');return}
  if(!hasOption(id,'crm')){sendApiError(res,403,'CRM не входит в тариф организации.');return}
  if(parsed.data.purpose==='booking'&&!getClientCrmSettings(id).smsVerificationEnabled){sendApiError(res,409,'Подтверждение телефона для записи отключено.');return}
  try{res.json(verifyClientOtp(id,parsed.data.phone,parsed.data.purpose,parsed.data.challengeId,parsed.data.code))}
  catch(error){const details=error as Error&{httpStatus?:number};sendApiError(res,details.httpStatus||400,error instanceof Error?error.message:'Не удалось проверить SMS-код.')}
 })
 app.get('/api/book/:slug/client/history',(req,res)=>{
  const {id}=res.locals.org
  if(!hasOption(id,'crm')){sendApiError(res,403,'CRM не входит в тариф организации.');return}
  const authorization=req.get('Authorization')||''
  const phone=getClientHistorySession(id,authorization.startsWith('Bearer ')?authorization.slice(7):'')
  if(!phone){sendApiError(res,401,'Сессия клиента истекла. Подтвердите телефон ещё раз.');return}
  const client=sql.prepare('SELECT id,name,phone,created_at AS createdAt,updated_at AS updatedAt FROM clients WHERE account=? AND phone=?').get(id,phone) as {id:number,name:string,phone:string,createdAt:number,updatedAt:number}|undefined
  if(!client){sendApiError(res,404,'История клиента не найдена.');return}
  const events=sql.prepare('SELECT id,appointment_id AS appointmentId,type,payload,created_at AS createdAt FROM client_events WHERE account=? AND client_id=? ORDER BY created_at DESC,id DESC LIMIT 300').all(id,client.id) as Array<{payload:string,[key:string]:unknown}>
  const history=events.map(({payload,...event})=>({...event,payload:JSON.parse(payload||'{}')}))
  const appointments=(sql.prepare('SELECT id,details,version FROM appointments WHERE account=? ORDER BY id DESC').all(id) as Array<{id:number,details:string,version:number}>)
   .flatMap(row=>{try{const d=JSON.parse(row.details);return d.clientId===client.id?[{id:row.id,version:row.version,day:d.day,start:d.start,service:d.service,staff:d.staff,branch:d.branch}]:[]}catch{return []}})
  res.json({client,events:history,appointments})
 })

 app.post('/api/book/:slug/client/appointments/:appointmentId/cancel',(req,res)=>{
  const {id,biz}=res.locals.org
  if(!hasOption(id,'crm')){sendApiError(res,403,'CRM не входит в тариф организации.');return}
  const authorization=req.get('Authorization')||''
  const phone=getClientHistorySession(id,authorization.startsWith('Bearer ')?authorization.slice(7):'')
  if(!phone){sendApiError(res,401,'Сессия клиента истекла. Подтвердите телефон ещё раз.');return}
  const appointmentId=Number(req.params.appointmentId)
  const version=z.number().int().positive().safeParse(req.body?.version)
  if(!version.success){sendApiError(res,409,'Обновите список записей перед отменой.',undefined,'APPOINTMENT_VERSION_CONFLICT');return}
  if(!Number.isSafeInteger(appointmentId)||appointmentId<=0){sendApiError(res,400,'Некорректный номер записи.');return}
  const client=sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(id,phone) as {id:number}|undefined
  const current=client && appointmentService.getAppointment({accountId:id,source:'public_web',actor:{role:'client',clientId:client.id}},appointmentId)
   if(!current){sendApiError(res,404,'Запись не найдена.');return}
   const originalAppointment={...current.details,id:current.id} as Visit
   if(!client||normalizePhone(originalAppointment.phone)!==phone||Number((current.details as Record<string,unknown>).clientId)!==client.id){sendApiError(res,404,'Запись не найдена.');return}
   const starts=Date.parse(originalAppointment.day+'T'+String(Math.floor(originalAppointment.start/60)).padStart(2,'0')+':'+String(originalAppointment.start%60).padStart(2,'0')+':00+03:00')
   if(!Number.isFinite(starts)||starts<=Date.now()){sendApiError(res,409,'Запись уже началась или завершилась. Отмена через VK недоступна.');return}
   const operationService=new AppointmentService(sql,{access:appointmentAccess,dispatchNotifications:true,
    isAllowed:(_context,_operation,snapshot)=>!!snapshot&&Number(snapshot.details.clientId)===client.id&&normalizePhone(String(snapshot.details.phone||''))===phone,
    syncAudit:()=>{audit('Клиент отменил запись','Организация № '+id+' · Запись № '+appointmentId)},
    syncCrm:({previous})=>{if(previous)upsertClient(id,originalAppointment.name,phone,appointmentId,'booking_cancelled',{day:originalAppointment.day,start:originalAppointment.start,service:originalAppointment.service,staff:originalAppointment.staff,branch:originalAppointment.branch??0})},
    syncReminders:({previous})=>{if(previous){const item={...previous.details,id:previous.id} as Visit;telegram.notifyAppointment(id,item,'cancelled');telegram.notifyTeamAppointment(id,item,'cancelled')}},
   })
   const result=operationService.cancelAppointment({
    accountId:id,source:'public_web',actor:{role:'client',clientId:client.id},
    requestId:'client-cancel:'+appointmentId+':'+version.data,
    idempotencyKey:'client-cancel:'+appointmentId+':'+version.data,expectedVersion:version.data,
   },appointmentId)
   if(!result.ok){sendApiError(res,result.error.code==='APPOINTMENT_NOT_FOUND'?404:409,result.error.message,undefined,result.error.code);return}
   const appointment={...result.data.details,id:result.data.id} as Visit
  void telegram.drain()
  res.json({ok:true,id:appointment.id})
 })
 app.post('/api/book/:slug/client/appointments/:appointmentId/reschedule',(req,res)=>{
  const {id,biz}=res.locals.org
  if(!hasOption(id,'crm')||!hasOption(id,'calendar')){sendApiError(res,403,'Управление записью доступно при включённых CRM и календаре.');return}
  const authorization=req.get('Authorization')||''
  const phone=getClientHistorySession(id,authorization.startsWith('Bearer ')?authorization.slice(7):'')
  if(!phone){sendApiError(res,401,'Сессия клиента истекла. Подтвердите телефон ещё раз.');return}
  const appointmentId=Number(req.params.appointmentId)
  const parsed=z.object({day:z.string().date(),start:z.number().int().min(540).max(1170).refine(value=>value%15===0),version:z.number().int().positive().optional()}).strict().safeParse(req.body)
  if(!Number.isSafeInteger(appointmentId)||appointmentId<=0||!parsed.success){sendApiError(res,400,'Проверьте дату и время новой записи.');return}
  if(!parsed.data.version){sendApiError(res,409,'Обновите список записей перед переносом.',undefined,'APPOINTMENT_VERSION_CONFLICT');return}
  const client=sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(id,phone) as {id:number}|undefined
  const current=client && appointmentService.getAppointment({accountId:id,source:'public_web',actor:{role:'client',clientId:client.id}},appointmentId)
   if(!current){sendApiError(res,404,'Запись не найдена.');return}
   const originalAppointment={...current.details,id:current.id} as Visit
   if(!client||normalizePhone(originalAppointment.phone)!==phone||Number((current.details as Record<string,unknown>).clientId)!==client.id){sendApiError(res,404,'Запись не найдена.');return}
   const starts=Date.parse(originalAppointment.day+'T'+String(Math.floor(originalAppointment.start/60)).padStart(2,'0')+':'+String(originalAppointment.start%60).padStart(2,'0')+':00+03:00')
   if(!Number.isFinite(starts)||starts<=Date.now()){sendApiError(res,409,'Запись уже началась или завершилась. Перенос через VK недоступен.');return}
   const context={
    accountId:id,source:'public_web' as const,actor:{role:'client' as const,clientId:client.id},
    requestId:'client-reschedule:'+appointmentId+':'+parsed.data.version+':'+parsed.data.day+':'+parsed.data.start,
    idempotencyKey:'client-reschedule:'+appointmentId+':'+parsed.data.version+':'+parsed.data.day+':'+parsed.data.start,
    expectedVersion:parsed.data.version,
   }
   const service=new AppointmentService(sql,{access:appointmentAccess,dispatchNotifications:true,
    isAllowed:(_context,_operation,snapshot)=>!!snapshot&&Number(snapshot.details.clientId)===client.id&&normalizePhone(String(snapshot.details.phone||''))===phone,
    syncAudit:()=>{audit('Клиент перенёс запись','Организация № '+id+' · Запись № '+appointmentId)},
    syncCrm:({current})=>{
     if(!current)return
     const clientId=upsertClient(id,String(current.details.name||originalAppointment.name),phone,appointmentId,'booking_updated',{day:current.details.day,start:current.details.start,service:current.details.service,staff:current.details.staff,branch:current.details.branch??0})
     return clientId?{clientId}:undefined
    },
    syncReminders:({current})=>{if(current){const item={...current.details,id:current.id} as Visit;telegram.notifyAppointment(id,item,'changed');telegram.notifyTeamAppointment(id,item,'changed')}},
    isAvailable:({context:ctx,previous,details:next})=>{
    if(!previous)return false
    const prior={...previous.details,id:previous.id} as Visit
    return available(ctx.accountId,biz,String(next.day),prior.staff,prior.service,prior.id,false,prior.branch??team(ctx.accountId).find(member=>member.id===prior.staff)?.branch??0).includes(Number(next.start))
   }})
   const result=service.rescheduleAppointment(context,appointmentId,{day:parsed.data.day,start:parsed.data.start})
   if(!result.ok){sendApiError(res,result.error.code==='APPOINTMENT_NOT_FOUND'?404:409,result.error.message,undefined,result.error.code);return}
  const appointment={...result.data.details,id:result.data.id} as Visit
  void telegram.drain()
  res.json({ok:true,id:appointment.id,day:appointment.day,start:appointment.start,version:result.data.version})
 })

 app.post('/api/book/:slug/analytics',(req,res)=>{
  const parsed=z.object({event:z.literal('booking_start'),sessionId:z.string().regex(/^[A-Za-z0-9._:-]{16,128}$/),attribution:z.unknown().optional()}).safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Некорректное событие аналитики.');return}
  const account=(res.locals.org as {id:number}).id
  recordAnalyticsEvent(account,'booking_start',analyticsSource(account,parsed.data.attribution),analyticsSessionHash(parsed.data.sessionId))
  res.json({ok:true})
 })
 const selection=z.object({day:z.string().date(),staff:z.coerce.number().int().positive(),service:z.coerce.number().int().nonnegative()})
 app.get('/api/book/:slug/times',(req,res)=>{
 const p=selection.safeParse(req.query)
 if(!p.success){sendApiError(res,400,'Некорректный запрос.');return}
 const {day,staff,service}=p.data,{id,biz}=res.locals.org
 res.json(available(id,biz,day,staff,service))
 })
 app.post('/api/book/:slug',(req,res)=>{
 const {id,biz}=res.locals.org
 const key=req.get('Idempotency-Key')||''
 if(!/^[A-Za-z0-9._:-]{16,128}$/.test(key)){sendApiError(res,400,'Для бронирования требуется корректный ключ идемпотентности.');return}
 const p=selection.extend({name,branch:z.number().int().nonnegative().optional(),detail:z.string().trim().max(160).optional(),phone:z.string().max(30),email:z.union([z.string().trim().toLowerCase().email().max(200),z.literal('')]).optional(),emailConsent:z.preprocess(value=>value===true||value==='on'||value==='true',z.boolean()).optional().default(false),verificationToken:z.string().min(32).max(128).optional(),promoCode:z.string().trim().max(32).optional(),start:z.number().int(),analyticsSession:z.string().regex(/^[A-Za-z0-9._:-]{16,128}$/).optional(),attribution:z.unknown().optional()}).refine(value=>!value.emailConsent||!!value.email).safeParse(req.body)
 if(!p.success){sendApiError(res,400,'Проверьте имя и телефон.');return}
 const u=p.data,{analyticsSession,attribution,verificationToken,promoCode,...bookingData}=u,source=analyticsSource(id,attribution),sessionHash=analyticsSessionHash(analyticsSession),requestHash=digest(JSON.stringify({...bookingData,promoCode:promoCode||''}))
 const existing=sql.prepare('SELECT request_hash,response FROM booking_idempotency WHERE account=? AND key=?').get(id,key) as {request_hash:string,response:string}|undefined
 if(existing){
  if(existing.request_hash!==requestHash){sendApiError(res,409,'Ключ запроса уже использован для другой записи.');return}
  const response=JSON.parse(existing.response) as {ok:boolean,id:number}
  res.status(200).json(response)
  return
 }
 const promoVisibility=sql.prepare('SELECT promo_enabled FROM booking_pages WHERE account=?').get(id) as {promo_enabled:number}|undefined
 if(promoCode&&promoVisibility?.promo_enabled===0){sendApiError(res,409,'Промокоды отключены для онлайн-записи.');return}
 const promo=promoCode?previewPromoForBooking(id,promoCode,u.phone):null
 if(promoCode&&!promo){sendApiError(res,409,'Промокод недействителен, уже использован или больше не действует.');return}
 const employee=team(id).find(e=>e.id===u.staff)
 if(!employee){sendApiError(res,409,'Время недоступно. Выберите другой интервал.');return}
 const branch=employee.branch??0
 if(u.branch!==undefined&&u.branch!==branch){sendApiError(res,409,'Время недоступно. Выберите другой интервал.');return}
 const bookingSource={...source,branch,staff:u.staff}
 const details={...bookingData,biz,branch}
 const operationService=new AppointmentService(sql,{access:appointmentAccess,dispatchNotifications:true,
  phoneVerification:{
   required:account=>hasOption(account,'crm')&&getClientCrmSettings(account).smsVerificationEnabled,
   consume:(account,phone)=>consumeClientPhoneVerification(account,phone,verificationToken||''),
  },
  isAvailable:()=>available(id,biz,u.day,u.staff,u.service).includes(u.start),
  syncCrm:({current})=>{
   if(!current)return
   const clientId=upsertClient(id,bookingData.name,bookingData.phone,current.id,'booking_created',{
    day:bookingData.day,start:bookingData.start,service:bookingData.service,staff:bookingData.staff,branch,
   })
   if(clientId){
    const promoSnapshot=promo?redeemPromoForBooking(id,promo,clientId,current.id,catalog(id,biz)[bookingData.service]?.price||0):null
    const loyaltyDiscount=clientDiscountSnapshot(id,clientId)
    return {clientId,...(promoSnapshot?{promo:promoSnapshot}:{}),...(loyaltyDiscount?{loyaltyDiscount}:{})}
   }
   return {}
  },
  syncReminders:({current})=>{if(current){const item={...current.details,id:current.id} as Visit;telegram.notifyAppointment(id,item,'created');telegram.notifyTeamAppointment(id,item,'created')}},
  syncAudit:({current})=>{
   if(!current)return
   const response={ok:true,id:current.id}
   sql.prepare('INSERT INTO booking_idempotency(account,key,request_hash,response,created) VALUES(?,?,?,?,?)')
    .run(id,key,requestHash,JSON.stringify(response),Date.now())
   sql.prepare('INSERT INTO qr_booking_attribution(account,appointment_id,source_type,source_id,branch,staff,created) VALUES(?,?,?,?,?,?,?)')
    .run(id,current.id,bookingSource.sourceType,bookingSource.sourceId,bookingSource.branch,bookingSource.staff,Date.now())
   recordAnalyticsEvent(id,'booking_created',bookingSource,sessionHash,current.id)
  },
 })
 const operationKey=key
 const result=operationService.createAppointment({
  accountId:id,source:'public_web',actor:{role:'guest'},requestId:'public-booking:'+key,idempotencyKey:operationKey,
 },details)
 if(!result.ok){
  const status=result.error.code==='VERIFICATION_REQUIRED'?403:409
  sendApiError(res,status,result.error.message)
  return
 }
 const response={ok:true,id:result.data.id}
 const operationResult={status:result.replayed?200:201,response,replayed:!!result.replayed}
 if(operationResult.status===201){
  const company=(sql.prepare('SELECT company FROM owners WHERE id=?').get(id) as {company:string}|undefined)?.company||'SlotGo'
  const serviceName=catalog(id,biz)[u.service]?.name||'услуга'
 }
 const appointment={...bookingData,id:operationResult.response.id,biz,branch:team(id).find(e=>e.id===u.staff)?.branch??0}
 const telegramLink=telegram.issueLink(id,u.phone,operationResult.response.id)
 if(operationResult.status===201){void telegram.drain()}
 res.status(operationResult.status).json({...operationResult.response,...(telegramLink?{telegramLink}:{})})
 })
 app.get('/api/account/email/verify',(req,res)=>{
  const token=typeof req.query.token==='string'?req.query.token:''
  if(!/^[a-f0-9]{64}$/.test(token)){res.status(400).type('text').send('Некорректная ссылка подтверждения.');return}
  const row=sql.prepare('SELECT account,expires FROM owner_email_verifications WHERE token_hash=?').get(digest(token)) as {account:number,expires:number}|undefined
  if(!row||row.expires<=Date.now()){res.status(410).type('text').send('Ссылка подтверждения недействительна или устарела. Запросите новое письмо в SlotGo.');return}
  sql.transaction(()=>{sql.prepare('UPDATE owners SET email_verified=1 WHERE id=?').run(row.account);sql.prepare('DELETE FROM owner_email_verifications WHERE account=?').run(row.account)})()
  audit('Подтверждён email владельца','№ '+row.account)
  res.status(200).type('html').send('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Email подтверждён · SlotGo</title><body style="font:16px system-ui;max-width:560px;margin:12vh auto;padding:24px"><h1>Электронная почта подтверждена</h1><p>Теперь вы можете войти в кабинет SlotGo.</p><a href="/">Перейти в SlotGo</a></body></html>')
 })
 app.post('/api/account/email/resend',async(req,res)=>{
  const parsed=z.object({email:z.string().trim().toLowerCase().email().max(200)}).safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Укажите корректный адрес электронной почты.');return}
  const row=sql.prepare('SELECT id,email,email_verified FROM owners WHERE email=?').get(parsed.data.email) as {id:number,email:string,email_verified:number}|undefined
  if(row&&!row.email_verified){try{await issueOwnerEmailVerification(row.id,row.email,60_000)}catch{sendApiError(res,503,'Не удалось отправить письмо. Повторите попытку позже.');return}}
  res.json({ok:true,message:'Если для этого адреса ожидается подтверждение, письмо будет отправлено.'})
 })
 app.post('/api/account/password/request',async(req,res)=>{
  const parsed=z.object({email:z.string().trim().toLowerCase().email().max(200)}).safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Укажите корректный адрес электронной почты.');return}
  const row=sql.prepare('SELECT id,email FROM owners WHERE email=?').get(parsed.data.email) as {id:number,email:string}|undefined
  if(row)await requestRecovery(req,row.email,'owner',row.id,null)
  res.json({ok:true})
 })
 app.post('/api/account/password/reset',(req,res)=>resetPassword(req,res,'owner'))
 app.post('/api/account/yandex-register',async(req,res)=>{
  if(!publicSite.registration){sendApiError(res,403,'Регистрация новых организаций отключена.');return}
  const parsed=z.object({grantToken:z.string().min(32).max(128),owner:name,company:name,biz:z.number().int().min(0).max(profiles.length-1)}).safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Заполните имя, название организации и тип бизнеса.');return}
  const {grantToken,owner,company,biz}=parsed.data
  const grant=sql.prepare('SELECT provider_id,email,profile_json FROM yandex_registration_grants WHERE token=? AND expires>?').get(digest(grantToken),Date.now()) as {provider_id:string,email:string,profile_json:string}|undefined
  if(!grant){sendApiError(res,400,'Ссылка регистрации устарела. Начните регистрацию через Yandex ID заново.');return}
  const salt=randomBytes(16).toString('hex')
  const randomPassword=randomBytes(48).toString('hex')
  const pass=await derive(randomPassword,salt,64) as Buffer
  const token=randomBytes(32).toString('hex')
  const profile=JSON.parse(grant.profile_json||'{}') as {login?:string|null,firstName?:string|null,lastName?:string|null,sex?:string|null,phone?:string|null,avatar?:string|null,email?:string|null}
  let account=0
  try{
   account=sql.transaction(()=>{
    const current=sql.prepare('SELECT provider_id,email,profile_json FROM yandex_registration_grants WHERE token=? AND expires>?').get(digest(grantToken),Date.now()) as {provider_id:string,email:string,profile_json:string}|undefined
    if(!current||current.provider_id!==grant.provider_id||current.email!==grant.email)throw new Error('grant-expired')
    if(sql.prepare('SELECT 1 FROM owners WHERE email=?').get(current.email))throw new Error('email-exists')
    const created=sql.prepare('INSERT INTO owners(email,owner,company,biz,salt,pass,email_verified) VALUES(?,?,?,?,?,?,1)').run(current.email,owner,company,biz,salt,pass)
    const id=Number(created.lastInsertRowid)
    sql.prepare('UPDATE owners SET yandex_login=?,yandex_first_name=?,yandex_last_name=?,yandex_sex=?,yandex_phone=?,yandex_avatar=?,yandex_email=? WHERE id=?').run(profile.login||null,profile.firstName||null,profile.lastName||null,profile.sex||null,profile.phone||null,profile.avatar||null,profile.email||current.email,id)
    startProfessionalTrial(id)
    sql.prepare('INSERT INTO yandex_accounts(provider_id,role,account,staff,email,linked) VALUES(?,?,?,?,?,?)').run(current.provider_id,'owner',id,null,current.email,Date.now())
    sql.prepare('DELETE FROM yandex_registration_grants WHERE token=?').run(digest(grantToken))
    sql.prepare('INSERT INTO sessions(key,account,expires) VALUES(?,?,?)').run(digest(token),id,Date.now()+12*3600000)
    return id
   }).immediate()
  }catch(error){
   if(error instanceof Error&&error.message==='email-exists'){sendApiError(res,409,'Эта почта уже зарегистрирована. Войдите через Yandex ID.');return}
   if(error instanceof Error&&error.message==='grant-expired'){sendApiError(res,400,'Ссылка регистрации устарела. Начните регистрацию заново.');return}
   throw error
  }
  const row=sql.prepare('SELECT email,owner,company,biz FROM owners WHERE id=?').get(account) as {email:string,owner:string,company:string,biz:number}
  notify('register',account)
  audit('Регистрация владельца через Yandex ID',`№ ${account} · Имя: ${[row.owner].filter(Boolean).join(' ')} · Логин: ${profile.login||'—'} · Телефон: ${profile.phone||'—'} · Пол: ${profile.sex||'—'} · Email: ${profile.email||row.email}`)
  res.json({token,email:row.email,owner:row.owner,company:row.company,biz:row.biz,plan:assignedPlan(account),billing:billingSummary(account),team:team(account),branches:branches(account),catalog:catalog(account,row.biz)})
 })
 app.post('/api/account/:action',async(req,res)=>{
 const reg=req.params.action==='register'
 if(reg&&!publicSite.registration){sendApiError(res,403,'Регистрация новых организаций отключена.');return}
 const p=(reg?registration:credentials).safeParse(req.body)
 if(!p.success){sendApiError(res,400,'Проверьте адрес почты и заполните все поля.');return}
 const {email,password}=p.data
 const get=()=>sql.prepare('SELECT * FROM owners WHERE email=?').get(email) as any
 let row=get()
 const salt=row?.salt||randomBytes(16).toString('hex')
 const pass=await derive(password,salt,64) as Buffer
 if(reg){
 const {owner,company,biz}=registration.parse(req.body)
 const created=sql.transaction(()=>{
 const result=sql.prepare('INSERT OR IGNORE INTO owners(email,owner,company,biz,salt,pass,email_verified) VALUES(?,?,?,?,?,?,0)').run(email,owner,company,biz,salt,pass)
 if(result.changes)startProfessionalTrial(Number(result.lastInsertRowid))
 return result.changes
 })()
 if(!created){sendApiError(res,409,'Эта почта уже зарегистрирована. Войдите в кабинет.');return}
 row=get()
 }else if(!row||!timingSafeEqual(pass,row.pass)){audit('Неудачный вход владельца',digest(email).slice(0,16));sendApiError(res,401,'Неверная почта или пароль.');return}
 if(!reg&&!row.email_verified){sendApiError(res,403,'Подтвердите электронную почту по ссылке из письма. Если письмо не пришло, запросите его повторно.',undefined,'EMAIL_NOT_VERIFIED');return}
 if(access(row.id).blocked){audit('Заблокированная попытка входа владельца','№ '+row.id);sendApiError(res,403,'Доступ приостановлен администратором.');return}
 if(reg){
  let mailSent=true
  try{await issueOwnerEmailVerification(row.id,row.email)}catch{mailSent=false;audit('Не удалось отправить письмо подтверждения email','№ '+row.id)}
  notify('register',row.id)
  res.json({verificationRequired:true,email:row.email,mailSent,message:mailSent?'Организация создана. Проверьте почту и перейдите по ссылке подтверждения. Ссылка действует 24 часа.':'Организация создана, но письмо пока не отправлено. Проверьте настройки почты или попробуйте отправить письмо повторно.'})
  return
 }
 const token=randomBytes(32).toString('hex')
 sql.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token),row.id,Date.now()+12*3600000)
 audit('Вход владельца','№ '+row.id)
 res.json({token,email,owner:row.owner,company:row.company,biz:row.biz,plan:assignedPlan(row.id),billing:billingSummary(row.id),team:team(row.id),branches:branches(row.id),catalog:catalog(row.id,row.biz)})
 })
 app.use('/api/private',(req,res,next)=>{
 const key=digest(req.get('X-Slot')||''),now=Date.now()
 const row=sql.prepare(`SELECT o.id,o.biz,i.admin_key AS impersonation_admin_key,i.role AS impersonation_role,i.staff AS impersonation_staff
 FROM owners o JOIN sessions s ON s.account=o.id
 LEFT JOIN admin_impersonations i ON i.session_key=s.key AND i.ended IS NULL
 LEFT JOIN admin_sessions a ON a.key=i.admin_key AND a.expires>?
 WHERE s.key=? AND s.expires>? AND (i.session_key IS NULL OR (a.key IS NOT NULL AND i.expires>?))`).get(now,key,now,now) as any
 if(!row||(access(row.id).blocked&&!row.impersonation_admin_key)){sendApiError(res,401,'Войдите в кабинет заново.');return}
 const impersonation=row.impersonation_admin_key?{adminKey:row.impersonation_admin_key,role:row.impersonation_role,staff:row.impersonation_staff}:null
 res.locals={id:row.id,biz:row.biz,key,impersonation}
 if(impersonation&&['POST','PUT','PATCH','DELETE'].includes(req.method))res.on('finish',()=>{if(res.statusCode<400)audit('Действие в режиме имперсонации',`Организация № ${row.id} · ${impersonation.role==='staff'?'Сотрудник № '+impersonation.staff:'Владелец'} · ${req.method} ${req.originalUrl} · HTTP ${res.statusCode}`)})
 next()
 })
 registerClientCrmTransferRoutes(app)
 registerClientCrmRoutes(app)
  registerClientLoyaltyRoutes(app)
 registerYooKassaOwnerRoutes(app)
 registerMaxOwnerRoutes(app,audit)
 ownerMessageTemplateRoutes(app,audit)
 const vk=registerVkRoutes(app,sql,audit)
 const syncAppointmentCrm: import('./appointments/types').AppointmentTransactionalHook=({context,operation,previous:old,current})=>{
    const id=context.accountId
    const snapshot=operation==='cancel'?old:current
    if(!snapshot)return
    const value=snapshot.details
    const event=operation==='create'?'booking_created':operation==='cancel'?'booking_cancelled':'booking_updated'
    const clientId=upsertClient(id,String(value.name||''),String(value.phone||''),snapshot.id,event,{
     day:value.day,start:value.start,service:value.service,staff:value.staff,branch:value.branch??0,
    })
    if(operation!=='cancel'&&clientId)return {clientId}
   }
 const telegram=telegramRoutes(app,sql,audit,undefined,syncAppointmentCrm,appointmentAccess,
  (account,visit,day,start)=>available(account,visit.biz,day,visit.staff,visit.service,visit.id,false,visit.branch).includes(start))
 if(!appointmentNotificationDispatcherStarted){
  // The shared durable scheduler dispatches work into provider queues; it never sends network requests itself.
  reconcileAppointmentReminderJobs(sql)
  const reminderChannels:AppointmentReminderChannel[]=['telegram','max','sms']
  const drainReminderJobs=()=>{
   for(const channel of reminderChannels){
    for(let count=0;count<50;count++){
     const job=claimAppointmentReminderJob(sql,channel)
     if(!job)break
     try{
      const snapshot=JSON.parse(job.payload) as {id:number;accountId:number;version:number;details:Record<string,unknown>}
      if(snapshot.id!==job.appointment_id||snapshot.accountId!==job.account_id||snapshot.version!==job.appointment_version)throw new Error('Invalid reminder snapshot')
      const visit={...snapshot.details,id:snapshot.id} as Visit
      const result=sql.transaction(()=>{
       // Fence stale workers before any provider outbox write. Completion is committed with enqueue.
       if(!ownsAppointmentReminderLease(sql,job))return 'lease_lost' as const
       const current=sql.prepare('SELECT version FROM appointments WHERE account=? AND id=?').get(job.account_id,job.appointment_id) as {version:number}|undefined
       if(!current||Number(current.version)!==job.appointment_version){
        finishAppointmentReminderJob(sql,job,'skipped')
        return 'stale' as const
       }
       const queued=channel==='telegram'
        ? telegram.queueReminder(job.account_id,visit,job.event,Date.now(),job.appointment_version)
        : channel==='max'
         ? queueMaxReminder(job.account_id,visit,job.event,job.appointment_version)
         : queueGreenSmsReminder(job.account_id,{id:visit.id,details:visit},job.event,job.appointment_version)
       const status=queued?'dispatched' as const:'skipped' as const
       if(!finishAppointmentReminderJob(sql,job,status))throw new Error('Reminder lease was lost before enqueue commit')
       return status
      }).immediate()
     }catch(error){
      retryAppointmentReminderJob(sql,job,error)
     }
    }
   }
  }
  const reminderTimer=setInterval(drainReminderJobs,5000)
  reminderTimer.unref?.()
  drainReminderJobs()
  const dispatcher=createAppointmentEventDispatcher(sql,async job=>{
   if(job.channel!=='slotgo_fanout')throw new Error('Unsupported appointment delivery channel')
   const event=JSON.parse(job.payload) as {
    eventId:string;eventType:string;accountId:number;appointmentId:number;appointmentVersion:number;source:string;
    previousState?:{id:number;details:Record<string,unknown>};currentState?:{id:number;details:Record<string,unknown>}
   }
   if(event.eventId!==job.event_id||!Number.isSafeInteger(event.accountId))throw new Error('Invalid appointment event payload')
   const snapshot=event.currentState||event.previousState
   if(!snapshot)return
   const account=event.accountId
   const visit={...snapshot.details,id:snapshot.id} as Visit
   const eventName=event.eventType==='appointment.created'?'created':event.eventType==='appointment.cancelled'?'cancelled':'changed'
   const owner=sql.prepare('SELECT company,biz FROM owners WHERE id=?').get(account) as {company:string;biz:number}|undefined
   const company=owner?.company||'SlotGo'
   const biz=Number(visit.biz)
   const items=catalog(account,Number.isSafeInteger(biz)?biz:(owner?.biz??0))
   const serviceName=items[Number(visit.service)]?.name||'услуга'
   const employeeName=team(account).find(person=>person.id===Number(visit.staff))?.name||''
   const branchName=branches(account).find(branch=>branch.id===Number(visit.branch??0))?.name||''
   const label=eventName==='created'?'запись создана':eventName==='cancelled'?'запись отменена':'запись изменена'
   const when=String(visit.day)+' в '+time(Number(visit.start))
   const clientConfirmation=eventName==='created'&&event.source==='public_web'?{
    account,phone:String(visit.phone||''),email:typeof snapshot.details.email==='string'?snapshot.details.email:null,consent:snapshot.details.emailConsent===true,
    appointmentId:visit.id,appointmentVersion:event.appointmentVersion,clientName:String(visit.name||''),companyName:company,serviceName,day:String(visit.day),time:time(Number(visit.start)),employeeName,
   }:undefined
   dispatchAppointmentNotification({
    source:event.source as import('./appointments/types').AppointmentSource,eventName,account,eventId:event.eventId,visit,when,
    clientConfirmation,
    greenSms:{
     eventKey:'appointment-'+visit.id+'-'+event.eventId,phone:String(visit.phone||''),
     message:company+': '+label+' на '+String(visit.day)+' в '+time(Number(visit.start))+'. Услуга: '+serviceName+'.',
     templateValues:{
      client_name:String(visit.name||''),service_name:serviceName,employee_name:employeeName,
      booking_date:String(visit.day),booking_time:time(Number(visit.start)),company_name:company,branch_name:branchName,
     },
    },
   },{
    notifyVk:(targetAccount,targetVisit,targetEvent)=>vk.notifyAppointment(targetAccount,targetVisit,targetEvent),
    queueMax:(account,visit,event)=>queueMaxAppointment(account,visit,event,false),
    notifyPush:(targetAccount,targetVisit)=>notifyNewAppointment(targetAccount,Number(targetVisit.staff),targetVisit.id,String(targetVisit.day),Number(targetVisit.start)),
    queueClientBookingConfirmation,
    cancelClientBookingConfirmation,
    queueGreenSms,
    enqueueNotification,
   })
  })
  const timer=setInterval(()=>{void dispatcher.drain()},1000)
  timer.unref?.()
  void dispatcher.drain()
  appointmentNotificationDispatcherStarted=true
 }
 app.get('/api/private/telegram-notifications',(_,res)=>{if(!hasOption(res.locals.id,'telegram')){sendApiError(res,403,'Telegram-бот не входит в ваш тариф.');return}res.json(telegram.getSettings(res.locals.id))})
 app.post('/api/private/telegram-notifications',(req,res)=>{
  if(!hasOption(res.locals.id,'telegram')){sendApiError(res,403,'Telegram-бот недоступен на платформе или не входит в ваш тариф.');return}
  const parsed=z.object({enabled:z.boolean(),confirmations:z.boolean(),reminders24h:z.boolean(),reminders2h:z.boolean()}).safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Проверьте настройки Telegram-уведомлений.');return}
  const settings=telegram.saveSettings(res.locals.id,parsed.data)
  audit('Изменены настройки Telegram-уведомлений','Организация № '+res.locals.id)
  res.json(settings)
 })
 app.get('/api/private/telegram-team',(_,res)=>{if(!hasOption(res.locals.id,'telegram')){sendApiError(res,403,'Telegram-бот не входит в ваш тариф.');return}res.json(telegram.getTeamSettings(res.locals.id,'owner'))})
 app.post('/api/private/telegram-team',(req,res)=>{
  if(!hasOption(res.locals.id,'telegram')){sendApiError(res,403,'Telegram-бот недоступен на платформе или не входит в ваш тариф.');return}
  const parsed=z.object({enabled:z.boolean()}).safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Проверьте настройки уведомлений владельца.');return}
  const settings=telegram.saveTeamSettings(res.locals.id,'owner',undefined,parsed.data.enabled)
  audit('Изменены Telegram-уведомления владельца','Организация № '+res.locals.id)
  res.json(settings)
 })
 app.post('/api/private/telegram-team/link',(_,res)=>{
  if(!hasOption(res.locals.id,'telegram')){sendApiError(res,403,'Telegram-бот недоступен на платформе или не входит в ваш тариф.');return}
  const link=telegram.issueTeamLink(res.locals.id,'owner')
  if(!link){sendApiError(res,503,'Telegram-бот не настроен или отключён. Обратитесь к администратору SlotGo.');return}
  res.json(link)
 })
 app.get('/api/private/billing',(_,res)=>{const id=res.locals.id;res.json({wallet:billingSummary(id),ledger:ledger(id),prorationEvents:prorationEvents(id)})})
 app.post('/api/private/plan',(req,res)=>{
  const parsed=z.object({plan:z.string().regex(/^[a-z0-9-]{1,50}$/),expectedCurrentPriceKop:z.number().int().nullable().optional(),expectedTargetPriceKop:z.number().int().optional(),expectedProrationKop:z.number().int().optional()}).safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Выберите доступный тариф.');return}
  const expectedQuote=parsed.data.expectedCurrentPriceKop!==undefined&&parsed.data.expectedTargetPriceKop!==undefined?{currentPriceKop:parsed.data.expectedCurrentPriceKop,targetPriceKop:parsed.data.expectedTargetPriceKop,prorationKop:parsed.data.expectedProrationKop}:undefined
  const result=changeOwnerPlan(res.locals.id,parsed.data.plan,Date.now(),expectedQuote)
  if(!result.ok){
   if(result.reason==='quote_changed'&&'currentPriceKop' in result&&'targetPriceKop' in result&&'prorationKop' in result){
    const currentPriceKop=result.currentPriceKop??null,targetPriceKop=result.targetPriceKop??0,prorationKop=result.prorationKop??0
    const current=currentPriceKop===null?'не установлена':(currentPriceKop/100).toFixed(2)+' ₽/мес.'
    const target=(targetPriceKop/100).toFixed(2)+' ₽/мес.'
    const amount=prorationKop>0?'К доплате за оставшийся период: '+(prorationKop/100).toFixed(2)+' ₽.':prorationKop<0?'К зачислению на внутренний баланс: '+(-prorationKop/100).toFixed(2)+' ₽.':'Перерасчёт за оставшийся период: 0,00 ₽.'
    res.status(409).json({error:'Стоимость тарифа изменилась после предварительного расчёта. Зафиксированная цена текущего сегмента: '+current+' Новая цена выбранного тарифа: '+target+' '+amount+' Обновите страницу и подтвердите переход ещё раз.',code:'QUOTE_CHANGED',billing:result.billing,currentPriceKop,targetPriceKop,prorationKop});return
   }
   if(result.reason==='insufficient_funds'&&'requiredKop' in result){sendApiError(res,409,'Недостаточно средств на балансе для пропорционального перерасчёта.',{requiredKop:result.requiredKop,balanceKop:result.balanceKop},'INSUFFICIENT_BALANCE');return}
   if(result.reason==='same_plan'){res.json({plan:assignedPlan(res.locals.id),billing:billingSummary(res.locals.id),prorationKop:0,chargedKop:0,creditedKop:0});return}
   if(result.reason==='employee_limit'&&'activeEmployees' in result){sendApiError(res,409,'Нельзя перейти на этот тариф: активно сотрудников '+result.activeEmployees+', лимит нового тарифа — '+result.limit+'. Сначала отправьте лишних сотрудников в архив.');return}
   if(result.reason==='branch_limit'&&'activeBranches' in result){sendApiError(res,409,'Нельзя перейти на этот тариф: активно филиалов '+result.activeBranches+', лимит нового тарифа — '+result.branchLimit+'. Сначала отправьте лишние филиалы в архив.');return}
   if(result.reason==='period_expired'){sendApiError(res,409,'Расчётный период уже завершён. Обновите страницу после выполнения очередного списания.');return}
   if(result.reason==='not_found'){sendApiError(res,404,'Не найдено.');return}
   sendApiError(res,400,'Выбранный тариф недоступен.');return
  }
  const charged=(result.chargedKop/100).toFixed(2),credited=(result.creditedKop/100).toFixed(2)
  audit('Владелец изменил тариф','№ '+res.locals.id+' · '+result.fromPlan.name+' → '+result.plan.name+' · доплата '+charged+' ₽ · кредит '+credited+' ₽')
  res.json({plan:assignedPlan(res.locals.id),billing:result.billing,prorationKop:result.prorationKop,chargedKop:result.chargedKop,creditedKop:result.creditedKop})
 })

 app.get('/api/private/me',(_,res)=>{
 const id=res.locals.id
 const owner=sql.prepare('SELECT email,owner,company,biz,yandex_login,yandex_first_name,yandex_last_name,yandex_sex,yandex_phone,yandex_avatar,yandex_email FROM owners WHERE id=?').get(id) as any
 if(!owner){sendApiError(res,401,'Требуется авторизация.');return}
 res.json({...owner,plan:assignedPlan(id),billing:billingSummary(id),team:team(id),branches:branches(id),catalog:catalog(id,owner.biz)})
 })
 app.get('/api/private/legal-details',(_,res)=>{
 const row=sql.prepare('SELECT details FROM organization_legal_details WHERE account=?').get(res.locals.id) as {details:string}|undefined
 res.json(row?JSON.parse(row.details):null)
})
app.post('/api/private/legal-details',(req,res)=>{
 const parsed=legalDetailsSchema.safeParse(req.body)
 if(!parsed.success){sendApiError(res,400,parsed.error.issues[0]?.message||'Проверьте юридические реквизиты.');return}
 const id=res.locals.id,details=parsed.data
 sql.prepare('INSERT INTO organization_legal_details(account,details,updated) VALUES(?,?,?) ON CONFLICT(account) DO UPDATE SET details=excluded.details,updated=excluded.updated').run(id,JSON.stringify(details),Date.now())
 audit('Обновлены юридические реквизиты организации','Организация № '+id+' · '+({ooo:'ООО',ip:'ИП',self_employed:'Самозанятый'}[details.legalType]))
 res.json(details)
})
app.post('/api/private/password',async(req,res)=>{
 const parsed=z.object({currentPassword:z.string().min(1).max(128),password:z.string().min(8).max(128)}).safeParse(req.body)
 if(!parsed.success){sendApiError(res,400,'Новый пароль должен содержать от 8 до 128 символов.');return}
 const id=res.locals.id
 const row=sql.prepare('SELECT salt,pass FROM owners WHERE id=?').get(id) as {salt:string,pass:Buffer}|undefined
 if(!row){sendApiError(res,401,'Требуется авторизация.');return}
 const current=await derive(parsed.data.currentPassword,row.salt,64) as Buffer
 if(current.length!==row.pass.length||!timingSafeEqual(current,row.pass)){sendApiError(res,400,'Текущий пароль указан неверно.');return}
 const salt=randomBytes(16).toString('hex')
 const pass=await derive(parsed.data.password,salt,64) as Buffer
 sql.transaction(()=>{
  sql.prepare('UPDATE owners SET salt=?,pass=? WHERE id=?').run(salt,pass,id)
  sql.prepare('DELETE FROM sessions WHERE account=? AND key<>?').run(id,res.locals.key)
 }).immediate()
 audit('Изменён пароль владельца','№ '+id)
 res.json({ok:true})
 })
 app.post('/api/private/team/:staff/password',async(req,res)=>{
 const staff=Number(req.params.staff),parsed=z.object({password:z.string().min(8).max(128)}).safeParse(req.body)
 if(!Number.isSafeInteger(staff)||staff<=0||!parsed.success){sendApiError(res,400,'Пароль должен содержать от 8 до 128 символов.');return}
 if(!team(res.locals.id).some(e=>e.id===staff&&e.active)){sendApiError(res,404,'Активный сотрудник не найден.');return}
 const row=sql.prepare('SELECT salt FROM staff_login WHERE account=? AND staff=?').get(res.locals.id,staff) as {salt:string|null}|undefined
 if(!row){sendApiError(res,409,'Сначала настройте сотруднику доступ в разделе «Доступ».');return}
 const salt=randomBytes(16).toString('hex')
 const pass=await derive(parsed.data.password,salt,64) as Buffer
 sql.prepare('UPDATE staff_login SET salt=?,pass=?,invite=NULL,until=NULL WHERE account=? AND staff=?').run(salt,pass,res.locals.id,staff)
 sql.prepare('DELETE FROM staff_session WHERE account=? AND staff=?').run(res.locals.id,staff)
 audit('Владелец изменил пароль сотрудника','№ '+res.locals.id+' / сотрудник '+staff)
 res.json({ok:true})
 })
 app.post('/api/private/profile',(req,res)=>{
 const parsed=z.object({owner:name,company:name}).safeParse(req.body)
 if(!parsed.success){sendApiError(res,400,'Укажите имя владельца и название организации.');return}
 const {owner,company}=parsed.data,id=res.locals.id
 sql.prepare('UPDATE owners SET owner=?,company=? WHERE id=?').run(owner,company,id)
 audit('Изменены данные организации','№ '+id)
 res.json({owner,company})
 })

 app.post('/api/private/delete-account',async(req,res)=>{
  if(res.locals.impersonation){sendApiError(res,403,'Удаление аккаунта недоступно в режиме имперсонации.');return}
  const parsed=z.object({password:z.string().min(1).max(128).optional(),proof:z.string().min(32).max(128).optional(),company:z.string().trim().min(1).max(60)}).refine(v=>!!v.password!==!!v.proof).safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Укажите точное название организации и подтвердите личность.');return}
  const id=res.locals.id
  const owner=sql.prepare('SELECT email,company,salt,pass FROM owners WHERE id=?').get(id) as {email:string,company:string,salt:string,pass:Buffer}|undefined
  if(!owner){sendApiError(res,401,'Требуется авторизация.');return}
  if(parsed.data.company!==owner.company){sendApiError(res,400,'Название организации не совпадает.');return}
  let yandexProof:{provider_id:string,account:number}|undefined
  if(parsed.data.proof){
   yandexProof=sql.prepare('SELECT provider_id,account FROM yandex_delete_grants WHERE token=? AND account=? AND expires>?').get(digest(parsed.data.proof),id,Date.now()) as {provider_id:string,account:number}|undefined
   if(!yandexProof||!sql.prepare("SELECT 1 FROM yandex_accounts WHERE provider_id=? AND role='owner' AND account=?").get(yandexProof.provider_id,id)){sendApiError(res,403,'Подтверждение Yandex ID недействительно или истекло. Повторите авторизацию.');return}
  }else{
   const candidate=await derive(parsed.data.password!,owner.salt,64) as Buffer
   if(candidate.length!==owner.pass.length||!timingSafeEqual(candidate,owner.pass)){sendApiError(res,400,'Пароль указан неверно.');return}
  }
  const avatarRows=sql.prepare('SELECT filename FROM staff_avatars WHERE account=?').all(id) as {filename:string}[]
  const tables=sql.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as {name:string}[]
  sql.transaction(()=>{
   if(yandexProof&&sql.prepare('DELETE FROM yandex_delete_grants WHERE token=? AND account=? AND expires>?').run(digest(parsed.data.proof!),id,Date.now()).changes!==1)throw new Error('yandex-delete-proof-consumed')
   if(tables.some(table=>table.name==='push_outbox')&&tables.some(table=>table.name==='push_subscriptions'))sql.prepare('DELETE FROM push_outbox WHERE subscription IN (SELECT id FROM push_subscriptions WHERE account=?)').run(id)
   // CRM history references client profiles; remove child events before parent cards.
   if(tables.some(table=>table.name==='client_events'))sql.prepare('DELETE FROM client_events WHERE account=?').run(id)
   for(const {name:table} of tables){
    const columns=sql.prepare('PRAGMA table_info("'+table.replace(/"/g,'""')+'")').all() as {name:string}[]
    if(columns.some(column=>column.name==='account'))sql.prepare('DELETE FROM "'+table.replace(/"/g,'""')+'" WHERE account=?').run(id)
   }
   sql.prepare('DELETE FROM owners WHERE id=?').run(id)
  }).immediate()
  for(const item of avatarRows){
   const filename=path.basename(item.filename)
   if(filename===item.filename)await fs.unlink(path.join(avatarDir,filename)).catch(()=>{})
  }
  audit('Владелец удалил аккаунт',`Организация № ${id} · ${owner.company} · ${owner.email}`)
  res.json({ok:true})
 })

 app.post('/api/private/logout',(_,res)=>{
 if(res.locals.impersonation){
  sql.prepare('DELETE FROM sessions WHERE key=?').run(res.locals.key)
  sql.prepare('UPDATE admin_impersonations SET ended=? WHERE session_key=? AND ended IS NULL').run(Date.now(),res.locals.key)
  audit('Завершена имперсонация',`Владелец вышел из кабинета · Организация № ${res.locals.id}`)
 }else sql.prepare('DELETE FROM sessions WHERE key=?').run(res.locals.key)
 res.json(true)
 })
 workspace(app,team,visits,catalog,id=>!!access(id).blocked,telegram)
 app.get('/api/private/page',(_,res)=>res.json(page(res.locals.id)))
  app.get('/api/private/marketing/promo-visibility',(_,res)=>res.json({promoEnabled:page(res.locals.id).promoEnabled}))
  app.put('/api/private/marketing/promo-visibility',(req,res)=>{
   const parsed=z.object({promoEnabled:z.boolean()}).strict().safeParse(req.body)
   if(!parsed.success){sendApiError(res,400,'Укажите, нужно ли показывать промокоды на странице записи.');return}
   const id=res.locals.id
   page(id)
   sql.prepare('UPDATE booking_pages SET promo_enabled=? WHERE account=?').run(Number(parsed.data.promoEnabled),id)
   res.json({promoEnabled:parsed.data.promoEnabled})
  })
 app.get('/api/private/page/check',(req,res)=>{
 const slug=req.query.slug
 if(typeof slug!=='string'||!/^[a-z0-9-]{3,40}$/.test(slug)){res.json({available:false,reason:'invalid'});return}
 const id=res.locals.id
 const row=sql.prepare('SELECT 1 FROM booking_pages WHERE slug=? AND account<>? UNION ALL SELECT 1 FROM booking_page_aliases WHERE slug=? AND account<>? LIMIT 1').get(slug,id,slug,id)
 res.json({available:!row})
 })
 app.put('/api/private/page',(req,res)=>{
 const id=res.locals.id
 if(!assignedPlan(id).online||!hasOption(id,'calendar')){sendApiError(res,403,'Онлайн-запись и календарь не входят в тариф.');return}
 const slug=req.body?.slug
 if(typeof slug!=='string'||!/^[a-z0-9-]{3,40}$/.test(slug)){sendApiError(res,400,'Ссылка должна содержать 3–40 символов: a-z, 0-9, дефис.');return}
 try{
  const current=sql.prepare('SELECT slug FROM booking_pages WHERE account=?').get(id) as {slug:string}|undefined
  const collision=sql.prepare('SELECT 1 FROM booking_pages WHERE slug=? AND account<>? UNION ALL SELECT 1 FROM booking_page_aliases WHERE slug=? AND account<>? LIMIT 1').get(slug,id,slug,id)
  if(collision){sendApiError(res,409,'Этот адрес уже занят. Выберите другой.');return}
  sql.transaction(()=>{
   if(current&&current.slug!==slug)sql.prepare('INSERT OR IGNORE INTO booking_page_aliases(slug,account) VALUES(?,?)').run(current.slug,id)
   sql.prepare('UPDATE booking_pages SET slug=? WHERE account=?').run(slug,id)
   sql.prepare('DELETE FROM booking_page_aliases WHERE slug=? AND account=?').run(slug,id)
  }).immediate()
  audit('Изменён адрес онлайн-записи','№ '+id)
  res.json(page(id))
 }catch(e:any){
  if(e.message?.includes('UNIQUE')){sendApiError(res,409,'Этот адрес уже занят. Выберите другой.');return}
  throw e
 }
 })
 app.post('/api/private/page',(req,res)=>{
 if(typeof req.body?.enabled!=='boolean'){sendApiError(res,400,'Некорректный запрос.');return}
 const id=res.locals.id
 if(!assignedPlan(id).online||!hasOption(id,'calendar')){sendApiError(res,403,'Онлайн-запись и календарь не входят в тариф.');return}
 if(access(id).paused){sendApiError(res,403,'Запись приостановлена администратором.');return}
 page(id)
 sql.prepare('UPDATE booking_pages SET enabled=? WHERE account=?').run(+req.body.enabled,id)
 res.json(page(id))
 })
 app.get('/api/private/visits',(_,res)=>{if(!hasOption(res.locals.id,'calendar')){sendApiError(res,403,'Календарь и расписания не входят в тариф.');return}res.json(visits(res.locals.id))})
 app.get('/api/private/calendar',(_,res)=>{if(!hasOption(res.locals.id,'calendar')){sendApiError(res,403,'Календарь и расписания не входят в тариф.');return}res.json({rows:visits(res.locals.id),items:catalog(res.locals.id,res.locals.biz)})})
 app.post(['/api/private/services','/api/admin/org/:account/services'],(req,res)=>{
 const {id,biz}=res.locals
 if(!res.locals.adminKey&&!hasOption(id,'services')){sendApiError(res,403,'Каталог услуг не входит в тариф.');return}
 if(req.body?.prices!==undefined){
  const batch=priceBatch.safeParse(req.body)
  if(!batch.success){sendApiError(res,400,'Проверьте цены и длительность услуг.');return}
  const changes=batch.data.prices
  const result=sql.transaction(()=>{
   const items=catalog(id,biz)
   if(new Set(changes.map(c=>c.id)).size!==changes.length||changes.some(c=>!items[c.id]?.active||items[c.id].retired))return null
   for(const c of changes){
    const old=items[c.id]
    if(old.minutes===c.minutes&&old.price===c.price)continue
    items.push({...old,id:items.length,family:old.family??old.id,minutes:c.minutes,price:c.price})
    old.active=false;old.retired=true
   }
   storeCatalog(id,items,!!res.locals.adminKey)
   if(res.locals.adminKey)audit('Обновлён прайс организации','№ '+id+' · Пакетное изменение цен и длительности ('+changes.length+' услуг)')
   return items
  }).immediate()
  if(!result){sendApiError(res,409,'Прайс изменился. Ничего не сохранено. Обновите список и повторите правки.');return}
  res.json(result);return
 }
 const items=catalog(id,biz),parsed=serviceSchema.safeParse(req.body)
 if(!parsed.success){sendApiError(res,400,'Проверьте название, цену и длительность.');return}
 const u=parsed.data,old=items[u.id]
 if(!hasOption(id,'branches')&&u.branchIds?.some(key=>key!==0)){sendApiError(res,403,'Назначение услуг нескольким филиалам не входит в тариф.');return}
 const locations=branches(id)
 if(u.branchIds?.some(key=>!locations.some(b=>b.id===key&&(b.active||old?.branchIds?.includes(key))))){
  sendApiError(res,400,'Выберите филиалы своей организации.');return
 }
 const employees=team(id)
 if(u.staffIds?.some(staff=>!employees.some(e=>e.id===staff&&(e.active||old?.staffIds?.includes(staff))))){sendApiError(res,400,'Выберите сотрудников из своей команды.');return}
 if(u.id!==-1&&(!old||old.retired)){sendApiError(res,409,'Услуга уже изменена. Войдите заново для обновления списка.');return}
 if(u.active&&items.some(s=>s.active&&s.id!==u.id&&s.name.toLowerCase()===u.name.toLowerCase()&&
  (!s.branchIds||!u.branchIds||s.branchIds.some(key=>u.branchIds!.includes(key))))){
  sendApiError(res,409,'В одном из выбранных филиалов уже есть услуга с таким названием.');return
 }
 const family=old?.family??old?.id??items.length
 for(const item of items)if((item.family??item.id)===family){item.staffIds=u.staffIds;item.branchIds=u.branchIds}
 if(old&&old.name===u.name&&old.price===u.price&&old.minutes===u.minutes)old.active=u.active
 else{
 // Previous visits keep their original service ID and terms.
 if(old){old.retired=true;old.active=false}
 items.push({...u,id:items.length,family})
 }
 storeCatalog(id,items,!!res.locals.adminKey)
 if(res.locals.adminKey)audit(u.id===-1?'Добавлена услуга администратором':'Изменена услуга администратором','№ '+id+' · '+u.name+' · '+u.price+' ₽ · '+u.minutes+' мин. · '+(u.active?'Активна':'Скрыта'))
 res.json(items)
 })
 app.post(['/api/private/team','/api/admin/org/:account/team'],(req,res)=>{
 const id=res.locals.id,p=member.safeParse(req.body)
 if(!p.success){sendApiError(res,400,'Проверьте имя, должность и график.');return}
 const result=sql.transaction(()=>{
  const previous=team(id).find(e=>e.id===p.data.id)
  const branch=req.body.branch??previous?.branch??0
  if(!branches(id).some(b=>b.id===branch&&(!p.data.active||b.active)))return {status:400 as const,message:'Выберите действующий филиал.'}
  const schedule=p.data.schedule
  const u=schedule?{...p.data,days:schedule.map(s=>s.day),from:Math.min(...schedule.map(s=>s.from)),to:Math.max(...schedule.map(s=>s.to)),branch}:{...p.data,branch}
  if(!hasOption(id,'branches')&&branch!==0&&branch!==previous?.branch)return {status:403 as const,message:'Несколько филиалов не входят в тариф.'}
  const {limit}=assignedPlan(id)
  if(limit&&u.active){
   const active=team(id).filter(e=>e.active)
   if(!active.some(e=>e.id===u.id)&&active.length>=limit)return {status:409 as const,message:'Достигнут лимит активных сотрудников по тарифу: '+limit+'.'}
  }
  if(u.id){
   if(!previous)return {status:404 as const,message:'Сотрудник не найден.'}
   if(!Number.isSafeInteger(u.version)||u.version!==previous.version)return {status:409 as const,code:'EMPLOYEE_VERSION_CONFLICT',message:'Данные сотрудника были изменены в другом окне или на другом устройстве. Обновите карточку и повторите изменения.'}
   const items=catalog(id,res.locals.biz)
   if(!previous.active&&u.active){
    const incompatible=items.filter(service=>service.active&&service.staffIds?.includes(u.id)&&service.branchIds&&!service.branchIds.includes(branch))
    if(incompatible.length)return {status:409 as const,message:'Нельзя восстановить сотрудника в выбранном филиале: назначенные услуги недоступны в нём ('+incompatible.map(service=>service.name).join(', ')+'). Выберите другой филиал или измените назначения услуг.'}
   }
   if(previous.branch!==branch&&visits(id).some(r=>r.staff===u.id&&(r.day>today()||r.day===today()&&r.start+items[r.service].minutes>minute())))return {status:409 as const,message:'Перед переводом в другой филиал перенесите предстоящие записи.'}
   const upcomingVisits=visits(id).filter(r=>r.staff===u.id&&(r.day>today()||r.day===today()&&r.start+items[r.service].minutes>minute()))
   if(!u.active&&upcomingVisits.length)return {status:409 as const,message:'Нельзя архивировать сотрудника: у него есть '+upcomingVisits.length+' будущих записей. Перенесите или отмените их в календаре.'}
   if(upcomingVisits.some(r=>!working(u,r.day,r.start,items[r.service].minutes)))return {status:409 as const,message:'Есть записи вне нового графика. Сначала перенесите или отмените их в календаре.'}
   const {version:expectedVersion,...profile}=u
   const updated=sql.prepare('UPDATE members SET profile=?,version=version+1 WHERE account=? AND id=? AND version=?').run(JSON.stringify(profile),id,u.id,expectedVersion)
   if(updated.changes!==1)return {status:409 as const,code:'EMPLOYEE_VERSION_CONFLICT',message:'Данные сотрудника были изменены в другом окне или на другом устройстве. Обновите карточку и повторите изменения.'}
   if(!u.active)revoke(u.id)
  }else{
   const profile={...u};delete profile.version
   sql.prepare('INSERT INTO members(account,profile,version) VALUES(?,?,1)').run(id,JSON.stringify(profile))
  }
  return {status:200 as const,u}
 }).immediate()
 if(result.status!==200){if('code' in result)res.status(result.status).json({code:result.code,message:result.message});else res.status(result.status).send(result.message);return}
 if(res.locals.adminKey)audit('Изменена команда организации','№ '+id+' · '+result.u.name+' · '+result.u.role+' · Филиал '+result.u.branch+' · '+(result.u.active?'Активен':'В архиве'))
 res.json(team(id))
 })
 app.post('/api/private/visits',(req,res)=>{
  const {id,biz}=res.locals
  if(!hasOption(id,'calendar')){sendApiError(res,403,'Календарь и расписания не входят в тариф.');return}
  const parsed=booking.safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Некорректный запрос.');return}
  const {cancel,version,...input}=parsed.data
   if(input.id&&!version){sendApiError(res,409,'Обновите запись перед изменением.',undefined,'APPOINTMENT_VERSION_CONFLICT');return}
  if(cancel&&!input.id){sendApiError(res,400,'Некорректный номер записи.');return}
  const phone=normalizePhone(input.phone)
  if(!cancel&&!phone){sendApiError(res,400,'Укажите корректный номер телефона.');return}
  if(phone)input.phone=phone
  const employee=team(id).find(e=>e.id===input.staff)
  const details={...input,branch:employee?.branch??0}
  const operationService=new AppointmentService(sql,{access:appointmentAccess,dispatchNotifications:true,
   isAvailable:({previous:old,details:next})=>{
    const candidate={...(old?.details||{}),...next} as Visit
    if(!serviceIsValid(candidate,id,biz)||!normalizePhone(candidate.phone))return false
    return available(id,biz,candidate.day,candidate.staff,candidate.service,old?.id,
      !!old&&old.details.service===candidate.service,candidate.branch??0).includes(candidate.start)
   },
   syncCrm:syncAppointmentCrm,
   syncReminders:({operation,previous:old,current})=>{
    const snapshot=operation==='cancel'?old:current
    if(snapshot){const item={...snapshot.details,id:snapshot.id} as Visit;const event=operation==='cancel'?'cancelled':operation==='create'?'created':'changed';telegram.notifyAppointment(id,item,event);telegram.notifyTeamAppointment(id,item,event)}
   },
  })
  const operationKey=req.get('Idempotency-Key')||'owner-visit:'+randomBytes(18).toString('hex')
  const context={accountId:id,source:'owner' as const,actor:{role:'owner' as const,actorId:id},
   requestId:operationKey,idempotencyKey:operationKey,...(details.id?{expectedVersion:version}:{})}
  const result=cancel&&details.id
   ? operationService.cancelAppointment(context,details.id)
   : details.id
    ? operationService.updateAppointment(context,details.id,details as unknown as Record<string,unknown>)
    : operationService.createAppointment(context,details as unknown as Record<string,unknown>)
  if(!result.ok){sendApiError(res,409,result.error.message,undefined,result.error.code);return}
  const visit={...result.data.details,id:result.data.id,version:result.data.version} as Visit
  void telegram.drain()
  res.json(visit)
 })
app.put('/api/private/visits/:id/status',(req,res)=>{
  const account=res.locals.id,appointmentId=Number(req.params.id)
  if(!hasOption(account,'calendar')||!hasOption(account,'crm')){sendApiError(res,403,'Управление посещениями доступно при включённой CRM и календаре.');return}
  const parsed=z.object({status:z.enum(['arrived','no_show','completed']),version:z.number().int().positive().optional()}).safeParse(req.body)
  if(!Number.isSafeInteger(appointmentId)||appointmentId<=0||!parsed.success){sendApiError(res,400,'Проверьте запись и статус посещения.');return}
  const target=parsed.data.status
  const current=appointmentService.getAppointment({accountId:account,source:'owner',actor:{role:'owner',actorId:account}},appointmentId)
   if(!current){sendApiError(res,404,'Запись не найдена.');return}
   const details=current.details
   const clientId=Number(details.clientId)
   if(!Number.isSafeInteger(clientId)||!sql.prepare('SELECT 1 FROM clients WHERE account=? AND id=?').get(account,clientId)){sendApiError(res,409,'Для записи не найдена карточка клиента.');return}
   const currentStatus=details.visitStatus as string|undefined
   if(!parsed.data.version||parsed.data.version!==current.version){sendApiError(res,409,'Запись изменена. Обновите карточку клиента.',undefined,'APPOINTMENT_VERSION_CONFLICT');return}
    if(currentStatus===target){res.json({ok:true,unchanged:true,visit:{...details,version:current.version}});return}
   if(currentStatus!==undefined&&!(currentStatus==='arrived'&&target==='completed')){sendApiError(res,409,'Это посещение уже завершено или отмечено как неявка.');return}
   const started=String(details.day)<today()||(details.day===today()&&Number(details.start)<=minute())
   const service=catalog(account,res.locals.biz)[Number(details.service)]
   const ended=String(details.day)<today()||(details.day===today()&&Number(details.start)+(service?.minutes??30)<=minute())
   if(target==='arrived'&&!started){sendApiError(res,409,'Отметить приход можно не раньше времени записи.');return}
   if(target==='no_show'&&!ended){sendApiError(res,409,'Неявку можно отметить только после окончания времени записи.');return}
   if(target==='completed'&&currentStatus!=='arrived'){sendApiError(res,409,'Сначала отметьте, что клиент пришёл.');return}
   const now=Date.now(),updated={...details,visitStatus:target,visitStatusUpdatedAt:now}
   const operationService=new AppointmentService(sql,{access:appointmentAccess,
    syncCrm:({db})=>{
     if(target==='completed')awardCompletedVisit(account,clientId,appointmentId)
     const eventType=target==='arrived'?'visit_arrived':target==='no_show'?'visit_no_show':'visit_completed'
     db.prepare('INSERT INTO client_events(account,client_id,appointment_id,type,payload,created_at) VALUES(?,?,?,?,?,?)')
      .run(account,clientId,appointmentId,eventType,JSON.stringify({day:details.day,start:details.start,service:details.service,staff:details.staff,branch:details.branch??0}),now)
    },
   })
   const result=operationService.updateAppointment({
    accountId:account,source:'owner',actor:{role:'owner',actorId:account},
    requestId:'visit-status:'+appointmentId+':'+current.version+':'+target,
    idempotencyKey:'visit-status:'+appointmentId+':'+current.version+':'+target,
    expectedVersion:parsed.data.version,
   },appointmentId,{visitStatus:target,visitStatusUpdatedAt:now})
   if(!result.ok){sendApiError(res,409,result.error.message,undefined,result.error.code);return}
   const updatedDetails={...result.data.details,version:result.data.version}
  res.json({ok:true,unchanged:false,visit:updatedDetails})
 })

}
