import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const directory=await mkdtemp(join(tmpdir(),'newslotgo-billing-migration-'))
process.env.SLOTGO_DB=join(directory,'legacy.sqlite')
process.env.NODE_ENV='test'
const {sql}=await import('../server/storage')
const account=701,nextChargeAt=Date.UTC(2027,1,28,12),balanceKop=12345,debtKop=6789
sql.exec(`
 CREATE TABLE owners(id INTEGER PRIMARY KEY,email TEXT,owner TEXT,company TEXT,biz INTEGER,salt TEXT,pass BLOB);
 CREATE TABLE billing_wallets(account INTEGER PRIMARY KEY,balance_kop INTEGER NOT NULL DEFAULT 0,debt_kop INTEGER NOT NULL DEFAULT 0,next_charge_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
 CREATE TABLE billing_ledger(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,amount_kop INTEGER NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('topup','charge','debt','debt_payment')),description TEXT NOT NULL,period TEXT,actor TEXT,created_at INTEGER NOT NULL,UNIQUE(account,kind,period));
`)
sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(?,?,?,?,0)').run(account,'legacy-billing@example.test','Владелец','Старая организация')
sql.prepare('INSERT INTO billing_wallets(account,balance_kop,debt_kop,next_charge_at,updated_at) VALUES(?,?,?,?,?)').run(account,balanceKop,debtKop,nextChargeAt,123)
sql.prepare("INSERT INTO billing_ledger(account,amount_kop,kind,description,period,created_at) VALUES(?,?,'topup',?,?,?)").run(account,5000,'Историческое пополнение','legacy-topup',100)
await import('../server/billing')

test('legacy wallet migration preserves all financial values and marks its price unknown',()=>{
 const wallet=sql.prepare('SELECT * FROM billing_wallets WHERE account=?').get(account) as any
 const columns=sql.prepare('PRAGMA table_info(billing_wallets)').all() as {name:string}[]
 assert.ok(columns.some(column=>column.name==='period_plan_id'))
 assert.ok(columns.some(column=>column.name==='period_plan_price_kop'))
 assert.ok(columns.some(column=>column.name==='period_price_fixed_at'))
 assert.ok(columns.some(column=>column.name==='period_price_source'))
 assert.equal(wallet.balance_kop,balanceKop)
 assert.equal(wallet.debt_kop,debtKop)
 assert.equal(wallet.next_charge_at,nextChargeAt)
 assert.equal(wallet.period_plan_id,null)
 assert.equal(wallet.period_plan_price_kop,null)
 assert.equal(wallet.period_price_source,'legacy_unknown')
 assert.equal(wallet.period_started_at,Date.UTC(2027,0,31,12))
 const history=sql.prepare('SELECT id,amount_kop,kind,description,period,created_at FROM billing_ledger WHERE account=?').get(account) as any
 assert.equal(history.amount_kop,5000)
 assert.equal(history.kind,'topup')
 assert.equal(history.description,'Историческое пополнение')
 assert.equal(history.period,'legacy-topup')
 assert.equal(history.created_at,100)
 assert.equal((sql.prepare('SELECT COUNT(*) AS count FROM billing_proration_events WHERE account=?').get(account) as {count:number}).count,0)
})

test('re-running billing schema initialization is idempotent and does not overwrite unknown prices',async()=>{
 const migrationUrl=new URL('../server/billing.ts',import.meta.url)
 migrationUrl.searchParams.set('restart','1')
 await import(migrationUrl.href)
 const wallet=sql.prepare('SELECT balance_kop,debt_kop,next_charge_at,period_plan_price_kop,period_price_source FROM billing_wallets WHERE account=?').get(account) as any
 assert.equal(wallet.balance_kop,balanceKop)
 assert.equal(wallet.debt_kop,debtKop)
 assert.equal(wallet.next_charge_at,nextChargeAt)
 assert.equal(wallet.period_plan_price_kop,null)
 assert.equal(wallet.period_price_source,'legacy_unknown')
 assert.equal((sql.prepare('SELECT COUNT(*) AS count FROM billing_ledger WHERE account=?').get(account) as {count:number}).count,1)
})

after(async()=>{sql.close();await rm(directory,{recursive:true,force:true})})
