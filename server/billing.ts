import type {Express} from 'express'
import { sendApiError } from './api-error'
import {z} from 'zod'
import {sql} from './storage'
import {assignedPlan,assign,pricing,activeEmployeeCount,activeBranchCount} from './plans'
import type {Plan} from '../shared/plans'

sql.exec(`CREATE TABLE IF NOT EXISTS billing_wallets(
 account INTEGER PRIMARY KEY REFERENCES owners(id), balance_kop INTEGER NOT NULL DEFAULT 0,
 debt_kop INTEGER NOT NULL DEFAULT 0, next_charge_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 trial_ends_at INTEGER, pending_plan TEXT, pending_plan_at INTEGER,
 period_plan_id TEXT, period_plan_price_kop INTEGER, period_price_fixed_at INTEGER,
 period_price_source TEXT NOT NULL DEFAULT 'unknown'
);
CREATE TABLE IF NOT EXISTS billing_plan_history(
 id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, from_plan TEXT NOT NULL, to_plan TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('scheduled_downgrade','cancelled','applied','upgraded')),
 effective_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS billing_ledger(
 id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, amount_kop INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('topup','charge','debt','debt_payment','plan_credit')),
 description TEXT NOT NULL, period TEXT, actor TEXT, created_at INTEGER NOT NULL,
 UNIQUE(account,kind,period)
);
CREATE TABLE IF NOT EXISTS billing_proration_events(
 id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, from_plan TEXT NOT NULL, to_plan TEXT NOT NULL,
 current_price_kop INTEGER, target_price_kop INTEGER NOT NULL, period_started_at INTEGER NOT NULL,
 period_ends_at INTEGER NOT NULL, calculated_at INTEGER NOT NULL, delta_kop INTEGER NOT NULL,
 charged_kop INTEGER NOT NULL, credited_kop INTEGER NOT NULL, debt_payment_kop INTEGER NOT NULL,
 price_source TEXT NOT NULL, operation_key TEXT NOT NULL UNIQUE
);`)
const addMonth=(stamp:number)=>{const d=new Date(stamp);const day=d.getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+1);const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();d.setUTCDate(Math.min(day,last));return d.getTime()}
const subtractMonth=(stamp:number)=>{const d=new Date(stamp);const day=d.getUTCDate();const currentLast=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-1);const previousLast=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();d.setUTCDate(day===currentLast?previousLast:Math.min(day,previousLast));return d.getTime()}
const ledgerDefinition=sql.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='billing_ledger'").get() as {sql:string}|undefined
if(ledgerDefinition&&!ledgerDefinition.sql.includes("'plan_credit'")){
 sql.exec(`ALTER TABLE billing_ledger RENAME TO billing_ledger_legacy;
 CREATE TABLE billing_ledger(
  id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, amount_kop INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('topup','charge','debt','debt_payment','plan_credit')),
  description TEXT NOT NULL, period TEXT, actor TEXT, created_at INTEGER NOT NULL,
  UNIQUE(account,kind,period)
 );
 INSERT INTO billing_ledger(id,account,amount_kop,kind,description,period,actor,created_at)
 SELECT id,account,amount_kop,kind,description,period,actor,created_at FROM billing_ledger_legacy;
 DROP TABLE billing_ledger_legacy;`)
}
const walletColumns=sql.prepare('PRAGMA table_info(billing_wallets)').all() as {name:string}[]
if(!walletColumns.some(column=>column.name==='trial_ends_at'))sql.exec('ALTER TABLE billing_wallets ADD COLUMN trial_ends_at INTEGER')
if(!walletColumns.some(column=>column.name==='pending_plan'))sql.exec('ALTER TABLE billing_wallets ADD COLUMN pending_plan TEXT')
if(!walletColumns.some(column=>column.name==='pending_plan_at'))sql.exec('ALTER TABLE billing_wallets ADD COLUMN pending_plan_at INTEGER')
if(!walletColumns.some(column=>column.name==='period_started_at'))sql.exec('ALTER TABLE billing_wallets ADD COLUMN period_started_at INTEGER')
if(!walletColumns.some(column=>column.name==='period_plan_id'))sql.exec('ALTER TABLE billing_wallets ADD COLUMN period_plan_id TEXT')
if(!walletColumns.some(column=>column.name==='period_plan_price_kop'))sql.exec('ALTER TABLE billing_wallets ADD COLUMN period_plan_price_kop INTEGER')
if(!walletColumns.some(column=>column.name==='period_price_fixed_at'))sql.exec('ALTER TABLE billing_wallets ADD COLUMN period_price_fixed_at INTEGER')
if(!walletColumns.some(column=>column.name==='period_price_source'))sql.exec("ALTER TABLE billing_wallets ADD COLUMN period_price_source TEXT NOT NULL DEFAULT 'legacy_unknown'")
// Existing wallets are deliberately left with an unknown historical price: the current catalogue is not proof of what was paid.
const walletsWithoutPeriodStart=sql.prepare('SELECT account,next_charge_at FROM billing_wallets WHERE period_started_at IS NULL').all() as {account:number,next_charge_at:number}[]
for(const wallet of walletsWithoutPeriodStart)sql.prepare('UPDATE billing_wallets SET period_started_at=? WHERE account=?').run(subtractMonth(wallet.next_charge_at),wallet.account)
// Retire legacy deferred changes: all future plan changes now use immediate prorated settlement.
const legacyPending=sql.prepare('SELECT account,pending_plan,next_charge_at FROM billing_wallets WHERE pending_plan IS NOT NULL').all() as {account:number,pending_plan:string,next_charge_at:number}[]
if(legacyPending.length)sql.transaction(()=>{
 for(const item of legacyPending){
  const current=sql.prepare('SELECT plan FROM subscriptions WHERE account=?').get(item.account) as {plan:string}|undefined
  sql.prepare("INSERT INTO billing_plan_history(account,from_plan,to_plan,action,effective_at,created_at) VALUES(?,?,?,'cancelled',?,?)").run(item.account,item.pending_plan,current?.plan||'unknown',Date.now(),Date.now())
 }
 sql.exec('UPDATE billing_wallets SET pending_plan=NULL,pending_plan_at=NULL')
}).immediate()

