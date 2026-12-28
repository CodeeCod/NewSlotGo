import type {Express} from 'express'
import {normalizePhone} from '../shared/phone'
import {sql} from './storage'
import {hasOption} from './plans'
import {getClientCrmSettings,setClientSmsVerification} from './client-otp'
import {listClientInteractions,recordClientInteraction} from './client-interactions'

type ClientEventType='booking_created'|'booking_updated'|'booking_cancelled'|'legacy_import'|'note_updated'
sql.exec(`
 CREATE TABLE IF NOT EXISTS clients(
  id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, phone TEXT NOT NULL, name TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(account,phone)
 );
 CREATE INDEX IF NOT EXISTS clients_account_name_idx ON clients(account,name COLLATE NOCASE,id);
 CREATE TABLE IF NOT EXISTS client_tags(
  id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, name TEXT NOT NULL COLLATE NOCASE,
  created_at INTEGER NOT NULL, UNIQUE(account,name)
 );
 CREATE TABLE IF NOT EXISTS client_tag_links(
  account INTEGER NOT NULL, client_id INTEGER NOT NULL, tag_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY(account,client_id,tag_id),
  FOREIGN KEY(client_id) REFERENCES clients(id), FOREIGN KEY(tag_id) REFERENCES client_tags(id)
 );
 CREATE INDEX IF NOT EXISTS client_tag_links_tag_idx ON client_tag_links(account,tag_id,client_id);
 CREATE TABLE IF NOT EXISTS client_categories(
  id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, name TEXT NOT NULL COLLATE NOCASE,
  created_at INTEGER NOT NULL, UNIQUE(account,name)
 );
 CREATE TABLE IF NOT EXISTS client_category_links(
  account INTEGER NOT NULL, client_id INTEGER NOT NULL, category_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY(account,client_id),
  FOREIGN KEY(client_id) REFERENCES clients(id), FOREIGN KEY(category_id) REFERENCES client_categories(id)
 );
 CREATE INDEX IF NOT EXISTS client_category_links_category_idx ON client_category_links(account,category_id,client_id);
 CREATE TABLE IF NOT EXISTS client_preferences(
  account INTEGER NOT NULL, client_id INTEGER NOT NULL, preferences TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL, PRIMARY KEY(account,client_id), FOREIGN KEY(client_id) REFERENCES clients(id)
 );
 CREATE TABLE IF NOT EXISTS client_segments(
  id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, name TEXT NOT NULL,
  filters TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE(account,name)
 );
 CREATE INDEX IF NOT EXISTS client_segments_account_idx ON client_segments(account,updated_at DESC,id DESC);
 CREATE TABLE IF NOT EXISTS client_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT, account INTEGER NOT NULL, client_id INTEGER NOT NULL, appointment_id INTEGER,
  type TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, FOREIGN KEY(client_id) REFERENCES clients(id)
 );
 CREATE INDEX IF NOT EXISTS client_events_client_idx ON client_events(account,client_id,created_at DESC,id DESC);
 CREATE INDEX IF NOT EXISTS client_events_filter_idx ON client_events(account,client_id,type,created_at DESC,id DESC);
 CREATE INDEX IF NOT EXISTS client_interactions_filter_idx ON client_interactions(account,client_id,channel,event_type,occurred_at DESC,id DESC);
`)

