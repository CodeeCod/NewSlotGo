import type { Express } from 'express'
import { sendApiError, sendApiErrorResponse } from './api-error'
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

sql.exec(`
  CREATE TABLE IF NOT EXISTS message_template_preferences (
    account INTEGER PRIMARY KEY,
    mode TEXT NOT NULL DEFAULT 'system' CHECK(mode IN ('system','organization')),
    updated_at INTEGER NOT NULL
  );
`)


export type DefaultMessageTemplate = {
  event: MessageEvent; channel: MessageChannel; language: 'ru'; name: string; subject: string; body: string; enabled: true
}

// Curated Russian starter pack. WhatsApp is intentionally excluded because
// GreenSMS requires provider-approved WhatsApp templates.
export const DEFAULT_MESSAGE_TEMPLATES: DefaultMessageTemplate[] = [
  {event:'booking_created',channel:'sms',language:'ru',name:'Запись подтверждена — SMS',subject:'',body:'{{company_name}}: {{client_name}}, вы записаны на {{booking_date}} в {{booking_time}}. Услуга: {{service_name}}. До встречи!',enabled:true},
  {event:'booking_created',channel:'viber',language:'ru',name:'Запись подтверждена — Viber',subject:'',body:'Здравствуйте, {{client_name}}! 💜\nВаша запись в {{company_name}} подтверждена.\nУслуга: {{service_name}}\nСпециалист: {{employee_name}}\nДата и время: {{booking_date}}, {{booking_time}}\n\nБудем рады вас видеть!',enabled:true},
  {event:'booking_created',channel:'telegram',language:'ru',name:'Запись подтверждена — Telegram',subject:'',body:'Здравствуйте, {{client_name}}!\n\n✅ Ваша запись подтверждена.\nОрганизация: {{company_name}}\nУслуга: {{service_name}}\nСпециалист: {{employee_name}}\nДата: {{booking_date}}\nВремя: {{booking_time}}\n\nЖдём вас!',enabled:true},
  {event:'booking_created',channel:'email',language:'ru',name:'Запись подтверждена — Email',subject:'Ваша запись подтверждена',body:'Здравствуйте, {{client_name}}!\n\nВаша запись успешно создана и подтверждена.\n\nОрганизация: {{company_name}}\nУслуга: {{service_name}}\nСпециалист: {{employee_name}}\nДата: {{booking_date}}\nВремя: {{booking_time}}\nФилиал: {{branch_name}}\nАдрес: {{branch_address}}\n\nПожалуйста, сохраните это письмо. Будем рады видеть вас!\n\nС уважением, {{company_name}}',enabled:true},
  {event:'booking_changed',channel:'sms',language:'ru',name:'Запись изменена — SMS',subject:'',body:'{{company_name}}: {{client_name}}, ваша запись изменена. Новое время: {{booking_date}} в {{booking_time}}. Услуга: {{service_name}}.',enabled:true},
  {event:'booking_changed',channel:'viber',language:'ru',name:'Запись изменена — Viber',subject:'',body:'Здравствуйте, {{client_name}}!\n\nℹ️ Информация о вашей записи в {{company_name}} обновлена.\nУслуга: {{service_name}}\nСпециалист: {{employee_name}}\nНовая дата и время: {{booking_date}}, {{booking_time}}\n\nПожалуйста, ориентируйтесь на эти данные.',enabled:true},
  {event:'booking_changed',channel:'telegram',language:'ru',name:'Запись изменена — Telegram',subject:'',body:'Здравствуйте, {{client_name}}!\n\nℹ️ Ваша запись была изменена.\nУслуга: {{service_name}}\nСпециалист: {{employee_name}}\nНовая дата: {{booking_date}}\nНовое время: {{booking_time}}\n\nДо встречи!',enabled:true},
  {event:'booking_changed',channel:'email',language:'ru',name:'Запись изменена — Email',subject:'Изменения вашей записи',body:'Здравствуйте, {{client_name}}!\n\nДанные вашей записи в {{company_name}} были изменены.\n\nУслуга: {{service_name}}\nСпециалист: {{employee_name}}\nНовая дата: {{booking_date}}\nНовое время: {{booking_time}}\nФилиал: {{branch_name}}\nАдрес: {{branch_address}}\n\nПожалуйста, проверьте обновлённые данные. Если вы не вносили изменения, свяжитесь с организацией.',enabled:true},
  {event:'booking_cancelled',channel:'sms',language:'ru',name:'Запись отменена — SMS',subject:'',body:'{{company_name}}: {{client_name}}, запись на {{booking_date}} в {{booking_time}} отменена. Для новой записи свяжитесь с нами.',enabled:true},
  {event:'booking_cancelled',channel:'viber',language:'ru',name:'Запись отменена — Viber',subject:'',body:'Здравствуйте, {{client_name}}.\n\nВаша запись в {{company_name}} на {{booking_date}} в {{booking_time}} отменена.\n\nБудем рады помочь подобрать другое удобное время. До новых встреч!',enabled:true},
  {event:'booking_cancelled',channel:'telegram',language:'ru',name:'Запись отменена — Telegram',subject:'',body:'Здравствуйте, {{client_name}}!\n\n❌ Запись отменена.\nОрганизация: {{company_name}}\nУслуга: {{service_name}}\nДата и время: {{booking_date}}, {{booking_time}}\n\nЧтобы выбрать другое время, воспользуйтесь ссылкой для записи или свяжитесь с организацией.',enabled:true},
  {event:'booking_cancelled',channel:'email',language:'ru',name:'Запись отменена — Email',subject:'Ваша запись отменена',body:'Здравствуйте, {{client_name}}!\n\nСообщаем, что ваша запись в {{company_name}} отменена.\n\nУслуга: {{service_name}}\nДата и время: {{booking_date}}, {{booking_time}}\n\nЕсли вы хотите записаться повторно, пожалуйста, перейдите на страницу онлайн-записи или свяжитесь с нами. Будем рады видеть вас!',enabled:true},
  {event:'reminder_24h',channel:'sms',language:'ru',name:'Напоминание за 24 часа — SMS',subject:'',body:'Напоминаем, {{client_name}}: завтра в {{booking_time}} у вас запись в {{company_name}}. Услуга: {{service_name}}. Ждём вас!',enabled:true},
  {event:'reminder_24h',channel:'viber',language:'ru',name:'Напоминание за 24 часа — Viber',subject:'',body:'Здравствуйте, {{client_name}}! 💜\n\nНапоминаем о вашей записи завтра.\nОрганизация: {{company_name}}\nУслуга: {{service_name}}\nСпециалист: {{employee_name}}\nВремя: {{booking_time}}\nФилиал: {{branch_name}}\nАдрес: {{branch_address}}\n\nДо встречи!',enabled:true},
  {event:'reminder_24h',channel:'telegram',language:'ru',name:'Напоминание за 24 часа — Telegram',subject:'',body:'⏰ Напоминаем о записи!\n\nЗдравствуйте, {{client_name}}. Завтра вас ждут в {{company_name}}.\nУслуга: {{service_name}}\nСпециалист: {{employee_name}}\nВремя: {{booking_time}}\nФилиал: {{branch_name}}\n\nДо встречи!',enabled:true},
  {event:'reminder_24h',channel:'email',language:'ru',name:'Напоминание за 24 часа — Email',subject:'Напоминание: завтра у вас запись',body:'Здравствуйте, {{client_name}}!\n\nНапоминаем, что завтра у вас запланирован визит.\n\nОрганизация: {{company_name}}\nУслуга: {{service_name}}\nСпециалист: {{employee_name}}\nВремя: {{booking_time}}\nФилиал: {{branch_name}}\nАдрес: {{branch_address}}\n\nЕсли ваши планы изменились, пожалуйста, заранее свяжитесь с организацией. Будем рады вас видеть!',enabled:true},
  {event:'reminder_2h',channel:'sms',language:'ru',name:'Напоминание за 2 часа — SMS',subject:'',body:'{{client_name}}, напоминаем: сегодня в {{booking_time}} вы записаны в {{company_name}}. Услуга: {{service_name}}. До встречи!',enabled:true},
  {event:'reminder_2h',channel:'viber',language:'ru',name:'Напоминание за 2 часа — Viber',subject:'',body:'Здравствуйте, {{client_name}}! ⏰\n\nВаша запись в {{company_name}} состоится сегодня в {{booking_time}}.\nУслуга: {{service_name}}\nСпециалист: {{employee_name}}\nАдрес: {{branch_address}}\n\nБудем ждать вас!',enabled:true},
  {event:'reminder_2h',channel:'telegram',language:'ru',name:'Напоминание за 2 часа — Telegram',subject:'',body:'⏰ Скоро встречаемся!\n\n{{client_name}}, напоминаем о вашей записи сегодня в {{booking_time}}.\n{{company_name}} · {{service_name}}\nСпециалист: {{employee_name}}\nАдрес: {{branch_address}}',enabled:true},
  {event:'reminder_2h',channel:'email',language:'ru',name:'Напоминание за 2 часа — Email',subject:'Напоминание: ваша запись сегодня',body:'Здравствуйте, {{client_name}}!\n\nНапоминаем, что сегодня в {{booking_time}} у вас запись в {{company_name}}.\n\nУслуга: {{service_name}}\nСпециалист: {{employee_name}}\nФилиал: {{branch_name}}\nАдрес: {{branch_address}}\n\nДо скорой встречи!',enabled:true},
  {event:'email_verification',channel:'email',language:'ru',name:'Подтверждение электронной почты',subject:'Подтвердите адрес электронной почты',body:'Здравствуйте!\n\nДля завершения регистрации подтвердите адрес электронной почты, перейдя по ссылке:\n{{verification_link}}\n\nЕсли вы не создавали аккаунт в SlotGo, просто проигнорируйте это письмо.\n\nС уважением, команда SlotGo.',enabled:true},
  {event:'staff_invitation',channel:'email',language:'ru',name:'Приглашение сотрудника',subject:'Приглашение присоединиться к {{company_name}} в SlotGo',body:'Здравствуйте!\n\nВас пригласили присоединиться к команде организации «{{company_name}}» в SlotGo.\n\nКод приглашения: {{invite_code}}\n\nЕсли ссылка для принятия приглашения указана в сообщении, перейдите по ней и следуйте инструкциям. Если вы не ожидали приглашение, проигнорируйте это письмо.\n\nДобро пожаловать!',enabled:true},
  {event:'password_recovery',channel:'email',language:'ru',name:'Восстановление пароля',subject:'Восстановление доступа к SlotGo',body:'Здравствуйте!\n\nМы получили запрос на восстановление пароля. Чтобы задать новый пароль, перейдите по ссылке:\n{{recovery_link}}\n\nЕсли вы не запрашивали восстановление, проигнорируйте это письмо. Ссылка предназначена только для вас и не должна передаваться другим людям.\n\nКоманда SlotGo.',enabled:true},
  {event:'custom',channel:'sms',language:'ru',name:'Произвольное уведомление — SMS',subject:'',body:'{{company_name}}: {{client_name}}, {{message}}',enabled:true},
  {event:'custom',channel:'viber',language:'ru',name:'Произвольное уведомление — Viber',subject:'',body:'Здравствуйте, {{client_name}}!\n\n{{message}}\n\nС уважением, {{company_name}}.',enabled:true},
  {event:'custom',channel:'telegram',language:'ru',name:'Произвольное уведомление — Telegram',subject:'',body:'Здравствуйте, {{client_name}}!\n\n{{message}}\n\n{{company_name}}',enabled:true},
  {event:'custom',channel:'email',language:'ru',name:'Произвольное письмо',subject:'Сообщение от {{company_name}}',body:'Здравствуйте, {{client_name}}!\n\n{{message}}\n\nС уважением,\n{{company_name}}',enabled:true},
]

