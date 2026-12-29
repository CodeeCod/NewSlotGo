import type {Express} from 'express'
import { sendApiError, sendApiErrorResponse } from './api-error'
import {lookup} from 'node:dns/promises'
import {isIP} from 'node:net'
import {request as httpRequest} from 'node:http'
import {request as httpsRequest} from 'node:https'
import {z} from 'zod'
import {sql} from './storage'
import {createPinnedDiagnosticLookup,isPublicDiagnosticAddress,validateDiagnosticUrl} from './diagnostics-security'
import {pingDiagnosticAddress} from './diagnostics-ping'
import {traceDiagnosticAddress} from './diagnostics-traceroute'

sql.exec(`
CREATE TABLE IF NOT EXISTS diagnostics_targets(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 url TEXT NOT NULL UNIQUE,
 created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS diagnostics_state(id INTEGER PRIMARY KEY CHECK(id=1), initialized INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS diagnostics_history(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 target_id INTEGER,
 name TEXT NOT NULL,
 url TEXT NOT NULL,
 status TEXT NOT NULL,
 http_status INTEGER,
 latency_ms INTEGER NOT NULL,
 dns_ms INTEGER,
 tls_valid_to TEXT,
 error TEXT,
 stamp INTEGER NOT NULL
);
`)
// Additive migrations keep existing monitoring history databases compatible.
const diagnosticColumns=sql.prepare('PRAGMA table_info(diagnostics_history)').all() as {name:string}[]
for(const [name,type] of [['ping_status','TEXT'],['ping_ms','REAL'],['ping_error','TEXT'],['trace_status','TEXT'],['trace_hops','TEXT'],['trace_error','TEXT']] as const){
 if(!diagnosticColumns.some(column=>column.name===name))sql.exec(`ALTER TABLE diagnostics_history ADD COLUMN ${name} ${type}`)
}

const defaults = [
 ['SlotGo — основной сайт','https://slotgo.ru/'],
 ['Haskimail API','https://api.haskimail.ru/'],
 ['Telegram Bot API','https://api.telegram.org/'],
 ['Yandex ID','https://oauth.yandex.ru/'],
 ['Yandex Webmaster','https://webmaster.yandex.ru/'],
] as const

async function probe(url:URL){
 const started=Date.now()
 const hostname=(url.hostname.startsWith('[')&&url.hostname.endsWith(']')?url.hostname.slice(1,-1):url.hostname)
 let dnsMs:number|null=null
 let tlsValidTo:string|null=null
 let pingResult={pingStatus:'unavailable' as 'online'|'no_response'|'unavailable',pingMs:null as number|null,pingError:'DNS ещё не выполнен.' as string|null}
 let traceResult={traceStatus:'unavailable' as 'complete'|'partial'|'unavailable',traceHops:[] as {hop:number,address:string|null,latencyMs:number|null}[],traceError:'DNS ещё не выполнен.' as string|null}
 try{
  const dnsStart=Date.now()
  const records=isIP(hostname)?[{address:hostname,family:isIP(hostname)}]:await lookup(hostname,{all:true,verbatim:true})
  dnsMs=Date.now()-dnsStart
  if(!Array.isArray(records)||!records.length)throw new Error('DNS не вернул IP-адрес для проверки.')
  if(records.some(r=>typeof r?.address!=='string'||!isPublicDiagnosticAddress(r.address)))throw new Error('Домен разрешается в частный или служебный IP-адрес; проверка заблокирована.')
  pingResult=await pingDiagnosticAddress(records[0].address)
  traceResult=await traceDiagnosticAddress(records[0].address)
  const pinnedLookup=createPinnedDiagnosticLookup(records.map(record=>({address:record.address,family:isIP(record.address) as 4|6})))
  const transport:any=url.protocol==='https:'?httpsRequest:httpRequest
  const result=await new Promise<{status:number,tlsValidTo:string|null}>((resolve,reject)=>{
   const req=transport(url,{method:'GET',headers:{'user-agent':'SlotGo-Network-Diagnostics/1.0','range':'bytes=0-0'},timeout:8000,lookup:pinnedLookup as any},(res:import('node:http').IncomingMessage)=>{
    const cert=url.protocol==='https:'?(res.socket as any).getPeerCertificate?.():null
    const validTo=cert?.valid_to||null
    res.destroy()
    resolve({status:res.statusCode||0,tlsValidTo:validTo})
   })
   req.on('timeout',()=>req.destroy(new Error('Превышено время ожидания (8 секунд).')))
   req.on('error',reject)
   req.end()
  })
  tlsValidTo=result.tlsValidTo
  return {status:result.status>=200&&result.status<500?'online':'degraded',httpStatus:result.status,latencyMs:Date.now()-started,dnsMs,tlsValidTo,...pingResult,...traceResult,error:null}
 }catch(error:any){
  return {status:'offline',httpStatus:null,latencyMs:Date.now()-started,dnsMs,tlsValidTo,...pingResult,...traceResult,error:String(error?.message||'Ошибка соединения').slice(0,240)}
 }
}

