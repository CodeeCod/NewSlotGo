import type {Express,Request} from 'express'
import {sendApiError} from './api-error'
import {createECDH,createHash,createPrivateKey,sign,randomBytes,createCipheriv,hkdfSync} from 'node:crypto'
import {lookup} from 'node:dns/promises'
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {createDecipheriv} from 'node:crypto'
import ip from 'ipaddr.js'
import {sql} from './storage'
import {hasOption} from './plans'
import {normalizePhone} from '../shared/phone'
import {recordClientInteraction} from './client-interactions'
import type Database from 'better-sqlite3'
const b64=(v:Buffer|string)=>Buffer.from(v).toString('base64url'),unb64=(v:string)=>Buffer.from(v,'base64url')
const hash=(v:string)=>createHash('sha256').update(v).digest('hex')
sql.exec('CREATE TABLE IF NOT EXISTS push_config(id INTEGER PRIMARY KEY CHECK(id=1),public_key TEXT NOT NULL,private_key TEXT NOT NULL,subject TEXT NOT NULL,updated INTEGER NOT NULL)')
function encryptionKey(){const file=process.env.SLOTGO_KEY_FILE||join(homedir(),'.slotgo-mail-key');if(!existsSync(file))writeFileSync(file,randomBytes(32),{mode:0o600,flag:'wx'});const k=readFileSync(file);if(k.length!==32)throw Error('Invalid encryption key');return k}
function sealSecret(v:string){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',encryptionKey(),iv),body=Buffer.concat([c.update(v,'utf8'),c.final()]);return Buffer.concat([iv,c.getAuthTag(),body]).toString('base64')}
function openSecret(v:string){const b=Buffer.from(v,'base64'),c=createDecipheriv('aes-256-gcm',encryptionKey(),b.subarray(0,12));c.setAuthTag(b.subarray(12,28));return Buffer.concat([c.update(b.subarray(28)),c.final()]).toString('utf8')}
const config=()=>sql.prepare('SELECT public_key,private_key,subject,updated FROM push_config WHERE id=1').get() as any
const pub=()=>config()?.public_key||''
const vapidKeys=()=>{const row=config();if(!row)throw Error('Web Push VAPID keys are not configured');const p=unb64(row.public_key),s=unb64(openSecret(row.private_key));if(p.length!==65||s.length!==32)throw Error('Web Push VAPID keys are invalid');return {p,s,subject:row.subject}}
export function generateVapidKeys(){const e=createECDH('prime256v1');e.generateKeys();return {publicKey:e.getPublicKey().toString('base64url'),privateKey:e.getPrivateKey().toString('base64url')}}
function jose(der:Buffer){let i=2;if(der[1]&128)i=2+(der[1]&127);if(der[i++]!==2)throw Error('Invalid ECDSA signature');const rl=der[i++],r=der.subarray(i,i+rl);i+=rl;if(der[i++]!==2)throw Error('Invalid ECDSA signature');const sl=der[i++],s=der.subarray(i,i+sl);const fit=(v:Buffer)=>{while(v.length>32&&v[0]===0)v=v.subarray(1);return Buffer.concat([Buffer.alloc(Math.max(0,32-v.length)),v])};return Buffer.concat([fit(r),fit(s)])}
function jwt(endpoint:string){const {p,s}=vapidKeys(),input=b64(JSON.stringify({typ:'JWT',alg:'ES256'}))+'.'+b64(JSON.stringify({aud:new URL(endpoint).origin,exp:Math.floor(Date.now()/1000)+43200,sub:vapidKeys().subject}));const key=createPrivateKey({key:{kty:'EC',crv:'P-256',x:b64(p.subarray(1,33)),y:b64(p.subarray(33,65)),d:b64(s),ext:true},format:'jwk'});return input+'.'+b64(jose(sign('sha256',Buffer.from(input),{key,dsaEncoding:'der'})))}
const hkdf=(i:Buffer,s:Buffer,info:Buffer,n:number)=>Buffer.from(hkdfSync('sha256',i,s,info,n))
export function encryptPushPayload(sub:any,payload:unknown){const ua=unb64(sub.keys.p256dh),auth=unb64(sub.keys.auth);if(ua.length!==65||auth.length!==16)throw Error('Invalid subscription keys');const e=createECDH('prime256v1');e.generateKeys();const as=e.getPublicKey(),shared=e.computeSecret(ua),ikm=hkdf(shared,auth,Buffer.concat([Buffer.from('WebPush: info\0'),ua,as]),32),salt=randomBytes(16),cek=hkdf(ikm,salt,Buffer.from('Content-Encoding: aes128gcm\0'),16),nonce=hkdf(ikm,salt,Buffer.from('Content-Encoding: nonce\0'),12),cipher=createCipheriv('aes-128-gcm',cek,nonce),encrypted=Buffer.concat([cipher.update(Buffer.concat([Buffer.from(JSON.stringify(payload)),Buffer.from([2])])),cipher.final(),cipher.getAuthTag()]),header=Buffer.alloc(21);salt.copy(header);header.writeUInt32BE(4096,16);header[20]=as.length;return Buffer.concat([header,as,encrypted])}
async function deliver(sub:any,payload:unknown){const u=new URL(sub.endpoint);if(u.protocol!=='https:')throw Error('Push endpoint must use HTTPS');const addresses=await lookup(u.hostname,{all:true});if(!addresses.length||addresses.some(a=>ip.parse(a.address).range()!=='unicast'))throw Error('Push endpoint must resolve to public IP');const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);try{const r=await fetch(sub.endpoint,{method:'POST',signal:controller.signal,headers:{Authorization:'vapid t='+jwt(sub.endpoint)+', k='+pub(),'Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream',TTL:'86400'},body:encryptPushPayload(sub,payload)});if(r.status===404||r.status===410)return false;if(!r.ok)throw Error('Push provider HTTP '+r.status);return true}finally{clearTimeout(timer)}}
sql.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions(id INTEGER PRIMARY KEY AUTOINCREMENT,account INTEGER NOT NULL,role TEXT NOT NULL CHECK(role IN ('owner','staff')),staff INTEGER,endpoint TEXT NOT NULL UNIQUE,p256dh TEXT NOT NULL,auth TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS push_subscriptions_owner ON push_subscriptions(account,role,staff);
CREATE TABLE IF NOT EXISTS push_outbox(id INTEGER PRIMARY KEY AUTOINCREMENT,subscription INTEGER NOT NULL,payload TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL,FOREIGN KEY(subscription) REFERENCES push_subscriptions(id));
CREATE TABLE IF NOT EXISTS push_appointment_delivery_dedupe(account INTEGER NOT NULL,appointment_id INTEGER NOT NULL,subscription INTEGER NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(account,appointment_id,subscription));`)
function appointmentIdFromPayload(payload:string){try{const value=JSON.parse(payload),url=new URL(value.url,'https://slotgo.local'),raw=url.searchParams.get('id');if(!raw||!/^\d+$/.test(raw))return null;const id=Number(raw);return Number.isSafeInteger(id)&&id>0?id:null}catch{return null}}
export function recordPushInteraction(input:{account:number;appointmentId:number;outboxId:number;status:'queued'|'accepted'|'failed'|'cancelled';attempt?:number;reasonCode?:string},db:InstanceType<typeof Database>=sql){
 const row=db.prepare('SELECT details FROM appointments WHERE account=? AND id=?').get(input.account,input.appointmentId) as {details:string}|undefined
 if(!row)return null
 let phone='';try{const details=JSON.parse(row.details||'{}');phone=normalizePhone(typeof details.phone==='string'?details.phone:'')||''}catch{return null}
 if(!phone)return null
 const summary=input.status==='queued'?'Push-уведомление поставлено в очередь':input.status==='accepted'?'Push-провайдер принял уведомление':input.status==='failed'?'Push-уведомление не принято провайдером':'Push-уведомление отменено'
 return recordClientInteraction({account:input.account,phone,eventType:'push_notification_'+input.status,channel:'push',direction:'outbound',status:input.status,summary,provider:'webpush',providerEventId:'webpush:outbox:'+input.outboxId+':'+input.status,metadata:{appointmentId:input.appointmentId,attempt:input.attempt,reasonCode:input.reasonCode}},db)
}
function recordOutboxInteraction(row:any,status:'accepted'|'failed'|'cancelled',attempt:number,reasonCode?:string){const appointmentId=appointmentIdFromPayload(row.payload);if(!appointmentId)return null;return recordPushInteraction({account:Number(row.account),appointmentId,outboxId:Number(row.id),status,attempt,reasonCode})}
let busy=false
export async function drainPushOutbox(){if(busy)return;busy=true;try{const rows=sql.prepare('SELECT q.id,q.subscription,q.payload,q.attempts,s.endpoint,s.p256dh,s.auth,s.account FROM push_outbox q JOIN push_subscriptions s ON s.id=q.subscription WHERE q.next_attempt<=? ORDER BY q.id LIMIT 30').all(Date.now()) as any[];for(const row of rows){if(!hasOption(row.account,'push')){recordOutboxInteraction(row,'cancelled',Number(row.attempts||0),'plan_option_disabled');sql.prepare('DELETE FROM push_outbox WHERE id=?').run(row.id);continue}try{const ok=await deliver({endpoint:row.endpoint,keys:{p256dh:row.p256dh,auth:row.auth}},JSON.parse(row.payload));if(!ok){recordOutboxInteraction(row,'failed',Number(row.attempts||0)+1,'subscription_expired');sql.prepare('DELETE FROM push_outbox WHERE subscription=?').run(row.subscription);sql.prepare('DELETE FROM push_subscriptions WHERE id=?').run(row.subscription)}else{recordOutboxInteraction(row,'accepted',Number(row.attempts||0)+1);sql.prepare('DELETE FROM push_outbox WHERE id=?').run(row.id)}}catch(error){const n=Number((sql.prepare('SELECT attempts FROM push_outbox WHERE id=?').get(row.id) as any)?.attempts||0)+1;const reason=error instanceof Error?error.message.slice(0,200):'Unknown delivery error';console.warn('[web-push] delivery failed',{attempt:n,reason});if(n>=8){console.error('[web-push] delivery abandoned after retries',{attempts:n,reason});recordOutboxInteraction(row,'failed',n,'delivery_error');sql.prepare('DELETE FROM push_outbox WHERE id=?').run(row.id)}else sql.prepare('UPDATE push_outbox SET attempts=?,next_attempt=? WHERE id=?').run(n,Date.now()+Math.min(3600000,15000*2**n),row.id)}}}finally{busy=false}}
const retry=setInterval(()=>void drainPushOutbox(),15000);retry.unref?.()
export function notifyNewAppointment(account:number,staff:number,id:number,day:string,start:number){
 if(!hasOption(account,'push'))return
 const payload={title:'Новая запись в SlotGo',body:'Новая запись на '+day+' · '+String(Math.floor(start/60)).padStart(2,'0')+':'+String(start%60).padStart(2,'0'),url:'/?push=appointment&id='+id,tag:'appointment-'+id}
 const rows=sql.prepare("SELECT id FROM push_subscriptions WHERE account=? AND (role='owner' OR (role='staff' AND staff=?))").all(account,staff) as {id:number}[]
 const queuedCount=sql.transaction(()=>{
  let count=0
  for(const row of rows){
   const claimed=sql.prepare('INSERT OR IGNORE INTO push_appointment_delivery_dedupe(account,appointment_id,subscription,created) VALUES(?,?,?,?)')
    .run(account,id,row.id,Date.now())
   if(!claimed.changes)continue
   const queued=sql.prepare('INSERT INTO push_outbox(subscription,payload,created) VALUES(?,?,?)').run(row.id,JSON.stringify(payload),Date.now())
   recordPushInteraction({account,appointmentId:id,outboxId:Number(queued.lastInsertRowid),status:'queued'})
   count++
  }
  return count
 }).immediate()
 if(queuedCount)void drainPushOutbox()
}
export function pushAdminRoutes(app:Express,audit:(event:string,detail?:string)=>void){
 app.get('/api/admin/push',(_req,res)=>{const row=config();res.set('Cache-Control','no-store').json({configured:!!row,publicKey:row?.public_key||'',subject:row?.subject||'',updated:row?.updated||null})})
 app.post('/api/admin/push/generate',(req,res)=>{const subject=typeof req.body?.subject==='string'?req.body.subject.trim():'mailto:admin@slotgo.ru';if(subject.length>254||!(subject.startsWith('mailto:')||subject.startsWith('https://'))){sendApiError(res,400,'Укажите контакт mailto: или HTTPS URL.');return}const pair=generateVapidKeys();sql.prepare('INSERT OR REPLACE INTO push_config(id,public_key,private_key,subject,updated) VALUES(1,?,?,?,?)').run(pair.publicKey,sealSecret(pair.privateKey),subject,Date.now());audit('Сгенерированы ключи Web Push','Ключи сохранены в защищённом хранилище');res.json({configured:true,publicKey:pair.publicKey,subject,updated:Date.now()})})
 app.post('/api/admin/push/subject',(req,res)=>{const subject=typeof req.body?.subject==='string'?req.body.subject.trim():'';if(subject.length>254||!(subject.startsWith('mailto:')||subject.startsWith('https://'))){sendApiError(res,400,'Укажите контакт mailto: или HTTPS URL.');return}if(!config()){sendApiError(res,409,'Сначала сгенерируйте ключи Web Push.');return}sql.prepare('UPDATE push_config SET subject=?,updated=? WHERE id=1').run(subject,Date.now());audit('Изменён контакт Web Push',subject);res.json({ok:true,subject})})
}
export function pushRoutes(app:Express){
 app.get('/api/push/key',(_q,res)=>{if(!pub()){res.status(503).json({enabled:false});return}res.set('Cache-Control','no-store').json({enabled:true,publicKey:pub()})})
 const auth=(req:Request)=>{const t=req.get('X-Slot')||'',k=hash(t),now=Date.now();if(!t||t.length>256)return null;const o=sql.prepare('SELECT account FROM sessions WHERE key=? AND expires>?').get(k,now) as any;if(o)return {account:o.account,role:'owner' as const,staff:null as number|null};const s=sql.prepare('SELECT account,staff FROM staff_session WHERE key=? AND expires>?').get(k,now) as any;return s?{account:s.account,role:'staff' as const,staff:s.staff}:null}
 app.post('/api/push/test',async(req,res)=>{
  const u=auth(req);if(!u){sendApiError(res,401,'Требуется авторизация.');return}if(!hasOption(u.account,'push')){sendApiError(res,403,'Push-уведомления не входят в ваш тариф.');return}
  const endpoint=req.body?.endpoint
  if(typeof endpoint!=='string'||endpoint.length>2048||!endpoint.startsWith('https://')){sendApiError(res,400,'Не удалось определить Push-подписку этого устройства. Повторно включите уведомления.',{sent:0,failed:0});return}
  const rows=sql.prepare('SELECT id,endpoint,p256dh,auth FROM push_subscriptions WHERE account=? AND role=? AND staff IS ? AND endpoint=? LIMIT 1').all(u.account,u.role,u.staff,endpoint) as any[]
  if(!rows.length){sendApiError(res,409,'Подписка этого устройства не найдена на сервере. Повторно включите уведомления.',{sent:0,failed:0});return}
  let sent=0,failed=0
  for(const row of rows){
   try{
    const ok=await deliver({endpoint:row.endpoint,keys:{p256dh:row.p256dh,auth:row.auth}},{title:'Тест SlotGo',body:'Push-уведомления работают на этом устройстве.',url:'/',tag:'slotgo-push-test'})
    if(ok)sent++
    else{failed++;sql.prepare('DELETE FROM push_subscriptions WHERE id=?').run(row.id)}
   }catch(error){
    failed++;const reason=error instanceof Error?error.message.slice(0,200):'Unknown delivery error'
    console.warn('[web-push] test delivery failed',{role:u.role,attempt:1,reason})
   }
  }
  res.status(sent?200:502).json({sent,failed,message:sent?'Тестовое уведомление отправлено.':'Push-провайдер не принял уведомление. Проверьте серверный журнал.'})
 })
 app.get('/api/push/subscription',(req,res)=>{const u=auth(req);if(!u){sendApiError(res,401,'Требуется авторизация.');return}if(!hasOption(u.account,'push')){sendApiError(res,403,'Push-уведомления не входят в ваш тариф.');return}const rows=sql.prepare('SELECT endpoint,created,updated FROM push_subscriptions WHERE account=? AND role=? AND staff IS ?').all(u.account,u.role,u.staff);res.set('Cache-Control','no-store').json({subscriptions:rows})})
 app.post('/api/push/subscription',(req,res)=>{const u=auth(req);if(!u){sendApiError(res,401,'Требуется авторизация.');return}if(!hasOption(u.account,'push')){sendApiError(res,403,'Push-уведомления не входят в ваш тариф.');return}const p=req.body?.subscription;if(!p||typeof p.endpoint!=='string'||p.endpoint.length>2048||!p.endpoint.startsWith('https://')||typeof p.keys?.p256dh!=='string'||typeof p.keys?.auth!=='string'){sendApiError(res,400,'Некорректная подписка браузера.');return}if(unb64(p.keys.p256dh).length!==65||unb64(p.keys.auth).length!==16){sendApiError(res,400,'Некорректные ключи подписки.');return}const now=Date.now();sql.prepare('INSERT INTO push_subscriptions(account,role,staff,endpoint,p256dh,auth,created,updated) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET account=excluded.account,role=excluded.role,staff=excluded.staff,p256dh=excluded.p256dh,auth=excluded.auth,updated=excluded.updated').run(u.account,u.role,u.staff,p.endpoint,p.keys.p256dh,p.keys.auth,now,now);res.json({ok:true})})
 app.delete('/api/push/subscription',(req,res)=>{const u=auth(req);if(!u){sendApiError(res,401,'Требуется авторизация.');return}const endpoint=req.body?.endpoint;if(typeof endpoint!=='string'||endpoint.length>2048){sendApiError(res,400,'Некорректный адрес Push-подписки.');return}const row=sql.prepare('SELECT id FROM push_subscriptions WHERE account=? AND role=? AND staff IS ? AND endpoint=?').get(u.account,u.role,u.staff,endpoint) as any;if(row){sql.prepare('DELETE FROM push_outbox WHERE subscription=?').run(row.id);sql.prepare('DELETE FROM push_subscriptions WHERE id=?').run(row.id)}res.json({ok:true})})
}
