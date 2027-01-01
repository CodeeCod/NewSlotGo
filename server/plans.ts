import type {Express} from 'express'
import { sendApiError } from './api-error'
import {z} from 'zod'
import {sql} from './storage'
import {initialPricing,type Pricing} from '../shared/plans'

sql.exec(`CREATE TABLE IF NOT EXISTS pricing(id INTEGER PRIMARY KEY,document TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS subscriptions(account INTEGER PRIMARY KEY,plan TEXT NOT NULL)`)
sql.prepare('INSERT OR IGNORE INTO pricing VALUES(1,?)').run(JSON.stringify(initialPricing))
const storedPricing = sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}
const storedDocument = JSON.parse(storedPricing.document) as Pricing
// Migrate the former shared branch limit into every plan that includes the branches option.
const legacyBranchLimit = Math.max(0, Number((storedDocument.options as Array<{id:string,limit?:number}>).find(item=>item.id==='branches')?.limit)||0)
let branchLimitsMigrated=false
for(const plan of storedDocument.plans){
 if(plan.options.includes('branches')&&plan.optionLimits?.branches===undefined){plan.optionLimits={...plan.optionLimits,branches:legacyBranchLimit};branchLimitsMigrated=true}
}
for(const option of storedDocument.options as Array<{id:string,name:string,limit?:number}>){if(option.id==='branches'&&option.limit!==undefined){delete option.limit;branchLimitsMigrated=true}}
if(branchLimitsMigrated){storedDocument.revision++;sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(storedDocument))}
const systemOptions = [
 {id:'push',name:'Push-уведомления'},
 {id:'telegram',name:'Telegram-бот SlotGo'},
 {id:'vk',name:'Уведомления через VK'},
 {id:'sms',name:'SMS через GreenSMS'},
 {id:'smstraffic',name:'SMS через SMS Traffic',enabled:true},
 {id:'crm',name:'CRM и история клиентов',enabled:true}
]
const missingOptions = systemOptions.filter(option=>!storedDocument.options.some(item=>item.id===option.id))
const crmOptionWasAdded=missingOptions.some(option=>option.id==='crm')
let optionsMigrated=missingOptions.length>0
if(missingOptions.length)storedDocument.options.push(...missingOptions)
// CRM is globally available after migration; the superadministrator can disable it later.
const crmOption=storedDocument.options.find(item=>item.id==='crm')
if(crmOption&&crmOption.enabled===undefined){crmOption.enabled=true;optionsMigrated=true}
// Telegram is a platform-wide switch as well as a plan entitlement.
const telegramOption=storedDocument.options.find(item=>item.id==='telegram')
if(telegramOption&&telegramOption.enabled===undefined){telegramOption.enabled=true;optionsMigrated=true}
// VK is globally controlled and additionally assigned to individual plans.
const vkOption=storedDocument.options.find(item=>item.id==='vk')
if(vkOption&&vkOption.enabled===undefined){vkOption.enabled=true;optionsMigrated=true}
// SMS through GreenSMS and the SMS Traffic shared account are globally available by default.
// Their system options remain protected and are hidden from tariffs when the corresponding integration is disabled.
for (const optionId of ['sms','smstraffic']) {
 const option=storedDocument.options.find(item=>item.id===optionId)
 if(option&&option.enabled===undefined){option.enabled=true;optionsMigrated=true}
}
if(optionsMigrated){
 storedDocument.revision++
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(storedDocument))
}
const requiredPlans=initialPricing.plans.filter(plan=>plan.id==='business'||plan.id==='professional')
let plansMigrated=false
for(const required of requiredPlans){
 const existing=storedDocument.plans.find(plan=>plan.id===required.id)
 if(!existing){storedDocument.plans.push(required);plansMigrated=true}
 else if(required.id==='business'&&existing.status==='soon'){existing.status='active';existing.description=required.description;plansMigrated=true}
 else if(required.id==='professional'&&existing.status!=='active'){existing.status='active';existing.description=required.description;plansMigrated=true}
}
// Add CRM to the Professional plan only during the one-time introduction of this system option.
// Subsequent administrator edits to individual plans must survive server restarts.
const professionalPlan=storedDocument.plans.find(plan=>plan.id==='professional')
if(crmOptionWasAdded&&professionalPlan&&!professionalPlan.options.includes('crm')){professionalPlan.options.push('crm');plansMigrated=true}
if(plansMigrated){storedDocument.revision++;sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(storedDocument))}
const protectedOptionIds = new Set(['calendar','services','branches','reports','push','telegram','vk','sms','smstraffic','crm'])
export function pricing():Pricing{
 return JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
}
export function optionLimit(account:number,option:string,c=pricing()):number{
 const plan=assignedPlan(account,c)
 return option==='branches'&&plan.options.includes(option)?Math.max(0,Number(plan.optionLimits?.branches)||0):0
}
export function activeBranchCount(account:number):number{
 const table=sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='branches'").get()
 if(!table)return 1
 const row=sql.prepare('SELECT COUNT(*) AS count,MAX(CASE WHEN id=0 THEN 1 ELSE 0 END) AS has_main FROM branches WHERE account=? AND active=1').get(account) as {count:number,has_main:number|null}
 return Number(row.count)+(row.has_main?0:1)
}
export function assignedPlan(account:number,c=pricing()){
 const row=sql.prepare('SELECT plan FROM subscriptions WHERE account=?').get(account) as {plan:string}|undefined
 const plan=c.plans.find(p=>p.id===(row?.plan??'start'))!
 const disabledOptions=new Set(c.options.filter(option=>option.enabled===false).map(option=>option.id))
 return {...plan,options:plan.options.filter(option=>!disabledOptions.has(option)),optionLimits:{branches:Math.max(0,Number(plan.optionLimits?.branches)||0)}}
}
export function assign(account:number,id:string){
 sql.prepare('INSERT OR REPLACE INTO subscriptions VALUES(?,?)').run(account,id)
}
export function hasOption(account:number,option:string,c=pricing()):boolean{
 const plan=assignedPlan(account,c)
 return Array.isArray(plan?.options)&&plan.options.includes(option)
}
export function isOptionGloballyEnabled(option:string,c=pricing()):boolean{
 return c.options.some(item=>item.id===option&&item.enabled!==false)
}
export function setOptionGloballyEnabled(option:string,enabled:boolean):Pricing{
 return sql.transaction(()=>{
  const current=pricing()
  const target=current.options.find(item=>item.id===option)
  if(!target)throw new Error('Системная опция «'+option+'» не найдена.')
  if(target.enabled!==enabled){target.enabled=enabled;current.revision++;sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(current))}
  return current
 }).immediate()
}
export function activeEmployeeCount(account:number):number{
 const table=sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='members'").get()
 if(!table)return 0
 const rows=sql.prepare('SELECT profile FROM members WHERE account=?').all(account) as {profile:string}[]
 let count=0
 for(const row of rows){try{if(JSON.parse(row.profile)?.active===true)count++}catch{}}
 return count
}
const id=z.string().regex(/^[a-z0-9-]{1,50}$/)
const title=z.string().trim().min(1)
const schema=z.object({
 revision:z.number().int(),options:z.array(z.object({id,name:title.max(90),enabled:z.boolean().optional()})).max(60),
 plans:z.array(z.object({id,name:title.max(40),price:z.number().int().min(0).max(9999999),
 description:z.string().trim().max(180),limit:z.number().int().min(0).max(10000),
 online:z.boolean(),status:z.enum(['active','soon','hidden']),options:z.array(id).max(60),optionLimits:z.object({branches:z.number().int().min(0).max(10000).optional()}).optional()})).min(1).max(30)
})
const unique=(a:string[])=>new Set(a).size===a.length
export function pricingRoutes(app:Express,audit:(event:string,detail:string)=>void){
 app.get('/api/plans',(_,res)=>{
  const c=pricing(),enabled=new Set(c.options.filter(option=>option.enabled!==false).map(option=>option.id))
  const plans=c.plans.filter(p=>p.status!=='hidden').map(plan=>({...plan,options:plan.options.filter(option=>enabled.has(option))}))
  res.set('Cache-Control','no-store').json({...c,plans,options:c.options.filter(o=>enabled.has(o.id)&&plans.some(p=>p.options.includes(o.id)))})
 })
 app.post('/api/admin/pricing',(req,res)=>{
  const result=schema.safeParse(req.body)
  if(!result.success){sendApiError(res,400,'Проверьте поля, количество тарифов и опций.');return}
  const c=result.data
  for(const list of [c.plans,c.options]){
   if(!unique(list.map(p=>p.id))||!unique(list.map(p=>p.name.toLowerCase()))){sendApiError(res,400,'Названия не должны повторяться.');return}
  }
  if(!c.plans.some(p=>p.status==='active')){
   sendApiError(res,400,'Оставьте хотя бы один доступный тариф. Ненужные тарифы можно скрыть.');return
  }
  if(!c.plans.some(p=>p.id==='professional'&&p.status==='active')){
   sendApiError(res,400,'Тариф «Профессиональный» должен оставаться активным для новых регистраций.');return
  }
  if(!c.plans.some(p=>p.id==='start'&&p.status==='active')){
   sendApiError(res,400,'Бесплатный тариф «Старт» должен оставаться активным.');return
  }
  if(c.plans.some(p=>!unique(p.options)||p.options.some(k=>!c.options.some(o=>o.id===k)))){
   sendApiError(res,400,'Проверьте набор опций.');return
  }
  const saved=sql.transaction(()=>{
   const old=pricing()
   if(c.revision!==old.revision)return {status:409 as const,message:'Тарифы уже изменены. Обновите страницу и повторите правку.'}
   if(old.plans.some(p=>!c.plans.some(q=>q.id===p.id)))return {status:400 as const,message:'Оставьте хотя бы один доступный тариф. Ненужные тарифы можно скрыть.'}
   const removedSystemOption=old.options.find(option=>protectedOptionIds.has(option.id)&&!c.options.some(next=>next.id===option.id))
   if(removedSystemOption)return {status:400 as const,message:'Системную опцию «'+removedSystemOption.name+'» удалить нельзя.'}
   const organizations=sql.prepare("SELECT owners.id AS account,COALESCE(subscriptions.plan,'start') AS plan FROM owners LEFT JOIN subscriptions ON subscriptions.account=owners.id").all() as {account:number,plan:string}[]
   for(const organization of organizations){
    const target=c.plans.find(p=>p.id===organization.plan)
    const branchLimit=target?.options.includes('branches')?Math.max(0,Number(target.optionLimits?.branches)||0):0
    if(branchLimit){
     const active=activeBranchCount(organization.account)
     if(active>branchLimit)return {status:409 as const,message:'Нельзя уменьшить лимит филиалов: у организации № '+organization.account+' активно филиалов '+active+', новый лимит — '+branchLimit+'. Сначала отправьте лишние филиалы в архив.'}
    }
    if(target?.limit){
     const active=activeEmployeeCount(organization.account)
     if(active>target.limit)return {status:409 as const,message:'Нельзя уменьшить лимит тарифа «'+target.name+'»: у организации № '+organization.account+' активно сотрудников '+active+', новый лимит — '+target.limit+'. Сначала сократите активную команду.'}
    }
   }
   c.revision++
   sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(c))
   return {status:200 as const,pricing:c}
  }).immediate()
  if(saved.status!==200){res.status(saved.status).send(saved.message);return}
  audit('Обновлены тарифы и опции','Версия '+saved.pricing.revision)
  res.json(saved.pricing)
 })
 app.post('/api/admin/subscription',(req,res)=>{
  const {account,plan}=req.body??{}
  const p=pricing().plans.find(x=>x.id===plan&&x.status==='active')
  if(!p||!Number.isSafeInteger(account)||!sql.prepare('SELECT 1 FROM owners WHERE id=?').get(account)){
   sendApiError(res,400,'Выберите доступный тариф и организацию.');return
  }
  const result=sql.transaction(()=>{
   const active=activeEmployeeCount(account)
   if(p.limit&&active>p.limit)return {ok:false as const,active}
   const branchLimit=p.options.includes('branches')?Math.max(0,Number(p.optionLimits?.branches)||0):0
   const branches=activeBranchCount(account)
   if(branchLimit&&branches>branchLimit)return {ok:false as const,activeBranches:branches,branchLimit}
   assign(account,p.id)
   // An administrator grants access without collecting payment; never turn that grant into a refundable paid period.
   const walletTable=sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='billing_wallets'").get()
   if(walletTable)sql.prepare("UPDATE billing_wallets SET period_plan_id=?,period_plan_price_kop=NULL,period_price_fixed_at=?,period_price_source='admin' WHERE account=? AND period_price_source NOT IN ('renewal','owner_change')").run(p.id,Date.now(),account)
   return {ok:true as const}
  }).immediate()
  if(!result.ok){
   if('activeBranches' in result){sendApiError(res,409,'Нельзя назначить тариф «'+p.name+'»: у организации активно филиалов '+result.activeBranches+', лимит тарифа — '+result.branchLimit+'. Сначала отправьте лишние филиалы в архив.');return}
   sendApiError(res,409,'Нельзя назначить тариф «'+p.name+'»: у организации активно сотрудников '+result.active+', лимит тарифа — '+p.limit+'. Сначала сократите активную команду.')
   return
  }
  audit('Изменён тариф','№ '+account+' · '+p.name)
  res.json(true)
 })
}
