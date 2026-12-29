import type {Express} from 'express'
import { sendApiError, sendApiErrorResponse } from './api-error'
import fs from 'node:fs/promises'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {avatarDir,publicSite} from './config'
import {z} from 'zod'
import {randomBytes,createHash,scrypt,timingSafeEqual} from 'node:crypto'
import {promisify} from 'node:util'
import {sql} from './storage'
import {shift,type Service} from '../shared/model'
import type {Visit} from '../shared/schema'
import type {Employee,Branch,LoadRow} from '../shared/team'
import {requestRecovery,resetPassword} from './recovery'
import {audit} from './admin'
import {hasOption,optionLimit} from './plans'
import {sendStaffInvitationMail} from './mail'
import type {TelegramTeamService} from './telegram'

sql.exec(`CREATE TABLE IF NOT EXISTS staff_avatars(account INTEGER NOT NULL,staff INTEGER NOT NULL,filename TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(account,staff));
 CREATE TABLE IF NOT EXISTS branches(account INTEGER, id INTEGER, name TEXT, address TEXT, active INTEGER, PRIMARY KEY(account,id));
 CREATE TABLE IF NOT EXISTS staff_login(staff INTEGER PRIMARY KEY, account INTEGER, email TEXT UNIQUE, invite TEXT, until INTEGER, salt TEXT, pass BLOB, email_verified INTEGER NOT NULL DEFAULT 1);
 CREATE TABLE IF NOT EXISTS staff_session(key TEXT PRIMARY KEY, account INTEGER, staff INTEGER, expires INTEGER);
 CREATE TABLE IF NOT EXISTS marketing_campaigns(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,name TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,UNIQUE(account,name))`)
