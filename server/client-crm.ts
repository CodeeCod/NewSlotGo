import type {Express} from 'express'
import {normalizePhone} from '../shared/phone'
import {sql} from './storage'
import {hasOption} from './plans'
import {getClientCrmSettings,setClientSmsVerification} from './client-otp'
import {listClientInteractions} from './client-interactions'

type ClientEventType='booking_created'|'booking_updated'|'booking_cancelled'|'legacy_import'|'note_updated'
sql.exec(`
 CREATE TABLE IF NOT EXISTS clients(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account INTEGER NOT NULL,
  phone TEXT NOT NULL,
  name TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(account,phone)
 );
 CREATE INDEX IF NOT EXISTS clients_account_name_idx ON clients(account,name);
 CREATE TABLE IF NOT EXISTS client_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account INTEGER NOT NULL,
  client_id INTEGER NOT NULL,
  appointment_id INTEGER,
  type TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  FOREIGN KEY(client_id) REFERENCES clients(id)
 );
 CREATE INDEX IF NOT EXISTS client_events_client_idx ON client_events(account,client_id,created_at DESC);
`)

export function upsertClient(account:number,name:string,rawPhone:string,appointmentId:number|null,type:ClientEventType,payload:Record<string,unknown>={}):number|null{
 const phone=normalizePhone(rawPhone)
 if(!phone)return null
 const now=Date.now()
 sql.prepare(`INSERT INTO clients(account,phone,name,created_at,updated_at) VALUES(?,?,?,?,?)
  ON CONFLICT(account,phone) DO UPDATE SET
   name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE clients.name END,
   updated_at=excluded.updated_at`).run(account,phone,name.trim(),now,now)
 const client=sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(account,phone) as {id:number}|undefined
 if(!client)return null
 sql.prepare('UPDATE client_interactions SET client_id=? WHERE account=? AND phone=? AND client_id IS NULL').run(client.id,account,phone)
 sql.prepare('INSERT INTO client_events(account,client_id,appointment_id,type,payload,created_at) VALUES(?,?,?,?,?,?)')
  .run(account,client.id,appointmentId,type,JSON.stringify(payload),now)
 return client.id
}

export function attachLegacyClients(account:number){
 const rows=sql.prepare('SELECT id,details FROM appointments WHERE account=?').all(account) as {id:number,details:string}[]
 for(const row of rows){
  try{
   const details=JSON.parse(row.details) as Record<string,any>
   if(details.clientId)continue
   const clientId=upsertClient(account,String(details.name||''),String(details.phone||''),row.id,'legacy_import',{
    day:details.day,service:details.service,staff:details.staff,branch:details.branch
   })
   if(clientId)sql.prepare('UPDATE appointments SET details=? WHERE account=? AND id=?')
    .run(JSON.stringify({...details,clientId}),account,row.id)
  }catch{}
 }
}

export function registerClientCrmRoutes(app:Express){
 app.use('/api/private/clients',(req,res,next)=>{
  if(!hasOption(res.locals.id,'crm')){res.status(403).send('CRM и история клиентов не входят в ваш тариф или отключены суперадминистратором.');return}
  next()
 })
 app.get('/api/private/clients/settings',(_req,res)=>{
  res.json(getClientCrmSettings(Number(res.locals.id)))
 })
 app.put('/api/private/clients/settings',(req,res)=>{
  const enabled=req.body?.smsVerificationEnabled
  if(typeof enabled!=='boolean'){res.status(400).send('Укажите, включено ли SMS-подтверждение.');return}
  res.json({ok:true,...setClientSmsVerification(Number(res.locals.id),enabled)})
 })
 app.get('/api/private/clients',(req,res)=>{
  const account=res.locals.id
  const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,80):''
  const rows=sql.prepare(`SELECT c.id,c.name,c.phone,c.notes,c.created_at AS createdAt,c.updated_at AS updatedAt,
    COUNT(e.id) AS interactions,MAX(e.created_at) AS lastInteraction
   FROM clients c LEFT JOIN client_events e ON e.account=c.account AND e.client_id=c.id
   WHERE c.account=? AND (?='' OR c.name LIKE ? OR c.phone LIKE ?)
   GROUP BY c.id ORDER BY COALESCE(MAX(e.created_at),c.updated_at) DESC,c.name COLLATE NOCASE LIMIT 500`)
   .all(account,q,'%'+q+'%','%'+q+'%')
  res.json(rows)
 })
 app.get('/api/private/clients/:id',(req,res)=>{
  const account=res.locals.id,id=Number(req.params.id)
  if(!Number.isSafeInteger(id)||id<=0){res.sendStatus(404);return}
  const client=sql.prepare('SELECT id,name,phone,notes,created_at AS createdAt,updated_at AS updatedAt FROM clients WHERE account=? AND id=?').get(account,id)
  if(!client){res.sendStatus(404);return}
  const events=sql.prepare('SELECT id,appointment_id AS appointmentId,type,payload,created_at AS createdAt FROM client_events WHERE account=? AND client_id=? ORDER BY created_at DESC,id DESC LIMIT 300').all(account,id) as Array<{payload:string,[key:string]:unknown}>
  const history=events.map(({payload,...event})=>({...event,payload:JSON.parse(payload||'{}')}))
  const appointments=(sql.prepare('SELECT id,details FROM appointments WHERE account=? ORDER BY id DESC').all(account) as Array<{id:number,details:string}>)
   .flatMap(row=>{try{const d=JSON.parse(row.details);return d.clientId===id?[{id:row.id,day:d.day,start:d.start,name:d.name,phone:d.phone,service:d.service,staff:d.staff,branch:d.branch,visitStatus:d.visitStatus??null}]:[]}catch{return []}})
  res.json({client,events:history,interactions:listClientInteractions(account,id),appointments})
 })
 app.put('/api/private/clients/:id/notes',(req,res)=>{
  const account=res.locals.id,id=Number(req.params.id)
  const notes=typeof req.body?.notes==='string'?req.body.notes.trim():''
  if(!Number.isSafeInteger(id)||id<=0||notes.length>4000){res.status(400).send('Проверьте заметку (не более 4000 символов).');return}
  const result=sql.prepare('UPDATE clients SET notes=?,updated_at=? WHERE account=? AND id=?').run(notes,Date.now(),account,id)
  if(!result.changes){res.sendStatus(404);return}
  sql.prepare('INSERT INTO client_events(account,client_id,type,payload,created_at) VALUES(?,?,\'note_updated\',?,?)')
   .run(account,id,JSON.stringify({length:notes.length}),Date.now())
  res.json({ok:true,notes})
 })
}
