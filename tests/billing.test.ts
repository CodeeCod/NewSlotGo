import test, {after} from 'node:test'
import express from 'express'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const directory=await mkdtemp(join(tmpdir(),'newslotgo-billing-'))
process.env.SLOTGO_DB=join(directory,'billing.sqlite')
process.env.NODE_ENV='test'
const {sql}=await import('../server/storage')
sql.exec('CREATE TABLE owners(id INTEGER PRIMARY KEY,email TEXT,owner TEXT,company TEXT,biz INTEGER,salt TEXT,pass BLOB); CREATE TABLE platform_admin(id INTEGER PRIMARY KEY,email TEXT,salt TEXT,pass BLOB)')
const {assign}=await import('../server/plans')
const {ensureWallet,billingSummary,ledger,processDueSubscriptions,credit,changeOwnerPlan,billingRoutes,prorationEvents}=await import('../server/billing')
const now=Date.UTC(2026,0,31,12)
sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(1,?,?,?,0)').run('billing@example.test','Владелец','Тестовая организация')
const pricing=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
pricing.plans=[{...pricing.plans[0],id:'start',name:'Старт',price:0,status:'active' as const},{...pricing.plans[0],id:'paid',name:'Платный',price:990,status:'active' as const}]
sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing))
assign(1,'paid')
ensureWallet(1,now)
const februaryDue=Date.UTC(2026,1,28,12)
const assignedPlanForTest=(account:number)=>(sql.prepare('SELECT plan FROM subscriptions WHERE account=?').get(account) as {plan:string}).plan
function resetPlanChangeFixture(){
 const current=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const paid=current.plans.find((plan:any)=>plan.id==='paid')||{...current.plans[0],id:'paid',name:'Платный',price:990,status:'active'}
 const start={...paid,id:'start',name:'Старт',price:0,limit:0,status:'active'}
 current.plans=[start,paid,{...paid,id:'premium',name:'Премиум',price:1490,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(current))
 assign(1,'premium')
 const due=Date.UTC(2030,0,31,12)
 const periodStart=Date.UTC(2029,11,31,12)
 sql.prepare("UPDATE billing_wallets SET balance_kop=500000,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,pending_plan=NULL,pending_plan_at=NULL,period_plan_id='premium',period_plan_price_kop=149000,period_price_fixed_at=?,period_price_source='renewal' WHERE account=1").run(due,periodStart,periodStart)
 return due
}

const app=express()
app.use(express.json())
app.use('/api/admin',(req,res,next)=>{res.locals.adminKey='test-superadmin-session';next()})
billingRoutes(app,()=>{})
const server=app.listen(0)
const baseUrl=await new Promise<string>(resolve=>server.once('listening',()=>resolve('http://127.0.0.1:'+((server.address() as any).port))))

after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));sql.close();await rm(directory,{recursive:true,force:true})})

test('monthly subscription fee is deducted in rubles converted to kopecks',()=>{
 sql.prepare('UPDATE billing_wallets SET balance_kop=250000,next_charge_at=? WHERE account=1').run(februaryDue)
 const result=processDueSubscriptions(februaryDue)
 assert.equal(result.charged,1)
 assert.equal(billingSummary(1).balanceKop,151000)
 assert.equal(billingSummary(1).debtKop,0)
 assert.equal(ledger(1).filter((x:any)=>x.kind==='charge')[0].amountKop,-99000)
})

test('repeated scheduler runs do not charge the same billing period twice',()=>{
 const before=ledger(1).length
 processDueSubscriptions(februaryDue)
 assert.equal(ledger(1).length,before)
 assert.equal(billingSummary(1).balanceKop,151000)
})

test('insufficient funds create debt without making the balance negative and pause billing access',()=>{
 const nextDue=billingSummary(1).nextChargeAt
 sql.prepare('UPDATE billing_wallets SET balance_kop=1200,next_charge_at=? WHERE account=1').run(nextDue)
 processDueSubscriptions(nextDue)
 const wallet=billingSummary(1)
 assert.equal(wallet.balanceKop,0)
 assert.equal(wallet.debtKop,97800)
 assert.equal(wallet.overdue,true)
})

test('manual top-up pays debt first and credits the remaining rubles',()=>{
 const result=credit(1,150000,'admin@example.test',februaryDue+1)
 assert.equal(result.debtKop,0)
 assert.equal(result.balanceKop,52200)
 assert.equal(result.overdue,false)
 const entries=ledger(1)
 assert.equal(entries[0].kind,'debt_payment')
 assert.equal(entries[0].amountKop,-97800)
 assert.equal(entries[1].kind,'topup')
 assert.equal(entries[1].amountKop,150000)
})