function seedDefaultMessageTemplates() {
  sql.exec('CREATE TABLE IF NOT EXISTS message_template_seed_state(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)')
  if (sql.prepare('SELECT version FROM message_template_seed_state WHERE version=1').get()) return
  const insert = sql.prepare("INSERT OR IGNORE INTO message_templates (scope,account,event,channel,language,name,subject,body,enabled,updated_at,updated_by) VALUES('system',0,?,?,?,?,?,?,1,?,'system-defaults')")
  sql.transaction(() => {
    const now = Date.now()
    for (const template of DEFAULT_MESSAGE_TEMPLATES) {
      insert.run(template.event,template.channel,template.language,template.name,template.subject,template.body,now)
    }
    sql.prepare('INSERT OR IGNORE INTO message_template_seed_state(version,applied_at) VALUES(1,?)').run(now)
  })()
}

seedDefaultMessageTemplates()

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

export type OrganizationTemplateMode = 'system' | 'organization'
export function resolveOrganizationTemplateMode(value: unknown, hasLegacyTemplates = false): OrganizationTemplateMode {
  if(value==='organization'||(value===undefined&&hasLegacyTemplates)) return 'organization'
  return 'system'
}
export function getOrganizationTemplateMode(account: number): OrganizationTemplateMode {
  const row = sql.prepare('SELECT mode FROM message_template_preferences WHERE account=?').get(account) as {mode:unknown}|undefined
  if(row) return resolveOrganizationTemplateMode(row.mode)
  const legacy = sql.prepare("SELECT 1 AS found FROM message_templates WHERE scope='organization' AND account=? LIMIT 1").get(account)
  return resolveOrganizationTemplateMode(undefined,!!legacy)
}
function activateOrganizationTemplates(account: number) {
  const now = Date.now()
  sql.transaction(() => {
    sql.prepare(`INSERT OR IGNORE INTO message_templates
      (scope,account,event,channel,language,name,subject,body,enabled,updated_at,updated_by)
      SELECT 'organization',?,event,channel,language,name,subject,body,enabled,?,'organization-default-pack'
      FROM message_templates WHERE scope='system' AND account=0`).run(account,now)
    sql.prepare(`INSERT INTO message_template_preferences(account,mode,updated_at) VALUES(?,'organization',?)
      ON CONFLICT(account) DO UPDATE SET mode='organization',updated_at=excluded.updated_at`).run(account,now)
  })()
}
function setOrganizationTemplateMode(account: number, mode: OrganizationTemplateMode) {
  const now=Date.now()
  if(mode==='organization') { activateOrganizationTemplates(account); return }
  sql.prepare(`INSERT INTO message_template_preferences(account,mode,updated_at) VALUES(?,'system',?)
    ON CONFLICT(account) DO UPDATE SET mode='system',updated_at=excluded.updated_at`).run(account,now)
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
  return template.replace(/\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g, (_match,key:string) => {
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
    } catch (error) { sendApiErrorResponse(res,400,{error:error instanceof Error?error.message:'Некорректный шаблон.'}) }
  })
  app.get('/api/admin/message-templates/:id/history', (req,res) => {
    const id=Number(req.params.id)
    if(!Number.isSafeInteger(id)||id<=0){sendApiErrorResponse(res,400,{error:'Некорректный ID шаблона.'});return}
    res.json({rows:history('system',0,id)})
  })
  app.post('/api/admin/message-templates/:id/delete', (req,res) => {
    const id=Number(req.params.id)
    if(!Number.isSafeInteger(id)||id<=0||!remove('system',0,id,'superadmin')){sendApiErrorResponse(res,404,{error:'Шаблон не найден.'});return}
    audit('Удалён системный шаблон сообщения','ID '+id);res.json({ok:true})
  })
}

