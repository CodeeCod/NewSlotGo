import type {Express} from 'express'
import {z} from 'zod'
import {randomBytes,createHash,scrypt,timingSafeEqual} from 'node:crypto'
import {promisify} from 'node:util'
import {sql} from './storage'
import {shift,type Service} from '../shared/model'
import type {Visit} from '../shared/schema'
import type {Employee,Branch,LoadRow} from '../shared/team'\nimport {requestRecovery,resetPassword} from './recovery'

sql.exec(`CREATE TABLE IF NOT EXISTS branches(account INTEGER, id INTEGER, name TEXT, address TEXT, active INTEGER, PRIMARY KEY(account,id));
 CREATE TABLE IF NOT EXISTS staff_login(staff INTEGER PRIMARY KEY, account INTEGER, email TEXT UNIQUE, invite TEXT, until INTEGER, salt TEXT, pass BLOB);
 CREATE TABLE IF NOT EXISTS staff_session(key TEXT PRIMARY KEY, account INTEGER, staff INTEGER, expires INTEGER)`)
const hash=(v:string)=>createHash('sha256').update(v).digest('hex')
const derive=promisify(scrypt)
const email=z.string().trim().toLowerCase().email().max(200)
const staffId=z.number().int().positive()
export function branches(id:number):Branch[]{
 const rows=sql.prepare('SELECT id,name,address,active FROM branches WHERE account=? ORDER BY id').all(id) as Branch[]
 if(!rows.some(b=>b.id===0))rows.unshift({id:0,name:'Основной филиал',address:'',active:true})
 return rows.map(b=>({...b,active:!!b.active}))
}
export function revoke(staff:number){
 sql.prepare('DELETE FROM staff_session WHERE staff=?').run(staff)
 sql.prepare('DELETE FROM staff_login WHERE staff=?').run(staff)
}
type StaffLogin={account:number,staff:number,email:string,invite:string,until:number,salt:string,pass:Buffer}
export function workspace(app:Express,team:(id:number)=>Employee[],visits:(id:number)=>Visit[],catalog:(id:number,biz:number)=>Service[],blocked:(id:number)=>boolean){
 const directory=(id:number)=>sql.prepare('SELECT staff,email,pass IS NOT NULL AS ready,until FROM staff_login WHERE account=?').all(id)
 app.get('/api/private/directory',(_,res)=>res.json(directory(res.locals.id)))
 app.post('/api/private/branches',(req,res)=>{
  const {id}=res.locals
  const p=z.object({id:z.number().int().min(-1),name:z.string().trim().min(1).max(60),address:z.string().trim().max(150),active:z.boolean()}).safeParse(req.body)
  if(!p.success){res.status(400).send('Проверьте название и адрес.');return}
  const b=p.data,list=branches(id)
  if(b.id!==-1&&!list.some(x=>x.id===b.id)||list.some(x=>x.id!==b.id&&x.name.toLowerCase()===b.name.toLowerCase())){res.status(409).send('Проверьте филиал и уникальность названия.');return}
  if(!b.active&&(b.id<=0||team(id).some(e=>e.active&&(e.branch??0)===b.id))){res.status(409).send('Сначала переведите активных сотрудников и посты. Основной филиал нельзя архивировать.');return}
  const key=b.id===-1?list[list.length-1].id+1:b.id
  sql.prepare('INSERT OR REPLACE INTO branches VALUES(?,?,?,?,?)').run(id,key,b.name,b.address,+b.active)
  res.json(branches(id))
 })
 app.get('/api/private/load',(req,res)=>{
  const dates=z.object({from:z.string().date(),to:z.string().date()}).safeParse(req.query)
  if(!dates.success){res.status(400).send('Проверьте даты.');return}
  const {from,to}=dates.data,{id,biz}=res.locals
  if(to<from||Date.parse(to)-Date.parse(from)>365*86400000){res.status(400).send('Выберите период от 1 до 366 дней.');return}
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
 app.post('/api/private/access',(req,res)=>{
  const {id}=res.locals
  const p=z.discriminatedUnion('action',[z.object({action:z.literal('invite'),staff:staffId,email}),z.object({action:z.literal('revoke'),staff:staffId})]).safeParse(req.body)
  if(!p.success||!team(id).some(e=>e.active&&e.id===p.data.staff)){res.status(400).send('Проверьте сотрудника и почту.');return}
  const u=p.data
  if(u.action==='revoke'){revoke(u.staff);res.json({list:directory(id)});return}
  if(sql.prepare('SELECT 1 FROM staff_login WHERE email=? AND staff<>?').get(u.email,u.staff)){res.status(409).send('Этот адрес уже используется сотрудником.');return}
  const code=randomBytes(16).toString('hex')
  sql.transaction(()=>{
   revoke(u.staff)
   sql.prepare('INSERT INTO staff_login(account,staff,email,invite,until) VALUES(?,?,?,?,?)').run(id,u.staff,u.email,hash(code),Date.now()+86400000)
  }).immediate()
  res.json({list:directory(id),code})
 })
 app.post('/api/staff/password/request',async(req,res)=>{
  const p=z.object({email}).safeParse(req.body)
  if(!p.success){res.status(400).send('Укажите корректный адрес электронной почты.');return}
  const row=sql.prepare('SELECT account,staff,email FROM staff_login WHERE email=?').get(p.data.email) as {account:number,staff:number,email:string}|undefined
  if(row&&!blocked(row.account)&&team(row.account).some(e=>e.active&&e.id===row.staff))
   await requestRecovery(req,row.email,'staff',row.account,row.staff)
  res.json({ok:true})
 })
 app.post('/api/staff/password/reset',(req,res)=>resetPassword(req,res,'staff'))
 const attempts=new Map<string,number[]>()
 app.post('/api/staff/login',async(req,res)=>{
  const p=z.object({email,password:z.string().min(8).max(128),code:z.string().trim().max(64).optional()}).safeParse(req.body)
  if(!p.success){res.status(400).send('Проверьте почту и пароль.');return}
  const u=p.data,now=Date.now(),recent=(attempts.get(u.email)||[]).filter(t=>t>now-60000)
  if(recent.length>=10){res.status(429).send('Повторите через минуту.');return}
  attempts.set(u.email,[...recent,now])
  const read=()=>sql.prepare('SELECT * FROM staff_login WHERE email=?').get(u.email) as StaffLogin|undefined
  const before=read(),salt=before?.salt||randomBytes(16).toString('hex')
  const pass=await derive(u.password,salt,64) as Buffer
  const row=read()
  if(!row||!before||row.staff!==before.staff||blocked(row.account)||!team(row.account).some(e=>e.active&&e.id===row.staff)||
    (u.code?row.invite!==hash(u.code)||row.until<=Date.now():!row.pass||!timingSafeEqual(row.pass,pass))){
   res.status(401).send('Неверные данные или доступ закрыт. Проверьте приглашение.');return
  }
  if(u.code)sql.prepare('UPDATE staff_login SET pass=?,salt=?,invite=NULL,until=NULL WHERE staff=?').run(pass,salt,row.staff)
  const token=randomBytes(32).toString('hex')
  sql.prepare('INSERT INTO staff_session VALUES(?,?,?,?)').run(hash(token),row.account,row.staff,Date.now()+12*3600000)
  res.json({token})
 })
 app.post('/api/staff/logout',(req,res)=>{sql.prepare('DELETE FROM staff_session WHERE key=?').run(hash(req.get('X-Slot')||''));res.json(true)})
 app.get('/api/staff/agenda',(req,res)=>{
  const user=sql.prepare('SELECT account,staff,company,biz FROM staff_session JOIN owners ON owners.id=account WHERE key=? AND expires>?').get(hash(req.get('X-Slot')||''),Date.now()) as {account:number,staff:number,company:string,biz:number}|undefined
  const e=user&&team(user.account).find(x=>x.active&&x.id===user.staff)
  if(!user||!e||blocked(user.account)){res.status(401).send('Доступ закрыт. Войдите заново.');return}
  const day=z.string().date().safeParse(req.query.day)
  if(!day.success){res.status(400).send('Проверьте дату.');return}
  const items=catalog(user.account,user.biz),locations=branches(user.account)
  const rows=visits(user.account).filter(v=>v.staff===e.id&&v.day===day.data).sort((a,b)=>a.start-b.start).map(v=>({
   id:v.id,start:v.start,name:v.name,detail:v.detail,service:items[v.service].name,minutes:items[v.service].minutes,branch:locations.find(x=>x.id===(v.branch??0))?.name
  }))
  res.json({company:user.company,person:e,location:locations.find(x=>x.id===(e.branch??0)),rows})
 })
}
