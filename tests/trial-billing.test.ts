import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const directory=await mkdtemp(join(tmpdir(),'slotgo-trial-billing-'))
process.env.SLOTGO_DB=join(directory,'trial.sqlite')
process.env.NODE_ENV='test'
const {sql}=await import('../server/storage')
sql.exec('CREATE TABLE owners(id INTEGER PRIMARY KEY,email TEXT,owner TEXT,company TEXT,biz INTEGER,salt TEXT,pass BLOB)')
const {initialPricing}=await import('../shared/plans')
const legacyPricing=structuredClone(initialPricing)
legacyPricing.plans.find(plan=>plan.id==='professional')!.status='hidden'
sql.exec('CREATE TABLE pricing(id INTEGER PRIMARY KEY,document TEXT NOT NULL)')
sql.prepare('INSERT INTO pricing VALUES(1,?)').run(JSON.stringify(legacyPricing))
const {pricing}=await import('../server/plans')
const {startProfessionalTrial,ensureWallet,billingSummary,processDueSubscriptions,changeOwnerPlan,ledger}=await import('../server/billing')
const DAY=24*60*60*1000
function owner(id:number){sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(id,id+'@test.local','Тест','Тестовая организация')}
function balance(id:number,value:number){ensureWallet(id,1_000_000);sql.prepare('UPDATE billing_wallets SET balance_kop=? WHERE account=?').run(value,id)}
const plan=(id:string)=>pricing().plans.find(p=>p.id===id)!
const subscription=(id:number)=>sql.prepare('SELECT plan FROM subscriptions WHERE account=?').get(id) as {plan:string}

after(async()=>{sql.close();await rm(directory,{recursive:true,force:true})})

test('legacy pricing restores Professional as an active public plan',()=>{
 assert.equal(plan('professional').status,'active')
 assert.equal(plan('professional').name,'Профессиональный')
})

test('new organizations receive one non-renewable 30-day Professional trial',()=>{
 owner(1)
 const started=startProfessionalTrial(1,1_000_000)
 assert.equal(started,1_000_000+30*DAY)
 assert.equal(subscription(1).plan,'professional')
 assert.equal(billingSummary(1,1_000_000).trialEndsAt,started)
 assert.equal(startProfessionalTrial(1,1_500_000),started)
 assert.equal(billingSummary(1,1_500_000).trialEndsAt,started)
})

test('Professional renews when the full monthly price is available',()=>{
 owner(2);startProfessionalTrial(2,2_000_000)
 const price=plan('professional').price*100
 balance(2,price+1234)
 const result=processDueSubscriptions(2_000_000+30*DAY)
 assert.equal(result.charged,1)
 assert.equal(subscription(2).plan,'professional')
 assert.equal(billingSummary(2,2_000_000+30*DAY).balanceKop,1234)
 assert.equal(billingSummary(2,2_000_000+30*DAY).debtKop,0)
})

test('falls back to Business when Professional is unaffordable but Business is affordable',()=>{
 owner(3);startProfessionalTrial(3,3_000_000)
 const business=plan('business').price*100
 balance(3,business+321)
 processDueSubscriptions(3_000_000+30*DAY)
 assert.equal(subscription(3).plan,'business')
 assert.equal(billingSummary(3,3_000_000+30*DAY).balanceKop,321)
 assert.equal(billingSummary(3,3_000_000+30*DAY).debtKop,0)
})

test('falls back to Start without partial charges or new debt when neither paid plan is affordable',()=>{
 owner(4);startProfessionalTrial(4,4_000_000)
 balance(4,plan('business').price*100-1)
 processDueSubscriptions(4_000_000+30*DAY)
 assert.equal(subscription(4).plan,'start')
 assert.equal(billingSummary(4,4_000_000+30*DAY).balanceKop,plan('business').price*100-1)
 assert.equal(billingSummary(4,4_000_000+30*DAY).debtKop,0)
})

test('billing periods are processed once and later Business renewals downgrade to Start if unpaid',()=>{
 owner(5);startProfessionalTrial(5,5_000_000)
 const business=plan('business').price*100
 balance(5,business)
 const due=5_000_000+30*DAY
 processDueSubscriptions(due)
 assert.equal(subscription(5).plan,'business')
 const afterFirst=billingSummary(5,due).balanceKop
 processDueSubscriptions(due)
 assert.equal(billingSummary(5,due).balanceKop,afterFirst)
 processDueSubscriptions(billingSummary(5,due).nextChargeAt)
 assert.equal(subscription(5).plan,'start')
})


test('trial stays free, then the first January 28 renewal anchors the real period for proration',()=>{
 const trialStart=Date.UTC(2026,11,29,12),due=Date.UTC(2027,0,28,12),changeAt=Date.UTC(2027,0,31,12)
 owner(6)
 startProfessionalTrial(6,trialStart)
 balance(6,300000)
 const trialChange=changeOwnerPlan(6,'business',due-1)
 assert.equal(trialChange.ok,true)
 assert.equal((trialChange as any).prorationKop,0)
 assert.equal(ledger(6).length,0)

 processDueSubscriptions(due)
 const renewed=billingSummary(6,due)
 assert.equal(renewed.periodStartedAt,due)
 assert.equal(renewed.nextChargeAt,Date.UTC(2027,1,28,12))
 const afterRenewal=ledger(6).length
 processDueSubscriptions(due)
 assert.equal(ledger(6).length,afterRenewal)

 const upgrade=changeOwnerPlan(6,'professional',changeAt)
 const expected=Math.round((plan('professional').price-plan('business').price)*100*28/31)
 assert.equal(upgrade.ok,true)
 assert.equal((upgrade as any).chargedKop,expected)
 assert.equal(billingSummary(6,changeAt).periodStartedAt,due)
})