test('new organizations receive a zero-ruble wallet with a monthly billing date',()=>{
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(2,?,?,?,0)').run('new@example.test','Новый владелец','Новая организация')
 ensureWallet(2,now)
 const wallet=billingSummary(2)
 assert.equal(wallet.balanceKop,0)
 assert.equal(wallet.debtKop,0)
 assert.equal(wallet.nextChargeAt,Date.UTC(2026,1,28,12))
})

test('owner can switch to an active plan when balance covers its full monthly fee',()=>{
 const current=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 current.plans.push({...current.plans[0],id:'premium',name:'Премиум',price:1490,status:'active'})
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(current))
 credit(1,200000,'test',februaryDue+2)
 const before=billingSummary(1).balanceKop
 const walletBefore=billingSummary(1),changeAt=walletBefore.periodStartedAt+3
 const expectedCharge=Math.round(50000*(walletBefore.nextChargeAt-changeAt)/(walletBefore.nextChargeAt-walletBefore.periodStartedAt))
 const result=changeOwnerPlan(1,'premium',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).plan.id,'premium')
 assert.equal(billingSummary(1).balanceKop,before-expectedCharge)
 assert.equal(assignedPlanForTest(1),'premium')
 const entry=ledger(1)[0] as any
 assert.equal(entry.kind,'charge')
 assert.equal(entry.amountKop,-expectedCharge)
 assert.match(entry.description,/Премиум/)
})

test('owner cannot switch plan when balance is even one kopeck below the monthly fee',()=>{
 const current=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 current.plans.push({...current.plans[0],id:'enterprise',name:'Корпоративный',price:2000,status:'active'})
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(current))
 const walletBefore=billingSummary(1),changeAt=walletBefore.periodStartedAt+4
 const requiredKop=Math.round(51000*(walletBefore.nextChargeAt-changeAt)/(walletBefore.nextChargeAt-walletBefore.periodStartedAt))
 sql.prepare('UPDATE billing_wallets SET balance_kop=?,debt_kop=0 WHERE account=1').run(requiredKop-1)
 assert.equal((JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document).plans.find((p:any)=>p.id==='enterprise')).price,2000)
 assert.equal(billingSummary(1).balanceKop,requiredKop-1)
 const result=changeOwnerPlan(1,'enterprise',changeAt)
 assert.equal(result.ok,false)
 assert.equal((result as any).reason,'insufficient_funds')
 assert.equal((result as any).requiredKop,requiredKop)
 assert.equal(billingSummary(1).balanceKop,requiredKop-1)
 assert.equal(assignedPlanForTest(1),'premium')
})

test('owner cannot switch to a hidden or upcoming plan',()=>{
 const current=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 current.plans.push({...current.plans[0],id:'coming',name:'Скоро',status:'soon'})
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(current))
 const result=changeOwnerPlan(1,'coming',februaryDue+5)
 assert.equal(result.ok,false)
 assert.equal((result as any).reason,'unavailable')
 assert.equal(assignedPlanForTest(1),'premium')
})

test('owner cannot pay for the same plan twice',()=>{
 const before=billingSummary(1).balanceKop
 const result=changeOwnerPlan(1,'premium',februaryDue+6)
 assert.equal(result.ok,false)
 assert.equal((result as any).reason,'same_plan')
 assert.equal(billingSummary(1).balanceKop,before)
})


