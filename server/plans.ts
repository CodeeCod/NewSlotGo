import type {Express} from 'express'
import {z} from 'zod'
import {sql} from './storage'
import {initialPricing,type Pricing} from '../shared/plans'

sql.exec(`CREATE TABLE IF NOT EXISTS pricing(id INTEGER PRIMARY KEY,document TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS subscriptions(account INTEGER PRIMARY KEY,plan TEXT NOT NULL)`)
sql.prepare('INSERT OR IGNORE INTO pricing VALUES(1,?)').run(JSON.stringify(initialPricing))
export function pricing():Pricing{
 return JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
}
export function assignedPlan(account:number,c=pricing()){
 const row=sql.prepare('SELECT plan FROM subscriptions WHERE account=?').get(account) as {plan:string}|undefined
 return c.plans.find(p=>p.id===(row?.plan??'start'))!
}
export function assign(account:number,id:string){
 sql.prepare('INSERT OR REPLACE INTO subscriptions VALUES(?,?)').run(account,id)
}
export function hasOption(account:number,option:string,c=pricing()):boolean{
 const plan=assignedPlan(account,c)
 return Array.isArray(plan?.options)&&plan.options.includes(option)
}
const id=z.string().regex(/^[a-z0-9-]{1,50}$/)
const title=z.string().trim().min(1)
const schema=z.object({
 revision:z.number().int(),options:z.array(z.object({id,name:title.max(90)})).max(60),
 plans:z.array(z.object({id,name:title.max(40),price:z.number().int().min(0).max(9999999),
 description:z.string().trim().max(180),limit:z.number().int().min(0).max(10000),
 online:z.boolean(),status:z.enum(['active','soon','hidden']),options:z.array(id).max(60)})).min(1).max(30)
})
const unique=(a:string[])=>new Set(a).size===a.length
export function pricingRoutes(app:Express,audit:(event:string,detail:string)=>void){
 app.get('/api/plans',(_,res)=>{
  const c=pricing(),plans=c.plans.filter(p=>p.status!=='hidden')
  res.set('Cache-Control','no-store').json({...c,plans,options:c.options.filter(o=>plans.some(p=>p.options.includes(o.id)))})
 })
 app.post('/api/admin/pricing',(req,res)=>{
  const result=schema.safeParse(req.body)
  if(!result.success){res.status(400).send('Проверьте поля, количество тарифов и опций.');return}
  const c=result.data,old=pricing()
  if(c.revision!==old.revision){res.status(409).send('Тарифы уже изменены. Обновите страницу и повторите правку.');return}
  for(const list of [c.plans,c.options]){
   if(!unique(list.map(p=>p.id))||!unique(list.map(p=>p.name.toLowerCase()))){res.status(400).send('Названия не должны повторяться.');return}
  }
  if(!c.plans.some(p=>p.status==='active')||old.plans.some(p=>!c.plans.some(q=>q.id===p.id))){
   res.status(400).send('Оставьте хотя бы один доступный тариф. Ненужные тарифы можно скрыть.');return
  }
  if(c.plans.some(p=>!unique(p.options)||p.options.some(k=>!c.options.some(o=>o.id===k)))){
   res.status(400).send('Проверьте набор опций.');return
  }
  c.revision++
  sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(c))
  audit('Обновлены тарифы и опции','Версия '+c.revision)
  res.json(c)
 })
 app.post('/api/admin/subscription',(req,res)=>{
  const {account,plan}=req.body??{}
  const p=pricing().plans.find(x=>x.id===plan&&x.status==='active')
  if(!p||!Number.isSafeInteger(account)||!sql.prepare('SELECT 1 FROM owners WHERE id=?').get(account)){
   res.status(400).send('Выберите доступный тариф и организацию.');return
  }
  assign(account,p.id)
  audit('Изменён тариф','№ '+account+' · '+p.name)
  res.json(true)
 })
}