export function diagnosticsRoutes(app:Express){
 const seeded=sql.prepare('SELECT initialized FROM diagnostics_state WHERE id=1').get() as {initialized:number}|undefined
 if(!seeded){
  const insert=sql.prepare('INSERT OR IGNORE INTO diagnostics_targets(name,url,created) VALUES(?,?,?)')
  for(const [name,url] of defaults)insert.run(name,url,Date.now())
  sql.prepare('INSERT INTO diagnostics_state(id,initialized) VALUES(1,1)').run()
 }
 app.get('/api/admin/diagnostics/targets',(_req,res)=>{
  res.json(sql.prepare('SELECT id,name,url,created FROM diagnostics_targets ORDER BY id').all())
 })
 app.post('/api/admin/diagnostics/targets',(req,res)=>{
  const p=z.object({name:z.string().trim().min(1).max(80),url:z.string().trim().url().max(2048)}).strict().safeParse(req.body)
  if(!p.success){sendApiErrorResponse(res,400,{message:'Укажите название и корректный URL.'});return}
  let url:URL
  try{url=validateDiagnosticUrl(p.data.url)}catch(e:any){sendApiErrorResponse(res,400,{message:e.message});return}
  try{
   const count=sql.prepare('SELECT count(*) n FROM diagnostics_targets').get() as {n:number}
   if(count.n>=30){sendApiErrorResponse(res,409,{message:'Можно отслеживать не более 30 адресов.'});return}
   const result=sql.prepare('INSERT INTO diagnostics_targets(name,url,created) VALUES(?,?,?)').run(p.data.name,url.toString(),Date.now())
   sendApiErrorResponse(res,201,{id:Number(result.lastInsertRowid),name:p.data.name,url:url.toString(),created:Date.now()})
  }catch{sendApiErrorResponse(res,409,{message:'Этот адрес уже добавлен.'})}
 })
 app.post('/api/admin/diagnostics/targets/remove',(req,res)=>{
  const id=Number(req.body?.id)
  if(!Number.isSafeInteger(id)||id<1){sendApiError(res,400,Некорректный запрос.);return}
  sql.prepare('DELETE FROM diagnostics_targets WHERE id=?').run(id)
  res.json({ok:true})
 })
 app.post('/api/admin/diagnostics/run',async(req,res)=>{
  const p=z.object({id:z.number().int().positive().optional()}).strict().safeParse(req.body||{})
  if(!p.success){sendApiError(res,400,Некорректный запрос.);return}
  const targets=(p.data.id?sql.prepare('SELECT id,name,url FROM diagnostics_targets WHERE id=?').all(p.data.id):sql.prepare('SELECT id,name,url FROM diagnostics_targets ORDER BY id').all()) as {id:number,name:string,url:string}[]
  if(!targets.length){sendApiErrorResponse(res,404,{message:'Адрес не найден.'});return}
  const results=[]
  for(let offset=0;offset<targets.length;offset+=5){
   const batch=await Promise.all(targets.slice(offset,offset+5).map(async target=>{
    let result:any
    try{result=await probe(validateDiagnosticUrl(target.url))}catch(e:any){result={status:'offline',httpStatus:null,latencyMs:0,dnsMs:null,tlsValidTo:null,error:String(e?.message||'Недопустимый адрес').slice(0,240)}}
    return {target,result,stamp:Date.now()}
   }))
   for(const {target,result,stamp} of batch){
    sql.prepare('INSERT INTO diagnostics_history(target_id,name,url,status,http_status,latency_ms,dns_ms,tls_valid_to,ping_status,ping_ms,ping_error,trace_status,trace_hops,trace_error,error,stamp) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
     .run(target.id,target.name,target.url,result.status,result.httpStatus,result.latencyMs,result.dnsMs,result.tlsValidTo,result.pingStatus,result.pingMs,result.pingError,result.traceStatus,JSON.stringify(result.traceHops||[]),result.traceError,result.error,stamp)
    results.push({...target,...result,stamp})
   }
  }
  sql.prepare('DELETE FROM diagnostics_history WHERE id NOT IN (SELECT id FROM diagnostics_history ORDER BY id DESC LIMIT 500)').run()
  res.json({results,checkedAt:Date.now()})
 })
 app.get('/api/admin/diagnostics/history',(_req,res)=>{
  res.json(sql.prepare('SELECT id,target_id targetId,name,url,status,http_status httpStatus,latency_ms latencyMs,dns_ms dnsMs,tls_valid_to tlsValidTo,ping_status pingStatus,ping_ms pingMs,ping_error pingError,trace_status traceStatus,trace_hops traceHops,trace_error traceError,error,stamp FROM diagnostics_history ORDER BY id DESC LIMIT 150').all())
 })
}