test('manual top-up API persists the credited balance and returns the committed wallet',async()=>{
 sql.prepare('UPDATE billing_wallets SET balance_kop=1000,debt_kop=0 WHERE account=1').run()
 const response=await fetch(baseUrl+'/api/admin/billing/topup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({account:1,amount:250})})
 assert.equal(response.status,200)
 const payload=await response.json() as any
 assert.equal(payload.wallet.balanceKop,26000)
 assert.equal(billingSummary(1).balanceKop,26000)
 assert.equal(payload.ledger[0].kind,'topup')
 assert.equal(payload.ledger[0].amountKop,25000)
})

test('manual top-up API rejects invalid amounts without changing the wallet',async()=>{
 const before=billingSummary(1).balanceKop
 const response=await fetch(baseUrl+'/api/admin/billing/topup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({account:1,amount:0})})
 assert.equal(response.status,400)
 assert.equal(billingSummary(1).balanceKop,before)
})


test('manual top-up API rejects requests without a superadmin session',async()=>{
 const unauthenticated=express()
 unauthenticated.use(express.json())
 billingRoutes(unauthenticated,()=>{})
 const instance=unauthenticated.listen(0)
 const url=await new Promise<string>(resolve=>instance.once('listening',()=>resolve('http://127.0.0.1:'+((instance.address() as any).port))))
 try{
  const response=await fetch(url+'/api/admin/billing/topup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({account:1,amount:250})})
  assert.equal(response.status,401)
 }finally{
  await new Promise<void>(resolve=>instance.close(()=>resolve()))
 }
})


test('downgrades apply immediately and credit the unused part of the paid period',()=>{
 const due=resetPlanChangeFixture()
 const current=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 current.plans.push({...current.plans[0],id:'basic-downgrade',name:'Базовый',price:100,limit:2,status:'active'})
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(current))
 sql.exec('CREATE TABLE members(id INTEGER PRIMARY KEY,account INTEGER,profile TEXT)')
 sql.prepare('INSERT INTO members(id,account,profile) VALUES(1,1,?),(2,1,?)').run('{"active":true}','{"active":true}')
 const periodStart=Date.UTC(2029,11,31,12),changeAt=Date.UTC(2030,0,15,12)
 const expectedCredit=Math.round((1490-100)*100*(due-changeAt)/(due-periodStart))
 const before=billingSummary(1).balanceKop
 const result=changeOwnerPlan(1,'basic-downgrade',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).creditedKop,expectedCredit)
 assert.equal(assignedPlanForTest(1),'basic-downgrade')
 assert.equal(billingSummary(1).balanceKop,before+expectedCredit)
 assert.equal(billingSummary(1).nextChargeAt,due)
 assert.equal(billingSummary(1).pendingPlan,null)
 assert.equal((sql.prepare('SELECT COUNT(*) AS count FROM members WHERE account=1').get() as {count:number}).count,2)
 const creditEntry=ledger(1).find((entry:any)=>entry.kind==='plan_credit') as any
 assert.equal(creditEntry.amountKop,expectedCredit)
 const processed=processDueSubscriptions(due)
 assert.equal(processed.downgraded,0)
 assert.equal(assignedPlanForTest(1),'basic-downgrade')
 assert.equal(billingSummary(1,due).balanceKop,before+expectedCredit-10000)
})

test('upgrades charge only the prorated difference and preserve the billing date',()=>{
 const due=resetPlanChangeFixture()
 const current=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 current.plans.push({...current.plans[0],id:'premium-plus',name:'Премиум+',price:1990,status:'active'})
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(current))
 const changeAt=Date.UTC(2030,0,15,12),periodStart=Date.UTC(2029,11,31,12)
 const expectedCharge=Math.round((1990-1490)*100*(due-changeAt)/(due-periodStart))
 const before=billingSummary(1).balanceKop
 const result=changeOwnerPlan(1,'premium-plus',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).chargedKop,expectedCharge)
 assert.equal(assignedPlanForTest(1),'premium-plus')
 assert.equal(billingSummary(1).balanceKop,before-expectedCharge)
 assert.equal(billingSummary(1).nextChargeAt,due)
 assert.equal(billingSummary(1).pendingPlan,null)
})

test('a prorated downgrade credit first pays existing debt and credits only the remainder',()=>{
 const due=resetPlanChangeFixture()
 const current=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 current.plans.push({...current.plans[0],id:'basic-debt',name:'Базовый',price:100,status:'active'})
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(current))
 const changeAt=Date.UTC(2030,0,15,12),periodStart=Date.UTC(2029,11,31,12)
 const expectedCredit=Math.round((1490-100)*100*(due-changeAt)/(due-periodStart))
 sql.prepare('UPDATE billing_wallets SET balance_kop=5000,debt_kop=20000 WHERE account=1').run()
 const result=changeOwnerPlan(1,'basic-debt',changeAt)
 assert.equal(result.ok,true)
 assert.equal(billingSummary(1).debtKop,0)
 assert.equal(billingSummary(1).balanceKop,5000+expectedCredit-20000)
 assert.equal(ledger(1).some((entry:any)=>entry.kind==='debt_payment'),true)
})

test('a prorated upgrade rejects insufficient funds without changing the plan or wallet',()=>{
 const due=resetPlanChangeFixture()
 const current=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 current.plans.push({...current.plans[0],id:'premium-plus',name:'Премиум+',price:1990,status:'active'})
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(current))
 sql.prepare('UPDATE billing_wallets SET balance_kop=100,debt_kop=0 WHERE account=1').run()
 const result=changeOwnerPlan(1,'premium-plus',Date.UTC(2030,0,15,12))
 assert.equal(result.ok,false)
 assert.equal((result as any).reason,'insufficient_funds')
 assert.equal(assignedPlanForTest(1),'premium')
 assert.equal(billingSummary(1).balanceKop,100)
 assert.equal(billingSummary(1).nextChargeAt,due)
})


test('scheduler preserves the actual January 28 period start for prorated upgrades',()=>{
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const paid=config.plans.find((plan:any)=>plan.id==='paid')
 config.plans=[{...paid,id:'paid',name:'Платный',price:990,status:'active'},{...paid,id:'proration-target',name:'Целевой',price:1490,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 const account=30,due=Date.UTC(2027,0,28,12),changeAt=Date.UTC(2027,0,31,12)
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'proration@example.test','Владелец','Проверка перерасчёта')
 assign(account,'paid')
 ensureWallet(account,due-1)
 sql.prepare('UPDATE billing_wallets SET balance_kop=300000,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL WHERE account=?').run(due,due,account)

 processDueSubscriptions(due)

 const afterRenewal=billingSummary(account,due)
 assert.equal(afterRenewal.periodStartedAt,due)
 assert.equal(afterRenewal.nextChargeAt,Date.UTC(2027,1,28,12))
 const result=changeOwnerPlan(account,'proration-target',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).chargedKop,45161)
 assert.equal(billingSummary(account,changeAt).balanceKop,300000-99000-45161)
})

