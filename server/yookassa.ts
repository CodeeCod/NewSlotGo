import type { Express } from 'express'
import { sendApiError, sendApiErrorResponse } from './api-error'
import { randomUUID } from 'node:crypto'
import ipaddr from 'ipaddr.js'
import { z } from 'zod'
import { sql } from './storage'
import { ensureWallet } from './billing'
import { decryptPlatformSecret, encryptPlatformSecret } from './secret-storage'
import { publicSite } from './config'

const API = 'https://api.yookassa.ru/v3'
const WEBHOOK_IPS = ['185.71.76.0/27','185.71.77.0/27','77.75.153.0/25','77.75.156.11','77.75.156.35','77.75.154.128/25','2a02:5180::/32']
sql.exec(`
CREATE TABLE IF NOT EXISTS yookassa_settings(
 id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0,
 shop_id TEXT NOT NULL DEFAULT '', secret_encrypted TEXT NOT NULL DEFAULT '',
 mode TEXT NOT NULL DEFAULT 'test', updated_at INTEGER NOT NULL DEFAULT 0,
 last_event TEXT, last_event_at INTEGER
);
CREATE TABLE IF NOT EXISTS yookassa_payments(
 id TEXT PRIMARY KEY, account INTEGER NOT NULL REFERENCES owners(id),
 amount_kop INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'RUB',
 idempotence_key TEXT NOT NULL UNIQUE, yookassa_id TEXT UNIQUE,
 status TEXT NOT NULL DEFAULT 'pending', confirmation_url TEXT,
 description TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 credited_at INTEGER, error_code TEXT
);
CREATE INDEX IF NOT EXISTS yookassa_payments_account_created ON yookassa_payments(account,created_at DESC);
CREATE TABLE IF NOT EXISTS yookassa_events(
 id INTEGER PRIMARY KEY AUTOINCREMENT, event_key TEXT NOT NULL UNIQUE,
 payment_id TEXT NOT NULL, event TEXT NOT NULL, received_at INTEGER NOT NULL,
 result TEXT NOT NULL
);
INSERT OR IGNORE INTO yookassa_settings(id,enabled,shop_id,secret_encrypted,mode,updated_at) VALUES(1,0,'','','test',0);
`)

