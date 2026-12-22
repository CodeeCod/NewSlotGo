import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const directory=await mkdtemp(join(tmpdir(),'newslotgo-billing-'))
process.env.SLOTGO_DB=join(directory,'billing.sqlite')
process.env.NODE_ENV='test'
const {sql}=await import('../server/storage')
sql.exec('CREATE TABLE owners(id INTEGER PRIMARY KEY,email TEXT,owner TEXT,company TEXT,biz INTEGER,salt TEXT,pass BLOB)')
const {assign}=await import('../server/plans')
const {ensureWallet,billingSummary,ledger,processDueSubscriptions,credit}=await import('../server/billing')
const now=Date.UTC(2026,0,31,12)
sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(1,?,?,?,?,?)'.replace('?,?,?,?,?','?,?,?,?,?')).run('billing@example.test','Владелец','Тестовая организация',0)
const pricing=JSON.parse((sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}).document)
pricing.plans=[{...pricing.plans[0],id:'paid',name:'Платный',price:990,status:'active' as const}]
sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing))
assign(1,'paid')
ensureWallet(1,now)
const februaryDue=Date.UTC(2026,1,28,12)

after(async()=>{sql.close();await rm(directory,{recursive:true,force:true})})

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
 assert.equal(wallet.balanceKop,1200)
 assert.equal(wallet.debtKop,99000)
 assert.equal(wallet.overdue,true)
})

test('manual top-up pays debt first and credits the remaining rubles',()=>{
 const result=credit(1,150000,'admin@example.test',februaryDue+1)
 assert.equal(result.debtKop,0)
 assert.equal(result.balanceKop,52200)
 assert.equal(result.overdue,false)
 const entries=ledger(1)
 assert.equal(entries[0].kind,'debt_payment')
 assert.equal(entries[0].amountKop,-99000)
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