test('scheduler preserves each real January start date when the next month is shorter',()=>{
 const dates=[28,29,30,31]
 for(let index=0;index<dates.length;index++){
  const account=40+index,due=Date.UTC(2027,0,dates[index],12)
  sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,account+'@proration.test','Владелец','Проверка даты')
  assign(account,'paid')
  ensureWallet(account,due-1)
  sql.prepare('UPDATE billing_wallets SET balance_kop=300000,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL WHERE account=?').run(due,due,account)
  processDueSubscriptions(due)
  const wallet=billingSummary(account,due)
  assert.equal(wallet.periodStartedAt,due)
  assert.equal(wallet.nextChargeAt,Date.UTC(2027,1,28,12))
 }
})

test('catch-up processing stores the last actually processed due date',()=>{
 const account=50,due=Date.UTC(2026,10,28,12),now=Date.UTC(2027,1,5,12)
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'catchup@proration.test','Владелец','Проверка догоняющего биллинга')
 assign(account,'paid')
 ensureWallet(account,due-1)
 sql.prepare('UPDATE billing_wallets SET balance_kop=1000000,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL WHERE account=?').run(due,due,account)
 processDueSubscriptions(now)
 const wallet=billingSummary(account,now)
 assert.equal(wallet.periodStartedAt,Date.UTC(2027,0,28,12))
 assert.equal(wallet.nextChargeAt,Date.UTC(2027,1,28,12))
 const entries=ledger(account).length
 processDueSubscriptions(now)
 assert.equal(ledger(account).length,entries)
})


test('prorated downgrade credits the same exact remaining-period amount',()=>{
 const account=60,start=Date.UTC(2027,0,28,12),changeAt=Date.UTC(2027,0,31,12)
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'downgrade@proration.test','Владелец','Понижение тарифа')
 assign(account,'proration-target')
 ensureWallet(account,start-1)
 sql.prepare("UPDATE billing_wallets SET balance_kop=0,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,period_plan_id='proration-target',period_plan_price_kop=149000,period_price_fixed_at=?,period_price_source='renewal' WHERE account=?").run(Date.UTC(2027,1,28,12),start,start,account)
 const result=changeOwnerPlan(account,'paid',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).creditedKop,45161)
 assert.equal(ledger(account).filter((entry:any)=>entry.kind==='plan_credit').length,1)
 assert.equal(ledger(account).find((entry:any)=>entry.kind==='plan_credit')?.amountKop,45161)
})

test('one kopeck below the exact prorated upgrade amount is rejected without mutations',()=>{
 const account=61,start=Date.UTC(2027,0,28,12),changeAt=Date.UTC(2027,0,31,12),due=Date.UTC(2027,1,28,12)
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'insufficient@proration.test','Владелец','Недостаточный баланс')
 assign(account,'paid')
 ensureWallet(account,start-1)
 sql.prepare("UPDATE billing_wallets SET balance_kop=45160,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,period_plan_id='paid',period_plan_price_kop=99000,period_price_fixed_at=?,period_price_source='renewal' WHERE account=?").run(due,start,start,account)
 const result=changeOwnerPlan(account,'proration-target',changeAt)
 assert.equal(result.ok,false)
 assert.equal((result as any).reason,'insufficient_funds')
 assert.equal((result as any).requiredKop,45161)
 assert.equal(billingSummary(account,changeAt).balanceKop,45160)
 assert.equal(assignedPlanForTest(account),'paid')
 assert.equal(ledger(account).length,0)
})

test('proration is full at period start, zero one millisecond before end, and expired at end',()=>{
 const start=Date.UTC(2027,0,28,12),end=Date.UTC(2027,1,28,12)
 for(const [account,changeAt,expected] of [[62,start,50000],[63,end-1,0]] as const){
  sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,account+'@boundary.test','Владелец','Граница периода')
  assign(account,'paid')
  ensureWallet(account,start-1)
  sql.prepare("UPDATE billing_wallets SET balance_kop=100000,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,period_plan_id='paid',period_plan_price_kop=99000,period_price_fixed_at=?,period_price_source='renewal' WHERE account=?").run(end,start,start,account)
  const result=changeOwnerPlan(account,'proration-target',changeAt)
  assert.equal(result.ok,true)
  assert.equal((result as any).chargedKop,expected)
  assert.equal(ledger(account).filter((entry:any)=>entry.kind==='charge').length,expected>0?1:0)
 }
 const account=64
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'expired@boundary.test','Владелец','Истёкший период')
 assign(account,'paid')
 ensureWallet(account,start-1)
 sql.prepare('UPDATE billing_wallets SET balance_kop=100000,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL WHERE account=?').run(end,start,account)
 const before=ledger(account).length
 const result=changeOwnerPlan(account,'proration-target',end)
 assert.equal(result.ok,false)
 assert.equal((result as any).reason,'period_expired')
 assert.equal(ledger(account).length,before)
 assert.equal(assignedPlanForTest(account),'paid')
})