type Settings = { enabled:number; shop_id:string; secret_encrypted:string; mode:string; updated_at:number; last_event:string|null; last_event_at:number|null }
type Payment = { id:string; account:number; amount_kop:number; currency:string; idempotence_key:string; yookassa_id:string|null; status:string; confirmation_url:string|null; description:string; credited_at:number|null }
const settings = () => sql.prepare('SELECT * FROM yookassa_settings WHERE id=1').get() as Settings
const publicSettings = () => { const s=settings(); return {enabled:!!s.enabled,shopId:s.shop_id,secretSaved:!!s.secret_encrypted,mode:s.mode,updatedAt:s.updated_at,lastEvent:s.last_event,lastEventAt:s.last_event_at,webhookUrl:publicSite.url?publicSite.url+'/api/webhooks/yookassa':''} }
function credentials() {
 const s=settings()
 if(!s.shop_id || !s.secret_encrypted) throw new Error('YooKassa не настроена: укажите Shop ID и Secret Key.')
 return { shopId:s.shop_id, secret:decryptPlatformSecret(s.secret_encrypted) }
}
async function apiRequest(path:string, init:RequestInit={}) {
 const {shopId,secret}=credentials()
 const auth=Buffer.from(shopId+':'+secret).toString('base64')
 const response=await fetch(API+path,{...init,headers:{Authorization:'Basic '+auth,'Content-Type':'application/json',...(init.headers||{})},signal:AbortSignal.timeout(12000)})
 const raw=await response.text()
 let data:any={}
 try{data=raw?JSON.parse(raw):{}}catch{throw new Error('YooKassa вернула некорректный ответ.')}
 if(!response.ok) throw Object.assign(new Error(data.description||'Ошибка API YooKassa.'),{status:response.status,code:data.code||'api_error'})
 return data
}
export function isAllowedYooKassaIp(value:string) {
 try {
  const parsed=ipaddr.parse(value)
  const ipv6=parsed as any
  const address=parsed.kind()==='ipv6'&&ipv6.isIPv4MappedAddress()?ipv6.toIPv4Address():parsed
  if(address.kind()==='ipv6'){const parts=(address as any).parts;return parts[0]===0x2a02&&parts[1]===0x5180}
  return WEBHOOK_IPS.filter(cidr=>!cidr.includes(':')).some(cidr=>{const [network,bits]=ipaddr.parseCIDR(cidr);return address.match(network,bits)})
 } catch { return false }
}
function paymentRow(id:string){return sql.prepare('SELECT * FROM yookassa_payments WHERE id=?').get(id) as Payment|undefined}
function saveStatus(id:string,status:string,yookassaId?:string|null,confirmationUrl?:string|null,errorCode?:string|null) {
 sql.prepare("UPDATE yookassa_payments SET status=CASE WHEN credited_at IS NULL THEN ? ELSE 'succeeded' END,yookassa_id=coalesce(?,yookassa_id),confirmation_url=coalesce(?,confirmation_url),error_code=CASE WHEN credited_at IS NULL THEN ? ELSE NULL END,updated_at=? WHERE id=?")
  .run(status,yookassaId||null,confirmationUrl||null,errorCode||null,Date.now(),id)
}
function mapStatus(status:string) {
 return ['pending','waiting_for_capture','succeeded','canceled','failed'].includes(status)?status:'unknown'
}
async function verifyAndApply(yookassaId:string,eventName:string) {
 const remote=await apiRequest('/payments/'+encodeURIComponent(yookassaId))
 const localId=String(remote.metadata?.slotgo_payment_id||'')
 const local=paymentRow(localId)
 if(!local || (local.yookassa_id && local.yookassa_id!==remote.id)) throw new Error('Платёж не найден в локальном реестре.')
 if(remote.metadata?.slotgo_account_id!==String(local.account)) throw new Error('Не совпадает организация в metadata платежа.')
 const remoteAmount=String(remote.amount?.value??'')
 if(remote.amount?.currency!==local.currency || !/^\d+\.\d{2}$/.test(remoteAmount) || remoteAmount!==(local.amount_kop/100).toFixed(2)) throw new Error('Сумма или валюта платежа не совпадает.')
 const status=mapStatus(String(remote.status||''))
 if(status==='succeeded') {
  sql.transaction(()=>{
   const fresh=paymentRow(local.id)
   if(!fresh || fresh.credited_at) return
   ensureWallet(fresh.account)
   const wallet=sql.prepare('SELECT balance_kop,debt_kop FROM billing_wallets WHERE account=?').get(fresh.account) as {balance_kop:number,debt_kop:number}
   const debtPayment=Math.min(wallet.debt_kop,fresh.amount_kop),balanceCredit=fresh.amount_kop-debtPayment,now=Date.now()
   sql.prepare('UPDATE billing_wallets SET balance_kop=balance_kop+?,debt_kop=debt_kop-?,updated_at=? WHERE account=?').run(balanceCredit,debtPayment,now,fresh.account)
   sql.prepare("INSERT INTO billing_ledger(account,amount_kop,kind,description,actor,created_at) VALUES(?,?,'topup',?,'YooKassa',?)").run(fresh.account,fresh.amount_kop,'Пополнение баланса через YooKassa · '+fresh.id,now)
   if(debtPayment)sql.prepare("INSERT INTO billing_ledger(account,amount_kop,kind,description,actor,created_at) VALUES(?,?,'debt_payment',?,'YooKassa',?)").run(fresh.account,-debtPayment,'Погашение задолженности через YooKassa · '+fresh.id,now)
   sql.prepare("UPDATE yookassa_payments SET status='succeeded',yookassa_id=coalesce(yookassa_id,?),credited_at=?,updated_at=?,error_code=NULL WHERE id=? AND credited_at IS NULL").run(remote.id,now,now,fresh.id)
  }).immediate()
 } else saveStatus(local.id,status,remote.id,null,status==='unknown'?'unsupported_status':null)
 sql.prepare('UPDATE yookassa_settings SET last_event=?,last_event_at=? WHERE id=1').run(eventName,Date.now())
 return {localId,status}
}

