import type {Express} from 'express'
import { sendApiError } from './api-error'
import {z} from 'zod'
import {sql} from './storage'
import {hasOption} from './plans'
import {normalizePhone} from '../shared/phone'

sql.exec(`
 CREATE TABLE IF NOT EXISTS loyalty_settings(account INTEGER PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 1,points_per_visit INTEGER NOT NULL DEFAULT 10,updated_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS loyalty_levels(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,name TEXT NOT NULL,min_points INTEGER NOT NULL,discount_percent INTEGER NOT NULL DEFAULT 0,sort_order INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,UNIQUE(account,name));
 CREATE INDEX IF NOT EXISTS loyalty_levels_account_idx ON loyalty_levels(account,min_points DESC,id);
 CREATE TABLE IF NOT EXISTS loyalty_wallets(account INTEGER NOT NULL,client_id INTEGER NOT NULL,balance INTEGER NOT NULL DEFAULT 0,lifetime_earned INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL,PRIMARY KEY(account,client_id));
 CREATE TABLE IF NOT EXISTS loyalty_ledger(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,client_id INTEGER NOT NULL,delta INTEGER NOT NULL,reason TEXT NOT NULL,source_type TEXT NOT NULL,source_id INTEGER,created_at INTEGER NOT NULL,UNIQUE(account,source_type,source_id));
 CREATE INDEX IF NOT EXISTS loyalty_ledger_client_idx ON loyalty_ledger(account,client_id,created_at DESC,id DESC);
 CREATE TABLE IF NOT EXISTS loyalty_discounts(account INTEGER NOT NULL,client_id INTEGER NOT NULL,discount_percent INTEGER NOT NULL,starts_at INTEGER,expires_at INTEGER,note TEXT NOT NULL DEFAULT '',updated_at INTEGER NOT NULL,PRIMARY KEY(account,client_id));
 CREATE TABLE IF NOT EXISTS loyalty_promos(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,code TEXT NOT NULL COLLATE NOCASE,kind TEXT NOT NULL CHECK(kind IN ('percent','fixed')),value INTEGER NOT NULL,max_uses INTEGER,starts_at INTEGER,expires_at INTEGER,active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,UNIQUE(account,code));
 CREATE TABLE IF NOT EXISTS loyalty_promo_redemptions(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,promo_id INTEGER NOT NULL,client_id INTEGER NOT NULL,appointment_id INTEGER NOT NULL,discount_value INTEGER NOT NULL,created_at INTEGER NOT NULL,UNIQUE(account,appointment_id));
 CREATE INDEX IF NOT EXISTS loyalty_promo_usage_idx ON loyalty_promo_redemptions(account,promo_id,client_id);
 CREATE TABLE IF NOT EXISTS loyalty_entitlements(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,client_id INTEGER NOT NULL,type TEXT NOT NULL CHECK(type IN ('subscription','certificate')),title TEXT NOT NULL,code TEXT NOT NULL,discount_percent INTEGER NOT NULL DEFAULT 0,total_uses INTEGER,remaining_uses INTEGER,expires_at INTEGER,status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','exhausted','expired','revoked')),issued_at INTEGER NOT NULL,UNIQUE(account,code));
 CREATE INDEX IF NOT EXISTS loyalty_entitlements_client_idx ON loyalty_entitlements(account,client_id,status,id DESC);
 CREATE TABLE IF NOT EXISTS loyalty_entitlement_redemptions(account INTEGER NOT NULL,entitlement_id INTEGER NOT NULL,client_id INTEGER NOT NULL,appointment_id INTEGER NOT NULL,created_at INTEGER NOT NULL,UNIQUE(account,appointment_id));
 CREATE TABLE IF NOT EXISTS loyalty_processed_visits(account INTEGER NOT NULL,client_id INTEGER NOT NULL,appointment_id INTEGER NOT NULL,created_at INTEGER NOT NULL,UNIQUE(account,appointment_id));
`)