test('deferred plan change due at renewal is applied once with correct period boundaries',()=>{
 const account=65,due=Date.UTC(2027,0,28,12)
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'pending@proration.test','Владелец','Отложенный переход')
 assign(account,'proration-target')
 ensureWallet(account,due-1)
 sql.prepare('UPDATE billing_wallets SET balance_kop=300000,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,pending_plan=?,pending_plan_at=? WHERE account=?').run(due,due,'paid',due,account)
 processDueSubscriptions(due)
 assert.equal(assignedPlanForTest(account),'paid')
 assert.equal(billingSummary(account,due).periodStartedAt,due)
 assert.equal(billingSummary(account,due).pendingPlan,null)
 assert.equal((sql.prepare("SELECT COUNT(*) AS count FROM billing_plan_history WHERE account=? AND action='applied'").get(account) as {count:number}).count,1)
 const count=ledger(account).length
 processDueSubscriptions(due)
 assert.equal((sql.prepare("SELECT COUNT(*) AS count FROM billing_plan_history WHERE account=? AND action='applied'").get(account) as {count:number}).count,1)
 assert.equal(ledger(account).length,count)
})

test('downgrade proration pays debt first and records full credit plus debt payment',()=>{
 const account=66,start=Date.UTC(2027,0,28,12),changeAt=Date.UTC(2027,0,31,12),due=Date.UTC(2027,1,28,12)
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'debt-downgrade@proration.test','Владелец','Понижение с долгом')
 assign(account,'proration-target')
 ensureWallet(account,start-1)
 sql.prepare("UPDATE billing_wallets SET balance_kop=0,debt_kop=10000,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,period_plan_id='proration-target',period_plan_price_kop=149000,period_price_fixed_at=?,period_price_source='renewal' WHERE account=?").run(due,start,start,account)
 const result=changeOwnerPlan(account,'paid',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).creditedKop,45161)
 assert.equal(billingSummary(account,changeAt).debtKop,0)
 assert.equal(billingSummary(account,changeAt).balanceKop,35161)
 const entries=ledger(account)
 assert.equal(entries.find((entry:any)=>entry.kind==='plan_credit')?.amountKop,45161)
 assert.equal(entries.find((entry:any)=>entry.kind==='debt_payment')?.amountKop,-10000)
})


test('calendar-month renewal boundaries preserve UTC day and time across variable month lengths',()=>{
 const cases=[
  [70,Date.UTC(2028,1,29,8,15,30),Date.UTC(2028,2,29,8,15,30)],
  [71,Date.UTC(2027,2,30,8,15,30),Date.UTC(2027,3,30,8,15,30)],
  [72,Date.UTC(2027,3,30,8,15,30),Date.UTC(2027,4,30,8,15,30)],
  [73,Date.UTC(2027,11,31,8,15,30),Date.UTC(2028,0,31,8,15,30)]
 ] as const
 for(const [account,due,nextDue] of cases){
  sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,account+'@calendar.test','Владелец','Календарная граница')
  assign(account,'paid')
  ensureWallet(account,due-1)
  sql.prepare('UPDATE billing_wallets SET balance_kop=300000,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL WHERE account=?').run(due,due,account)
  processDueSubscriptions(due)
  const wallet=billingSummary(account,due)
  assert.equal(wallet.periodStartedAt,due)
  assert.equal(wallet.nextChargeAt,nextDue)
 }
})


test('frozen paid-period price is used after the administrator raises the catalogue price',()=>{
 const account=80,start=Date.UTC(2027,0,1),changeAt=Date.UTC(2027,0,16),end=Date.UTC(2027,0,31)
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const paid=config.plans.find((p:any)=>p.id==='paid')||{...config.plans[0],id:'paid',name:'Платный',status:'active'}
 config.plans=[{...paid,id:'start',name:'Старт',price:0,status:'active'},{...paid,id:'paid',name:'Бизнес',price:990,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'frozen-up@billing.test','Владелец','Замороженная цена')
 assign(account,'paid');ensureWallet(account,start)
 sql.prepare("UPDATE billing_wallets SET balance_kop=100000,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,period_plan_id='paid',period_plan_price_kop=99000,period_price_fixed_at=?,period_price_source='renewal' WHERE account=?").run(end,start,start,account)
 config.plans.find((p:any)=>p.id==='paid').price=1490
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 assert.equal(billingSummary(account,changeAt).periodPlanPriceKop,99000)
 assert.equal(billingSummary(account,changeAt).nextRenewalPriceKop,149000)
 const result=changeOwnerPlan(account,'start',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).creditedKop,49500)
 assert.equal(billingSummary(account,changeAt).balanceKop,149500)
})