const createSchema=z.object({amount:z.number().finite().min(1).max(1000000)})
export function registerYooKassaOwnerRoutes(app:Express) {
 app.get('/api/private/yookassa/status',(_,res)=>{
  const s=settings()
  res.json({enabled:!!s.enabled,configured:!!(s.shop_id&&s.secret_encrypted)})
 })
 app.get('/api/private/yookassa/payments',(req,res)=>{
  const rows=sql.prepare('SELECT id,amount_kop AS amountKop,status,confirmation_url AS confirmationUrl,created_at AS createdAt,updated_at AS updatedAt FROM yookassa_payments WHERE account=? ORDER BY created_at DESC LIMIT 20').all(res.locals.id)
  res.json({payments:rows})
 })
 app.post('/api/private/yookassa/payments/:id/check',async(req,res)=>{
  const local=sql.prepare('SELECT * FROM yookassa_payments WHERE id=? AND account=?').get(req.params.id,res.locals.id) as (Payment&{created_at:number})|undefined
  if(!local){sendApiError(res,404,Не найдено.);return}
  try{
   let remoteId=local.yookassa_id
   if(!remoteId){
    if(Date.now()-local.created_at>24*60*60*1000){sendApiError(res,409,'Период безопасного повтора Idempotence-Key истёк. Требуется ручная сверка в кабинете YooKassa.');return}
    const remote=await apiRequest('/payments',{method:'POST',headers:{'Idempotence-Key':local.idempotence_key},body:JSON.stringify({amount:{value:(local.amount_kop/100).toFixed(2),currency:local.currency},capture:true,confirmation:{type:'redirect',return_url:publicSite.url+'/?payment='+encodeURIComponent(local.id)},description:local.description,metadata:{slotgo_payment_id:local.id,slotgo_account_id:String(local.account)}})})
    remoteId=String(remote.id||'')
    if(!remoteId)throw new Error('YooKassa не вернула ID платежа.')
    saveStatus(local.id,mapStatus(String(remote.status||'pending')),remoteId,String(remote.confirmation?.confirmation_url||'')||null)
   }
   const result=await verifyAndApply(remoteId,'manual_reconciliation')
   res.json(result)
  }catch(error:any){sendApiErrorResponse(res,502,{error:String(error?.message||'Не удалось сверить платёж.')})}
 })
 app.post('/api/private/yookassa/payments',async(req,res)=>{
  const parsed=createSchema.safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Укажите сумму пополнения от 1 до 1 000 000 ₽.');return}
  const s=settings()
  if(!s.enabled||!s.shop_id||!s.secret_encrypted){sendApiError(res,503,'Онлайн-пополнение через YooKassa сейчас недоступно.');return}
  if(!publicSite.url.startsWith('https://')){sendApiError(res,503,'Для оплаты необходимо настроить публичный HTTPS-адрес SlotGo (SITE_URL).');return}
  const account=Number(res.locals.id),scaledAmount=parsed.data.amount*100,amountKop=Math.round(scaledAmount)
  if(!Number.isSafeInteger(amountKop)||amountKop<100||Math.abs(scaledAmount-amountKop)>1e-7){sendApiError(res,400,'Некорректная сумма платежа.');return}
  const id=randomUUID(),key=randomUUID(),now=Date.now(),description='Пополнение баланса SlotGo · организация № '+account
  sql.prepare("INSERT INTO yookassa_payments(id,account,amount_kop,currency,idempotence_key,status,description,created_at,updated_at) VALUES(?,?,?,'RUB',?,'pending',?,?,?)").run(id,account,amountKop,key,description,now,now)
  try {
   const remote=await apiRequest('/payments',{method:'POST',headers:{'Idempotence-Key':key},body:JSON.stringify({amount:{value:(amountKop/100).toFixed(2),currency:'RUB'},capture:true,confirmation:{type:'redirect',return_url:publicSite.url+'/?payment='+encodeURIComponent(id)},description,metadata:{slotgo_payment_id:id,slotgo_account_id:String(account)}})})
   const status=mapStatus(String(remote.status||'pending'))
   saveStatus(id,status,String(remote.id||''),String(remote.confirmation?.confirmation_url||'')||null)
   if(!remote.confirmation?.confirmation_url) throw new Error('YooKassa не вернула ссылку для оплаты.')
   res.json({id,status,confirmationUrl:remote.confirmation.confirmation_url,amountKop})
  } catch(error:any) {
   saveStatus(id,error.status===400||error.status===401||error.status===403?'failed':'unknown',null,null,error.code||'request_uncertain')
   sendApiErrorResponse(res,502,{error:'Не удалось однозначно получить ответ YooKassa. Платёж сохранён для сверки; не создавайте повторное пополнение.',paymentId:id})
  }
 })
}

