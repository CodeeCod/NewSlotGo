import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const directory=await mkdtemp(join(tmpdir(),'slotgo-yookassa-'))
process.env.SLOTGO_DB=join(directory,'payments.sqlite')
process.env.SLOTGO_KEY_FILE=join(directory,'.slotgo-key')
process.env.SITE_URL='https://slotgo.example.test'
process.env.NODE_ENV='test'
const {sql}=await import('../server/storage')
sql.exec('CREATE TABLE owners(id INTEGER PRIMARY KEY,email TEXT,owner TEXT,company TEXT,biz INTEGER,salt TEXT,pass BLOB)')
const {ensureWallet,billingSummary}=await import('../server/billing')
const {encryptPlatformSecret}=await import('../server/secret-storage')
const {registerYooKassaOwnerRoutes,registerYooKassaWebhookRoutes,isAllowedYooKassaIp}=await import('../server/yookassa')
const originalFetch=globalThis.fetch
let server:any
after(async()=>{
 globalThis.fetch=originalFetch
 if(server)await new Promise<void>(resolve=>server.close(()=>resolve()))
 sql.close()
 await rm(directory,{recursive:true,force:true})
})

test('YooKassa creates idempotent payments and verifies webhook before one-time wallet credit',async()=>{
 assert.equal(isAllowedYooKassaIp('185.71.76.1'),true)
 assert.equal(isAllowedYooKassaIp('2a02:5180::1'),true)
 assert.equal(isAllowedYooKassaIp('127.0.0.1'),false)
 sql.prepare('INSERT INTO owners(id,email,owner,company,biz) VALUES(1,?,?,?,0)').run('pay@example.test','Owner','Payment test')
 ensureWallet(1)
 const encrypted=encryptPlatformSecret('test-secret')
 sql.prepare('UPDATE yookassa_settings SET shop_id=?,secret_encrypted=?,enabled=0 WHERE id=1').run('shop-test',encrypted)
 const remote:any={}
 let sentIdempotenceKey=''
 globalThis.fetch=async(input:any,init?:any)=>{
  const url=String(input)
  if(url==='https://api.yookassa.ru/v3/payments'&&init?.method==='POST'){
   sentIdempotenceKey=init.headers?.['Idempotence-Key']||''
   const body=JSON.parse(String(init.body))
   remote['pay-1']={id:'pay-1',status:'pending',amount:body.amount,metadata:body.metadata,confirmation:{confirmation_url:'https://yookassa.example.test/checkout/1'}}
   return new Response(JSON.stringify(remote['pay-1']),{status:200,headers:{'content-type':'application/json'}})
  }
  if(url.startsWith('https://api.yookassa.ru/v3/payments/')){
   const id=url.split('/').pop()||''
   return new Response(JSON.stringify(remote[id]||{}),{status:remote[id]?200:404,headers:{'content-type':'application/json'}})
  }
  return originalFetch(input,init)
 }
 const app=express()
 app.set('trust proxy',1)
 app.use(express.json())
 app.use('/api/private',(_req,res,next)=>{res.locals.id=1;next()})
 registerYooKassaOwnerRoutes(app)
 registerYooKassaWebhookRoutes(app)
 server=app.listen(0)
 await new Promise<void>(resolve=>server.once('listening',resolve))
 const address=server.address()
 const root='http://127.0.0.1:'+address.port
 const ownerUrl=root+'/api/private/yookassa/payments'
 const disabled=await originalFetch(ownerUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({amount:125})})
 assert.equal(disabled.status,503)
 sql.prepare('UPDATE yookassa_settings SET enabled=1 WHERE id=1').run()
 const createdResponse=await originalFetch(ownerUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({amount:125})})
 assert.equal(createdResponse.status,200)
 const created=await createdResponse.json() as any
 assert.equal(created.confirmationUrl,'https://yookassa.example.test/checkout/1')
 assert.match(sentIdempotenceKey,/^[0-9a-f-]{36}$/i)
 const local=sql.prepare('SELECT idempotence_key,yookassa_id,amount_kop FROM yookassa_payments WHERE id=?').get(created.id) as any
 assert.equal(local.idempotence_key,sentIdempotenceKey)
 assert.equal(local.yookassa_id,'pay-1')
 assert.equal(local.amount_kop,12500)
 assert.equal(billingSummary(1).balanceKop,0)
 sql.prepare('UPDATE yookassa_settings SET enabled=0 WHERE id=1').run()
 remote['pay-1'].status='succeeded'
 const webhookUrl=root+'/api/webhooks/yookassa'
 const send=async(id:string,ip='185.71.76.1')=>originalFetch(webhookUrl,{method:'POST',headers:{'content-type':'application/json','x-forwarded-for':ip},body:JSON.stringify({type:'notification',event:'payment.succeeded',object:{id}})})
 const rejectedIp=await send('pay-1','127.0.0.1')
 assert.equal(rejectedIp.status,403)
 const success=await send('pay-1')
 assert.equal(success.status,200)
 const duplicate=await send('pay-1')
 assert.equal(duplicate.status,200)
 assert.equal(billingSummary(1).balanceKop,12500)
 const now=Date.now()
 sql.prepare("INSERT INTO yookassa_payments(id,account,amount_kop,currency,idempotence_key,yookassa_id,status,description,created_at,updated_at) VALUES('local-2',1,12500,'RUB','idem-2','pay-2','pending','Invalid amount',?,?)").run(now,now)
 remote['pay-2']={id:'pay-2',status:'succeeded',amount:{value:'124.99',currency:'RUB'},metadata:{slotgo_payment_id:'local-2',slotgo_account_id:'1'}}
 const invalid=await send('pay-2')
 assert.equal(invalid.status,503)
 assert.equal(billingSummary(1).balanceKop,12500)
 const nowMetadata=Date.now()
 sql.prepare("INSERT INTO yookassa_payments(id,account,amount_kop,currency,idempotence_key,yookassa_id,status,description,created_at,updated_at) VALUES('local-3',1,12500,'RUB','idem-3','pay-3','pending','Invalid metadata',?,?)").run(nowMetadata,nowMetadata)
 remote['pay-3']={id:'pay-3',status:'succeeded',amount:{value:'125.00',currency:'RUB'},metadata:{slotgo_payment_id:'local-3',slotgo_account_id:'2'}}
 const invalidMetadata=await send('pay-3')
 assert.equal(invalidMetadata.status,503)
 assert.equal(billingSummary(1).balanceKop,12500)
 const payment=sql.prepare('SELECT status,credited_at FROM yookassa_payments WHERE id=?').get(created.id) as {status:string,credited_at:number}
 assert.equal(payment.status,'succeeded')
 assert.ok(payment.credited_at)
})