const staffLoginColumns=sql.prepare('PRAGMA table_info(staff_login)').all() as {name:string}[]
if(!staffLoginColumns.some(c=>c.name==='email_verified'))sql.exec('ALTER TABLE staff_login ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 1')
const hash=(v:string)=>createHash('sha256').update(v).digest('hex')
const derive=promisify(scrypt)
const email=z.string().trim().toLowerCase().email().max(200)
const staffId=z.number().int().positive()
export function avatar(id:number,staff:number):string|null{
 const row=sql.prepare('SELECT filename FROM staff_avatars WHERE account=? AND staff=?').get(id,staff) as {filename:string}|undefined
 return row?'/avatars/'+row.filename:null
}
async function saveAvatar(account:number,staff:number,data:unknown){
 if(typeof data!=='string'||data.length>4_200_000)throw Object.assign(new Error('Изображение должно быть не больше 3 МБ.'),{status:400})
 const match=/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(data)
 if(!match)throw Object.assign(new Error('Поддерживаются изображения PNG, JPEG и WebP.'),{status:400})
 const bytes=Buffer.from(match[2],'base64')
 if(bytes.length>3*1024*1024)throw Object.assign(new Error('Изображение должно быть не больше 3 МБ.'),{status:400})
 const ext=match[1]==='jpeg'?'jpg':match[1]
 const valid=ext==='png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):ext==='jpg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP'
 if(!valid)throw Object.assign(new Error('Файл не является корректным изображением.'),{status:400})
 await fs.mkdir(avatarDir,{recursive:true})
 const filename=account+'-'+staff+'-'+randomUUID()+'.'+ext
 await fs.writeFile(path.join(avatarDir,filename),bytes,{flag:'wx',mode:0o644})
 const old=sql.prepare('SELECT filename FROM staff_avatars WHERE account=? AND staff=?').get(account,staff) as {filename:string}|undefined
 sql.prepare('INSERT INTO staff_avatars(account,staff,filename,updated) VALUES(?,?,?,?) ON CONFLICT(account,staff) DO UPDATE SET filename=excluded.filename,updated=excluded.updated').run(account,staff,filename,Date.now())
 if(old)await fs.unlink(path.join(avatarDir,old.filename)).catch(()=>{})
 return '/avatars/'+filename
}
export function branches(id:number):Branch[]{
 const rows=sql.prepare('SELECT id,name,address,active FROM branches WHERE account=? ORDER BY id').all(id) as Branch[]
 if(!rows.some(b=>b.id===0))rows.unshift({id:0,name:'Основной филиал',address:'',active:true})
 return rows.map(b=>({...b,active:!!b.active}))
}
export function revoke(staff:number){
 sql.prepare('DELETE FROM staff_session WHERE staff=?').run(staff)
 sql.prepare('DELETE FROM staff_login WHERE staff=?').run(staff)
}
type StaffLogin={account:number,staff:number,email:string,invite:string,until:number,salt:string,pass:Buffer,email_verified:number}
export function workspace(app:Express,team:(id:number)=>Employee[],visits:(id:number)=>Visit[],catalog:(id:number,biz:number)=>Service[],blocked:(id:number)=>boolean,telegram:TelegramTeamService){
 const directory=(id:number)=>sql.prepare('SELECT staff,email,pass IS NOT NULL AS ready,until FROM staff_login WHERE account=?').all(id)
 app.get('/api/private/directory',(_,res)=>res.json(directory(res.locals.id)))
 app.post('/api/private/team/:staff/avatar',async(req,res)=>{
  const staff=Number(req.params.staff),id=res.locals.id
  if(!Number.isSafeInteger(staff)||!team(id).some(e=>e.id===staff)){sendApiError(res,404,'Не найдено.');return}
  res.json({avatar:await saveAvatar(id,staff,req.body?.image)})
 })
 app.post('/api/private/branches',(req,res)=>{
  const {id}=res.locals
  if(!hasOption(id,'branches')){sendApiError(res,403,'Управление несколькими филиалами не входит в тариф.');return}
  const p=z.object({id:z.number().int().min(-1),name:z.string().trim().min(1).max(60),address:z.string().trim().max(150),active:z.boolean()}).safeParse(req.body)
  if(!p.success){sendApiError(res,400,'Проверьте название и адрес.');return}
  const b=p.data,list=branches(id)
  if(b.id!==-1&&!list.some(x=>x.id===b.id)||list.some(x=>x.id!==b.id&&x.name.toLowerCase()===b.name.toLowerCase())){sendApiError(res,409,'Проверьте филиал и уникальность названия.');return}
  if(!b.active&&(b.id<=0||team(id).some(e=>e.active&&(e.branch??0)===b.id))){sendApiError(res,409,'Сначала переведите активных сотрудников и посты. Основной филиал нельзя архивировать.');return}
  const wasActive=list.some(item=>item.id===b.id&&item.active)
  const branchLimit=optionLimit(id,'branches'),activeBranches=list.filter(item=>item.active).length
  if(b.active&&!wasActive&&branchLimit>0&&activeBranches>=branchLimit){sendApiError(res,409,'Достигнут лимит филиалов по тарифу: '+activeBranches+' из '+branchLimit+'. Архивируйте другой филиал или измените тариф.');return}
  const key=b.id===-1?list[list.length-1].id+1:b.id
  sql.prepare('INSERT OR REPLACE INTO branches VALUES(?,?,?,?,?)').run(id,key,b.name,b.address,+b.active)
  res.json(branches(id))
 })
 app.get('/api/private/load',(req,res)=>{
  if(!hasOption(res.locals.id,'reports')){sendApiError(res,403,'Отчёты по загрузке команды не входят в тариф.');return}
  const dates=z.object({from:z.string().date(),to:z.string().date()}).safeParse(req.query)
  if(!dates.success){sendApiError(res,400,'Проверьте даты.');return}
  const {from,to}=dates.data,{id,biz}=res.locals
  if(to<from||Date.parse(to)-Date.parse(from)>365*86400000){sendApiError(res,400,'Выберите период от 1 до 366 дней.');return}
  const rows:LoadRow[]=[],people=team(id),items=catalog(id,biz)
  const days=Array(7).fill(0)
  for(let d=from;d<=to;d=shift(d,1)){days[(new Date(d).getUTCDay()+6)%7]++;if(d===to)break}
  const selected=visits(id).filter(v=>v.day>=from&&v.day<=to)
  for(const e of people){
   const appointments=selected.filter(v=>v.staff===e.id)
   const current=e.branch??0
   const keys=new Set(appointments.map(v=>v.branch??0))
   if(e.active)keys.add(current)
   for(const branch of Array.from(keys)){
    const list=appointments.filter(v=>(v.branch??0)===branch)
    rows.push({staff:e.id,name:e.name,branch,count:list.length,
     minutes:list.reduce((n,v)=>n+items[v.service].minutes,0),
     amount:list.reduce((n,v)=>n+items[v.service].price,0),
     capacity:e.active&&branch===current?days.reduce((n,k,i)=>n+(e.days.includes(i)?k*(e.to-e.from):0),0):0})
   }
  }
  res.json(rows)
 })
 app.get('/api/private/report',(req,res)=>{
  const id=res.locals.id
  if(!hasOption(id,'reports')){sendApiError(res,403,'Подробные отчёты не входят в тариф.');return}
  const parsed=z.object({
   from:z.string().date(),to:z.string().date(),
   branch:z.coerce.number().int().min(-1).optional().default(-1),
   staff:z.coerce.number().int().positive().optional(),
   service:z.coerce.number().int().nonnegative().optional()
  }).safeParse(req.query)
  if(!parsed.success){sendApiError(res,400,'Проверьте параметры отчёта.');return}
  const {from,to,branch,staff,service}=parsed.data
  if(to<from||Date.parse(to)-Date.parse(from)>365*86400000){sendApiError(res,400,'Выберите период от 1 до 366 дней.');return}
  const biz=res.locals.biz,items=catalog(id,biz),people=team(id),locations=branches(id)
  const source=visits(id).filter(v=>v.day>=from&&v.day<=to&&
   (branch<0||(v.branch??0)===branch)&&
   (staff===undefined||v.staff===staff)&&
   (service===undefined||v.service===service))
  const daily=new Map<string,{day:string,count:number,minutes:number,amount:number}>()
  for(let day=from;day<=to;day=shift(day,1)){daily.set(day,{day,count:0,minutes:0,amount:0});if(day===to)break}
  const serviceMap=new Map<number,{service:number,name:string,count:number,minutes:number,amount:number}>()
  const staffMap=new Map<number,{staff:number,name:string,count:number,minutes:number,amount:number}>()
  const branchMap=new Map<number,{branch:number,name:string,count:number,minutes:number,amount:number}>()
  let totalMinutes=0,totalAmount=0
  const records=source.flatMap(v=>{
   const item=items[v.service],person=people.find(e=>e.id===v.staff)
   if(!item||!person)return []
   const minutes=item.minutes,amount=item.price,branchId=v.branch??person.branch??0
   const day=daily.get(v.day)!
   day.count++;day.minutes+=minutes;day.amount+=amount
   totalMinutes+=minutes;totalAmount+=amount
   const sv=serviceMap.get(v.service)||{service:v.service,name:item.name,count:0,minutes:0,amount:0}
   sv.count++;sv.minutes+=minutes;sv.amount+=amount;serviceMap.set(v.service,sv)
   const st=staffMap.get(v.staff)||{staff:v.staff,name:person.name,count:0,minutes:0,amount:0}
   st.count++;st.minutes+=minutes;st.amount+=amount;staffMap.set(v.staff,st)
   const location=locations.find(b=>b.id===branchId)
   const br=branchMap.get(branchId)||{branch:branchId,name:location?.name||'Филиал',count:0,minutes:0,amount:0}
   br.count++;br.minutes+=minutes;br.amount+=amount;branchMap.set(branchId,br)
   return [{id:v.id,day:v.day,start:v.start,service:item.name,staff:person.name,branch:location?.name||'Филиал',minutes,amount}]
  }).sort((a,b)=>a.day.localeCompare(b.day)||a.start-b.start||a.id-b.id)
  const totalCount=records.length
  res.json({
   period:{from,to},filters:{branch,staff:staff??null,service:service??null},
   totals:{count:totalCount,minutes:totalMinutes,amount:totalAmount,average:totalCount?Math.round(totalAmount/totalCount):0},
   daily:Array.from(daily.values()),
   services:Array.from(serviceMap.values()).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'ru')),
   staff:Array.from(staffMap.values()).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'ru')),
   branches:Array.from(branchMap.values()).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'ru')),
   records
  })
 })
 app.get('/api/private/qr-analytics',(req,res)=>{
  const id=res.locals.id
  if(!hasOption(id,'reports')){sendApiError(res,403,'Аналитика источников не входит в тариф.');return}
  const parsed=z.object({
   from:z.string().date(),to:z.string().date(),
   branch:z.coerce.number().int().min(-1).optional().default(-1),
   staff:z.coerce.number().int().positive().optional()
  }).safeParse(req.query)
  if(!parsed.success){sendApiError(res,400,'Проверьте параметры QR-аналитики.');return}
  const {from,to,branch,staff}=parsed.data
  if(to<from||Date.parse(to)-Date.parse(from)>365*86400000){sendApiError(res,400,'Выберите период от 1 до 366 дней.');return}
  // All booking-page reporting dates use the application's Moscow (UTC+3) calendar.
  const fromAt=Date.parse(from+'T00:00:00+03:00'),toAt=Date.parse(to+'T23:59:59.999+03:00')
  const rows=sql.prepare('SELECT event_type,source_type,source_id,branch,staff,occurred FROM qr_analytics_events WHERE account=? AND occurred BETWEEN ? AND ? ORDER BY occurred')
   .all(id,fromAt,toAt) as {event_type:string,source_type:string,source_id:number,branch:number|null,staff:number|null,occurred:number}[]
  const selected=rows.filter(row=>(branch<0||row.branch===branch)&&(staff===undefined||row.staff===staff))
  const daily=new Map<string,{day:string,scans:number,visits:number,starts:number,bookings:number}>()
  for(let day=from;day<=to;day=shift(day,1)){daily.set(day,{day,scans:0,visits:0,starts:0,bookings:0});if(day===to)break}
  const people=team(id),locations=branches(id)
  const sources=new Map<string,{sourceType:string,sourceId:number,label:string,scans:number,visits:number,starts:number,bookings:number}>()
  const totals={scans:0,visits:0,starts:0,bookings:0}
  for(const row of selected){
   const day=new Date(row.occurred+3*3600000).toISOString().slice(0,10),dailyRow=daily.get(day)
   if(row.event_type==='qr_open'){totals.scans++;if(dailyRow)dailyRow.scans++}
   if(row.event_type==='page_view'){totals.visits++;if(dailyRow)dailyRow.visits++}
   if(row.event_type==='booking_start'){totals.starts++;if(dailyRow)dailyRow.starts++}
   if(row.event_type==='booking_created'){totals.bookings++;if(dailyRow)dailyRow.bookings++}
   const key=row.source_type+':'+row.source_id
   let item=sources.get(key)
   if(!item){
    const label=row.source_type==='campaign'?((sql.prepare('SELECT name FROM marketing_campaigns WHERE account=? AND id=?').get(id,row.source_id) as {name:string}|undefined)?.name||'Кампания №'+row.source_id):
     row.source_type==='organization'?'Общий QR организации':
     row.source_type==='branch'?(locations.find(b=>b.id===row.source_id)?.name||'Филиал №'+row.source_id):
     row.source_type==='staff'?(people.find(p=>p.id===row.source_id)?.name||'Сотрудник №'+row.source_id):
     'Прямая ссылка'
    item={sourceType:row.source_type,sourceId:row.source_id,label,scans:0,visits:0,starts:0,bookings:0};sources.set(key,item)
   }
   if(row.event_type==='qr_open')item.scans++
   if(row.event_type==='page_view')item.visits++
   if(row.event_type==='booking_start')item.starts++
   if(row.event_type==='booking_created')item.bookings++
  }
  const rate=(value:number,total:number)=>total?Math.round(value/total*1000)/10:0
  res.json({
   period:{from,to},filters:{branch,staff:staff??null},
   totals:{...totals,visitToStartRate:rate(totals.starts,totals.visits),visitToBookingRate:rate(totals.bookings,totals.visits),startToBookingRate:rate(totals.bookings,totals.starts)},
   daily:Array.from(daily.values()),
   sources:Array.from(sources.values()).sort((a,b)=>b.visits-a.visits||b.bookings-a.bookings||a.label.localeCompare(b.label,'ru')).map(item=>({...item,conversion:rate(item.bookings,item.visits)}))
  })
 })


 app.get('/api/private/marketing-campaigns',(_req,res)=>{
  const account=res.locals.id
  if(!hasOption(account,'reports')||!hasOption(account,'crm')){sendApiError(res,403,'Управление кампаниями доступно при включённых CRM и отчётах.');return}
  const page=sql.prepare('SELECT slug FROM booking_pages WHERE account=? AND enabled=1').get(account) as {slug:string}|undefined
  const items=sql.prepare('SELECT id,name,active,created_at AS createdAt FROM marketing_campaigns WHERE account=? ORDER BY created_at DESC,id DESC').all(account)
  res.json({items,bookingSlug:page?.slug||null})
 })
 app.post('/api/private/marketing-campaigns', (req,res)=>{
  const account=res.locals.id
  if(!hasOption(account,'reports')||!hasOption(account,'crm')){sendApiError(res,403,'Управление кампаниями доступно при включённых CRM и отчётах.');return}
  const parsed=z.object({name:z.string().trim().min(1).max(80)}).strict().safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Название кампании должно содержать от 1 до 80 символов.');return}
  try{
   const created=Date.now(),result=sql.prepare('INSERT INTO marketing_campaigns(account,name,active,created_at) VALUES(?,?,1,?)').run(account,parsed.data.name,created)
   res.status(201).json({id:Number(result.lastInsertRowid),name:parsed.data.name,active:1,createdAt:created})
  }catch{sendApiError(res,409,'Кампания с таким названием уже существует.')}
 })
 app.post('/api/private/marketing-campaigns/:id/active',(req,res)=>{
  const account=res.locals.id,id=Number(req.params.id),active=req.body?.active
  if(!hasOption(account,'reports')||!hasOption(account,'crm')){sendApiError(res,403,'Управление кампаниями доступно при включённых CRM и отчётах.');return}
  if(!Number.isSafeInteger(id)||id<=0||typeof active!=='boolean'){sendApiError(res,400,'Проверьте кампанию и её статус.');return}
  const result=sql.prepare('UPDATE marketing_campaigns SET active=? WHERE account=? AND id=?').run(Number(active),account,id)
  if(!result.changes){sendApiError(res,404,'Не найдено.');return}
  res.json({ok:true,id,active})
 })

 app.get('/api/private/client-analytics',(req,res)=>{
  const account=res.locals.id
  if(!hasOption(account,'reports')||!hasOption(account,'crm')){sendApiError(res,403,'Аналитика клиентов доступна при включённых CRM и отчётах.');return}
  const parsed=z.object({
   from:z.string().date(),to:z.string().date(),
   branch:z.coerce.number().int().min(-1).optional().default(-1),
   staff:z.coerce.number().int().positive().optional(),
   lostAfterDays:z.coerce.number().int().min(30).max(365).optional().default(90)
  }).safeParse(req.query)
  if(!parsed.success){sendApiError(res,400,'Проверьте параметры аналитики.');return}
  const {from,to,branch,staff,lostAfterDays}=parsed.data
  if(to<from||Date.parse(to)-Date.parse(from)>365*86400000){sendApiError(res,400,'Выберите период от 1 до 366 дней.');return}
  const biz=res.locals.biz,items=catalog(account,biz),people=team(account),locations=branches(account)
  const clientRows=sql.prepare('SELECT id,name,phone,created_at AS createdAt FROM clients WHERE account=? ORDER BY id').all(account) as Array<{id:number,name:string,phone:string,createdAt:number}>
  const clientById=new Map(clientRows.map(client=>[client.id,client]))
  const appointmentRows=sql.prepare('SELECT id,details FROM appointments WHERE account=?').all(account) as Array<{id:number,details:string}>
  const allVisits=appointmentRows.flatMap(row=>{
   try{
    const d=JSON.parse(row.details),clientId=Number(d.clientId)
    if(!Number.isSafeInteger(clientId)||!clientById.has(clientId)||typeof d.day!=='string')return []
    const service=items[Number(d.service)],person=people.find(p=>p.id===Number(d.staff))
    const listPrice=service?.price??0,promoDiscount=Number.isSafeInteger(d.promo?.discountValue)?Math.max(0,Number(d.promo.discountValue)):0,personalPercent=Number.isFinite(Number(d.loyaltyDiscount?.discountPercent))?Math.max(0,Math.min(100,Number(d.loyaltyDiscount.discountPercent))):0
    const discount=Math.max(promoDiscount,Math.floor(listPrice*personalPercent/100))
    const amount=Number.isSafeInteger(d.finalPrice)&&d.finalPrice>=0?d.finalPrice:Math.max(0,listPrice-discount)
    return [{id:row.id,clientId,day:d.day as string,staff:Number(d.staff),branch:Number(d.branch??person?.branch??0),service:Number(d.service),status:String(d.visitStatus||'scheduled'),amount}]
   }catch{return []}
  })
  const inFilters=(v:typeof allVisits[number])=>(branch<0||v.branch===branch)&&(staff===undefined||v.staff===staff)
  const completed=allVisits.filter(v=>v.status==='completed')
  const period=completed.filter(v=>v.day>=from&&v.day<=to&&inFilters(v))
  const previousDays=Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000)+1
  const previousTo=new Date(Date.parse(from+'T00:00:00Z')-86400000).toISOString().slice(0,10)
  const previousFrom=new Date(Date.parse(previousTo+'T00:00:00Z')-(previousDays-1)*86400000).toISOString().slice(0,10)
  const previous=completed.filter(v=>v.day>=previousFrom&&v.day<=previousTo&&inFilters(v))
  const currentClients=new Set(period.map(v=>v.clientId)),previousClients=new Set(previous.map(v=>v.clientId))
  const returning=new Set(Array.from(currentClients).filter(id=>previousClients.has(id)))
  const counts=new Map<number,number>()
  for(const visit of period)counts.set(visit.clientId,(counts.get(visit.clientId)||0)+1)
  const repeatClients=Array.from(counts.values()).filter(count=>count>=2).length
  const repeatVisits=Array.from(counts.values()).reduce((sum,count)=>sum+Math.max(0,count-1),0)
  const totalAmount=period.reduce((sum,v)=>sum+v.amount,0)
  const lifetimeByClient=new Map<number,{visits:number,amount:number,lastVisit:string}>()
  for(const visit of completed.filter(inFilters)){
   const current=lifetimeByClient.get(visit.clientId)||{visits:0,amount:0,lastVisit:''}
   current.visits++;current.amount+=visit.amount
   if(visit.day>current.lastVisit)current.lastVisit=visit.day
   lifetimeByClient.set(visit.clientId,current)
  }
  const firstVisitByClient=new Map<number,string>()
  for(const visit of completed.filter(inFilters)){const first=firstVisitByClient.get(visit.clientId);if(!first||visit.day<first)firstVisitByClient.set(visit.clientId,visit.day)}
  const lifetimeTotal=Array.from(lifetimeByClient.values()).reduce((sum,v)=>sum+v.amount,0)
  const cutoff=new Date(Date.parse(to+'T00:00:00Z')-lostAfterDays*86400000).toISOString().slice(0,10)
  const lostAll=Array.from(lifetimeByClient.entries()).filter(([,v])=>v.lastVisit<=cutoff).map(([clientId,v])=>{
   const client=clientById.get(clientId)!
   const daysSince=Math.max(0,Math.floor((Date.parse(to+'T00:00:00Z')-Date.parse(v.lastVisit+'T00:00:00Z'))/86400000))
   return {clientId,name:client.name,phone:client.phone,lastVisit:v.lastVisit,daysSince,visits:v.visits,lifetimeValue:v.amount}
  }).sort((a,b)=>b.daysSince-a.daysSince||b.lifetimeValue-a.lifetimeValue)
  const lost=lostAll.slice(0,100)
  const employeeMap=new Map<number,{staff:number,name:string,completed:number,noShows:number,clients:Set<number>,repeatClients:Set<number>,amount:number}>()
  const relevant=allVisits.filter(v=>v.day>=from&&v.day<=to&&inFilters(v)&&(v.status==='completed'||v.status==='no_show'))
  for(const visit of relevant){
   const person=people.find(p=>p.id===visit.staff)
   if(!person)continue
   const row=employeeMap.get(visit.staff)||{staff:visit.staff,name:person.name,completed:0,noShows:0,clients:new Set<number>(),repeatClients:new Set<number>(),amount:0}
   if(visit.status==='completed'){row.completed++;row.amount+=visit.amount;row.clients.add(visit.clientId)}
   else row.noShows++
   employeeMap.set(visit.staff,row)
  }
  for(const row of Array.from(employeeMap.values())){
   const clientCounts=new Map<number,number>()
   for(const visit of period.filter(v=>v.staff===row.staff))clientCounts.set(visit.clientId,(clientCounts.get(visit.clientId)||0)+1)
   row.repeatClients=new Set(Array.from(clientCounts.entries()).filter(([,count])=>count>=2).map(([id])=>id))
  }
  const employees=Array.from(employeeMap.values()).map(row=>({staff:row.staff,name:row.name,completed:row.completed,noShows:row.noShows,noShowRate:row.completed+row.noShows?Math.round(row.noShows/(row.completed+row.noShows)*1000)/10:0,uniqueClients:row.clients.size,repeatClients:row.repeatClients.size,amount:row.amount,average:row.completed?Math.round(row.amount/row.completed):0})).sort((a,b)=>b.amount-a.amount||b.completed-a.completed)
  const sourceNames=(type:string,sourceId:number)=>{
   if(type==='campaign')return (sql.prepare('SELECT name FROM marketing_campaigns WHERE account=? AND id=?').get(account,sourceId) as {name:string}|undefined)?.name||'Кампания №'+sourceId
   if(type==='organization')return 'QR организации'
   if(type==='branch')return locations.find(item=>item.id===sourceId)?.name||'Филиал №'+sourceId
   if(type==='staff')return people.find(item=>item.id===sourceId)?.name||'Сотрудник №'+sourceId
   return type==='direct'?'Прямая ссылка':type+' · '+sourceId
  }
  const marketing=new Map<string,{sourceType:string,sourceId:number,name:string,views:number,starts:number,bookings:number,completed:number,amount:number}>()
  const getSource=(type:string,sourceId:number)=>{
   const key=type+':'+sourceId
   let row=marketing.get(key)
   if(!row){row={sourceType:type,sourceId,name:sourceNames(type,sourceId),views:0,starts:0,bookings:0,completed:0,amount:0};marketing.set(key,row)}
   return row
  }
  const fromAt=Date.parse(from+'T00:00:00+03:00'),toAt=Date.parse(to+'T23:59:59.999+03:00')
  const events=sql.prepare('SELECT event_type,source_type,source_id FROM qr_analytics_events WHERE account=? AND occurred BETWEEN ? AND ?').all(account,fromAt,toAt) as Array<{event_type:string,source_type:string,source_id:number}>
  for(const event of events){const row=getSource(event.source_type,event.source_id);if(event.event_type==='page_view')row.views++;if(event.event_type==='booking_start')row.starts++}
  const attribution=sql.prepare('SELECT appointment_id,source_type,source_id FROM qr_booking_attribution WHERE account=? AND created BETWEEN ? AND ?').all(account,fromAt,toAt) as Array<{appointment_id:number,source_type:string,source_id:number}>
  const byAppointment=new Map(allVisits.map(v=>[v.id,v]))
  for(const item of attribution){
   const row=getSource(item.source_type,item.source_id);row.bookings++
   const visit=byAppointment.get(item.appointment_id)
   if(visit?.status==='completed'&&inFilters(visit)){row.completed++;row.amount+=visit.amount}
  }
  const marketingRows=Array.from(marketing.values()).map(row=>({...row,bookingConversion:row.views?Math.round(row.bookings/row.views*1000)/10:0,completionRate:row.bookings?Math.round(row.completed/row.bookings*1000)/10:0})).sort((a,b)=>b.completed-a.completed||b.bookings-a.bookings)
  res.json({
   period:{from,to,previousFrom,previousTo,lostAfterDays},
   totals:{completedVisits:period.length,activeClients:currentClients.size,repeatClients,repeatVisits,repeatRate:currentClients.size?Math.round(repeatClients/currentClients.size*1000)/10:0,returningClients:returning.size,previousClients:previousClients.size,retentionRate:previousClients.size?Math.round(returning.size/previousClients.size*1000)/10:0,newClients:Array.from(currentClients).filter(id=>firstVisitByClient.get(id)!==undefined&&firstVisitByClient.get(id)!>=from&&firstVisitByClient.get(id)!<=to).length,amount:totalAmount,averageCheck:period.length?Math.round(totalAmount/period.length):0,lifetimeValueTotal:lifetimeTotal,lifetimeValueAverage:lifetimeByClient.size?Math.round(lifetimeTotal/lifetimeByClient.size):0,lostClients:lostAll.length},
   employees,lost,marketing:marketingRows
  })
 })

 app.post('/api/private/access',async(req,res)=>{
  const {id}=res.locals
  const p=z.discriminatedUnion('action',[z.object({action:z.literal('invite'),staff:staffId,email}),z.object({action:z.literal('revoke'),staff:staffId})]).safeParse(req.body)
  if(!p.success||!team(id).some(e=>e.active&&e.id===p.data.staff)){sendApiError(res,400,'Проверьте сотрудника и почту.');return}
  const u=p.data
  if(u.action==='revoke'){revoke(u.staff);res.json({list:directory(id)});return}
  if(sql.prepare('SELECT 1 FROM staff_login WHERE email=? AND staff<>?').get(u.email,u.staff)){sendApiError(res,409,'Этот адрес уже используется сотрудником.');return}
  const code=randomBytes(16).toString('hex')
  sql.transaction(()=>{
   revoke(u.staff)
   sql.prepare('INSERT INTO staff_login(account,staff,email,invite,until,email_verified) VALUES(?,?,?,?,?,0)').run(id,u.staff,u.email,hash(code),Date.now()+86400000)
  }).immediate()
  let mailSent=false
  try{
   const company=(sql.prepare('SELECT company FROM owners WHERE id=?').get(id) as {company:string}|undefined)?.company||'Организация'
   const employee=team(id).find(e=>e.id===u.staff)?.name||'сотрудник'
   await sendStaffInvitationMail(u.email,company,employee,code)
   mailSent=true
  }catch{audit('Не удалось отправить приглашение сотруднику','№ '+id+' / сотрудник '+u.staff)}
  res.json({list:directory(id),code,mailSent})
 })
 app.post('/api/staff/password/request',async(req,res)=>{
  const p=z.object({email}).safeParse(req.body)
  if(!p.success){sendApiError(res,400,'Укажите корректный адрес электронной почты.');return}
  const row=sql.prepare('SELECT account,staff,email FROM staff_login WHERE email=?').get(p.data.email) as {account:number,staff:number,email:string}|undefined
  if(row&&!blocked(row.account)&&team(row.account).some(e=>e.active&&e.id===row.staff))
   await requestRecovery(req,row.email,'staff',row.account,row.staff)
  res.json({ok:true})
 })
 app.post('/api/staff/password/reset',(req,res)=>resetPassword(req,res,'staff'))
 app.post('/api/staff/login',async(req,res)=>{
  const p=z.object({email,password:z.string().min(8).max(128),code:z.string().trim().max(64).optional()}).safeParse(req.body)
  if(!p.success){sendApiError(res,400,'Проверьте почту и пароль.');return}
  const u=p.data
  const read=()=>sql.prepare('SELECT * FROM staff_login WHERE email=?').get(u.email) as StaffLogin|undefined
  const before=read(),salt=before?.salt||randomBytes(16).toString('hex')
  const pass=await derive(u.password,salt,64) as Buffer
  const row=read()
  if(!row||!before||row.staff!==before.staff||blocked(row.account)||!team(row.account).some(e=>e.active&&e.id===row.staff)||
    (u.code?row.invite!==hash(u.code)||row.until<=Date.now():!row.pass||!row.email_verified||!timingSafeEqual(row.pass,pass))){
   audit('Неудачный вход сотрудника',hash(u.email).slice(0,16));sendApiError(res,401,'Неверные данные или доступ закрыт. Проверьте приглашение.');return
  }
  if(u.code)sql.prepare('UPDATE staff_login SET pass=?,salt=?,invite=NULL,until=NULL,email_verified=1 WHERE staff=?').run(pass,salt,row.staff)
  const token=randomBytes(32).toString('hex')
  sql.prepare('INSERT INTO staff_session VALUES(?,?,?,?)').run(hash(token),row.account,row.staff,Date.now()+12*3600000)
  audit('Вход сотрудника','№ '+row.account+' / сотрудник '+row.staff)
  res.json({token})
 })
 app.post('/api/staff/logout',(req,res)=>{sql.prepare('DELETE FROM staff_session WHERE key=?').run(hash(req.get('X-Slot')||''));res.json(true)})
 app.get('/api/staff/telegram',(req,res)=>{
  const user=sql.prepare('SELECT account,staff FROM staff_session WHERE key=? AND expires>?').get(hash(req.get('X-Slot')||''),Date.now()) as {account:number,staff:number}|undefined
  if(!user||blocked(user.account)||!team(user.account).some(e=>e.id===user.staff&&e.active)){sendApiError(res,401,'Доступ закрыт. Войдите заново.');return}
   if(!hasOption(user.account,'telegram')){sendApiError(res,403,'Telegram-бот не входит в ваш тариф.');return}
  res.json(telegram.getTeamSettings(user.account,'staff',user.staff))
 })
 app.post('/api/staff/telegram',(req,res)=>{
  const user=sql.prepare('SELECT account,staff FROM staff_session WHERE key=? AND expires>?').get(hash(req.get('X-Slot')||''),Date.now()) as {account:number,staff:number}|undefined
  const parsed=z.object({enabled:z.boolean()}).safeParse(req.body)
  if(!user||blocked(user.account)||!team(user.account).some(e=>e.id===user.staff&&e.active)){sendApiError(res,401,'Доступ закрыт. Войдите заново.');return}
   if(!hasOption(user.account,'telegram')){sendApiError(res,403,'Telegram-бот не входит в ваш тариф.');return}
  if(!parsed.success){sendApiError(res,400,'Проверьте настройки уведомлений.');return}
  res.json(telegram.saveTeamSettings(user.account,'staff',user.staff,parsed.data.enabled))
 })
 app.post('/api/staff/telegram/link',(req,res)=>{
  const user=sql.prepare('SELECT account,staff FROM staff_session WHERE key=? AND expires>?').get(hash(req.get('X-Slot')||''),Date.now()) as {account:number,staff:number}|undefined
  if(!user||blocked(user.account)||!team(user.account).some(e=>e.id===user.staff&&e.active)){sendApiError(res,401,'Доступ закрыт. Войдите заново.');return}
   if(!hasOption(user.account,'telegram')){sendApiError(res,403,'Telegram-бот не входит в ваш тариф.');return}
  const link=telegram.issueTeamLink(user.account,'staff',user.staff)
  if(!link){sendApiError(res,503,'Telegram-бот не настроен или отключён. Обратитесь к владельцу организации.');return}
  res.json(link)
 })
  app.post('/api/staff/avatar',async(req,res)=>{
  const user=sql.prepare('SELECT account,staff FROM staff_session WHERE key=? AND expires>?').get(hash(req.get('X-Slot')||''),Date.now()) as {account:number,staff:number}|undefined
  if(!user||blocked(user.account)||!team(user.account).some(e=>e.id===user.staff&&e.active)){sendApiError(res,401,'Требуется авторизация.');return}
  res.json({avatar:await saveAvatar(user.account,user.staff,req.body?.image)})
 })
