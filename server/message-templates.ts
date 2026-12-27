import type { Express } from 'express'
import { z } from 'zod'
import { sql } from './storage'

export type MessageChannel = 'sms' | 'email' | 'telegram' | 'viber' | 'whatsapp'
export type MessageEvent = 'booking_created' | 'booking_changed' | 'booking_cancelled' | 'reminder_24h' | 'reminder_2h' | 'email_verification' | 'staff_invitation' | 'password_recovery' | 'custom'

sql.exec(`
  CREATE TABLE IF NOT EXISTS message_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL CHECK(scope IN ('system','organization')),
    account INTEGER NOT NULL DEFAULT 0,
    event TEXT NOT NULL,
    channel TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'ru',
    name TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    updated_by TEXT NOT NULL DEFAULT '',
    UNIQUE(scope,account,event,channel,language)
  );
  CREATE INDEX IF NOT EXISTS message_templates_scope ON message_templates(scope,account,event,channel);
  CREATE TABLE IF NOT EXISTS message_template_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, template_id INTEGER NOT NULL, scope TEXT NOT NULL, account INTEGER NOT NULL,
    event TEXT NOT NULL, channel TEXT NOT NULL, language TEXT NOT NULL, name TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL, enabled INTEGER NOT NULL, change_type TEXT NOT NULL DEFAULT 'updated', changed_at INTEGER NOT NULL,
    changed_by TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS message_template_versions_lookup ON message_template_versions(scope,account,template_id,id DESC);
`)

const schema = z.object({
  event: z.enum(['booking_created','booking_changed','booking_cancelled','reminder_24h','reminder_2h','email_verification','staff_invitation','password_recovery','custom']),
  channel: z.enum(['sms','email','telegram','viber','whatsapp']),
  language: z.string().trim().regex(/^[a-z]{2}(?:-[A-Z]{2})?$/).default('ru'),
  name: z.string().trim().min(1).max(100),
  subject: z.string().max(200).default(''),
  body: z.string().trim().min(1).max(4000),
  enabled: z.boolean().default(true),
}).strict()