export function upsertClient(account:number,name:string,rawPhone:string,appointmentId:number|null,type:ClientEventType,payload:Record<string,unknown>={}):number|null{
 const phone=normalizePhone(rawPhone);if(!phone)return null
 const now=Date.now()
 sql.prepare(`INSERT INTO clients(account,phone,name,created_at,updated_at) VALUES(?,?,?,?,?)
  ON CONFLICT(account,phone) DO UPDATE SET name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE clients.name END,updated_at=excluded.updated_at`).run(account,phone,name.trim(),now,now)
 const client=sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(account,phone) as {id:number}|undefined
 if(!client)return null
 sql.prepare('UPDATE client_interactions SET client_id=? WHERE account=? AND phone=? AND client_id IS NULL').run(client.id,account,phone)
 sql.prepare('INSERT INTO client_events(account,client_id,appointment_id,type,payload,created_at) VALUES(?,?,?,?,?,?)').run(account,client.id,appointmentId,type,JSON.stringify(payload),now)
 return client.id
}
export function attachLegacyClients(account:number){
 const rows=sql.prepare('SELECT id,details FROM appointments WHERE account=? AND json_extract(details,\'$.clientId\') IS NULL').all(account) as {id:number,details:string}[]
 for(const row of rows){try{const d=JSON.parse(row.details);const clientId=upsertClient(account,String(d.name||''),String(d.phone||''),row.id,'legacy_import',{day:d.day,service:d.service,staff:d.staff,branch:d.branch});if(clientId)sql.prepare('UPDATE appointments SET details=? WHERE account=? AND id=?').run(JSON.stringify({...d,clientId}),account,row.id)}catch{}}
}
const intParam=(value:unknown,fallback:number,min:number,max:number)=>{const n=Number(value);return Number.isSafeInteger(n)?Math.max(min,Math.min(max,n)):fallback}
const dayStart=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?Date.parse(value+'T00:00:00.000Z'):null
const dayEnd=(value:unknown)=>{const n=dayStart(value);return n===null?null:n+86400000}
export function registerClientCrmRoutes(app:Express){
 sql.exec("CREATE INDEX IF NOT EXISTS appointments_client_idx ON appointments(account,json_extract(details,'$.clientId'),id DESC)")
 app.use('/api/private/clients',(req,res,next)=>{if(!hasOption(res.locals.id,'crm')){res.status(403).send('CRM и история клиентов не входят в ваш тариф или отключены суперадминистратором.');return}next()})
 app.get('/api/private/clients/settings',(_req,res)=>res.json(getClientCrmSettings(Number(res.locals.id))))
 app.put('/api/private/clients/settings',(req,res)=>{const enabled=req.body?.smsVerificationEnabled;if(typeof enabled!=='boolean'){res.status(400).send('Укажите, включено ли SMS-подтверждение.');return}res.json({ok:true,...setClientSmsVerification(Number(res.locals.id),enabled)})})
 app.get('/api/private/clients/filters',(_req,res)=>{
  const account=Number(res.locals.id)
  const rows=sql.prepare(`SELECT DISTINCT CAST(json_extract(details,'$.branch') AS INTEGER) AS branch,CAST(json_extract(details,'$.staff') AS INTEGER) AS staff FROM appointments WHERE account=? AND json_extract(details,'$.clientId') IS NOT NULL`).all(account) as Array<{branch:number|null,staff:number|null}>
  res.json({branches:Array.from(new Set(rows.map(x=>x.branch).filter((x):x is number=>x!==null))).sort((a,b)=>a-b),staff:Array.from(new Set(rows.map(x=>x.staff).filter((x):x is number=>x!==null))).sort((a,b)=>a-b)})
 })
 app.get('/api/private/clients',(req,res)=>{
  const account=Number(res.locals.id),q=typeof req.query.q==='string'?req.query.q.trim().slice(0,80):''
  const page=intParam(req.query.page,1,1,1000000),pageSize=intParam(req.query.pageSize,25,1,100)
  const branch=req.query.branch==null||req.query.branch===''?null:intParam(req.query.branch,0,0,1000000)
  const staff=req.query.staff==null||req.query.staff===''?null:intParam(req.query.staff,0,0,1000000)
  const category=req.query.category==null||req.query.category===''?null:intParam(req.query.category,0,1,1000000)
  const tag=typeof req.query.tag==='string'?req.query.tag.trim().slice(0,24):''
  const phone=normalizePhone(q)||'',digits=q.replace(/\D/g,'')
  const where=`c.account=? AND (?='' OR c.name LIKE ? ESCAPE '\\' OR c.phone LIKE ? OR (?<>'' AND c.phone LIKE ?)) AND (? IS NULL OR EXISTS(SELECT 1 FROM appointments a WHERE a.account=c.account AND json_extract(a.details,'$.clientId')=c.id AND CAST(json_extract(a.details,'$.branch') AS INTEGER)=?)) AND (? IS NULL OR EXISTS(SELECT 1 FROM appointments a WHERE a.account=c.account AND json_extract(a.details,'$.clientId')=c.id AND CAST(json_extract(a.details,'$.staff') AS INTEGER)=?)) AND (? IS NULL OR EXISTS(SELECT 1 FROM client_category_links cl WHERE cl.account=c.account AND cl.client_id=c.id AND cl.category_id=?)) AND (?='' OR EXISTS(SELECT 1 FROM client_tag_links tl JOIN client_tags t ON t.id=tl.tag_id AND t.account=tl.account WHERE tl.account=c.account AND tl.client_id=c.id AND t.name=?))`
 const escaped=q.replace(/[\\%_]/g,'\\  const staff=req.query.staff==null||req.query.staff===''?null:intParam(req.query.staff,0,0,1000000)
  const phone=normalizePhone(q)||'',digits=q.replace(/\D/g,'')
  const where=`c.account=? AND (?='' OR c.name LIKE ? ESCAPE '\\' OR c.phone LIKE ? OR (?<>'' AND c.phone LIKE ?)) AND (? IS NULL OR EXISTS(SELECT 1 FROM appointments a WHERE a.account=c.account AND json_extract(a.details,'$.clientId')=c.id AND CAST(json_extract(a.details,'$.branch') AS INTEGER)=?)) AND (? IS NULL OR EXISTS(SELECT 1 FROM appointments a WHERE a.account=c.account AND json_extract(a.details,'$.clientId')=c.id AND CAST(json_extract(a.details,'$.staff') AS INTEGER)=?))`
 const escaped=q.replace(/[\\%_]/g,'\\$&')
 const args=[account,q,'%'+escaped+'%','%'+phone+'%',digits,'%'+digits+'%',branch,branch,staff,staff]')
 const args=[account,q,'%'+escaped+'%','%'+phone+'%',digits,'%'+digits+'%',branch,branch,staff,staff,category,category,tag,tag]
 const total=(sql.prepare(`SELECT COUNT(*) AS total FROM clients c WHERE ${where}`).get(...args) as {total:number}).total
 const rows=sql.prepare(`SELECT c.id,c.name,c.phone,c.notes,c.created_at AS createdAt,c.updated_at AS updatedAt,
  (SELECT COUNT(*) FROM client_events e WHERE e.account=c.account AND e.client_id=c.id)+(SELECT COUNT(*) FROM client_interactions i WHERE i.account=c.account AND i.client_id=c.id AND i.channel<>'payment') AS interactions,
  MAX(c.updated_at,COALESCE((SELECT MAX(e.created_at) FROM client_events e WHERE e.account=c.account AND e.client_id=c.id),0),COALESCE((SELECT MAX(i.occurred_at) FROM client_interactions i WHERE i.account=c.account AND i.client_id=c.id),0)) AS lastInteraction
  FROM clients c WHERE ${where} ORDER BY lastInteraction DESC,c.name COLLATE NOCASE,c.id LIMIT ? OFFSET ?`).all(...args,pageSize,(page-1)*pageSize)
  res.json({items:rows,total,page,pageSize,pages:Math.ceil(total/pageSize)})
 })
 app.get('/api/private/client-categories',(_req,res)=>{
  const account=Number(res.locals.id)
  if(!hasOption(account,'crm')){res.status(403).send('CRM не входит в ваш тариф или отключена суперадминистратором.');return}
  const items=sql.prepare(`SELECT c.id,c.name,COUNT(l.client_id) AS clients FROM client_categories c LEFT JOIN client_category_links l ON l.account=c.account AND l.category_id=c.id WHERE c.account=? GROUP BY c.id,c.name ORDER BY c.name COLLATE NOCASE`).all(account)
  res.json({items})
 })
 app.get('/api/private/client-segments',(_req,res)=>{
  const account=Number(res.locals.id)
  if(!hasOption(account,'crm')){res.status(403).send('CRM не входит в ваш тариф или отключена суперадминистратором.');return}
  const items=sql.prepare('SELECT id,name,filters,created_at AS createdAt,updated_at AS updatedAt FROM client_segments WHERE account=? ORDER BY name COLLATE NOCASE,id').all(account) as Array<{filters:string,[key:string]:unknown}>
  res.json({items:items.map(item=>({...item,filters:JSON.parse(item.filters)}))})
 })
 app.post('/api/private/client-segments',(req,res)=>{
  const account=Number(res.locals.id),name=typeof req.body?.name==='string'?req.body.name.trim():'' ,raw=req.body?.filters||{}
  if(!hasOption(account,'crm')){res.status(403).send('CRM не входит в ваш тариф или отключена суперадминистратором.');return}
  if(!name||name.length>50||Array.from(name).some(ch=>ch.charCodeAt(0)<32)){res.status(400).send('Название сегмента должно содержать от 1 до 50 символов.');return}
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>!['q','branch','staff','category','tag'].includes(key))){res.status(400).send('Проверьте фильтры сегмента.');return}
  const filters={q:typeof raw.q==='string'?raw.q.trim().slice(0,80):'',branch:raw.branch==null||raw.branch===''?null:intParam(raw.branch,-1,0,1000000),staff:raw.staff==null||raw.staff===''?null:intParam(raw.staff,-1,0,1000000),category:raw.category==null||raw.category===''?null:intParam(raw.category,-1,1,1000000),tag:typeof raw.tag==='string'?raw.tag.trim().slice(0,24):''}
  if(filters.branch===-1||filters.staff===-1||filters.category===-1){res.status(400).send('Проверьте числовые фильтры сегмента.');return}
  const now=Date.now()
  try{
   const result=sql.prepare('INSERT INTO client_segments(account,name,filters,created_at,updated_at) VALUES(?,?,?,?,?)').run(account,name,JSON.stringify(filters),now,now)
   res.status(201).json({id:Number(result.lastInsertRowid),name,filters,createdAt:now,updatedAt:now})
  }catch{res.status(409).send('Сегмент с таким названием уже существует.')}
 })
 app.delete('/api/private/client-segments/:id',(req,res)=>{
  const account=Number(res.locals.id),id=Number(req.params.id)
  if(!hasOption(account,'crm')){res.status(403).send('CRM не входит в ваш тариф или отключена суперадминистратором.');return}
  if(!Number.isSafeInteger(id)||id<=0){res.sendStatus(404);return}
  const result=sql.prepare('DELETE FROM client_segments WHERE account=? AND id=?').run(account,id)
  if(!result.changes){res.sendStatus(404);return}
  res.json({ok:true})
 })
 app.get('/api/private/clients/:id/category',(req,res)=>{
  const account=Number(res.locals.id),id=Number(req.params.id)
  if(!Number.isSafeInteger(id)||id<=0||!sql.prepare('SELECT 1 FROM clients WHERE account=? AND id=?').get(account,id)){res.sendStatus(404);return}
  const category=sql.prepare(`SELECT c.id,c.name FROM client_category_links l JOIN client_categories c ON c.id=l.category_id AND c.account=l.account WHERE l.account=? AND l.client_id=?`).get(account,id)||null
  res.json({category})
 })
 app.put('/api/private/clients/:id/category',(req,res)=>{
  const account=Number(res.locals.id),id=Number(req.params.id),raw=req.body?.category
  if(!Number.isSafeInteger(id)||id<=0||!sql.prepare('SELECT 1 FROM clients WHERE account=? AND id=?').get(account,id)){res.sendStatus(404);return}
  if(raw!==null&&raw!==undefined&&typeof raw!=='string'){res.status(400).send('Укажите название категории текстом.');return}
  const name=typeof raw==='string'?raw.trim().replace(/\\s+/g,' '):''
  if(name.length>32||Array.from(name).some(ch=>ch==='<'||ch==='>'||ch.charCodeAt(0)<32)){res.status(400).send('Категория должна содержать не более 32 допустимых символов.');return}
  const save=sql.transaction(()=>{
   sql.prepare('DELETE FROM client_category_links WHERE account=? AND client_id=?').run(account,id)
   if(name){
    sql.prepare('INSERT INTO client_categories(account,name,created_at) VALUES(?,?,?) ON CONFLICT(account,name) DO NOTHING').run(account,name,Date.now())
    const category=sql.prepare('SELECT id,name FROM client_categories WHERE account=? AND name=?').get(account,name) as {id:number,name:string}
    sql.prepare('INSERT INTO client_category_links(account,client_id,category_id,created_at) VALUES(?,?,?,?)').run(account,id,category.id,Date.now())
    return category
   }
   return null
  })
  res.json({ok:true,category:save()})
 })
 app.get('/api/private/clients/:id/preferences',(req,res)=>{
  const account=Number(res.locals.id),id=Number(req.params.id)
  if(!Number.isSafeInteger(id)||id<=0||!sql.prepare('SELECT 1 FROM clients WHERE account=? AND id=?').get(account,id)){res.sendStatus(404);return}
  const row=sql.prepare('SELECT preferences FROM client_preferences WHERE account=? AND client_id=?').get(account,id) as {preferences:string}|undefined
  try{res.json({preferences:JSON.parse(row?.preferences||'{}')})}catch{res.json({preferences:{}})}
 })
 app.put('/api/private/clients/:id/preferences',(req,res)=>{
  const account=Number(res.locals.id),id=Number(req.params.id),raw=req.body?.preferences
  if(!Number.isSafeInteger(id)||id<=0||!sql.prepare('SELECT 1 FROM clients WHERE account=? AND id=?').get(account,id)){res.sendStatus(404);return}
  if(!raw||typeof raw!=='object'||Array.isArray(raw)){res.status(400).send('Укажите объект предпочтений.');return}
  const allowed=['preferredTime','preferredDays','preferredServices','preferredStaff']
  if(Object.keys(raw).some(key=>!allowed.includes(key))){res.status(400).send('Неизвестное поле предпочтений.');return}
  const time=raw.preferredTime??'any'
  if(!['any','morning','afternoon','evening'].includes(time)){res.status(400).send('Проверьте предпочтительное время.');return}
  const days=raw.preferredDays??[]
  if(!Array.isArray(days)||days.length>7||days.some((v:unknown)=>!Number.isInteger(v)||Number(v)<0||Number(v)>6)){res.status(400).send('Дни недели должны быть числами от 0 до 6.');return}
  const services=raw.preferredServices??[]
  if(!Array.isArray(services)||services.length>10||services.some((v:unknown)=>typeof v!=='string'||!v.trim()||v.trim().length>80)){res.status(400).send('Укажите не более 10 услуг длиной до 80 символов.');return}
  const staff=raw.preferredStaff??''
  if(typeof staff!=='string'||staff.length>80){res.status(400).send('Предпочитаемый сотрудник: не более 80 символов.');return}
  const preferences={preferredTime:time,preferredDays:Array.from(new Set(days as number[])).sort((a,b)=>a-b),preferredServices:Array.from(new Set((services as string[]).map(v=>v.trim()))),preferredStaff:staff.trim()}
  sql.prepare(`INSERT INTO client_preferences(account,client_id,preferences,updated_at) VALUES(?,?,?,?)
   ON CONFLICT(account,client_id) DO UPDATE SET preferences=excluded.preferences,updated_at=excluded.updated_at`).run(account,id,JSON.stringify(preferences),Date.now())
  res.json({ok:true,preferences})
 })
 app.post('/api/private/clients/:id/interactions',(req,res)=>{
  const account=Number(res.locals.id),id=Number(req.params.id),kind=req.body?.kind,channel=req.body?.channel,direction=req.body?.direction,summary=typeof req.body?.summary==='string'?req.body.summary.trim():''
  if(!Number.isSafeInteger(id)||id<=0){res.sendStatus(404);return}
  const client=sql.prepare('SELECT phone FROM clients WHERE account=? AND id=?').get(account,id) as {phone:string}|undefined
  if(!client){res.sendStatus(404);return}
  if(!['call','message','note','other'].includes(kind)||!['sms','email','max','telegram','push','system'].includes(channel)||!['inbound','outbound','internal'].includes(direction)||!summary||summary.length>240){res.status(400).send('Проверьте тип, канал, направление и краткий итог взаимодействия (до 240 символов).');return}
  const eventType=kind==='call'?'manual_call':kind==='message'?'manual_message':kind==='note'?'manual_note':'manual_other'
  const idResult=recordClientInteraction({account,phone:client.phone,eventType,channel,direction,status:kind==='message'?'unknown':'completed',summary})
  if(!idResult){res.status(409).send('Не удалось сохранить взаимодействие.');return}
  res.status(201).json({ok:true,id:idResult,status:kind==='message'?'unknown':'completed'})
 })
 app.get('/api/private/clients/:id/timeline',(req,res)=>{
  const account=Number(res.locals.id),id=Number(req.params.id)
  if(!Number.isSafeInteger(id)||id<=0||!sql.prepare('SELECT 1 FROM clients WHERE account=? AND id=?').get(account,id)){res.sendStatus(404);return}
  const page=intParam(req.query.page,1,1,1000000),pageSize=intParam(req.query.pageSize,30,1,100)
  const channel=typeof req.query.channel==='string'?req.query.channel.slice(0,24):'',type=typeof req.query.type==='string'?req.query.type.slice(0,64):''
  const from=dayStart(req.query.from),to=dayEnd(req.query.to)
  const clauses:string[]=['account=?','client_id=?',"channel<>'payment'"];const args:any[]=[account,id]
  if(channel){clauses.push('channel=?');args.push(channel)}
  if(type){clauses.push('event_type=?');args.push(type)}
  if(from!==null){clauses.push('occurred_at>=?');args.push(from)}
  if(to!==null){clauses.push('occurred_at<?');args.push(to)}
  const iWhere=clauses.join(' AND ')
  const eClauses=['account=?','client_id=?'];const eArgs:any[]=[account,id]
  if(type){eClauses.push('type=?');eArgs.push(type)}
  if(from!==null){eClauses.push('created_at>=?');eArgs.push(from)}
  if(to!==null){eClauses.push('created_at<?');eArgs.push(to)}
  const eWhere=eClauses.join(' AND ')
  const union=`SELECT id,'interaction' AS kind,event_type AS type,channel,direction,status,summary,provider,metadata,'{}' AS payload,occurred_at AS at,CAST(json_extract(metadata,'$.appointmentId') AS INTEGER) AS appointmentId FROM client_interactions WHERE ${iWhere}
   UNION ALL SELECT id,'event' AS kind,type,NULL,NULL,NULL,NULL,NULL,'{}',payload,created_at,appointment_id FROM client_events WHERE ${eWhere}`
  const unionArgs=[...args,...eArgs]
  const total=(sql.prepare(`SELECT COUNT(*) AS total FROM (${union})`).get(...unionArgs) as {total:number}).total
  const rows=sql.prepare(`SELECT * FROM (${union}) ORDER BY at DESC,id DESC LIMIT ? OFFSET ?`).all(...unionArgs,pageSize,(page-1)*pageSize) as Array<any>
  res.json({items:rows.map(row=>({...row,metadata:JSON.parse(row.metadata||'{}'),payload:JSON.parse(row.payload||'{}')})),total,page,pageSize,pages:Math.ceil(total/pageSize)})
 })
 app.get('/api/private/clients/:id',(req,res)=>{
  const account=Number(res.locals.id),id=Number(req.params.id)
  if(!Number.isSafeInteger(id)||id<=0){res.sendStatus(404);return}
  const client=sql.prepare('SELECT id,name,phone,notes,created_at AS createdAt,updated_at AS updatedAt FROM clients WHERE account=? AND id=?').get(account,id)
  if(!client){res.sendStatus(404);return}
  const events=sql.prepare('SELECT id,appointment_id AS appointmentId,type,payload,created_at AS createdAt FROM client_events WHERE account=? AND client_id=? ORDER BY created_at DESC,id DESC LIMIT 100').all(account,id) as Array<{payload:string,[key:string]:unknown}>
  const history=events.map(({payload,...event})=>({...event,payload:JSON.parse(payload||'{}')}))
  const appointments=(sql.prepare(`SELECT id,details FROM appointments WHERE account=? AND json_extract(details,'$.clientId')=? ORDER BY id DESC LIMIT 100`).all(account,id) as Array<{id:number,details:string}>).flatMap(row=>{try{const d=JSON.parse(row.details);return [{id:row.id,day:d.day,start:d.start,name:d.name,phone:d.phone,service:d.service,staff:d.staff,branch:d.branch,visitStatus:d.visitStatus??null}]}catch{return []}})
  res.json({client,events:history,interactions:listClientInteractions(account,id,100),appointments})
 })
 app.put('/api/private/clients/:id/notes',(req,res)=>{
  const account=res.locals.id,id=Number(req.params.id),notes=typeof req.body?.notes==='string'?req.body.notes.trim():''
  if(!Number.isSafeInteger(id)||id<=0||notes.length>4000){res.status(400).send('Проверьте заметку (не более 4000 символов).');return}
  const result=sql.prepare('UPDATE clients SET notes=?,updated_at=? WHERE account=? AND id=?').run(notes,Date.now(),account,id)
  if(!result.changes){res.sendStatus(404);return}
  sql.prepare('INSERT INTO client_events(account,client_id,type,payload,created_at) VALUES(?,?,\'note_updated\',?,?)').run(account,id,JSON.stringify({length:notes.length}),Date.now())
  res.json({ok:true,notes})
 })

 app.get('/api/private/client-tags',(_req,res)=>{
  const account=Number(res.locals.id)
  const rows=sql.prepare(`SELECT t.id,t.name,COUNT(l.client_id) AS clients FROM client_tags t LEFT JOIN client_tag_links l ON l.account=t.account AND l.tag_id=t.id WHERE t.account=? GROUP BY t.id,t.name ORDER BY t.name COLLATE NOCASE`).all(account)
  res.json({items:rows})
 })
 app.get('/api/private/clients/:id/tags',(req,res)=>{
  const account=Number(res.locals.id),id=Number(req.params.id)
  if(!Number.isSafeInteger(id)||id<=0||!sql.prepare('SELECT 1 FROM clients WHERE account=? AND id=?').get(account,id)){res.sendStatus(404);return}
  const items=sql.prepare(`SELECT t.id,t.name FROM client_tag_links l JOIN client_tags t ON t.id=l.tag_id AND t.account=l.account WHERE l.account=? AND l.client_id=? ORDER BY t.name COLLATE NOCASE`).all(account,id)
  res.json({items})
 })
 app.put('/api/private/clients/:id/tags',(req,res)=>{
  const account=Number(res.locals.id),id=Number(req.params.id),raw=req.body?.tags
  if(!Number.isSafeInteger(id)||id<=0||!sql.prepare('SELECT 1 FROM clients WHERE account=? AND id=?').get(account,id)){res.sendStatus(404);return}
  if(!Array.isArray(raw)||raw.length>10||raw.some((v:unknown)=>typeof v!=='string')){res.status(400).send('Укажите не более 10 меток.');return}
  const names=Array.from(new Set(raw.map((v:string)=>v.trim().replace(/\s+/g,' ')).filter(Boolean).map((v:string)=>v.slice(0,24).toLocaleLowerCase('ru-RU'))))
  if(names.some((v:string)=>v.length<1||/[<>\u0000-\u001f]/.test(v))){res.status(400).send('Метка содержит недопустимые символы.');return}
  const save=sql.transaction(()=>{
   sql.prepare('DELETE FROM client_tag_links WHERE account=? AND client_id=?').run(account,id)
   for(const name of names){
    sql.prepare('INSERT INTO client_tags(account,name,created_at) VALUES(?,?,?) ON CONFLICT(account,name) DO NOTHING').run(account,name,Date.now())
    const tag=sql.prepare('SELECT id FROM client_tags WHERE account=? AND name=?').get(account,name) as {id:number}
    sql.prepare('INSERT INTO client_tag_links(account,client_id,tag_id,created_at) VALUES(?,?,?,?)').run(account,id,tag.id,Date.now())
   }
  })
  save()
  const items=sql.prepare(`SELECT t.id,t.name FROM client_tag_links l JOIN client_tags t ON t.id=l.tag_id AND t.account=l.account WHERE l.account=? AND l.client_id=? ORDER BY t.name COLLATE NOCASE`).all(account,id)
  res.json({ok:true,items})
 })

}