export function ownerMessageTemplateRoutes(app: Express, audit: (event:string,detail?:string)=>void) {
  app.get('/api/private/message-templates', (_req,res) => {
    const account=Number(res.locals.id)
    res.json({rows:list('organization',account),systemRows:list('system',0),mode:getOrganizationTemplateMode(account)})
  })
  app.post('/api/private/message-templates/mode', (req,res) => {
    const account=Number(res.locals.id)
    const mode=req.body?.mode
    if(mode!=='system'&&mode!=='organization'){sendApiErrorResponse(res,400,{error:'Выберите системные или собственные шаблоны.'});return}
    setOrganizationTemplateMode(account,mode)
    audit('Изменён режим шаблонов сообщений','Организация № '+account+' · '+mode)
    res.json({ok:true,mode,rows:list('organization',account)})
  })
  app.post('/api/private/message-templates', (req,res) => {
    const account=Number(res.locals.id)
    try {
      const row=save('organization',account,req.body,'organization:'+account)
      audit('Изменён шаблон сообщения организации','Организация № '+account+' · '+String((row as any).event)+' · '+String((row as any).channel))
      res.json({ok:true,row})
    } catch(error) {sendApiErrorResponse(res,400,{error:error instanceof Error?error.message:'Некорректный шаблон.'})}
  })
  app.get('/api/private/message-templates/:id/history', (req,res) => {
    const id=Number(req.params.id),account=Number(res.locals.id)
    if(!Number.isSafeInteger(id)||id<=0){sendApiErrorResponse(res,400,{error:'Некорректный ID шаблона.'});return}
    res.json({rows:history('organization',account,id)})
  })
  app.post('/api/private/message-templates/:id/delete', (req,res) => {
    const id=Number(req.params.id),account=Number(res.locals.id)
    if(!Number.isSafeInteger(id)||id<=0||!remove('organization',account,id,'organization:'+account)){sendApiErrorResponse(res,404,{error:'Шаблон не найден.'});return}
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
  if(getOrganizationTemplateMode(account)==='system') return getSystemMessageTemplate(event,channel,values)
  const row=sql.prepare(`SELECT subject,body FROM message_templates
    WHERE scope='organization' AND account=? AND event=? AND channel=? AND language='ru' AND enabled=1`)
    .get(account,event,channel) as {subject:string;body:string}|undefined
  return row ? {subject:renderMessageTemplate(row.subject,values),body:renderMessageTemplate(row.body,values)} : null
}