test('frozen paid-period price is used after the administrator lowers the catalogue price',()=>{
 const account=81,start=Date.UTC(2027,0,1),changeAt=Date.UTC(2027,0,16),end=Date.UTC(2027,0,31)
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const paid=config.plans.find((p:any)=>p.id==='paid')||{...config.plans[0],id:'paid',name:'Платный',status:'active'}
 config.plans=[{...paid,id:'start',name:'Старт',price:0,status:'active'},{...paid,id:'paid',name:'Бизнес',price:990,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'frozen-down@billing.test','Владелец','Замороженная цена')
 assign(account,'paid');ensureWallet(account,start)
 sql.prepare("UPDATE billing_wallets SET balance_kop=0,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,period_plan_id='paid',period_plan_price_kop=99000,period_price_fixed_at=?,period_price_source='renewal' WHERE account=?").run(end,start,start,account)
 config.plans.find((p:any)=>p.id==='paid').price=590
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 const result=changeOwnerPlan(account,'start',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).creditedKop,49500)
 assert.equal(billingSummary(account,changeAt).balanceKop,49500)
})

test('legacy unknown period price never creates an inferred refund from the current catalogue',()=>{
 const account=82,start=Date.UTC(2027,0,1),changeAt=Date.UTC(2027,0,16),end=Date.UTC(2027,0,31)
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const paid=config.plans.find((p:any)=>p.id==='paid')||{...config.plans[0],id:'paid',name:'Платный',status:'active'}
 config.plans=[{...paid,id:'start',name:'Старт',price:0,status:'active'},{...paid,id:'paid',name:'Бизнес',price:1490,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'legacy-unknown@billing.test','Владелец','Неизвестная история')
 assign(account,'paid');ensureWallet(account,start)
 sql.prepare("UPDATE billing_wallets SET balance_kop=1234,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,period_plan_id='paid',period_plan_price_kop=NULL,period_price_fixed_at=NULL,period_price_source='legacy_unknown' WHERE account=?").run(end,start,account)
 const result=changeOwnerPlan(account,'start',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).creditedKop,0)
 assert.equal(billingSummary(account,changeAt).balanceKop,1234)
 assert.equal(billingSummary(account,changeAt).periodPriceSource,'owner_change')
})

test('trial price metadata remains free and trial plan changes do not create credits',()=>{
 const account=83,start=Date.UTC(2027,0,1),changeAt=Date.UTC(2027,0,16),end=Date.UTC(2027,0,31)
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const paid=config.plans.find((p:any)=>p.id==='paid')||{...config.plans[0],id:'paid',name:'Платный',status:'active'}
 config.plans=[{...paid,id:'start',name:'Старт',price:0,status:'active'},{...paid,id:'paid',name:'Бизнес',price:990,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'trial-free@billing.test','Владелец','Пробный период')
 assign(account,'paid');ensureWallet(account,start)
 sql.prepare("UPDATE billing_wallets SET balance_kop=4321,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=?,period_plan_id='paid',period_plan_price_kop=0,period_price_fixed_at=?,period_price_source='trial' WHERE account=?").run(end,start,end,start,account)
 const result=changeOwnerPlan(account,'start',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).creditedKop,0)
 assert.equal(billingSummary(account,changeAt).balanceKop,4321)
 assert.equal(billingSummary(account,changeAt).periodPriceSource,'trial')
})


test('upgrade compares the frozen 990-ruble period with the current 1990-ruble target',()=>{
 const account=84,start=Date.UTC(2027,0,1),changeAt=Date.UTC(2027,0,16),end=Date.UTC(2027,0,31)
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const paid=config.plans.find((p:any)=>p.id==='paid')||{...config.plans[0],id:'paid',name:'Платный',status:'active'}
 config.plans=[{...paid,id:'paid',name:'Бизнес',price:1490,status:'active'},{...paid,id:'professional',name:'Профессиональный',price:1990,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'upgrade-frozen@billing.test','Владелец','Повышение по замороженной цене')
 assign(account,'paid');ensureWallet(account,start)
 sql.prepare("UPDATE billing_wallets SET balance_kop=100000,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,period_plan_id='paid',period_plan_price_kop=99000,period_price_fixed_at=?,period_price_source='renewal' WHERE account=?").run(end,start,start,account)
 const result=changeOwnerPlan(account,'professional',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).chargedKop,50000)
 assert.equal(billingSummary(account,changeAt).balanceKop,50000)
 assert.equal(billingSummary(account,changeAt).periodPlanPriceKop,199000)
 const event=prorationEvents(account)[0] as any
 assert.equal(event.currentPriceKop,99000)
 assert.equal(event.targetPriceKop,199000)
 assert.equal(event.chargedKop,50000)
 assert.equal(event.creditedKop,0)
 assert.equal(event.priceSource,'renewal')
})

