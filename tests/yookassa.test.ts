import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const directory=await mkdtemp(join(tmpdir(),'slotgo-yookassa-'))
process.env.SLOTGO_DB=join(directory,'payments.sqlite')
process.env.SLOTGO_KEY_FILE=join(directory,'.slotgo-key')
process.env.NODE_ENV='test'
const {sql}=await import('../server/storage')
sql.exec('CREATE TABLE owners(id INTEGER PRIMARY KEY,email TEXT,owner TEXT,company TEXT,biz INTEGER,salt TEXT,pass BLOB)')
const {ensureWallet,billingSummary}=await import('../server/billing')
const {encryptPlatformSecret}=await import('../server/secret-storage')
const {registerYooKassaWebhookRoutes,isAllowedYooKassaIp}=await import('../server/yookassa')
const originalFetch=globalThis.fetch
let server:ReturnType<typeof express> extends never?never:any
let localFetch:typeof fetch=originalFetch
after(async()=>{
 globalThis.fetch=originalFetch
 if(server)await new Promise<void>(resolve=>server.close(()=>resolve()))
 sql.close()
 await rm(directory,{recursive:true,force:true})
})

test('YooKassa webhook validates provider IP and credits a verified payment only once',async()=>{
 assert.equal(isAllowedYooKassaIp('185.71.76.1'),true)
 assert.equal(isAllowedYooKassaIp('2a02:5180::1'),true)
 assert.equal(isAllowedYooKassaIp('127.0.0.1'),false)
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(1,?,?,?,0)').run('pay@example.test','Owner','Payment test')
 ensureWallet(1)
 const encrypted=encryptPlatformSecret('test-secret')
 sql.prepare('UPDATE yookassa_settings SET shop_id=?,secret_encrypted=?,enabled=0 WHERE id=1').run('shop-test',encrypted)
 const now=Date.now()
 const insert=sql.prepare("INSERT INTO yookassa_payments(id,account,amount_kop,currency,idempotence_key,yookassa_id,status,description,created_at,updated_at) VALUES(?,1,12500,'RUB',?,?,'pending','Test topup',?,?)")
 insert.run('local-1','idem-1','pay-1',now,now)
 insert.run('local-2','idem-2','pay-2',now,now)
 const remote:any={
  'pay-1':{id:'pay-1',status:'succeeded',amount:{value:'125.00',currency:'RUB'},metadata:{slotgo_payment_id:'local-1',slotgo_account_id:'1'}},
  'pay-2':{id:'pay-2',status:'succeeded',amount:{value:'124.99',currency:'RUB'},metadata:{slotgo_payment_id:'local-2',slotgo_account_id:'1'}}
 }
 globalThis.fetch=async(input:any,init?:any)=>{
  const url=String(input)
  if(url.startsWith('https://api.yookassa.ru/v3/payments/')){
   const id=url.split('/').pop()||''
   return new Response(JSON.stringify(remote[id]||{}),{status:remote[id]?200:404,headers:{'content-type':'application/json'}})
  }
  return originalFetch(input,init)
 }
 const app=express()
 app.set('trust proxy',1)
 app.use(express.json())
 registerYooKassaWebhookRoutes(app)
 server=app.listen(0)
 await new Promise<void>(resolve=>server.once('listening',resolve))
 const address=server.address()
 const url='http://127.0.0.1:'+address.port+'/api/webhooks/yookassa'
 const send=async(id:string,ip='185.71.76.1')=>originalFetch(url,{method:'POST',headers:{'content-type':'application/json','x-forwarded-for':ip},body:JSON.stringify({type:'notification',event:'payment.succeeded',object:{id}})})
 const rejectedIp=await send('pay-1','127.0.0.1')
 assert.equal(rejectedIp.status,403)
 const success=await send('pay-1')
 assert.equal(success.status,200)
 const duplicate=await send('pay-1')
 assert.equal(duplicate.status,200)
 assert.equal(billingSummary(1).balanceKop,12500)
 const invalid=await send('pay-2')
 assert.equal(invalid.status,503)
 assert.equal(billingSummary(1).balanceKop,12500)
 const payment=sql.prepare('SELECT status,credited_at FROM yookassa_payments WHERE id=?').get('local-1') as {status:string,credited_at:number}
 assert.equal(payment.status,'succeeded')
 assert.ok(payment.credited_at)
})
