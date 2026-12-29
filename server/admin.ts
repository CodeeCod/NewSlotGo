import type {Express} from 'express'
import { sendApiError } from './api-error'
import {promisify} from 'node:util'
import {scrypt,createHash,timingSafeEqual,randomBytes} from 'node:crypto'
import {z} from 'zod'
import {sql} from './storage'
import {branches} from './workspace'
import {pricingRoutes,pricing,assignedPlan} from './plans'
import {billingRoutes,billingSummary,ledger} from './billing'
import {registerYooKassaAdminRoutes} from './yookassa'
import {mailRoutes} from './mail'
import {ceoRoutes} from './ceo'
import {pushAdminRoutes} from './push'
import {diagnosticsRoutes} from './diagnostics'
import {adminMessageTemplateRoutes} from './message-templates'
import {configuredAdmin,sessionMs,publicSite,isAdminEntry} from './config'
import type {Service} from '../shared/model'
import type {Employee} from '../shared/team'
const derive=promisify(scrypt)
const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
sql.exec(`CREATE TABLE IF NOT EXISTS platform_admin(id INTEGER PRIMARY KEY,email TEXT UNIQUE,salt TEXT,pass BLOB);
CREATE TABLE IF NOT EXISTS admin_requests(code TEXT PRIMARY KEY,email TEXT,salt TEXT,pass BLOB,expires INTEGER);
CREATE TABLE IF NOT EXISTS admin_sessions(key TEXT PRIMARY KEY,expires INTEGER);
CREATE TABLE IF NOT EXISTS controls(account INTEGER PRIMARY KEY,blocked INTEGER DEFAULT 0,paused INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY,stamp INTEGER,event TEXT,detail TEXT);
CREATE TABLE IF NOT EXISTS admin_impersonations(session_key TEXT PRIMARY KEY,admin_key TEXT NOT NULL,account INTEGER NOT NULL,staff INTEGER,role TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,ended INTEGER);`)
export function audit(event:string,detail=''){
 sql.prepare('INSERT INTO activity(stamp,event,detail) VALUES(?,?,?)').run(Date.now(),event,detail.slice(0,500))
}
export function access(id:number){
 return (sql.prepare('SELECT blocked,paused FROM controls WHERE account=?').get(id) as any)||{blocked:0,paused:0}
}
const admin=()=>configuredAdmin??(sql.prepare('SELECT * FROM platform_admin WHERE id=1').get() as any)
const login=z.object({email:z.string().trim().min(1).toLowerCase().max(200),password:z.string().min(12).max(128)})
// Expire admin sessions on restart, including after changes of login or password.
const scope=randomBytes(24).toString('hex')
export function adminRoutes(app:Express,catalog:(id:number,biz:number)=>Service[],team:(id:number)=>Employee[]){
 // Revoke persisted admin and impersonation sessions after a server restart.
 sql.prepare('DELETE FROM sessions WHERE key IN (SELECT session_key FROM admin_impersonations WHERE ended IS NULL)').run()
 sql.prepare('UPDATE admin_impersonations SET ended=? WHERE ended IS NULL').run(Date.now())
 sql.prepare('DELETE FROM admin_sessions').run()
 app.get('/api/site',(_,res)=>res.json(publicSite))
 app.post('/api/platform/status',(req,res)=>{
 if(!isAdminEntry(req.body?.entry)){sendApiError(res,404,'Не найдено.');return}
 res.json({ready:!!admin()})
 })
 app.post('/api/platform/access',async(req,res)=>{
 if(!isAdminEntry(req.body?.entry)){sendApiError(res,404,'Не найдено.');return}
 const create=req.body?.create===true,p=login.safeParse(req.body)
 if(!p.success||(create&&!z.string().email().safeParse(p.data.email).success)){sendApiError(res,400,'Укажите логин и пароль длиной от 12 символов. Для заявки требуется почта.');return}
 const row=admin(),salt=row?.salt||randomBytes(16).toString('hex')
 const hash=await derive(p.data.password,salt,64) as Buffer
 if(create&&!admin()){
 const code=randomBytes(8).toString('hex').toUpperCase()
 sql.prepare('DELETE FROM admin_requests WHERE expires<=?').run(Date.now())
 sql.prepare('INSERT INTO admin_requests VALUES(?,?,?,?,?)').run(code,p.data.email,salt,hash,Date.now()+86400000)
 audit('Создана заявка суперадминистратора','Заявка на '+p.data.email)
 res.json({code});return
 }
 if(create||!row||row.email!==p.data.email||!timingSafeEqual(hash,row.pass)){
 audit('Неудачный вход суперадминистратора','Логин: '+digest(p.data.email).slice(0,16))
 sendApiError(res,401,'Проверьте данные входа и статус активации.');return
 }
 const token=randomBytes(32).toString('hex')
 sql.prepare('INSERT INTO admin_sessions VALUES(?,?)').run(digest(scope+token),Date.now()+sessionMs)
 audit('Вход суперадминистратора','Аккаунт: '+row.email)
 res.json({token})
 })
 app.use('/api/admin',(req,res,next)=>{
 const key=digest(scope+(req.get('X-Slot')||''))
 if(!sql.prepare('SELECT 1 FROM admin_sessions WHERE key=? AND expires>?').get(key,Date.now())){
 sendApiError(res,401,'Войдите в панель заново.');return
 }
 res.locals.adminKey=key;next()
 })
 app.post('/api/admin/logout',(_,res)=>{
 const active=sql.prepare('SELECT session_key FROM admin_impersonations WHERE admin_key=? AND ended IS NULL').all(res.locals.adminKey) as {session_key:string}[]
 for(const item of active)sql.prepare('DELETE FROM sessions WHERE key=?').run(item.session_key)
 sql.prepare('UPDATE admin_impersonations SET ended=? WHERE admin_key=? AND ended IS NULL').run(Date.now(),res.locals.adminKey)
 sql.prepare('DELETE FROM admin_sessions WHERE key=?').run(res.locals.adminKey)
 audit('Выход суперадминистратора')
 res.json(true)
 })
 app.post('/api/admin/impersonate',(req,res)=>{
 const p=z.object({account:z.number().int().positive()}).strict().safeParse(req.body)
 if(!p.success){sendApiError(res,400,'Укажите владельца организации.');return}
 const owner=sql.prepare('SELECT id,owner,company FROM owners WHERE id=?').get(p.data.account) as {id:number,owner:string,company:string}|undefined
 if(!owner){sendApiError(res,404,'Не найдено.');return}
 const adminSession=sql.prepare('SELECT expires FROM admin_sessions WHERE key=? AND expires>?').get(res.locals.adminKey,Date.now()) as {expires:number}|undefined
 if(!adminSession){sendApiError(res,401,'Требуется авторизация.');return}
 const token=randomBytes(32).toString('hex'),sessionKey=digest(token),expires=Math.min(adminSession.expires,Date.now()+12*60*60*1000)
 sql.transaction(()=>{
  sql.prepare('INSERT INTO sessions(key,account,expires) VALUES(?,?,?)').run(sessionKey,owner.id,expires)
  sql.prepare('INSERT INTO admin_impersonations(session_key,admin_key,account,staff,role,created,expires) VALUES(?,?,?,?,?,?,?)').run(sessionKey,res.locals.adminKey,owner.id,null,'owner',Date.now(),expires)
 }).immediate()
 audit('Начата имперсонация',`Администратор · Владелец ${owner.owner} · Организация № ${owner.id} · ${owner.company}`)
 res.json({token,role:'owner',account:owner.id,staff:null,expires})
 })
 app.post('/api/admin/impersonation/exit',(req,res)=>{
 const token=typeof req.body?.token==='string'?req.body.token:''
 const key=digest(token)
 const row=sql.prepare('SELECT account,staff,role FROM admin_impersonations WHERE session_key=? AND admin_key=? AND ended IS NULL').get(key,res.locals.adminKey) as {account:number,staff:number|null,role:string}|undefined
 if(!row){sendApiError(res,404,'Активный режим имперсонации не найден.');return}
 sql.transaction(()=>{
  sql.prepare('DELETE FROM sessions WHERE key=?').run(key)
  sql.prepare('UPDATE admin_impersonations SET ended=? WHERE session_key=?').run(Date.now(),key)
 }).immediate()
 audit('Завершена имперсонация',`${row.role==='staff'?'Сотрудник № '+row.staff:'Владелец'} · Организация № ${row.account}`)
 res.json({ok:true})
 })
 pricingRoutes(app,audit)
 billingRoutes(app,audit)
 registerYooKassaAdminRoutes(app,audit)
 app.get('/api/admin/data',(_,res)=>{
 const rates=pricing()
 const rows=sql.prepare(`SELECT o.id,o.biz,o.owner,o.company,o.email,o.yandex_login,o.yandex_first_name,o.yandex_last_name,o.yandex_sex,o.yandex_phone,o.yandex_avatar,o.yandex_email,coalesce(c.blocked,0) blocked,coalesce(c.paused,0) paused,
 coalesce(p.enabled,0) enabled,ld.details legal_details,(SELECT count(*) FROM appointments a WHERE a.account=o.id) visits
 FROM owners o LEFT JOIN controls c ON c.account=o.id LEFT JOIN booking_pages p ON p.account=o.id LEFT JOIN organization_legal_details ld ON ld.account=o.id ORDER BY o.id DESC`).all() as any[]
 res.json({pricing:rates,email:admin().email,orgs:rows.map(r=>{
 const plan=assignedPlan(r.id,rates)
 return {...r,legalDetails:r.legal_details?JSON.parse(r.legal_details):null,plan:plan.id,enabled:plan.online?r.enabled:0,billing:billingSummary(r.id),team:team(r.id),branches:branches(r.id),catalog:catalog(r.id,r.biz)}
 }),log:sql.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT 300').all()})
 })
 app.post('/api/admin/manage',(req,res)=>{
 const p=z.object({id:z.number().int().positive(),action:z.enum(['profile','blocked','paused','revoke']),value:z.boolean().optional(),owner:z.string().trim().min(1).max(60).optional(),company:z.string().trim().min(1).max(60).optional()}).safeParse(req.body)
 if(!p.success){sendApiError(res,400,'Проверьте данные.');return}
 const {id,action,value,owner,company}=p.data
 const previous=sql.prepare('SELECT owner,company FROM owners WHERE id=?').get(id) as {owner:string,company:string}|undefined
 if(!previous){sendApiError(res,404,'Не найдено.');return}
 let event='',detail='Организация № '+id+' · '+previous.company
 if(action==='profile'){
 if(!owner||!company){sendApiError(res,400,'Укажите имя и организацию.');return}
 sql.prepare('UPDATE owners SET owner=?,company=? WHERE id=?').run(owner,company,id)
 event='Изменён профиль организации'
 detail+=' · Владелец: '+previous.owner+' → '+owner+' · Название: '+previous.company+' → '+company
 }else if(action==='revoke'){
 event='Завершены все сеансы владельца'
 }else{
 if(value===undefined){sendApiError(res,400,'Некорректный запрос.');return}
 sql.prepare('INSERT OR IGNORE INTO controls(account) VALUES(?)').run(id)
 if(action==='paused'){
 sql.prepare('UPDATE controls SET paused=? WHERE account=?').run(+value,id)
 event=value?'Приостановлена онлайн-запись':'Возобновлена онлайн-запись'
 }else{
 sql.prepare('UPDATE controls SET blocked=? WHERE account=?').run(+value,id)
 event=value?'Заблокирован вход владельца':'Разблокирован вход владельца'
 }
 detail+=' · '+(value?'Включено ограничение':'Ограничение снято')
 }
 if(action==='revoke'||action==='blocked'&&value){
 const owners=sql.prepare('DELETE FROM sessions WHERE account=?').run(id).changes
 const staff=sql.prepare('DELETE FROM staff_session WHERE account=?').run(id).changes
 detail+=' · Завершено сеансов: '+(owners+staff)
 }
 audit(event,detail)
 res.json(true)
 })
 app.use('/api/admin/org/:account',(req,res,next)=>{
 const row=sql.prepare('SELECT id,biz FROM owners WHERE id=?').get(Number(req.params.account)) as any
 if(!row){sendApiError(res,404,'Не найдено.');return}
 Object.assign(res.locals,row);next()
 })
 mailRoutes(app,audit)
 ceoRoutes(app,audit)
 pushAdminRoutes(app,audit)
 diagnosticsRoutes(app)
 adminMessageTemplateRoutes(app,audit)
}