export function ensureWallet(account:number,now=Date.now()){
 const plan=assignedPlan(account),freePrice=plan.price===0
 sql.prepare("INSERT OR IGNORE INTO billing_wallets(account,balance_kop,debt_kop,next_charge_at,updated_at,trial_ends_at,period_started_at,period_plan_id,period_plan_price_kop,period_price_fixed_at,period_price_source) VALUES(?,0,0,?,?,NULL,?,?,?,?,?)")
  .run(account,addMonth(now),now,now,plan.id,freePrice?0:null,now,freePrice?'free':'unknown')
}
export function startProfessionalTrial(account:number,now=Date.now()){
 const professional=pricing().plans.find(plan=>plan.id==='professional'&&plan.status==='active')
 if(!professional)throw new Error('Тариф «Профессиональный» должен быть активен для регистрации новых организаций.')
 ensureWallet(account,now)
 return sql.transaction(()=>{
  const wallet=sql.prepare('SELECT trial_ends_at FROM billing_wallets WHERE account=?').get(account) as {trial_ends_at:number|null}
  if(wallet?.trial_ends_at)return wallet.trial_ends_at
  const trialEndsAt=now+30*24*60*60*1000
  assign(account,'professional')
  sql.prepare("UPDATE billing_wallets SET next_charge_at=?,trial_ends_at=?,period_started_at=?,period_plan_id='professional',period_plan_price_kop=0,period_price_fixed_at=?,period_price_source='trial',updated_at=? WHERE account=?").run(trialEndsAt,trialEndsAt,now,now,now,account)
  return trialEndsAt
 }).immediate()
}
export function billingSummary(account:number,now=Date.now()){
 ensureWallet(account,now)
 const wallet=sql.prepare('SELECT balance_kop,debt_kop,next_charge_at,trial_ends_at,pending_plan,pending_plan_at,period_started_at,period_plan_id,period_plan_price_kop,period_price_fixed_at,period_price_source FROM billing_wallets WHERE account=?').get(account) as any
 const rates=pricing(),current=assignedPlan(account,rates),periodPlan=wallet.period_plan_id?rates.plans.find(plan=>plan.id===wallet.period_plan_id)||current:current,pendingPlan=wallet.pending_plan?rates.plans.find(plan=>plan.id===wallet.pending_plan)||null:null
 const nextPlan=pendingPlan??current,currentCatalogPriceKop=periodPlan.price*100
 return {balanceKop:wallet.balance_kop,debtKop:wallet.debt_kop,nextChargeAt:wallet.next_charge_at,periodStartedAt:wallet.period_started_at??subtractMonth(wallet.next_charge_at),periodPlanId:wallet.period_plan_id??null,periodPlanPriceKop:wallet.period_plan_price_kop??null,periodPriceFixedAt:wallet.period_price_fixed_at??null,periodPriceSource:wallet.period_price_source??'unknown',currentCatalogPriceKop,nextRenewalPriceKop:nextPlan.price*100,priceChanged:wallet.period_plan_price_kop!==null&&wallet.period_plan_price_kop!==undefined&&wallet.period_plan_price_kop!==currentCatalogPriceKop,trialEndsAt:wallet.trial_ends_at??null,trialActive:!!wallet.trial_ends_at&&wallet.trial_ends_at>now,pendingPlan:pendingPlan?{id:pendingPlan.id,name:pendingPlan.name,price:pendingPlan.price}:null,pendingPlanAt:wallet.pending_plan_at??null,overdue:wallet.debt_kop>0,currency:'RUB'}
}
export function ledger(account:number){
 ensureWallet(account)
 return sql.prepare('SELECT id,amount_kop AS amountKop,kind,description,period,actor,created_at AS createdAt FROM billing_ledger WHERE account=? ORDER BY id DESC LIMIT 100').all(account)
}
export function planHistory(account:number){
 return sql.prepare('SELECT id,from_plan AS fromPlan,to_plan AS toPlan,action,effective_at AS effectiveAt,created_at AS createdAt FROM billing_plan_history WHERE account=? ORDER BY id DESC LIMIT 100').all(account)
}
export function prorationEvents(account:number){
 return sql.prepare('SELECT id,from_plan AS fromPlan,to_plan AS toPlan,current_price_kop AS currentPriceKop,target_price_kop AS targetPriceKop,period_started_at AS periodStartedAt,period_ends_at AS periodEndsAt,calculated_at AS calculatedAt,delta_kop AS deltaKop,charged_kop AS chargedKop,credited_kop AS creditedKop,debt_payment_kop AS debtPaymentKop,price_source AS priceSource FROM billing_proration_events WHERE account=? ORDER BY id DESC LIMIT 100').all(account)
}
export function processDueSubscriptions(now=Date.now()){
 const existing=sql.prepare('SELECT id FROM owners WHERE id NOT IN (SELECT account FROM billing_wallets)').all() as {id:number}[]
 for(const row of existing)ensureWallet(row.id,now)
 const accounts=sql.prepare('SELECT account FROM billing_wallets WHERE next_charge_at<=?').all(now) as {account:number}[]
 let charged=0,debts=0,downgraded=0
 for(const {account} of accounts){
  sql.transaction(()=>{
   const wallet=sql.prepare('SELECT balance_kop,debt_kop,next_charge_at,trial_ends_at,pending_plan,pending_plan_at FROM billing_wallets WHERE account=?').get(account) as any
   if(!wallet||wallet.next_charge_at>now)return
   let due=wallet.next_charge_at,balance=wallet.balance_kop,debt=wallet.debt_kop
   let periodStartedAt:number|undefined
  let renewedPlan:Plan|undefined
   while(due<=now){
    let periodPlan:Plan|undefined
    if(wallet.pending_plan&&wallet.pending_plan_at!==null&&wallet.pending_plan_at<=due){
     const pending=pricing().plans.find(plan=>plan.id===wallet.pending_plan&&plan.status==='active')
     if(pending){
      const previous=sql.prepare('SELECT plan FROM subscriptions WHERE account=?').get(account) as {plan:string}|undefined
      assign(account,pending.id);periodPlan=pending;downgraded++
      sql.prepare("INSERT INTO billing_plan_history(account,from_plan,to_plan,action,effective_at,created_at) VALUES(?,?,?,'applied',?,?)").run(account,previous?.plan||'unknown',pending.id,due,now)
     }
     sql.prepare('UPDATE billing_wallets SET pending_plan=NULL,pending_plan_at=NULL WHERE account=?').run(account)
     wallet.pending_plan=null;wallet.pending_plan_at=null
    }
    const period=new Date(due).toISOString().slice(0,7)
    if(wallet.trial_ends_at===null){
     const current=periodPlan??assignedPlan(account),price=current.price*100
     renewedPlan=current
     if(price>0){
      const paid=Math.min(balance,price),missing=price-paid
      if(paid>0){
       balance-=paid;charged++
       sql.prepare("INSERT OR IGNORE INTO billing_ledger(account,amount_kop,kind,description,period,created_at) VALUES(?,?,'charge',?,?,?)").run(account,-paid,'Абонентская плата · '+current.name,period,now)
      }
      if(missing>0){
       debt+=missing;debts++
       sql.prepare("INSERT OR IGNORE INTO billing_ledger(account,amount_kop,kind,description,period,created_at) VALUES(?,?,'debt',?,?,?)").run(account,missing,'Задолженность · '+current.name,period,now)
      }
     }
    }else{
     const current=periodPlan??assignedPlan(account),rates=pricing()
     const start=rates.plans.find(plan=>plan.id==='start')
     const business=rates.plans.find(plan=>plan.id==='business'&&plan.status==='active')
     const affordable=(plan:Plan|undefined)=>!!plan&&plan.status==='active'&&(!plan.limit||activeEmployeeCount(account)<=plan.limit)&&(!plan.options.includes('branches')||!plan.optionLimits?.branches||activeBranchCount(account)<=plan.optionLimits.branches)&&debt===0&&balance>=plan.price*100
     let target:Plan|undefined=current
     if(current.id==='professional'&&!affordable(current))target=affordable(business)?business:start
     else if(!affordable(current))target=start
     if(!target)throw new Error('Не найден бесплатный тариф «Старт».')
     if(target.id!==current.id){assign(account,target.id);downgraded++}
     const price=target.price*100
     renewedPlan=target
     if(price>0){
      balance-=price;charged++
      sql.prepare("INSERT OR IGNORE INTO billing_ledger(account,amount_kop,kind,description,period,created_at) VALUES(?,?,'charge',?,?,?)").run(account,-price,'Абонентская плата · '+target.name,period,now)
     }else if(target.id!==current.id){
      sql.prepare("INSERT OR IGNORE INTO billing_ledger(account,amount_kop,kind,description,period,created_at) VALUES(?,0,'charge',?,?,?)").run(account,'Автоматический переход на тариф «'+target.name+'»','autoplan:'+due,now)
     }
    }
    periodStartedAt=due
    due=addMonth(due)
   }
   const fixedPeriodStart=periodStartedAt??subtractMonth(due)
   sql.prepare("UPDATE billing_wallets SET balance_kop=?,debt_kop=?,next_charge_at=?,period_started_at=?,period_plan_id=?,period_plan_price_kop=?,period_price_fixed_at=?,period_price_source='renewal',updated_at=? WHERE account=?").run(balance,debt,due,fixedPeriodStart,renewedPlan?.id??assignedPlan(account).id,(renewedPlan??assignedPlan(account)).price*100,fixedPeriodStart,now,account)
  }).immediate()
 }
 return {charged,debts,downgraded,processed:accounts.length}
}
export function credit(account:number,amountKop:number,actor:string,now=Date.now()){
 if(!Number.isSafeInteger(account)||account<=0)throw new Error('Некорректный аккаунт для пополнения.')
 if(!Number.isSafeInteger(amountKop)||amountKop<=0)throw new Error('Сумма пополнения должна быть положительным целым числом копеек.')
 ensureWallet(account,now)
 sql.transaction(()=>{
  const wallet=sql.prepare('SELECT balance_kop,debt_kop FROM billing_wallets WHERE account=?').get(account) as {balance_kop:number,debt_kop:number}|undefined
  if(!wallet)throw new Error('Балансовый счёт организации не найден.')
  const debtPayment=Math.min(wallet.debt_kop,amountKop),balanceCredit=amountKop-debtPayment
  sql.prepare('UPDATE billing_wallets SET balance_kop=balance_kop+?,debt_kop=debt_kop-?,updated_at=? WHERE account=?').run(balanceCredit,debtPayment,now,account)
  sql.prepare("INSERT INTO billing_ledger(account,amount_kop,kind,description,actor,created_at) VALUES(?,?,'topup',?,?,?)").run(account,amountKop,'Ручное пополнение баланса',actor,now)
  if(debtPayment)sql.prepare("INSERT INTO billing_ledger(account,amount_kop,kind,description,actor,created_at) VALUES(?,?,'debt_payment',?,?,?)").run(account,-debtPayment,'Погашение задолженности',actor,now)
 }).immediate()
 // Read the committed wallet only after the transaction has completed.
 return billingSummary(account,now)
}