test('downgrade after catalogue price increase credits against the frozen Professional price',()=>{
 const account=85,start=Date.UTC(2027,0,1),changeAt=Date.UTC(2027,0,16),end=Date.UTC(2027,0,31)
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const paid=config.plans.find((p:any)=>p.id==='paid')||{...config.plans[0],id:'paid',name:'Бизнес',status:'active'}
 config.plans=[{...paid,id:'business',name:'Бизнес',price:990,status:'active'},{...paid,id:'professional',name:'Профессиональный',price:2990,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'downgrade-frozen@billing.test','Владелец','Понижение по замороженной цене')
 assign(account,'professional');ensureWallet(account,start)
 sql.prepare("UPDATE billing_wallets SET balance_kop=0,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,period_plan_id='professional',period_plan_price_kop=199000,period_price_fixed_at=?,period_price_source='renewal' WHERE account=?").run(end,start,start,account)
 const result=changeOwnerPlan(account,'business',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).creditedKop,50000)
 assert.equal(billingSummary(account,changeAt).balanceKop,50000)
})

test('next renewal charges the new catalogue price and freezes it for the new period',()=>{
 const account=86,start=Date.UTC(2027,0,1),end=Date.UTC(2027,0,31)
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const paid=config.plans.find((p:any)=>p.id==='paid')||{...config.plans[0],id:'paid',name:'Бизнес',status:'active'}
 config.plans=[{...paid,id:'start',name:'Старт',price:0,status:'active'},{...paid,id:'paid',name:'Бизнес',price:1490,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'renewal-price@billing.test','Владелец','Новое продление')
 assign(account,'paid');ensureWallet(account,start)
 sql.prepare("UPDATE billing_wallets SET balance_kop=200000,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,period_plan_id='paid',period_plan_price_kop=99000,period_price_fixed_at=?,period_price_source='renewal' WHERE account=?").run(end,start,start,account)
 // The scheduler processes every due wallet; isolate this fixture from historical test organizations.
 sql.prepare('UPDATE billing_wallets SET next_charge_at=? WHERE account<>?').run(end+1,account)
 processDueSubscriptions(end)
 assert.equal(billingSummary(account,end).balanceKop,51000)
 assert.equal(billingSummary(account,end).periodPlanPriceKop,149000)
 assert.equal(billingSummary(account,end).periodStartedAt,end)
})

test('multiple plan changes use the full frozen monthly price, never the prior prorated charge',()=>{
 const account=87,start=Date.UTC(2027,0,1),upgradeAt=Date.UTC(2027,0,16),downgradeAt=Date.UTC(2027,0,23,12),end=Date.UTC(2027,0,31)
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const paid=config.plans.find((p:any)=>p.id==='paid')||{...config.plans[0],id:'paid',name:'Бизнес',status:'active'}
 config.plans=[{...paid,id:'start',name:'Старт',price:0,status:'active'},{...paid,id:'paid',name:'Бизнес',price:990,status:'active'},{...paid,id:'professional',name:'Профессиональный',price:1990,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'multi-change@billing.test','Владелец','Несколько смен тарифа')
 assign(account,'paid');ensureWallet(account,start)
 sql.prepare("UPDATE billing_wallets SET balance_kop=100000,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,period_plan_id='paid',period_plan_price_kop=99000,period_price_fixed_at=?,period_price_source='renewal' WHERE account=?").run(end,start,start,account)
 const upgrade=changeOwnerPlan(account,'professional',upgradeAt)
 assert.equal(upgrade.ok,true)
 assert.equal((upgrade as any).chargedKop,50000)
 config.plans.find((p:any)=>p.id==='professional').price=2990
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 const downgrade=changeOwnerPlan(account,'start',downgradeAt)
 assert.equal(downgrade.ok,true)
 assert.equal((downgrade as any).creditedKop,49750)
 assert.equal(billingSummary(account,downgradeAt).balanceKop,99750)
 assert.equal(billingSummary(account,downgradeAt).periodPlanPriceKop,0)
})

test('catalogue price edits alone do not mutate a wallet or its fixed period price',()=>{
 const account=88,start=Date.UTC(2027,0,1),changeAt=Date.UTC(2027,0,10),end=Date.UTC(2027,0,31)
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const paid=config.plans.find((p:any)=>p.id==='paid')||{...config.plans[0],id:'paid',name:'Бизнес',status:'active'}
 config.plans=[{...paid,id:'paid',name:'Бизнес',price:990,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'catalog-only@billing.test','Владелец','Без смены тарифа')
 assign(account,'paid');ensureWallet(account,start)
 sql.prepare("UPDATE billing_wallets SET balance_kop=12345,debt_kop=0,next_charge_at=?,period_started_at=?,trial_ends_at=NULL,period_plan_id='paid',period_plan_price_kop=99000,period_price_fixed_at=?,period_price_source='renewal' WHERE account=?").run(end,start,start,account)
 const before=billingSummary(account,changeAt)
 config.plans.find((p:any)=>p.id==='paid').price=1490
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 const after=billingSummary(account,changeAt)
 assert.equal(after.balanceKop,before.balanceKop)
 assert.equal(after.debtKop,before.debtKop)
 assert.equal(after.periodPlanPriceKop,99000)
 assert.equal(after.priceChanged,true)
 assert.equal(after.nextRenewalPriceKop,149000)
})


test('a known free Start period is prorated from zero when the owner upgrades to a paid plan',()=>{
 const account=89,start=Date.UTC(2027,0,1),changeAt=Date.UTC(2027,0,16),end=Date.UTC(2027,0,31)
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const base=config.plans.find((p:any)=>p.id==='paid')||config.plans[0]
 config.plans=[{...base,id:'start',name:'Старт',price:0,status:'active'},{...base,id:'paid',name:'Бизнес',price:990,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'start-upgrade@billing.test','Владелец','Переход с бесплатного тарифа')
 assign(account,'start');ensureWallet(account,start)
 const before=billingSummary(account,start)
 assert.equal(before.periodPriceSource,'free')
 assert.equal(before.periodPlanPriceKop,0)
 sql.prepare('UPDATE billing_wallets SET balance_kop=100000,next_charge_at=?,period_started_at=? WHERE account=?').run(end,start,account)
 const result=changeOwnerPlan(account,'paid',changeAt)
 assert.equal(result.ok,true)
 assert.equal((result as any).chargedKop,49500)
 assert.equal(billingSummary(account,changeAt).balanceKop,50500)
})


test('a stale target-price quote is rejected without changing wallet or subscription',()=>{
 const account=90,start=Date.UTC(2027,0,1),changeAt=Date.UTC(2027,0,16),end=Date.UTC(2027,0,31)
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const base=config.plans.find((p:any)=>p.id==='paid')||config.plans[0]
 config.plans=[{...base,id:'start',name:'Старт',price:0,status:'active'},{...base,id:'paid',name:'Бизнес',price:990,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'stale-quote@billing.test','Владелец','Устаревший расчёт')
 assign(account,'start');ensureWallet(account,start)
 sql.prepare('UPDATE billing_wallets SET balance_kop=100000,next_charge_at=?,period_started_at=? WHERE account=?').run(end,start,account)
 config.plans.find((p:any)=>p.id==='paid').price=1490
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 const result=changeOwnerPlan(account,'paid',changeAt,{currentPriceKop:0,targetPriceKop:99000})
 assert.equal(result.ok,false)
 assert.equal((result as any).reason,'quote_changed')
 assert.equal((result as any).targetPriceKop,149000)
 assert.equal((result as any).prorationKop,74500)
 assert.equal(billingSummary(account,changeAt).balanceKop,100000)
 assert.equal((sql.prepare('SELECT plan FROM subscriptions WHERE account=?').get(account) as {plan:string}).plan,'start')
 assert.equal(prorationEvents(account).length,0)
})


test('a stale displayed proration amount is rejected even when catalogue prices are unchanged',()=>{
 const account=91,start=Date.UTC(2027,0,1),changeAt=Date.UTC(2027,0,16),end=Date.UTC(2027,0,31)
 const config=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
 const base=config.plans.find((p:any)=>p.id==='paid')||config.plans[0]
 config.plans=[{...base,id:'start',name:'Старт',price:0,status:'active'},{...base,id:'paid',name:'Бизнес',price:990,status:'active'}]
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(config))
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'stale-amount@billing.test','Владелец','Устаревшая сумма')
 assign(account,'start');ensureWallet(account,start)
 sql.prepare('UPDATE billing_wallets SET balance_kop=100000,next_charge_at=?,period_started_at=? WHERE account=?').run(end,start,account)
 const result=changeOwnerPlan(account,'paid',changeAt,{currentPriceKop:0,targetPriceKop:99000,prorationKop:49499})
 assert.equal(result.ok,false)
 assert.equal((result as any).reason,'quote_changed')
 assert.equal((result as any).prorationKop,49500)
 assert.equal(billingSummary(account,changeAt).balanceKop,100000)
 assert.equal((sql.prepare('SELECT plan FROM subscriptions WHERE account=?').get(account) as {plan:string}).plan,'start')
})