function list(scope: 'system'|'organization', account: number) {
  return sql.prepare(`SELECT id,event,channel,language,name,subject,body,enabled,updated_at AS updatedAt
    FROM message_templates WHERE scope=? AND account=? ORDER BY event,channel,language`).all(scope,account)
}
function save(scope: 'system'|'organization', account: number, input: unknown, actor: string) {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message || 'Проверьте шаблон сообщения.')
  const p = parsed.data, now = Date.now(), changedBy=actor.slice(0,120)
  const previous=sql.prepare('SELECT * FROM message_templates WHERE scope=? AND account=? AND event=? AND channel=? AND language=?')
    .get(scope,account,p.event,p.channel,p.language) as any
  if(previous) sql.prepare(`INSERT INTO message_template_versions(template_id,scope,account,event,channel,language,name,subject,body,enabled,change_type,changed_at,changed_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,'updated',?,?)`).run(previous.id,scope,account,previous.event,previous.channel,previous.language,previous.name,previous.subject,previous.body,previous.enabled,now,changedBy)
  sql.prepare(`INSERT INTO message_templates(scope,account,event,channel,language,name,subject,body,enabled,updated_at,updated_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(scope,account,event,channel,language) DO UPDATE SET
    name=excluded.name,subject=excluded.subject,body=excluded.body,enabled=excluded.enabled,
    updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
    .run(scope,account,p.event,p.channel,p.language,p.name,p.subject,p.body,+p.enabled,now,changedBy)
  return sql.prepare('SELECT id,event,channel,language,name,subject,body,enabled,updated_at AS updatedAt FROM message_templates WHERE scope=? AND account=? AND event=? AND channel=? AND language=?')
    .get(scope,account,p.event,p.channel,p.language)
}
function remove(scope: 'system'|'organization', account: number, id: number, actor: string) {
  const row=sql.prepare('SELECT * FROM message_templates WHERE id=? AND scope=? AND account=?').get(id,scope,account) as any
  if(!row)return false
  sql.prepare(`INSERT INTO message_template_versions(template_id,scope,account,event,channel,language,name,subject,body,enabled,change_type,changed_at,changed_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,'deleted',?,?)`).run(row.id,scope,account,row.event,row.channel,row.language,row.name,row.subject,row.body,row.enabled,Date.now(),actor.slice(0,120))
  return sql.prepare('DELETE FROM message_templates WHERE id=? AND scope=? AND account=?').run(id,scope,account).changes > 0
}
function history(scope: 'system'|'organization', account: number, id: number) {
  return sql.prepare(`SELECT id,template_id AS templateId,event,channel,language,name,subject,body,enabled,change_type AS changeType,changed_at AS changedAt,changed_by AS changedBy
    FROM message_template_versions WHERE template_id=? AND scope=? AND account=? ORDER BY id DESC LIMIT 50`).all(id,scope,account)
}

export function renderMessageTemplate(template: string, values: Record<string,string|number|null|undefined>) {
  return template.replace(/\\{\\{\\s*([a-zA-Z][a-zA-Z0-9_]*)\\s*\\}\\}/g, (_match,key:string) => {
    const value = values[key]
    return value === null || value === undefined ? '' : String(value)
  })
}

export function adminMessageTemplateRoutes(app: Express, audit: (event:string,detail?:string)=>void) {
  app.get('/api/admin/message-templates', (_req,res) => res.json({ rows: list('system',0) }))
  app.post('/api/admin/message-templates', (req,res) => {
    try {
      const row = save('system',0,req.body,'superadmin')
      audit('Изменён системный шаблон сообщения',String((row as any).event)+' · '+String((row as any).channel))
      res.json({ok:true,row})
    } catch (error) { res.status(400).json({error:error instanceof Error?error.message:'Некорректный шаблон.'}) }
  })
  app.get('/api/admin/message-templates/:id/history', (req,res) => {
    const id=Number(req.params.id)
    if(!Number.isSafeInteger(id)||id<=0){res.status(400).json({error:'Некорректный ID шаблона.'});return}
    res.json({rows:history('system',0,id)})
  })
  app.post('/api/admin/message-templates/:id/delete', (req,res) => {
    const id=Number(req.params.id)
    if(!Number.isSafeInteger(id)||id<=0||!remove('system',0,id,'superadmin')){res.status(404).json({error:'Шаблон не найден.'});return}
    audit('Удалён системный шаблон сообщения','ID '+id);res.json({ok:true})
  })
}

export function ownerMessageTemplateRoutes(app: Express, audit: (event:string,detail?:string)=>void) {
  app.get('/api/private/message-templates', (_req,res) => {
    const account=Number(res.locals.id)
    res.json({rows:list('organization',account),systemRows:list('system',0)})
  })
  app.post('/api/private/message-templates', (req,res) => {
    const account=Number(res.locals.id)
    try {
      const row=save('organization',account,req.body,'organization:'+account)
      audit('Изменён шаблон сообщения организации','Организация № '+account+' · '+String((row as any).event)+' · '+String((row as any).channel))
      res.json({ok:true,row})
    } catch(error) {res.status(400).json({error:error instanceof Error?error.message:'Некорректный шаблон.'})}
  })
  app.get('/api/private/message-templates/:id/history', (req,res) => {
    const id=Number(req.params.id),account=Number(res.locals.id)
    if(!Number.isSafeInteger(id)||id<=0){res.status(400).json({error:'Некорректный ID шаблона.'});return}
    res.json({rows:history('organization',account,id)})
  })
  app.post('/api/private/message-templates/:id/delete', (req,res) => {
    const id=Number(req.params.id),account=Number(res.locals.id)
    if(!Number.isSafeInteger(id)||id<=0||!remove('organization',account,id,'organization:'+account)){res.status(404).json({error:'Шаблон не найден.'});return}
    audit('Удалён шаблон сообщения организации','Организация № '+account+' · ID '+id);res.json({ok:true})
  })
}

export function getSystemMessageTemplate(event: MessageEvent, channel: MessageChannel, values: Record<string,string|number|null|undefined>) {
  const row=sql.prepare(`SELECT subject,body FROM message_templates
    WHERE scope='system' AND account=0 AND event=? AND channel=? AND language='ru' AND enabled=1`)
    .get(event,channel) as {subject:string;body:string}|undefined
  return row ? {subject:renderMessageTemplate(row.subject,values),body:renderMessageTemplate(row.body,values)} : null
}

export function getMessageTemplate(account: number, event: MessageEvent, channel: MessageChannel, values: Record<string,string|number|null|undefined>) {
  const row=sql.prepare(`SELECT subject,body FROM message_templates
    WHERE scope='organization' AND account=? AND event=? AND channel=? AND language='ru' AND enabled=1`)
    .get(account,event,channel) as {subject:string;body:string}|undefined
  const selected=row || getSystemMessageTemplate(event,channel,values)
  return selected ? {subject:renderMessageTemplate(selected.subject,values),body:renderMessageTemplate(selected.body,values)} : null
}
