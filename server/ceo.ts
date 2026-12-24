import type {Express} from 'express'
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import {z} from 'zod'
import {sql} from './storage'
import {publicSite,adminEntry} from './config'

sql.exec('CREATE TABLE IF NOT EXISTS ceo_settings(id INTEGER PRIMARY KEY, settings TEXT NOT NULL, webmaster_secret TEXT, webmaster_client_secret TEXT)')
const ceoColumns=sql.prepare('PRAGMA table_info(ceo_settings)').all() as {name:string}[]
if(!ceoColumns.some(column=>column.name==='webmaster_client_secret'))sql.exec('ALTER TABLE ceo_settings ADD COLUMN webmaster_client_secret TEXT')
const defaults={siteUrl:publicSite.url||'https://slotgo.ru',siteTitle:publicSite.name||'SlotGo',siteDescription:'Онлайн-запись для бизнеса и удобное управление командой.',indexingEnabled:true,indexBookingPages:true,sitemapEnabled:true,metrikaEnabled:false,metrikaCounterId:'',metrikaWebvisor:true,metrikaClickmap:true,metrikaTrackLinks:true,metrikaAccurateTrackBounce:true}
type Settings=typeof defaults
type Audit=(event:string,detail?:string)=>void
const settingsSchema=z.object({
 siteUrl:z.string().trim().url().max(300).refine(v=>new URL(v).protocol==='https:','Используйте HTTPS для основного адреса сайта.'),
 siteTitle:z.string().trim().min(5).max(70),
 siteDescription:z.string().trim().max(320),
 indexingEnabled:z.boolean(),
 indexBookingPages:z.boolean(),
 sitemapEnabled:z.boolean(),
 metrikaEnabled:z.boolean(),
 metrikaCounterId:z.string().trim().regex(/^$|^[0-9]{1,12}$/,'ID счётчика должен содержать только цифры.'),
 metrikaWebvisor:z.boolean(),
 metrikaClickmap:z.boolean(),
 metrikaTrackLinks:z.boolean(),
 metrikaAccurateTrackBounce:z.boolean()
}).superRefine((value,ctx)=>{if(value.metrikaEnabled&&!value.metrikaCounterId)ctx.addIssue({code:'custom',path:['metrikaCounterId'],message:'Укажите ID счётчика Яндекс Метрики.'})})
export function publicSeoSettings():Settings{
 const row=sql.prepare('SELECT settings FROM ceo_settings WHERE id=1').get() as {settings:string}|undefined
 if(!row)return defaults
 try{return {...defaults,...JSON.parse(row.settings)}}catch{return defaults}
}
function key(){
 const file=process.env.SLOTGO_KEY_FILE||'/data/.slotgo-mail-key'
 if(!existsSync(file)){
  mkdirSync(dirname(file),{recursive:true})
  writeFileSync(file,randomBytes(32),{mode:0o600,flag:'wx'})
 }
 const value=readFileSync(file)
 if(value.length!==32)throw Error('Некорректный ключ шифрования SlotGo.')
 return value
}
function seal(value:string){
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key(),iv)
 const body=Buffer.concat([cipher.update(value,'utf8'),cipher.final()])
 return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64')
}
function open(value:string){
 const bytes=Buffer.from(value,'base64')
 if(bytes.length<29)throw Error('Некорректный секрет.')
 const decipher=createDecipheriv('aes-256-gcm',key(),bytes.subarray(0,12))
 decipher.setAuthTag(bytes.subarray(12,28))
 return Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8')
}
function webmasterRow(){
 return sql.prepare('SELECT settings,webmaster_secret,webmaster_client_secret FROM ceo_settings WHERE id=1').get() as {settings:string,webmaster_secret:string|null,webmaster_client_secret:string|null}|undefined
}
function persist(settings:Settings,secret:string|null,clientSecret?:string|null){
 const existing=webmasterRow()?.webmaster_client_secret||null
 const storedClientSecret=clientSecret===undefined?existing:clientSecret
 sql.prepare('INSERT INTO ceo_settings(id,settings,webmaster_secret,webmaster_client_secret) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET settings=excluded.settings,webmaster_secret=excluded.webmaster_secret,webmaster_client_secret=excluded.webmaster_client_secret').run(JSON.stringify(settings),secret,storedClientSecret)
}
function webmasterOAuthConfig(){
 const row=webmasterRow(),stored=row?JSON.parse(row.settings):{}
 const clientId=String(stored.webmasterClientId||process.env.YANDEX_WEBMASTER_CLIENT_ID||'').trim()
 const clientSecret=row?.webmaster_client_secret?open(row.webmaster_client_secret):(process.env.YANDEX_WEBMASTER_CLIENT_SECRET?.trim()||'')
 const redirectUri=String(stored.webmasterRedirectUri||process.env.YANDEX_WEBMASTER_REDIRECT_URI||'https://oauth.yandex.ru/verification_code').trim()
 return {clientId,clientSecret,redirectUri}
}
async function exchangeWebmasterCode(code:string){
 const {clientId,clientSecret}=webmasterOAuthConfig()
 if(!clientId||!clientSecret)throw Object.assign(new Error('Сначала укажите Client ID и Client Secret в настройках Яндекс Вебмастера в панели CEO.'),{status:503})
 const body=new URLSearchParams({grant_type:'authorization_code',code,client_id:clientId,client_secret:clientSecret})
 const response=await fetch('https://oauth.yandex.ru/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body,signal:AbortSignal.timeout(10000)})
 const result=await response.json().catch(()=>({})) as any
 if(!response.ok||typeof result.access_token!=='string')throw Object.assign(new Error(String(result.error_description||result.error||'Яндекс OAuth не выдал токен. Проверьте код, Client ID и Client Secret.').slice(0,240)),{status:response.status||422})
 return result.access_token as string
}
async function webmaster(path:string,token:string){
 const response=await fetch('https://api.webmaster.yandex.net/v4'+path,{headers:{Authorization:'OAuth '+token,Accept:'application/json'},signal:AbortSignal.timeout(10000)})
 const body=await response.json().catch(()=>({}))
 if(!response.ok){
  const error=(body as any)?.error_message||(body as any)?.error_code||'Ошибка API Яндекс Вебмастера.'
  throw Object.assign(new Error(String(error).slice(0,240)),{status:response.status})
 }
 return body as any
}
function getToken(){
 const row=webmasterRow()
 return row?.webmaster_secret?open(row.webmaster_secret):''
}
function hostsList(value:any):any[]{return Array.isArray(value?.hosts)?value.hosts:[]}
export function ceoRoutes(app:Express,audit:Audit){
 app.get('/api/admin/ceo',(_,res)=>{
  const s=publicSeoSettings(),row=webmasterRow(),secret=!!row?.webmaster_secret
  let userId:string|null=null,hostId:string|null=null
  try{const stored=row?JSON.parse(row.settings):{};userId=stored.webmasterUserId||null;hostId=stored.webmasterHostId||null}catch{}
  const orgs=(sql.prepare('SELECT count(*) n FROM owners').get() as any).n
  const active=(sql.prepare('SELECT count(*) n FROM booking_pages b LEFT JOIN controls c ON c.account=b.account WHERE b.enabled=1 AND coalesce(c.paused,0)=0').get() as any).n
  const staff=(sql.prepare('SELECT count(*) n FROM members').get() as any).n
  const appointments=(sql.prepare('SELECT count(*) n FROM appointments').get() as any).n
  const oauth=webmasterOAuthConfig()
  res.json({settings:s,stats:{organizations:orgs,publicBookingPages:active,employees:staff,appointments},webmaster:{connected:secret,userId,hostId,clientId:oauth.clientId,redirectUri:oauth.redirectUri,clientSecretConfigured:!!oauth.clientSecret}})
 })
 app.post('/api/admin/ceo/settings',(req,res)=>{
  const parsed=settingsSchema.safeParse(req.body)
  if(!parsed.success){res.status(400).send(parsed.error.issues[0]?.message||'Проверьте настройки SEO.');return}
  const old=webmasterRow(),stored=old?JSON.parse(old.settings):{}
  persist({...stored,...parsed.data},old?.webmaster_secret||null)
  if(stored.webmasterUserId||stored.webmasterHostId){
   const next={...parsed.data,...stored}
   sql.prepare('UPDATE ceo_settings SET settings=? WHERE id=1').run(JSON.stringify(next))
  }
  audit('Обновлены настройки CEO и SEO','Основной сайт: '+parsed.data.siteUrl)
  res.json(parsed.data)
 })
 app.post('/api/admin/ceo/webmaster/config',(req,res)=>{
  const parsed=z.object({clientId:z.string().trim().min(1).max(300),clientSecret:z.string().trim().max(1000).optional().default(''),redirectUri:z.string().trim().url().max(500).refine(v=>new URL(v).protocol==='https:','Используйте HTTPS для Redirect URI.')}).safeParse(req.body)
  if(!parsed.success){res.status(400).send(parsed.error.issues[0]?.message||'Проверьте OAuth-настройки Яндекс Вебмастера.');return}
  const row=webmasterRow(),old=row?JSON.parse(row.settings):{},existingSecret=row?.webmaster_client_secret||null
  if(!parsed.data.clientSecret&&!existingSecret&&!process.env.YANDEX_WEBMASTER_CLIENT_SECRET){res.status(400).send('Укажите Client Secret приложения Яндекс OAuth.');return}
  const next={...publicSeoSettings(),...old,webmasterClientId:parsed.data.clientId,webmasterRedirectUri:parsed.data.redirectUri}
  persist(next,row?.webmaster_secret||null,parsed.data.clientSecret?seal(parsed.data.clientSecret):existingSecret)
  audit('Обновлены OAuth-настройки Яндекс Вебмастера','Client ID и Redirect URI сохранены; Client Secret хранится зашифрованным.')
  res.json({saved:true,clientId:parsed.data.clientId,redirectUri:parsed.data.redirectUri,clientSecretConfigured:true})
 })
 app.get('/api/admin/ceo/webmaster/authorize',(_,res)=>{
  const {clientId,redirectUri}=webmasterOAuthConfig()
  if(!clientId){res.status(503).send('На сервере не настроен YANDEX_WEBMASTER_CLIENT_ID.');return}
  const url=new URL('https://oauth.yandex.ru/authorize')
  url.searchParams.set('response_type','code')
  url.searchParams.set('client_id',clientId)
  url.searchParams.set('redirect_uri',redirectUri)
  url.searchParams.set('scope','webmaster:hostinfo webmaster:verify')
  url.searchParams.set('force_confirm','yes')
  res.json({authorizeUrl:url.toString(),redirectUri})
 })
 app.post('/api/admin/ceo/webmaster/connect-code',async(req,res)=>{
  const parsed=z.object({code:z.string().trim().min(1).max(128)}).safeParse(req.body)
  if(!parsed.success){res.status(400).send('Введите код подтверждения Яндекс OAuth.');return}
  try{
   const token=await exchangeWebmasterCode(parsed.data.code)
   const user=await webmaster('/user',token)
   if(!Number.isSafeInteger(Number(user.user_id))){res.status(502).send('Яндекс Вебмастер не вернул идентификатор пользователя.');return}
   const result=await webmaster('/user/'+encodeURIComponent(String(user.user_id))+'/hosts',token)
   const hosts=hostsList(result),old=webmasterRow(),stored=old?JSON.parse(old.settings):publicSeoSettings(),current=old?JSON.parse(old.settings):{}
   const hostId=hosts.length===1?String(hosts[0].host_id||''):String(current.webmasterHostId||'')
   const selected=hosts.some((h:any)=>String(h.host_id)===hostId)?hostId:''
   persist({...publicSeoSettings(),...stored,webmasterUserId:String(user.user_id),webmasterHostId:selected},seal(token))
   audit('Подключён Яндекс Вебмастер через OAuth','Доступных сайтов: '+hosts.length)
   res.json({connected:true,userId:String(user.user_id),hostId:selected,hosts:hosts.map((h:any)=>({hostId:String(h.host_id),asciiHostUrl:String(h.ascii_host_url||h.host_url||h.host_id)}))})
  }catch(error:any){
   const status=error.status===503?503:error.status===401?401:422
   res.status(status).send(error.status===401?'Яндекс отклонил код или OAuth-учётные данные. Получите новый код и проверьте Client ID/Secret.':'Не удалось завершить подключение Яндекс Вебмастера: '+String(error.message||'ошибка').slice(0,180))
  }
 })
 app.post('/api/admin/ceo/webmaster/connect',async(req,res)=>{
  const parsed=z.object({token:z.string().trim().min(20).max(2048)}).safeParse(req.body)
  if(!parsed.success){res.status(400).send('Укажите действующий OAuth-токен Яндекс Вебмастера.');return}
  try{
   const user=await webmaster('/user',parsed.data.token)
   if(!Number.isSafeInteger(Number(user.user_id))){res.status(502).send('Яндекс Вебмастер не вернул идентификатор пользователя.');return}
   const result=await webmaster('/user/'+encodeURIComponent(String(user.user_id))+'/hosts',parsed.data.token)
   const hosts=hostsList(result)
   const old=webmasterRow(),stored=old?JSON.parse(old.settings):publicSeoSettings()
   const current=old?JSON.parse(old.settings):{}
   const hostId=hosts.length===1?String(hosts[0].host_id||''):String(current.webmasterHostId||'')
   const selected=hosts.some((h:any)=>String(h.host_id)===hostId)?hostId:''
   persist({...publicSeoSettings(),...stored,webmasterUserId:String(user.user_id),webmasterHostId:selected},seal(parsed.data.token))
   audit('Подключён Яндекс Вебмастер','Доступных сайтов: '+hosts.length)
   res.json({connected:true,userId:String(user.user_id),hostId:selected,hosts:hosts.map((h:any)=>({hostId:String(h.host_id),asciiHostUrl:String(h.ascii_host_url||h.host_url||h.host_id)}))})
  }catch(error:any){res.status(error.status===401?401:422).send(error.status===401?'OAuth-токен отклонён Яндексом. Проверьте срок действия и права доступа.':'Не удалось получить список сайтов Яндекс Вебмастера: '+String(error.message||'ошибка').slice(0,180))}
 })
 app.get('/api/admin/ceo/webmaster/hosts',async(_,res)=>{ try{ const token=getToken(),stored=webmasterRow(); if(!token||!stored){res.status(409).send('Яндекс Вебмастер не подключён.');return} const data=JSON.parse(stored.settings),userId=String(data.webmasterUserId||''); const result=await webmaster('/user/'+encodeURIComponent(userId)+'/hosts',token); res.json({hosts:hostsList(result).map((h:any)=>({hostId:String(h.host_id),asciiHostUrl:String(h.ascii_host_url||h.host_url||h.host_id)}))}) }catch(error:any){res.status(error.status===401?401:422).send(error.status===401?'Токен Яндекс Вебмастера недействителен.':'Не удалось получить список сайтов Яндекс Вебмастера.')} })
 app.post('/api/admin/ceo/webmaster/select',async(req,res)=>{
  const parsed=z.object({hostId:z.string().trim().min(1).max(500)}).safeParse(req.body)
  if(!parsed.success){res.status(400).send('Выберите сайт из списка Яндекс Вебмастера.');return}
  try{
   const token=getToken(),stored=webmasterRow()
   if(!token||!stored){res.status(409).send('Сначала подключите Яндекс Вебмастер.');return}
   const data=JSON.parse(stored.settings),userId=String(data.webmasterUserId||'')
   const result=await webmaster('/user/'+encodeURIComponent(userId)+'/hosts',token)
   const selected=hostsList(result).find((h:any)=>String(h.host_id)===parsed.data.hostId)
   if(!selected){res.status(400).send('Сайт не найден в списке доступных ресурсов Яндекс Вебмастера.');return}
   data.webmasterHostId=parsed.data.hostId
   sql.prepare('UPDATE ceo_settings SET settings=? WHERE id=1').run(JSON.stringify(data))
   audit('Выбран сайт Яндекс Вебмастера',String(selected.ascii_host_url||selected.host_url||selected.host_id))
   res.json({hostId:parsed.data.hostId})
  }catch(error:any){res.status(error.status===401?401:422).send('Не удалось проверить сайт в Яндекс Вебмастере.')}
 })
 app.get('/api/admin/ceo/webmaster/data',async(_,res)=>{
  try{
   const row=webmasterRow(),token=getToken(),data=row?JSON.parse(row.settings):{},userId=String(data.webmasterUserId||''),hostId=String(data.webmasterHostId||'')
   if(!token||!userId){res.status(409).send('Яндекс Вебмастер не подключён.');return}
   if(!hostId){res.status(409).send('Выберите сайт для просмотра статистики.');return}
   const base='/user/'+encodeURIComponent(userId)+'/hosts/'+encodeURIComponent(hostId)
   const [summary,queries]=await Promise.all([webmaster(base+'/summary',token),webmaster(base+'/search-queries/popular?order_by=TOTAL_SHOWS&limit=10',token)])
   res.json({summary,queries})
  }catch(error:any){res.status(error.status===401?401:422).send(error.status===401?'Токен Яндекс Вебмастера недействителен. Подключите его заново.':'Не удалось загрузить данные Яндекс Вебмастера.')}
 })
 app.post('/api/admin/ceo/webmaster/disconnect',(_,res)=>{
  const row=webmasterRow(),data=row?JSON.parse(row.settings):{}
  delete data.webmasterUserId;delete data.webmasterHostId
  persist({...publicSeoSettings(),...data},null)
  audit('Отключён Яндекс Вебмастер')
  res.json({ok:true})
 })
 app.get('/robots.txt',(_,res)=>{
  const s=publicSeoSettings(),origin=s.siteUrl.replace(/\/$/,'')
  const lines=['User-agent: *',s.indexingEnabled?'Allow: /':'Disallow: /','Disallow: '+adminEntry.path,'Disallow: /api/']
  if(s.sitemapEnabled)lines.push('Sitemap: '+origin+'/sitemap.xml')
  res.type('text/plain').send(lines.join('\n')+'\n')
 })
 app.get('/sitemap.xml',(_,res)=>{
  const s=publicSeoSettings()
  if(!s.sitemapEnabled){res.status(404).type('text/plain').send('Sitemap disabled');return}
  const origin=s.siteUrl.replace(/\/$/,'')
  const urls=s.indexingEnabled?[origin+'/']:[]
  if(s.indexingEnabled&&s.indexBookingPages){
   const rows=sql.prepare('SELECT b.slug FROM booking_pages b LEFT JOIN controls c ON c.account=b.account WHERE b.enabled=1 AND coalesce(c.paused,0)=0 ORDER BY b.account').all() as {slug:string}[]
   for(const row of rows)urls.push(origin+'/book/'+encodeURIComponent(row.slug))
  }
  const xml='<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+urls.map(url=>'<url><loc>'+url.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')+'</loc></url>').join('')+'</urlset>'
  res.type('application/xml').send(xml)
 })
}