app.get('/api/staff/agenda',(req,res)=>{
  const user=sql.prepare('SELECT account,staff,company,biz FROM staff_session JOIN owners ON owners.id=account WHERE key=? AND expires>?').get(hash(req.get('X-Slot')||''),Date.now()) as {account:number,staff:number,company:string,biz:number}|undefined
  const e=user&&team(user.account).find(x=>x.active&&x.id===user.staff)
  if(!user||!e||blocked(user.account)){sendApiError(res,401,'Доступ закрыт. Войдите заново.');return}
  if(!hasOption(user.account,'calendar')){sendApiError(res,403,'Календарь и расписания не входят в тариф.');return}
  const day=z.string().date().safeParse(req.query.day)
  if(!day.success){sendApiError(res,400,'Проверьте дату.');return}
  const items=catalog(user.account,user.biz),locations=branches(user.account)
  const rows=visits(user.account).filter(v=>v.staff===e.id&&v.day===day.data).sort((a,b)=>a.start-b.start).map(v=>({
   id:v.id,start:v.start,name:v.name,price:items[v.service].price,detail:v.detail,service:items[v.service].name,minutes:items[v.service].minutes,branch:locations.find(x=>x.id===(v.branch??0))?.name
  }))
  res.json({company:user.company,person:{...e,avatar:avatar(user.account,e.id)},location:locations.find(x=>x.id===(e.branch??0)),rows,features:{push:hasOption(user.account,'push'),telegram:hasOption(user.account,'telegram')}})
 })
 // Yandex ID OAuth: bind a stable Yandex account to an existing owner or invited staff login.
 sql.exec(`CREATE TABLE IF NOT EXISTS yandex_auth_states(state TEXT PRIMARY KEY,role TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS yandex_accounts(provider_id TEXT PRIMARY KEY,role TEXT NOT NULL,account INTEGER NOT NULL,staff INTEGER,email TEXT NOT NULL,linked INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS yandex_registration_grants(token TEXT PRIMARY KEY,provider_id TEXT NOT NULL,email TEXT NOT NULL,owner_name TEXT NOT NULL,expires INTEGER NOT NULL,profile_json TEXT NOT NULL DEFAULT '{}');
 CREATE TABLE IF NOT EXISTS yandex_delete_grants(token TEXT PRIMARY KEY,provider_id TEXT NOT NULL,account INTEGER NOT NULL,expires INTEGER NOT NULL);`)
 const grantColumns=sql.prepare('PRAGMA table_info(yandex_registration_grants)').all() as {name:string}[]
 if(!grantColumns.some(c=>c.name==='profile_json'))sql.exec("ALTER TABLE yandex_registration_grants ADD COLUMN profile_json TEXT NOT NULL DEFAULT '{}'")
 app.get('/api/auth/yandex/start',(req,res)=>{
  const role=req.query.role
  const clientId=process.env.YANDEX_CLIENT_ID||''
  const redirectUri=process.env.YANDEX_REDIRECT_URI||((process.env.SITE_URL||'').replace(/\/$/,'')+'/api/auth/yandex/callback')
  if(!clientId||!process.env.YANDEX_CLIENT_SECRET||!/^https:\/\//.test(redirectUri)){sendApiError(res,503,'Вход через Yandex ID ещё не настроен.');return}
  const intent=req.query.intent==='register'?'register':'login'
  if((role!=='owner'&&role!=='staff')||(intent==='register'&&role!=='owner')){sendApiError(res,400,'Некорректный запрос.');return}
  if(intent==='register'&&!publicSite.registration){sendApiError(res,403,'Регистрация новых организаций отключена.');return}
  const state=randomBytes(32).toString('hex')
  sql.prepare('DELETE FROM yandex_auth_states WHERE expires<=?').run(Date.now())
  sql.prepare('INSERT INTO yandex_auth_states(state,role,expires) VALUES(?,?,?)').run(state,intent==='register'?'owner:register':role,Date.now()+10*60_000)
  const url=new URL('https://oauth.yandex.ru/authorize')
  url.searchParams.set('response_type','code');url.searchParams.set('client_id',clientId)
  url.searchParams.set('redirect_uri',redirectUri);url.searchParams.set('state',state)
  url.searchParams.set('scope','login:info login:email login:avatar')
  res.redirect(302,url.toString())
 })
 app.post('/api/auth/yandex/delete/start',(req,res)=>{
   const session=sql.prepare('SELECT account FROM sessions WHERE key=? AND expires>?').get(hash(req.get('X-Slot')||''),Date.now()) as {account:number}|undefined
   if(!session){sendApiError(res,401,'Войдите в аккаунт заново.');return}
   const linked=sql.prepare("SELECT 1 FROM yandex_accounts WHERE role='owner' AND account=?").get(session.account)
   if(!linked){sendApiError(res,400,'Для этой организации не привязан Yandex ID.');return}
   const clientId=process.env.YANDEX_CLIENT_ID||'',clientSecret=process.env.YANDEX_CLIENT_SECRET||''
   const redirectUri=process.env.YANDEX_REDIRECT_URI||((process.env.SITE_URL||'').replace(/\/$/,'')+'/api/auth/yandex/callback')
   if(!clientId||!clientSecret||!/^https:\/\//.test(redirectUri)){sendApiError(res,503,'Вход через Yandex ID ещё не настроен.');return}
   const state=randomBytes(32).toString('hex')
   sql.prepare('DELETE FROM yandex_auth_states WHERE expires<=?').run(Date.now())
   sql.prepare('INSERT INTO yandex_auth_states(state,role,expires) VALUES(?,?,?)').run(state,'owner:delete:'+session.account,Date.now()+10*60_000)
   const url=new URL('https://oauth.yandex.ru/authorize')
   url.searchParams.set('response_type','code');url.searchParams.set('client_id',clientId)
   url.searchParams.set('redirect_uri',redirectUri);url.searchParams.set('state',state)
   url.searchParams.set('scope','login:info login:email login:avatar')
   res.json({url:url.toString()})
  })
  app.get('/api/auth/yandex/callback',async(req,res)=>{
  const fail=(reason:string)=>res.redirect(302,'/?yandex_error='+encodeURIComponent(reason))
  const state=typeof req.query.state==='string'?req.query.state:''
  const code=typeof req.query.code==='string'?req.query.code:''
  const saved=sql.prepare('SELECT role,expires FROM yandex_auth_states WHERE state=?').get(state) as {role:string,expires:number}|undefined
  sql.prepare('DELETE FROM yandex_auth_states WHERE state=?').run(state)
  if(!saved||saved.expires<Date.now()||!code){fail('state');return}
  try{
   const clientId=process.env.YANDEX_CLIENT_ID||'',clientSecret=process.env.YANDEX_CLIENT_SECRET||''
   const redirectUri=process.env.YANDEX_REDIRECT_URI||((process.env.SITE_URL||'').replace(/\/$/,'')+'/api/auth/yandex/callback')
   const tokenResponse=await fetch('https://oauth.yandex.ru/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',code,client_id:clientId,client_secret:clientSecret,redirect_uri:redirectUri})})
   if(!tokenResponse.ok){fail('token');return}
   const tokenData=await tokenResponse.json() as {access_token?:string}
   if(!tokenData.access_token){fail('token');return}
   const profileResponse=await fetch('https://login.yandex.ru/info?format=json',{headers:{Authorization:'OAuth '+tokenData.access_token}})
   if(!profileResponse.ok){fail('profile');return}
   const profile=await profileResponse.json() as {id?:string|number,login?:string,default_email?:string,emails?:string[],real_name?:string,first_name?:string,last_name?:string,sex?:string,default_phone?:{number?:string},default_avatar_id?:string,is_avatar_empty?:boolean}
   const providerId=String(profile.id||''),mail=(profile.default_email||'').trim().toLowerCase()
   const yandexProfile={login:profile.login||null,firstName:profile.first_name||null,lastName:profile.last_name||null,realName:profile.real_name||null,sex:profile.sex||null,phone:profile.default_phone?.number||null,avatar:profile.default_avatar_id&&!profile.is_avatar_empty?'https://avatars.yandex.net/get-yapic/'+encodeURIComponent(profile.default_avatar_id)+'/islands-200':null,email:mail}
   if(!providerId||!mail||!profile.emails?.some(v=>v.toLowerCase()===mail)){fail('email');return}
   const deleteIntent=/^owner:delete:(\d+)$/.exec(saved.role)
   if(deleteIntent){
    const account=Number(deleteIntent[1])
    const linked=sql.prepare("SELECT 1 FROM yandex_accounts WHERE provider_id=? AND role='owner' AND account=?").get(providerId,account)
    if(!linked){fail('not-linked');return}
    const grant=randomBytes(32).toString('hex')
    sql.prepare('INSERT INTO yandex_delete_grants(token,provider_id,account,expires) VALUES(?,?,?,?)').run(hash(grant),providerId,account,Date.now()+5*60_000)
    res.redirect(302,'/#yandex=delete&token='+encodeURIComponent(grant));return
   }
   const intent=saved.role==='owner:register'?'register':'login',role=intent==='register'?'owner':saved.role
   let identity=sql.prepare('SELECT role,account,staff,email FROM yandex_accounts WHERE provider_id=?').get(providerId) as {role:string,account:number,staff:number|null,email:string}|undefined
   if(identity&&identity.role!==role){fail('role');return}
   if(!identity&&role==='owner'&&intent==='register'&&!sql.prepare('SELECT 1 FROM owners WHERE email=?').get(mail)){
    const grant=randomBytes(32).toString('hex')
    const ownerName=(profile.real_name||profile.first_name||'').trim().slice(0,60)
    sql.prepare('INSERT INTO yandex_registration_grants(token,provider_id,email,owner_name,expires,profile_json) VALUES(?,?,?,?,?,?)').run(hash(grant),providerId,mail,ownerName,Date.now()+15*60_000,JSON.stringify(yandexProfile))
    res.redirect(302,'/#yandex=register&token='+encodeURIComponent(grant)+'&email='+encodeURIComponent(mail)+'&name='+encodeURIComponent(ownerName));return
   }
   if(!identity&&role==='owner'){
    const owner=sql.prepare('SELECT id FROM owners WHERE email=?').get(mail) as {id:number}|undefined
    if(!owner||blocked(owner.id)){fail('not-linked');return}
    identity={role:'owner',account:owner.id,staff:null,email:mail}
   }else if(!identity&&role==='staff'){
    const employee=sql.prepare('SELECT account,staff,email FROM staff_login WHERE email=?').get(mail) as {account:number,staff:number,email:string}|undefined
    if(!employee||blocked(employee.account)||!team(employee.account).some(e=>e.id===employee.staff&&e.active)){fail('not-linked');return}
    identity={role:'staff',account:employee.account,staff:employee.staff,email:employee.email}
   }
   if(!identity){fail('not-linked');return}
   if(identity.role==='owner'&&(!sql.prepare('SELECT 1 FROM owners WHERE id=?').get(identity.account)||blocked(identity.account))){fail('not-linked');return}
   if(identity.role==='staff'&&(blocked(identity.account)||!team(identity.account).some(e=>e.id===identity!.staff&&e.active)||!sql.prepare('SELECT 1 FROM staff_login WHERE account=? AND staff=?').get(identity.account,identity.staff))){fail('not-linked');return}
   sql.prepare('INSERT INTO yandex_accounts(provider_id,role,account,staff,email,linked) VALUES(?,?,?,?,?,?) ON CONFLICT(provider_id) DO UPDATE SET email=excluded.email').run(providerId,identity.role,identity.account,identity.staff,mail,Date.now())
   if(identity.role==='owner')sql.prepare('UPDATE owners SET yandex_login=?,yandex_first_name=?,yandex_last_name=?,yandex_sex=?,yandex_phone=?,yandex_avatar=?,yandex_email=? WHERE id=?').run(yandexProfile.login,yandexProfile.firstName,yandexProfile.lastName,yandexProfile.sex,yandexProfile.phone,yandexProfile.avatar,yandexProfile.email,identity.account)
   const sessionToken=randomBytes(32).toString('hex'),key=hash(sessionToken),expires=Date.now()+12*3600000
   if(identity.role==='owner'){
    sql.prepare('INSERT INTO sessions(key,account,expires) VALUES(?,?,?)').run(key,identity.account,expires)
   }else{
    sql.prepare('INSERT INTO staff_session(key,account,staff,expires) VALUES(?,?,?,?)').run(key,identity.account,identity.staff,expires)
   }
   audit('Вход через Yandex ID',identity.role==='owner'?`№ ${identity.account} · Имя: ${yandexProfile.realName||[yandexProfile.firstName,yandexProfile.lastName].filter(Boolean).join(' ')||'—'} · Логин: ${yandexProfile.login||'—'} · Телефон: ${yandexProfile.phone||'—'} · Пол: ${yandexProfile.sex||'—'} · Email: ${yandexProfile.email}`:'№ '+identity.account+' / сотрудник '+identity.staff)
   res.redirect(302,'/#yandex='+identity.role+'&token='+encodeURIComponent(sessionToken))
  }catch(error){console.error('Yandex ID OAuth error',error);fail('server')}
 })

}