export function changeOwnerPlan(account:number,planId:string,now=Date.now(),expectedQuote?:{currentPriceKop:number|null,targetPriceKop:number,prorationKop?:number}){
 ensureWallet(account,now)
 return sql.transaction(()=>{
  const target=pricing().plans.find(p=>p.id===planId&&p.status==='active')
  if(!target)return {ok:false as const,reason:'unavailable'}
  const owner=sql.prepare('SELECT 1 FROM owners WHERE id=?').get(account)
  if(!owner)return {ok:false as const,reason:'not_found'}
  const current=assignedPlan(account)
  const wallet=sql.prepare('SELECT balance_kop,debt_kop,next_charge_at,trial_ends_at,period_started_at FROM billing_wallets WHERE account=?').get(account) as {balance_kop:number,debt_kop:number,next_charge_at:number,trial_ends_at:number|null,period_started_at:number|null}
  if(current.id===target.id)return {ok:false as const,reason:'same_plan'}
  const activeEmployees=activeEmployeeCount(account)
  const branchLimit=target.options.includes('branches')?Math.max(0,Number(target.optionLimits?.branches)||0):0
  const activeBranches=activeBranchCount(account)
  // Lower limits never delete existing staff, branches, bookings or customer data.
  // They only restrict new operations through the regular entitlement checks.
  if(target.limit&&activeEmployees>target.limit)return {ok:false as const,reason:'employee_limit',activeEmployees,limit:target.limit}
  if(branchLimit&&activeBranches>branchLimit)return {ok:false as const,reason:'branch_limit',activeBranches,branchLimit}
  if(wallet.next_charge_at<=now)return {ok:false as const,reason:'period_expired'}
  const periodStart=wallet.period_started_at??subtractMonth(wallet.next_charge_at)
  const periodEnd=wallet.next_charge_at
  const periodDuration=Math.max(1,periodEnd-periodStart)
  const remaining=Math.max(0,Math.min(periodDuration,periodEnd-now))
  const walletPricing=sql.prepare('SELECT period_plan_price_kop,period_price_source FROM billing_wallets WHERE account=?').get(account) as {period_plan_price_kop:number|null,period_price_source:string}
  const inTrial=wallet.trial_ends_at!==null&&wallet.trial_ends_at>now
  // Only a recorded paid/owner-selected segment has a refundable monetary value.
  // Admin-granted access is free; legacy unknown prices are never reconstructed from today's catalogue.
  const frozenPriceKop=walletPricing.period_price_source==='admin'?0:walletPricing.period_plan_price_kop
  const hasReliablePrice=walletPricing.period_price_source==='admin'||(walletPricing.period_price_source==='renewal'||walletPricing.period_price_source==='owner_change'||walletPricing.period_price_source==='free')&&frozenPriceKop!==null
  const priceDifferenceKop=target.price*100-(hasReliablePrice?frozenPriceKop!:0)
  const deltaKop=inTrial||!hasReliablePrice?0:Math.sign(priceDifferenceKop)*Math.round(Math.abs(priceDifferenceKop)*remaining/periodDuration)
  const quoteCurrentPriceKop=inTrial?0:walletPricing.period_price_source==='admin'?0:hasReliablePrice?frozenPriceKop:null
  if(expectedQuote&&(expectedQuote.currentPriceKop!==quoteCurrentPriceKop||expectedQuote.targetPriceKop!==target.price*100||(expectedQuote.prorationKop!==undefined&&expectedQuote.prorationKop!==deltaKop)))return {ok:false as const,reason:'quote_changed',billing:billingSummary(account,now),currentPriceKop:quoteCurrentPriceKop,targetPriceKop:target.price*100,prorationKop:deltaKop}
  const changeSequence=(sql.prepare('SELECT COUNT(*) AS count FROM billing_plan_history WHERE account=? AND created_at=?').get(account,now) as {count:number}).count
  const periodKey=`plan-change:${account}:${periodStart}:${now}:${changeSequence}:${current.id}:${target.id}`
  let balance=wallet.balance_kop,debt=wallet.debt_kop,debtPaymentKop=0
  if(!inTrial&&deltaKop>0){
   if(debt>0||balance<deltaKop)return {ok:false as const,reason:'insufficient_funds',requiredKop:deltaKop,balanceKop:balance}
   balance-=deltaKop
   sql.prepare("INSERT INTO billing_ledger(account,amount_kop,kind,description,period,created_at) VALUES(?,?,'charge',?,?,?)")
    .run(account,-deltaKop,'Пропорциональный перерасчёт при переходе на тариф «'+target.name+'»',periodKey,now)
  }else if(!inTrial&&deltaKop<0){
   const creditKop=-deltaKop
   const debtPayment=Math.min(debt,creditKop)
   debtPaymentKop=debtPayment
   const balanceCredit=creditKop-debtPayment
   debt-=debtPayment
   balance+=balanceCredit
   sql.prepare("INSERT INTO billing_ledger(account,amount_kop,kind,description,period,created_at) VALUES(?,?,'plan_credit',?,?,?)")
    .run(account,creditKop,'Кредит за пропорциональное понижение тарифа «'+target.name+'»',periodKey,now)
   if(debtPayment>0)sql.prepare("INSERT INTO billing_ledger(account,amount_kop,kind,description,period,created_at) VALUES(?,?,'debt_payment',?,?,?)")
    .run(account,-debtPayment,'Погашение задолженности за счёт перерасчёта тарифа',periodKey+':debt',now)
  }
  const nextPriceSource=inTrial?'trial':'owner_change'
  sql.prepare('UPDATE billing_wallets SET balance_kop=?,debt_kop=?,pending_plan=NULL,pending_plan_at=NULL,period_plan_id=?,period_plan_price_kop=?,period_price_fixed_at=?,period_price_source=?,updated_at=? WHERE account=?').run(balance,debt,target.id,inTrial?0:target.price*100,now,nextPriceSource,now,account)
  const chargedKop=!inTrial&&deltaKop>0?deltaKop:0,creditedKop=!inTrial&&deltaKop<0?-deltaKop:0,auditCurrentPriceKop=inTrial?0:hasReliablePrice?frozenPriceKop:null
  sql.prepare('INSERT INTO billing_proration_events(account,from_plan,to_plan,current_price_kop,target_price_kop,period_started_at,period_ends_at,calculated_at,delta_kop,charged_kop,credited_kop,debt_payment_kop,price_source,operation_key) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
   .run(account,current.id,target.id,auditCurrentPriceKop,target.price*100,periodStart,periodEnd,now,deltaKop,chargedKop,creditedKop,debtPaymentKop,walletPricing.period_price_source,periodKey)
  assign(account,target.id)
  const action=target.price>current.price?'upgraded':'applied'
  sql.prepare("INSERT INTO billing_plan_history(account,from_plan,to_plan,action,effective_at,created_at) VALUES(?,?,?,?,?,?)")
   .run(account,current.id,target.id,action,now,now)
  return {ok:true as const,fromPlan:current,plan:target,prorationKop:deltaKop,creditedKop,chargedKop,billing:billingSummary(account,now)}
 }).immediate()
}
const topupSchema=z.object({account:z.number().int().positive(),amount:z.number().finite().min(0.01).max(10000000)})
export function billingRoutes(app:Express,audit:(event:string,detail:string)=>void){
 app.get('/api/admin/billing/:account',(req,res)=>{
  const account=Number(req.params.account)
  if(!Number.isSafeInteger(account)||!sql.prepare('SELECT 1 FROM owners WHERE id=?').get(account)){sendApiError(res,404,'Не найдено.');return}
  res.json({wallet:billingSummary(account),ledger:ledger(account),planHistory:planHistory(account),prorationEvents:prorationEvents(account)})
 })
 app.post('/api/admin/billing/topup',(req,res)=>{
  // This route must be mounted behind the superadmin session middleware in admin.ts.
  if(typeof res.locals.adminKey!=='string'||!res.locals.adminKey){sendApiError(res,401,'Требуется авторизация.');return}
  const p=topupSchema.safeParse(req.body)
  if(!p.success||!sql.prepare('SELECT 1 FROM owners WHERE id=?').get(p.data?.account)){sendApiError(res,400,'Укажите организацию и сумму пополнения в рублях.');return}
  const actor=(sql.prepare('SELECT email FROM platform_admin WHERE id=1').get() as {email:string}|undefined)?.email||'Суперадминистратор'
  const result=credit(p.data.account,Math.round(p.data.amount*100),actor)
  audit('Пополнен виртуальный баланс',`Организация № ${p.data.account} · +${(Math.round(p.data.amount*100)/100).toFixed(2)} ₽`)
  res.json({wallet:result,ledger:ledger(p.data.account)})
 })
}
setInterval(()=>{try{processDueSubscriptions()}catch(error){console.error('Subscription billing failed',error)}},60_000).unref()