const now=()=>Date.now()
const clientIdParam=z.coerce.number().int().positive()
const accountOf=(res:any)=>Number(res.locals.id)
const enabled=(account:number)=>hasOption(account,'crm')
const programEnabled=(account:number)=>{const row=sql.prepare('SELECT enabled FROM loyalty_settings WHERE account=?').get(account) as {enabled:number}|undefined;return row?!!row.enabled:true}
function ensureClient(account:number,clientId:number){
 return !!sql.prepare('SELECT 1 FROM clients WHERE account=? AND id=?').get(account,clientId)
}
function levelFor(account:number,lifetime:number){
 return sql.prepare('SELECT id,name,min_points AS minPoints,discount_percent AS discountPercent FROM loyalty_levels WHERE account=? AND min_points<=? ORDER BY min_points DESC,id DESC LIMIT 1').get(account,lifetime) as {id:number,name:string,minPoints:number,discountPercent:number}|undefined
}
function wallet(account:number,clientId:number){
 const row=sql.prepare('SELECT balance,lifetime_earned AS lifetimeEarned,updated_at AS updatedAt FROM loyalty_wallets WHERE account=? AND client_id=?').get(account,clientId) as {balance:number,lifetimeEarned:number,updatedAt:number}|undefined
 const current=row||{balance:0,lifetimeEarned:0,updatedAt:0}
 return {...current,level:levelFor(account,current.lifetimeEarned)||null}
}
function addLedger(account:number,clientId:number,delta:number,reason:string,sourceType:string,sourceId:number|null){
 const result=sql.prepare('INSERT OR IGNORE INTO loyalty_ledger(account,client_id,delta,reason,source_type,source_id,created_at) VALUES(?,?,?,?,?,?,?)').run(account,clientId,delta,reason,sourceType,sourceId,now())
 if(!result.changes)return false
 sql.prepare(`INSERT INTO loyalty_wallets(account,client_id,balance,lifetime_earned,updated_at) VALUES(?,?,?,?,?)
  ON CONFLICT(account,client_id) DO UPDATE SET balance=MAX(0,loyalty_wallets.balance+excluded.balance),lifetime_earned=loyalty_wallets.lifetime_earned+MAX(0,excluded.lifetime_earned),updated_at=excluded.updated_at`)
  .run(account,clientId,delta,Math.max(0,delta),now())
 return true
}
function consumeSubscriptionOnVisit(account:number,clientId:number,appointmentId:number){
 const item=sql.prepare("SELECT id,remaining_uses AS remainingUses FROM loyalty_entitlements WHERE account=? AND client_id=? AND type='subscription' AND status='active' AND (expires_at IS NULL OR expires_at>?) AND (remaining_uses IS NULL OR remaining_uses>0) ORDER BY issued_at,id LIMIT 1").get(account,clientId,now()) as any
 if(!item)return false
 const inserted=sql.prepare('INSERT OR IGNORE INTO loyalty_entitlement_redemptions(account,entitlement_id,client_id,appointment_id,created_at) VALUES(?,?,?,?,?)').run(account,item.id,clientId,appointmentId,now())
 if(!inserted.changes)return false
 if(item.remainingUses!==null)sql.prepare("UPDATE loyalty_entitlements SET remaining_uses=remaining_uses-1,status=CASE WHEN remaining_uses<=1 THEN 'exhausted' ELSE 'active' END WHERE account=? AND id=?").run(account,item.id)
 return true
}
export function awardCompletedVisit(account:number,clientId:number,appointmentId:number){
 if(!enabled(account)||!ensureClient(account,clientId))return false
 const settings=sql.prepare('SELECT enabled,points_per_visit AS points FROM loyalty_settings WHERE account=?').get(account) as {enabled:number,points:number}|undefined
 if(settings&&!settings.enabled)return false
 const points=settings?.points??10
 return sql.transaction(()=>{
  const claimed=sql.prepare('INSERT OR IGNORE INTO loyalty_processed_visits(account,client_id,appointment_id,created_at) VALUES(?,?,?,?)').run(account,clientId,appointmentId,now())
  if(!claimed.changes)return false
  const awarded=points>0?addLedger(account,clientId,points,'Бонус за завершённое посещение','visit',appointmentId):false
  consumeSubscriptionOnVisit(account,clientId,appointmentId)
  return awarded
 }).immediate()
}
export function previewPromoForBooking(account:number,rawCode:string,rawPhone:string){
 const code=rawCode.trim().toUpperCase(),phone=normalizePhone(rawPhone)
 if(!enabled(account)||!programEnabled(account)||!code||!phone)return null
 const promo=sql.prepare('SELECT id,code,kind,value,max_uses AS maxUses,starts_at AS startsAt,expires_at AS expiresAt FROM loyalty_promos WHERE account=? AND code=? COLLATE NOCASE AND active=1').get(account,code) as any
 if(!promo||(promo.startsAt&&promo.startsAt>now())||(promo.expiresAt&&promo.expiresAt<=now()))return null
 const used=sql.prepare('SELECT COUNT(*) AS count FROM loyalty_promo_redemptions WHERE account=? AND promo_id=?').get(account,promo.id) as {count:number}
 if(promo.maxUses!==null&&used.count>=promo.maxUses)return null
 const client=sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(account,phone) as {id:number}|undefined
 if(client&&sql.prepare('SELECT 1 FROM loyalty_promo_redemptions WHERE account=? AND promo_id=? AND client_id=?').get(account,promo.id,client.id))return null
 return {id:promo.id,code:promo.code,kind:promo.kind as 'percent'|'fixed',value:Number(promo.value)}
}
export function redeemPromoForBooking(account:number,promo:{id:number,code:string,kind:'percent'|'fixed',value:number},clientId:number,appointmentId:number,servicePrice:number){
 const discountValue=promo.kind==='percent'?Math.floor(servicePrice*promo.value/100):Math.min(servicePrice,promo.value)
 sql.prepare('INSERT INTO loyalty_promo_redemptions(account,promo_id,client_id,appointment_id,discount_value,created_at) VALUES(?,?,?,?,?,?)')
  .run(account,promo.id,clientId,appointmentId,discountValue,now())
 return {code:promo.code,kind:promo.kind,value:promo.value,discountValue}
}
export function clientDiscountSnapshot(account:number,clientId:number){
 if(!enabled(account)||!programEnabled(account))return null
 const personal=sql.prepare('SELECT discount_percent AS value,starts_at AS startsAt,expires_at AS expiresAt FROM loyalty_discounts WHERE account=? AND client_id=?').get(account,clientId) as any
 const current=now()
 const personalPercent=personal&&(!personal.startsAt||personal.startsAt<=current)&&(!personal.expiresAt||personal.expiresAt>current)?personal.value:0
 const w=wallet(account,clientId)
 const levelPercent=w.level?.discountPercent||0
 const discountPercent=Math.max(personalPercent,levelPercent)
 return discountPercent?{discountPercent,source:personalPercent>=levelPercent?'personal':'level'}:null
}
export function registerClientLoyaltyRoutes(app:Express){
 app.use('/api/private/loyalty',(req,res,next)=>{
  if(!enabled(accountOf(res))){sendApiError(res,403,'Программа лояльности доступна при включённой CRM.');return}
  next()
 })
 app.get('/api/private/loyalty',(_req,res)=>{
  const account=accountOf(res)
  const settings=sql.prepare('SELECT enabled,points_per_visit AS pointsPerVisit FROM loyalty_settings WHERE account=?').get(account) as any
  const levels=sql.prepare('SELECT id,name,min_points AS minPoints,discount_percent AS discountPercent,sort_order AS sortOrder FROM loyalty_levels WHERE account=? ORDER BY min_points,id').all(account)
  const totals=sql.prepare('SELECT COUNT(*) AS members,COALESCE(SUM(balance),0) AS pointsInCirculation FROM loyalty_wallets WHERE account=? AND balance>0').get(account)
  res.json({settings:settings||{enabled:1,pointsPerVisit:10},levels,totals})
 })
 app.put('/api/private/loyalty/settings',(req,res)=>{
  const parsed=z.object({enabled:z.boolean(),pointsPerVisit:z.number().int().min(0).max(100000)}).strict().safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Проверьте настройки начисления бонусов.');return}
  sql.prepare('INSERT INTO loyalty_settings(account,enabled,points_per_visit,updated_at) VALUES(?,?,?,?) ON CONFLICT(account) DO UPDATE SET enabled=excluded.enabled,points_per_visit=excluded.points_per_visit,updated_at=excluded.updated_at')
   .run(accountOf(res),Number(parsed.data.enabled),parsed.data.pointsPerVisit,now())
  res.json({ok:true})
 })
 app.post('/api/private/loyalty/levels',(req,res)=>{
  const account=accountOf(res)
  const parsed=z.object({name:z.string().trim().min(2).max(40),minPoints:z.number().int().min(0).max(100000000),discountPercent:z.number().int().min(0).max(100)}).strict().safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Проверьте название, порог баллов и скидку уровня.');return}
  const p=parsed.data
  try{
   const id=Number(sql.prepare('INSERT INTO loyalty_levels(account,name,min_points,discount_percent,sort_order,created_at) VALUES(?,?,?,?,?,?)').run(account,p.name,p.minPoints,p.discountPercent,p.minPoints,now()).lastInsertRowid)
   res.status(201).json({id})
  }catch{sendApiError(res,409,'Уровень с таким названием уже существует.');}
 })
 app.get('/api/private/loyalty/clients',(req,res)=>{
  const account=accountOf(res),q=typeof req.query.q==='string'?req.query.q.trim().slice(0,80):''
  const like='%'+q.replace(/[!%_]/g,'!$&')+'%'
  const rows=sql.prepare(`SELECT c.id,c.name,c.phone,COALESCE(w.balance,0) AS balance,COALESCE(w.lifetime_earned,0) AS lifetimeEarned,
   d.discount_percent AS personalDiscount,d.expires_at AS discountExpiresAt,d.note AS discountNote
   FROM clients c LEFT JOIN loyalty_wallets w ON w.account=c.account AND w.client_id=c.id
   LEFT JOIN loyalty_discounts d ON d.account=c.account AND d.client_id=c.id
   WHERE c.account=? AND (?='' OR c.name LIKE ? ESCAPE '!' OR c.phone LIKE ?)
   ORDER BY c.name COLLATE NOCASE,c.id LIMIT 100`).all(account,q,like,like) as any[]
  res.json({items:rows.map(row=>({...row,level:levelFor(account,row.lifetimeEarned)||null}))})
 })
 app.get('/api/private/loyalty/clients/:id/ledger',(req,res)=>{
  const account=accountOf(res),id=clientIdParam.safeParse(req.params.id)
  if(!id.success||!ensureClient(account,id.data)){sendApiError(res,404,'Не найдено.');return}
  const items=sql.prepare('SELECT id,delta,reason,source_type AS sourceType,source_id AS sourceId,created_at AS createdAt FROM loyalty_ledger WHERE account=? AND client_id=? ORDER BY created_at DESC,id DESC LIMIT 100').all(account,id.data)
  res.json({items})
 })
 app.post('/api/private/loyalty/clients/:id/points',(req,res)=>{
  const account=accountOf(res),id=clientIdParam.safeParse(req.params.id)
  const parsed=z.object({delta:z.number().int().min(-1000000).max(1000000).refine(v=>v!==0),reason:z.string().trim().min(3).max(160)}).strict().safeParse(req.body)
  if(!id.success||!parsed.success){sendApiError(res,400,'Укажите клиента, количество баллов и причину корректировки.');return}
  if(!ensureClient(account,id.data)){sendApiError(res,404,'Не найдено.');return}
  const changed=sql.transaction(()=>{
   const current=wallet(account,id.data)
   if(current.balance+parsed.data.delta<0)return false
   return addLedger(account,id.data,parsed.data.delta,parsed.data.reason,'manual',null)
  }).immediate()
  if(!changed){sendApiError(res,409,'Недостаточно бонусных баллов.');return}
  res.json(wallet(account,id.data))
 })
 app.put('/api/private/loyalty/clients/:id/discount',(req,res)=>{
  const account=accountOf(res),id=clientIdParam.safeParse(req.params.id)
  const parsed=z.object({discountPercent:z.number().int().min(0).max(100),startsAt:z.number().int().positive().nullable().optional(),expiresAt:z.number().int().positive().nullable().optional(),note:z.string().trim().max(160).default('')}).strict().safeParse(req.body)
  if(!id.success||!parsed.success){sendApiError(res,400,'Проверьте персональную скидку.');return}
  if(!ensureClient(account,id.data)){sendApiError(res,404,'Не найдено.');return}
  const p=parsed.data
  if(p.startsAt&&p.expiresAt&&p.expiresAt<=p.startsAt){sendApiError(res,400,'Дата окончания должна быть позже даты начала.');return}
  if(p.discountPercent===0)sql.prepare('DELETE FROM loyalty_discounts WHERE account=? AND client_id=?').run(account,id.data)
  else sql.prepare('INSERT INTO loyalty_discounts(account,client_id,discount_percent,starts_at,expires_at,note,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(account,client_id) DO UPDATE SET discount_percent=excluded.discount_percent,starts_at=excluded.starts_at,expires_at=excluded.expires_at,note=excluded.note,updated_at=excluded.updated_at')
   .run(account,id.data,p.discountPercent,p.startsAt??null,p.expiresAt??null,p.note,now())
  res.json({ok:true})
 })
 app.get('/api/private/loyalty/promos',(_req,res)=>{
  const account=accountOf(res)
  const items=sql.prepare(`SELECT p.id,p.code,p.kind,p.value,p.max_uses AS maxUses,p.starts_at AS startsAt,p.expires_at AS expiresAt,p.active,
   (SELECT COUNT(*) FROM loyalty_promo_redemptions r WHERE r.account=p.account AND r.promo_id=p.id) AS used
   FROM loyalty_promos p WHERE p.account=? ORDER BY p.created_at DESC,p.id DESC`).all(account)
  res.json({items})
 })
 app.post('/api/private/loyalty/promos',(req,res)=>{
  const account=accountOf(res)
  const parsed=z.object({code:z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9_-]+$/),kind:z.enum(['percent','fixed']),value:z.number().int().min(1).max(1000000),maxUses:z.number().int().positive().max(1000000).nullable().optional(),startsAt:z.number().int().positive().nullable().optional(),expiresAt:z.number().int().positive().nullable().optional(),active:z.boolean().default(true)}).strict().safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Проверьте промокод и его условия.');return}
  const p=parsed.data
  if(p.kind==='percent'&&p.value>100){sendApiError(res,400,'Процент скидки не может превышать 100%.');return}
  if(p.startsAt&&p.expiresAt&&p.expiresAt<=p.startsAt){sendApiError(res,400,'Дата окончания должна быть позже даты начала.');return}
  try{
   const id=Number(sql.prepare('INSERT INTO loyalty_promos(account,code,kind,value,max_uses,starts_at,expires_at,active,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(account,p.code.toUpperCase(),p.kind,p.value,p.maxUses??null,p.startsAt??null,p.expiresAt??null,Number(p.active),now()).lastInsertRowid)
   res.status(201).json({id})
  }catch{sendApiError(res,409,'Промокод с таким кодом уже существует.');}
 })
 app.patch('/api/private/loyalty/promos/:id',(req,res)=>{
  const account=accountOf(res),id=Number(req.params.id)
  if(!Number.isSafeInteger(id)||id<=0||typeof req.body?.active!=='boolean'){sendApiError(res,400,'Укажите состояние промокода.');return}
  const result=sql.prepare('UPDATE loyalty_promos SET active=? WHERE account=? AND id=?').run(Number(req.body.active),account,id)
  if(!result.changes){sendApiError(res,404,'Не найдено.');return}
  res.json({ok:true})
 })
 app.get('/api/private/loyalty/entitlements',(req,res)=>{
  const account=accountOf(res),clientId=req.query.clientId==null?null:Number(req.query.clientId)
  const where=clientId===null?'e.account=?':'e.account=? AND e.client_id=?'
  const args=clientId===null?[account]:[account,clientId]
  const items=sql.prepare(`SELECT e.id,e.client_id AS clientId,c.name AS clientName,c.phone,e.type,e.title,e.code,e.discount_percent AS discountPercent,e.total_uses AS totalUses,e.remaining_uses AS remainingUses,e.expires_at AS expiresAt,e.status,e.issued_at AS issuedAt FROM loyalty_entitlements e JOIN clients c ON c.account=e.account AND c.id=e.client_id WHERE ${where} ORDER BY e.issued_at DESC,e.id DESC LIMIT 200`).all(...args)
  res.json({items})
 })
 app.post('/api/private/loyalty/entitlements',(req,res)=>{
  const account=accountOf(res)
  const parsed=z.object({clientId:z.number().int().positive(),type:z.enum(['subscription','certificate']),title:z.string().trim().min(2).max(80),code:z.string().trim().min(4).max(32).regex(/^[A-Za-z0-9_-]+$/),discountPercent:z.number().int().min(0).max(100).default(0),totalUses:z.number().int().positive().max(10000).nullable().optional(),expiresAt:z.number().int().positive().nullable().optional()}).strict().safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Проверьте данные абонемента или сертификата.');return}
  const p=parsed.data
  if(!ensureClient(account,p.clientId)){sendApiError(res,404,'Не найдено.');return}
  if(p.type==='subscription'&&!p.totalUses){sendApiError(res,400,'Для абонемента укажите количество посещений.');return}
  if(p.type==='certificate'&&!p.totalUses&&p.discountPercent===0){sendApiError(res,400,'Для сертификата укажите скидку или количество посещений.');return}
  try{
   const id=Number(sql.prepare('INSERT INTO loyalty_entitlements(account,client_id,type,title,code,discount_percent,total_uses,remaining_uses,expires_at,status,issued_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(account,p.clientId,p.type,p.title,p.code.toUpperCase(),p.discountPercent,p.totalUses??null,p.totalUses??null,p.expiresAt??null,'active',now()).lastInsertRowid)
   res.status(201).json({id})
  }catch{sendApiError(res,409,'Код уже используется в этой организации.');}
 })
 app.post('/api/private/loyalty/entitlements/:id/redeem',(req,res)=>{
  const account=accountOf(res),id=Number(req.params.id)
  if(!Number.isSafeInteger(id)||id<=0){sendApiError(res,400,'Некорректный сертификат или абонемент.');return}
  const result=sql.transaction(()=>{
   const row=sql.prepare('SELECT remaining_uses AS remainingUses,expires_at AS expiresAt,status FROM loyalty_entitlements WHERE account=? AND id=?').get(account,id) as any
   if(!row)return {status:404}
   if(row.status!=='active'||(row.expiresAt&&row.expiresAt<=now()))return {status:409}
   if(row.remainingUses!==null&&row.remainingUses<=0)return {status:409}
   if(row.remainingUses!==null)sql.prepare("UPDATE loyalty_entitlements SET remaining_uses=remaining_uses-1,status=CASE WHEN remaining_uses<=1 THEN 'exhausted' ELSE 'active' END WHERE account=? AND id=?").run(account,id)
   return {status:200,remainingUses:row.remainingUses===null?null:row.remainingUses-1}
  }).immediate()
  if(result.status!==200){res.status(result.status).send(result.status===404?'Абонемент или сертификат не найден.':'Абонемент или сертификат нельзя использовать повторно.');return}
  res.json({ok:true,remainingUses:result.remainingUses})
 })
 app.post('/api/book/:slug/loyalty/quote',(req,res)=>{
  const org=res.locals.org as {id:number}|undefined
  if(!org){sendApiError(res,404,'Не найдено.');return}
  const parsed=z.object({phone:z.string().min(1).max(30)}).strict().safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Укажите телефон клиента.');return}
  if(!programEnabled(org.id)){res.json({discount:null});return}
  const phone=normalizePhone(parsed.data.phone)
  if(!phone){sendApiError(res,400,'Укажите корректный телефон клиента.');return}
  const client=sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(org.id,phone) as {id:number}|undefined
  res.json({discount:client?clientDiscountSnapshot(org.id,client.id):null})
 })
 app.post('/api/book/:slug/promo/validate',(req,res)=>{
  const org=res.locals.org as {id:number}|undefined
  if(!org){sendApiError(res,404,'Не найдено.');return}
  const parsed=z.object({code:z.string().trim().min(3).max(32),phone:z.string().max(30).optional()}).strict().safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Проверьте промокод.');return}
  const account=org.id,code=parsed.data.code.toUpperCase(),phone=parsed.data.phone?normalizePhone(parsed.data.phone):null
  const bookingPage=sql.prepare('SELECT promo_enabled FROM booking_pages WHERE account=?').get(account) as {promo_enabled:number}|undefined
  if(bookingPage?.promo_enabled===0){sendApiError(res,404,'Промокоды недоступны для онлайн-записи.');return}
  if(!programEnabled(account)){sendApiError(res,404,'Программа лояльности отключена.');return}
  const promo=sql.prepare('SELECT id,kind,value,max_uses AS maxUses,starts_at AS startsAt,expires_at AS expiresAt FROM loyalty_promos WHERE account=? AND code=? COLLATE NOCASE AND active=1').get(account,code) as any
  if(!promo||(promo.startsAt&&promo.startsAt>now())||(promo.expiresAt&&promo.expiresAt<=now())){sendApiError(res,404,'Промокод не найден или срок его действия истёк.');return}
  const used=sql.prepare('SELECT COUNT(*) AS count FROM loyalty_promo_redemptions WHERE account=? AND promo_id=?').get(account,promo.id) as {count:number}
  if(promo.maxUses!==null&&used.count>=promo.maxUses){sendApiError(res,409,'Лимит использований промокода исчерпан.');return}
  if(phone){
   const client=sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(account,phone) as {id:number}|undefined
   if(client&&sql.prepare('SELECT 1 FROM loyalty_promo_redemptions WHERE account=? AND promo_id=? AND client_id=?').get(account,promo.id,client.id)){sendApiError(res,409,'Этот промокод уже использован клиентом.');return}
  }
  res.json({valid:true,code,kind:promo.kind,value:promo.value})
 })
}