export function registerYooKassaWebhookRoutes(app:Express) {
 app.post('/api/webhooks/yookassa',async(req,res)=>{
  const source=req.ip||req.socket.remoteAddress||''
  if(!isAllowedYooKassaIp(source)){sendApiError(res,403,Недостаточно прав.);return}
  const event=typeof req.body?.event==='string'?req.body.event:''
  const objectId=typeof req.body?.object?.id==='string'?req.body.object.id:''
  if(req.body?.type!=='notification'||!/^payment\.(succeeded|waiting_for_capture|canceled)$/.test(event)||!objectId){sendApiError(res,400,Некорректный запрос.);return}
  const eventKey=event+':'+objectId
  try {
   const prior=sql.prepare('SELECT 1 FROM yookassa_events WHERE event_key=?').get(eventKey)
   if(prior){sendApiError(res,200,Некорректный запрос.);return}
   const result=await verifyAndApply(objectId,event)
   sql.prepare('INSERT OR IGNORE INTO yookassa_events(event_key,payment_id,event,received_at,result) VALUES(?,?,?,?,?)').run(eventKey,result.localId,event,Date.now(),result.status)
   sendApiError(res,200,Некорректный запрос.)
  } catch(error:any) {
   console.error('YooKassa webhook verification failed:',String(error?.message||error).slice(0,240))
   sendApiError(res,503,Некорректный запрос.)
  }
 })
}

export function registerYooKassaAdminRoutes(app:Express,audit:(event:string,detail:string)=>void) {
 app.get('/api/admin/yookassa',(_,res)=>res.json(publicSettings()))
 app.post('/api/admin/yookassa/save',(req,res)=>{
  const parsed=z.object({enabled:z.boolean(),shopId:z.string().trim().max(100),secretKey:z.string().max(500).optional(),mode:z.enum(['test','live'])}).safeParse(req.body)
  if(!parsed.success){sendApiError(res,400,'Проверьте Shop ID, Secret Key и режим.');return}
  const old=settings(),shopId=parsed.data.shopId,secret=parsed.data.secretKey?.trim()
  if(parsed.data.enabled&&(!shopId||(!secret&&!old.secret_encrypted))){sendApiError(res,400,'Для включения YooKassa укажите Shop ID и Secret Key.');return}
  const encrypted=secret?encryptPlatformSecret(secret):old.secret_encrypted
  const credentialsChanged=shopId!==old.shop_id||(!!secret&&secret!==(old.secret_encrypted?decryptPlatformSecret(old.secret_encrypted):''))
  if(credentialsChanged){
   const unsettled=sql.prepare("SELECT count(*) AS count FROM yookassa_payments WHERE status IN ('pending','waiting_for_capture','unknown') AND credited_at IS NULL").get() as {count:number}
   if(unsettled.count){sendApiError(res,409,'Нельзя менять реквизиты магазина, пока есть незавершённые платежи. Сначала завершите или сверьте их.');return}
  }
  sql.prepare('UPDATE yookassa_settings SET enabled=?,shop_id=?,secret_encrypted=?,mode=?,updated_at=? WHERE id=1').run(+parsed.data.enabled,shopId,encrypted,parsed.data.mode,Date.now())
  audit(parsed.data.enabled?'Включена YooKassa':'Отключена YooKassa','Режим: '+parsed.data.mode+' · Shop ID: '+(shopId||'не указан'))
  res.json(publicSettings())
 })
 app.post('/api/admin/yookassa/verify',async(_,res)=>{
  try{await apiRequest('/payments?limit=1');res.json({ok:true,message:'Соединение с YooKassa подтверждено.'})}
  catch(error:any){sendApiErrorResponse(res,400,{error:String(error?.message||'Не удалось проверить соединение.')})}
 })
 app.get('/api/admin/yookassa/payments',(req,res)=>{
  const limit=Math.min(100,Math.max(1,Number(req.query.limit)||50))
  const rows=sql.prepare('SELECT p.id,p.account,o.company,p.amount_kop AS amountKop,p.currency,p.status,p.yookassa_id AS yookassaId,p.created_at AS createdAt,p.updated_at AS updatedAt,p.credited_at AS creditedAt,p.error_code AS errorCode FROM yookassa_payments p LEFT JOIN owners o ON o.id=p.account ORDER BY p.created_at DESC LIMIT ?').all(limit)
  res.json({payments:rows})
 })
}
