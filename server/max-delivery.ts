import type { Express } from 'express'
import type Database from 'better-sqlite3'
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { sql } from './storage'
import { publicSite } from './config'
import { decryptPlatformSecret, encryptPlatformSecret } from './secret-storage'
import { normalizePhone } from '../shared/phone'
import { recordClientInteraction } from './client-interactions'
import { moscowAppointmentTimestamp } from './appointments/reminders'
import { currentReminderAppointment, STALE_REMINDER } from './appointments/reminder-delivery'

const API = 'https://platform-api2.max.ru'
type Scope = 'platform' | 'organization'
type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
function equalSecret(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
function ensureTables(db: InstanceType<typeof Database>) {
  const cols = db.prepare('PRAGMA table_info(max_bots)').all() as { name: string }[]
  if (!cols.some(c => c.name === 'webhook_key')) db.exec("ALTER TABLE max_bots ADD COLUMN webhook_key TEXT NOT NULL DEFAULT ''")
  if (!cols.some(c => c.name === 'webhook_secret_encrypted')) db.exec("ALTER TABLE max_bots ADD COLUMN webhook_secret_encrypted TEXT NOT NULL DEFAULT ''")
  db.exec(`
    CREATE TABLE IF NOT EXISTS max_webhook_events(id INTEGER PRIMARY KEY AUTOINCREMENT,bot_id INTEGER NOT NULL,event_key TEXT NOT NULL,update_type TEXT NOT NULL,payload TEXT NOT NULL,received_at INTEGER NOT NULL,UNIQUE(bot_id,event_key));
    CREATE TABLE IF NOT EXISTS max_link_tokens(token_hash TEXT PRIMARY KEY,bot_id INTEGER NOT NULL,account INTEGER NOT NULL,role TEXT NOT NULL,phone TEXT NOT NULL DEFAULT '',staff_id INTEGER NOT NULL DEFAULT 0,expires INTEGER NOT NULL,created_at INTEGER NOT NULL,pending_user_id TEXT NOT NULL DEFAULT '',pending_chat_id TEXT NOT NULL DEFAULT '',pending_name TEXT NOT NULL DEFAULT '',used_at INTEGER);
    CREATE INDEX IF NOT EXISTS max_link_tokens_expiry ON max_link_tokens(expires);
    CREATE TABLE IF NOT EXISTS max_user_links(id INTEGER PRIMARY KEY AUTOINCREMENT,bot_id INTEGER NOT NULL,account INTEGER NOT NULL,role TEXT NOT NULL,ref TEXT NOT NULL,phone TEXT NOT NULL DEFAULT '',staff_id INTEGER NOT NULL DEFAULT 0,user_id TEXT NOT NULL,chat_id TEXT NOT NULL,username TEXT NOT NULL DEFAULT '',display_name TEXT NOT NULL DEFAULT '',consent_at INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(bot_id,account,role,ref));
    CREATE INDEX IF NOT EXISTS max_user_links_lookup ON max_user_links(account,role,ref);
    CREATE TABLE IF NOT EXISTS max_notification_outbox(id INTEGER PRIMARY KEY AUTOINCREMENT,bot_id INTEGER NOT NULL,account INTEGER NOT NULL,event TEXT NOT NULL,recipient_user_id TEXT NOT NULL,payload TEXT NOT NULL,dedupe_key TEXT NOT NULL UNIQUE,status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL DEFAULT 0,locked_at INTEGER NOT NULL DEFAULT 0,last_error TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL,sent_at INTEGER);
    CREATE INDEX IF NOT EXISTS max_notification_outbox_due ON max_notification_outbox(status,next_attempt,id);
    CREATE TABLE IF NOT EXISTS max_notification_settings(account INTEGER NOT NULL,role TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(account,role));
    CREATE TABLE IF NOT EXISTS max_reminder_dispatch(account INTEGER NOT NULL,appointment_id INTEGER NOT NULL,reminder_type TEXT NOT NULL,target_at INTEGER NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(account,appointment_id,reminder_type,target_at));
    CREATE TABLE IF NOT EXISTS max_delivery_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,outbox_id INTEGER NOT NULL,account INTEGER NOT NULL,event TEXT NOT NULL,status TEXT NOT NULL,detail TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS max_delivery_logs_created ON max_delivery_logs(created_at DESC);
  `)
}
export function createMaxDelivery(db: InstanceType<typeof Database> = sql, fetcher: FetchLike = fetch) {
  ensureTables(db)
  const moduleEnabled = () => !!(db.prepare('SELECT enabled FROM max_module_settings WHERE id=1').get() as any)?.enabled
  const publicUrl = () => (publicSite.url || process.env.SITE_URL || '').replace(/\/$/, '')
  function enqueue(botId: number, account: number, event: string, userId: string, text: string, dedupe: string) {
    const now = Date.now()
    db.prepare("INSERT OR IGNORE INTO max_notification_outbox(bot_id,account,event,recipient_user_id,payload,dedupe_key,next_attempt,created_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(botId, account, event, userId, JSON.stringify({ text }), dedupe, now, now)
  }
  function findLinkedClient(botId: number, account: number, userId: string) {
    const link = db.prepare("SELECT ref FROM max_user_links WHERE bot_id=? AND account=? AND role='client' AND user_id=? ORDER BY updated_at DESC LIMIT 1")
      .get(botId, account, userId) as { ref: string } | undefined
    if (!link) return null
    const clients = db.prepare('SELECT phone FROM clients WHERE account=?').all(account) as { phone: string }[]
    return clients.find(client => digest(normalizePhone(client.phone) || client.phone) === link.ref)?.phone ?? null
  }
  function recordOutboxInteraction(item: any, status: 'accepted' | 'failed') {
    const phone = findLinkedClient(Number(item.bot_id), Number(item.account), String(item.recipient_user_id))
    if (!phone) return
    const labels: Record<string, string> = {
      created: 'Уведомление MAX о создании записи принято',
      changed: 'Уведомление MAX об изменении записи принято',
      cancelled: 'Уведомление MAX об отмене записи принято',
      reminder_24h: 'Напоминание MAX за 24 часа принято',
      reminder_2h: 'Напоминание MAX за 2 часа принято',
      link_consent: 'Запрос согласия на уведомления MAX принят',
      link_confirmed: 'Подтверждение подписки MAX принято',
    }
    const summary = status === 'failed' ? 'Не удалось отправить уведомление MAX' : (labels[String(item.event)] || 'Уведомление MAX принято')
    const appointmentMatch = String(item.dedupe_key || '').match(/^(?:appointment|reminder):\d+:(\d+):/)
    recordClientInteraction({
      account: Number(item.account), phone, eventType: 'max_notification_' + String(item.event).slice(0, 40),
      channel: 'max', direction: 'outbound', status, summary, provider: 'max',
      providerEventId: 'max:outbox:' + String(item.id),
      metadata: appointmentMatch ? { appointmentId: Number(appointmentMatch[1]) } : {},
    }, db)
  }
  function recordInboundInteraction(botId: number, account: number, userId: string, eventKey: string, occurredAt?: number) {
    const phone = findLinkedClient(botId, account, userId)
    if (!phone) return
    recordClientInteraction({
      account, phone, eventType: 'max_message_received', channel: 'max', direction: 'inbound',
      status: 'completed', summary: 'Получено входящее сообщение MAX', provider: 'max',
      providerEventId: 'max:webhook:' + eventKey,
      occurredAt: Number.isFinite(occurredAt) ? Number(occurredAt) : Date.now(),
    }, db)
  }
  async function unsubscribe(scope:Scope,account:number) {
    const bot=db.prepare('SELECT id,token_encrypted,webhook_key FROM max_bots WHERE scope=? AND account=?').get(scope,account) as any
    if(!bot?.webhook_key)return {ok:true as const}
    const origin=publicUrl()
    if(!origin.startsWith('https://'))return {ok:false as const,error:'Не задан публичный HTTPS URL.'}
    try {
      const url=origin+'/api/max/webhook/'+bot.webhook_key
      const response=await fetcher(API+'/subscriptions?url='+encodeURIComponent(url),{
        method:'DELETE',headers:{Authorization:decryptPlatformSecret(bot.token_encrypted)},signal:AbortSignal.timeout(10000)})
      if(!response.ok&&response.status!==404)return {ok:false as const,error:'MAX не подтвердил отключение Webhook.'}
      return {ok:true as const}
    } catch { return {ok:false as const,error:'Не удалось отключить Webhook в MAX.'} }
  }
  function webhookInfo(scope: Scope, account: number) {
    const bot = db.prepare('SELECT id,webhook_key FROM max_bots WHERE scope=? AND account=?').get(scope, account) as any
    const origin = publicUrl()
    const url = bot?.webhook_key && origin.startsWith('https://') ? origin + '/api/max/webhook/' + bot.webhook_key : ''
    const last = bot ? db.prepare('SELECT MAX(received_at) AS stamp FROM max_webhook_events WHERE bot_id=?').get(bot.id) as any : null
    return { url, lastEventAt: last?.stamp ? Number(last.stamp) : null }
  }
  async function checkSubscription(scope: Scope, account: number) {
    const bot = db.prepare('SELECT id,token_encrypted,webhook_key FROM max_bots WHERE scope=? AND account=?').get(scope, account) as any
    const info = webhookInfo(scope, account)
    if (!bot?.webhook_key || !info.url) return { ok: false as const, subscribed: false, url: info.url, lastEventAt: info.lastEventAt, error: 'Webhook ещё не создан. Сохраните подключение или восстановите подписку.' }
    try {
      const response = await fetcher(API + '/subscriptions', {
        method: 'GET', headers: { Authorization: decryptPlatformSecret(bot.token_encrypted), Accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      })
      let body: any = null
      try { body = await response.json() } catch {}
      if (!response.ok) return { ok: false as const, subscribed: false, url: info.url, lastEventAt: info.lastEventAt,
        error: response.status === 401 ? 'MAX отклонил токен при проверке подписки.' : response.status === 429 ? 'MAX ограничил частоту запросов. Повторите позже.' : 'MAX не вернул список Webhook-подписок.' }
      const subscriptions = Array.isArray(body?.subscriptions) ? body.subscriptions : Array.isArray(body) ? body : []
      const found = subscriptions.find((item: any) => item?.url === info.url)
      const expected = ['bot_started', 'bot_stopped', 'dialog_removed', 'message_created']
      const actual = Array.isArray(found?.update_types) ? found.update_types.filter((value: unknown): value is string => typeof value === 'string') : []
      const missing = expected.filter(value => !actual.includes(value))
      return { ok: true as const, subscribed: !!found && missing.length === 0, url: info.url,
        createdAt: Number.isFinite(found?.time) ? Number(found.time) : null, lastEventAt: info.lastEventAt,
        updateTypes: actual, expectedUpdateTypes: expected, missingUpdateTypes: missing,
        error: !found ? 'Подписка с ожидаемым URL не найдена в MAX.' : missing.length ? 'В подписке отсутствуют обязательные типы событий.' : '' }
    } catch {
      return { ok: false as const, subscribed: false, url: info.url, lastEventAt: info.lastEventAt,
        error: 'Не удалось получить список подписок MAX. Проверьте сетевое подключение сервера.' }
    }
  }
  async function subscribe(scope: Scope, account: number) {
    const bot = db.prepare('SELECT id,token_encrypted,webhook_key,webhook_secret_encrypted FROM max_bots WHERE scope=? AND account=? AND enabled=1').get(scope, account) as any
    if (!bot) return { ok: false as const, error: 'Бот MAX не подключён или отключён.' }
    if (!moduleEnabled()) return { ok: false as const, error: 'Модуль MAX отключён.' }
    const origin = publicUrl()
    if (!origin.startsWith('https://')) return { ok: false as const, error: 'Для Webhook MAX требуется публичный HTTPS URL в SITE_URL.' }
    const key = bot.webhook_key || randomBytes(24).toString('hex')
    const secret = bot.webhook_secret_encrypted ? decryptPlatformSecret(bot.webhook_secret_encrypted) : randomBytes(32).toString('hex')
    const url = origin + '/api/max/webhook/' + key
    // Persist the endpoint before calling MAX. The admin panel must still be able
    // to show the stable URL when the external subscription request fails.
    db.prepare('UPDATE max_bots SET webhook_key=?,webhook_secret_encrypted=?,updated_at=? WHERE id=?')
      .run(key, encryptPlatformSecret(secret), Date.now(), bot.id)
    try {
      const response = await fetcher(API + '/subscriptions', { method: 'POST',
        headers: { Authorization: decryptPlatformSecret(bot.token_encrypted), 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, update_types: ['bot_started','bot_stopped','dialog_removed','message_created'], secret }),
        signal: AbortSignal.timeout(10000) })
      let body: any = null; try { body = await response.json() } catch {}
      if (!response.ok || body?.success === false || body?.error || body?.code)
        return { ok: false as const, error: response.status === 429 ? 'MAX ограничил частоту запросов.' : 'MAX отклонил Webhook-подписку.' }
      return { ok: true as const, url }
    } catch { return { ok: false as const, error: 'Не удалось зарегистрировать Webhook. Проверьте HTTPS-домен и доступность сервера.' } }
  }
  function validReminder(item: any, now: number) {
    if (item.event !== 'reminder_24h' && item.event !== 'reminder_2h') return true
    const match = /^reminder:(\d+):(\d+):(reminder_24h|reminder_2h):(\d+):(client|staff|owner)(?::v(\d+))?$/.exec(item.dedupe_key)
    if (!match || Number(match[1]) !== item.account || match[3] !== item.event) return false
    const role=match[5]
    const details=currentReminderAppointment(db,item.account,{
      appointmentId:Number(match[2]),event:item.event==='reminder_24h'?'reminder24h':'reminder2h',startsAt:Number(match[4]),
      version:match[6]===undefined?undefined:Number(match[6]),
    },now)
    if (!details || db.prepare('SELECT 1 FROM max_notification_settings WHERE account=? AND role=? AND enabled=0').get(item.account,role)) return false
    const phone=String(details.phone||'')
    const ref=role==='client'?digest(normalizePhone(phone)||phone):role==='staff'?String(details.staff):'owner'
    const link=db.prepare('SELECT bot_id,user_id FROM max_user_links WHERE account=? AND role=? AND ref=? ORDER BY updated_at DESC LIMIT 1').get(item.account,role,ref) as {bot_id:number;user_id:string}|undefined
    return !!link && link.bot_id===item.bot_id && link.user_id===item.recipient_user_id
  }
  let draining = false
  const recipientLastSent = new Map<string, number>()
  async function drain(limit = 20) {
    if (draining) return
    draining = true
    try {
    const cutoff=Date.now()-10*60_000
    db.prepare("UPDATE max_notification_outbox SET status='retry',next_attempt=?,locked_at=0 WHERE status='claimed' AND locked_at<?").run(Date.now(),cutoff)
    db.prepare("UPDATE max_notification_outbox SET status='unknown',last_error=?,locked_at=0 WHERE status='sending' AND locked_at<?")
      .run('Отправка прервана без подтверждения MAX. Автоматический повтор остановлен.',cutoff)
    for (let i=0;i<limit;i++) {
      const now=Date.now()
      const item=db.prepare("SELECT * FROM max_notification_outbox WHERE status IN ('pending','retry') AND next_attempt<=? ORDER BY id LIMIT 1").get(now) as any
      if (!item) break
      if (!db.prepare("UPDATE max_notification_outbox SET status='claimed',locked_at=?,attempts=attempts+1 WHERE id=? AND status IN ('pending','retry') AND next_attempt<=?").run(now,item.id,now).changes) continue
      let started=false
      try {
        const previous=recipientLastSent.get(item.recipient_user_id)||0
        const wait=Math.max(0,500-(Date.now()-previous))
        if(wait) await new Promise(resolve=>setTimeout(resolve,wait))
        // The rate limiter awaits: recheck ownership, current link, settings and appointment after it.
        if (!db.prepare("SELECT 1 FROM max_notification_outbox WHERE id=? AND status='claimed' AND locked_at=?").get(item.id,now)) continue
        const bot=db.prepare('SELECT token_encrypted FROM max_bots WHERE id=? AND enabled=1').get(item.bot_id) as any
        if (!bot || !moduleEnabled()) throw Object.assign(new Error('Бот MAX отключён.'),{permanent:true})
        if (!validReminder(item,Date.now())) {
          db.prepare("UPDATE max_notification_outbox SET status='cancelled',locked_at=0,last_error=? WHERE id=? AND status='claimed' AND locked_at=?").run(STALE_REMINDER,item.id,now)
          continue
        }
        const token=decryptPlatformSecret(bot.token_encrypted)
        if (!db.prepare("UPDATE max_notification_outbox SET status='sending' WHERE id=? AND status='claimed' AND locked_at=?").run(item.id,now).changes) continue
        started=true
        recipientLastSent.set(item.recipient_user_id,Date.now())
        const response=await fetcher(API+'/messages?user_id='+encodeURIComponent(item.recipient_user_id),{
          method:'POST',headers:{Authorization:token,'Content-Type':'application/json'},
          body:item.payload,signal:AbortSignal.timeout(10000)})
        let body:any=null;try{body=await response.json()}catch{}
        if(response.ok && (body?.success===true || body?.body?.mid || body?.message?.body?.mid) && !body?.error && !body?.code && body?.success!==false){
          if (!db.prepare("UPDATE max_notification_outbox SET status='sent',sent_at=?,locked_at=0,last_error='' WHERE id=? AND status='sending' AND locked_at=?").run(Date.now(),item.id,now).changes) continue
          db.prepare("INSERT INTO max_delivery_logs(outbox_id,account,event,status,created_at) VALUES(?,?,?,'sent',?)").run(item.id,item.account,item.event,Date.now())
          recordOutboxInteraction(item, 'accepted')
        } else throw Object.assign(new Error(response.status===429?'HTTP 429':'MAX API отклонил сообщение.'),{httpStatus:response.status,permanent:response.status>=400&&response.status<500&&response.status!==429&&response.status!==408})
      } catch(error:any) {
        const attempts=Number(item.attempts)+1
        const uncertain=started && !error?.permanent && error?.httpStatus!==429
        const failed=!uncertain && (!!error?.permanent||attempts>=8)
        const delay=Math.min(6*60*60_000,30000*Math.pow(2,Math.min(attempts-1,10)))
        const detail=String(error?.message||'Ошибка отправки').replace(/[\r\n\t]/g,' ').slice(0,180)
        const status = uncertain?'unknown':failed?'failed':validReminder(item,Date.now())?'retry':'cancelled'
        const updated=db.prepare("UPDATE max_notification_outbox SET status=?,next_attempt=?,locked_at=0,last_error=? WHERE id=? AND status=? AND locked_at=?")
          .run(status,Date.now()+delay,detail,item.id,started?'sending':'claimed',now)
        if (!updated.changes) continue
        db.prepare('INSERT INTO max_delivery_logs(outbox_id,account,event,status,detail,created_at) VALUES(?,?,?,?,?,?)')
          .run(item.id,item.account,item.event,status,detail,Date.now())
        if (failed) recordOutboxInteraction(item, 'failed')
      }
    }
    } finally { draining = false }
  }
  function receive(key: string, secret: string, update: any) {
    const bot=db.prepare("SELECT id,account FROM max_bots WHERE webhook_key=? AND enabled=1").get(key) as any
    if (!bot) return { ok:false as const,status:401 }
    const credentials=db.prepare('SELECT webhook_secret_encrypted FROM max_bots WHERE id=?').get(bot.id) as any
    let expected='';try{expected=decryptPlatformSecret(credentials?.webhook_secret_encrypted||'')}catch{}
    if (!expected || !equalSecret(expected,secret)) return { ok:false as const,status:401 }
    if (!moduleEnabled()) return { ok:true as const,duplicate:false }
    if (!update || typeof update.update_type!=='string') return { ok:false as const,status:400 }
    const raw=JSON.stringify(update), eventKey=digest(raw)
    const safePayload=JSON.stringify({update_type:update.update_type.slice(0,64),timestamp:Number.isFinite(update.timestamp)?update.timestamp:null})
    const inserted=db.prepare('INSERT OR IGNORE INTO max_webhook_events(bot_id,event_key,update_type,payload,received_at) VALUES(?,?,?,?,?)')
      .run(bot.id,eventKey,update.update_type.slice(0,64),safePayload,Date.now()).changes>0
    if (!inserted) return { ok:true as const,duplicate:true }
    const userId=update.user?.user_id??update.message?.sender?.user_id??update.user_id, chatId=update.chat_id??update.message?.recipient?.chat_id
    if (update.update_type==='bot_stopped'||update.update_type==='dialog_removed') {
      if(userId!==undefined)db.prepare('DELETE FROM max_user_links WHERE bot_id=? AND user_id=?').run(bot.id,String(userId))
      else if(chatId!==undefined)db.prepare('DELETE FROM max_user_links WHERE bot_id=? AND chat_id=?').run(bot.id,String(chatId))
    }
    if (update.update_type==='bot_started'&&typeof update.payload==='string'&&userId!==undefined&&chatId!==undefined) {
      const tokenHash=digest(update.payload)
      const token=db.prepare("SELECT * FROM max_link_tokens WHERE token_hash=? AND bot_id=? AND expires>? AND used_at IS NULL AND (pending_user_id='' OR pending_user_id=?)")
        .get(tokenHash,bot.id,Date.now(),String(userId)) as any
      if (token) {
        db.prepare("UPDATE max_link_tokens SET used_at=? WHERE bot_id=? AND pending_user_id=? AND token_hash<>? AND used_at IS NULL")
          .run(Date.now(),bot.id,String(userId),tokenHash)
        db.prepare('UPDATE max_link_tokens SET pending_user_id=?,pending_chat_id=?,pending_name=? WHERE token_hash=?')
          .run(String(userId),String(chatId),'',tokenHash)
        enqueue(bot.id,bot.account,'link_consent',String(userId),'Подтвердите согласие на уведомления SlotGo. Ответьте «ДА», чтобы согласиться, или «НЕТ», чтобы отказаться.','consent:'+tokenHash)
      }
    }
    if (update.update_type==='message_created'&&userId!==undefined) {
      const text=String(update.message?.body?.text||update.message?.text||'').trim().toLowerCase()
      if (text !== 'стоп' && text !== 'stop') recordInboundInteraction(bot.id, bot.account, String(userId), eventKey, update.timestamp)
      if (text==='стоп' || text==='stop') {
        db.prepare('DELETE FROM max_user_links WHERE bot_id=? AND user_id=?').run(bot.id,String(userId))
        db.prepare('UPDATE max_link_tokens SET used_at=? WHERE bot_id=? AND pending_user_id=? AND used_at IS NULL').run(Date.now(),bot.id,String(userId))
      }
      const pending=db.prepare('SELECT * FROM max_link_tokens WHERE bot_id=? AND pending_user_id=? AND used_at IS NULL AND expires>? ORDER BY created_at DESC LIMIT 1')
        .get(bot.id,String(userId),Date.now()) as any
      if (pending && (text==='да'||text==='yes')) {
        const ref=pending.role==='client'?pending.phone:pending.role==='staff'?String(pending.staff_id):'owner', now=Date.now()
        db.prepare('INSERT INTO max_user_links(bot_id,account,role,ref,phone,staff_id,user_id,chat_id,display_name,consent_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(bot_id,account,role,ref) DO UPDATE SET user_id=excluded.user_id,chat_id=excluded.chat_id,display_name=excluded.display_name,consent_at=excluded.consent_at,updated_at=excluded.updated_at')
          .run(bot.id,bot.account,pending.role,ref,pending.phone,pending.staff_id,String(userId),String(chatId??pending.pending_chat_id),pending.pending_name,now,now,now)
        db.prepare('UPDATE max_link_tokens SET used_at=? WHERE token_hash=?').run(now,pending.token_hash)
        enqueue(bot.id,bot.account,'link_confirmed',String(userId),'Вы подписались на уведомления SlotGo. Для отписки отправьте «СТОП».','linked:'+pending.token_hash)
      } else if (pending && (text==='нет'||text==='no')) {
        db.prepare('UPDATE max_link_tokens SET used_at=? WHERE token_hash=?').run(Date.now(),pending.token_hash)
      }
    }
    return { ok:true as const,duplicate:false }
  }
  function issueLink(account:number,role:'client'|'staff'|'owner',phone='',staffId=0) {
    if(!moduleEnabled())return {ok:false as const,error:'Модуль MAX отключён суперадминистратором.'}
    const bot=(db.prepare("SELECT id,username,webhook_key FROM max_bots WHERE scope='organization' AND account=? AND enabled=1 AND webhook_key<>''").get(account)||
      db.prepare("SELECT id,username,webhook_key FROM max_bots WHERE scope='platform' AND account=0 AND enabled=1 AND webhook_key<>''").get()) as any
    if(!bot)return {ok:false as const,error:'Нет активного бота MAX с настроенным Webhook. Проверьте SITE_URL и подключение бота.'}
    if(role==='client'&&!normalizePhone(phone))return {ok:false as const,error:'Для клиента требуется корректный телефон.'}
    if(role==='staff') {
      if(!Number.isSafeInteger(staffId)||staffId<=0)return {ok:false as const,error:'Укажите сотрудника.'}
      const member=db.prepare('SELECT profile FROM members WHERE account=? AND id=?').get(account,staffId) as {profile:string}|undefined
      let active=false;try{active=!!JSON.parse(member?.profile||'{}').active}catch{}
      if(!active)return {ok:false as const,error:'Сотрудник не найден или находится в архиве.'}
    }
    const token=randomBytes(24).toString('hex'),now=Date.now()
    db.prepare('INSERT INTO max_link_tokens(token_hash,bot_id,account,role,phone,staff_id,expires,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(digest(token),bot.id,account,role,role==='client'?digest(normalizePhone(phone)||''):phone,staffId,now+30*60_000,now)
    const username=String(bot.username||'').replace(/^@/,'')
    if(!username)return {ok:false as const,error:'У бота нет username. Проверьте подключение.'}
    return {ok:true as const,url:'https://max.ru/'+encodeURIComponent(username)+'?start='+token,expiresAt:now+30*60_000}
  }
  function queueAppointment(account:number,visit:any,event:'created'|'changed'|'cancelled',cancelReminders=true) {
    if(cancelReminders&&event!=='created') {
      db.prepare('UPDATE max_notification_outbox SET status=\'cancelled\' WHERE account=? AND event IN (\'reminder_24h\',\'reminder_2h\') AND dedupe_key LIKE ? AND status IN (\'pending\',\'retry\')').run(account,'reminder:'+account+':'+visit.id+':%')
      db.prepare('DELETE FROM max_reminder_dispatch WHERE account=? AND appointment_id=?').run(account,visit.id)
    }
    if(!moduleEnabled())return 0
    const settings=db.prepare('SELECT role,enabled FROM max_notification_settings WHERE account=?').all(account) as any[]
    const disabled=new Set(settings.filter(s=>!s.enabled).map(s=>s.role))
    const recipients=[{role:'client',ref:digest(normalizePhone(String(visit.phone||''))||String(visit.phone||''))},{role:'staff',ref:String(visit.staff)},{role:'owner',ref:'owner'}]
    const company=(db.prepare('SELECT company FROM owners WHERE id=?').get(account) as any)?.company||'SlotGo'
    let service='услуга';try{const row=db.prepare('SELECT items FROM catalogs WHERE account=?').get(account) as any;service=row?JSON.parse(row.items)[visit.service]?.name||service:service}catch{}
    const label=event==='created'?'создана':event==='cancelled'?'отменена':'изменена'
    const text=company+': запись '+label+' на '+visit.day+' в '+String(Math.floor(visit.start/60)).padStart(2,'0')+':'+String(visit.start%60).padStart(2,'0')+'. Услуга: '+service+'.'
    let count=0
    for(const recipient of recipients){
      if(disabled.has(recipient.role))continue
      const link=db.prepare('SELECT bot_id,user_id FROM max_user_links WHERE account=? AND role=? AND ref=? ORDER BY updated_at DESC LIMIT 1').get(account,recipient.role,recipient.ref) as any
      if(!link)continue
      enqueue(link.bot_id,account,event,link.user_id,text,'appointment:'+account+':'+visit.id+':'+event+':'+visit.day+':'+visit.start+':'+String(visit.service??'')+':'+recipient.role)
      count++
    }
    return count
  }
  function queueReminder(account:number,visit:any,kind:'reminder24h'|'reminder2h',version?:number) {
    if(!moduleEnabled()||!visit?.phone||!visit?.day||!Number.isInteger(visit.start))return 0
    let target:number
    try{target=moscowAppointmentTimestamp(String(visit.day),Number(visit.start))}catch{return 0}
    const type=kind==='reminder24h'?'reminder_24h':'reminder_2h'
    const recipients=[{role:'client',ref:digest(normalizePhone(String(visit.phone))||String(visit.phone))},{role:'staff',ref:String(visit.staff)},{role:'owner',ref:'owner'}]
    const settings=db.prepare('SELECT role,enabled FROM max_notification_settings WHERE account=?').all(account) as any[]
    const disabled=new Set(settings.filter(s=>!s.enabled).map(s=>s.role))
    const dateText=String(visit.day)+' в '+String(Math.floor(visit.start/60)).padStart(2,'0')+':'+String(visit.start%60).padStart(2,'0')
    const text='Напоминание SlotGo: ваша запись '+dateText+'.'
    let count=0
    for(const recipient of recipients){
      if(disabled.has(recipient.role))continue
      const link=db.prepare('SELECT bot_id,user_id FROM max_user_links WHERE account=? AND role=? AND ref=? ORDER BY updated_at DESC LIMIT 1').get(account,recipient.role,recipient.ref) as any
      if(!link)continue
      enqueue(link.bot_id,account,type,link.user_id,text,'reminder:'+account+':'+visit.id+':'+type+':'+target+':'+recipient.role+(version===undefined?'':':v'+version))
      count++
    }
    return count
  }

  return { subscribe, unsubscribe, webhookInfo, checkSubscription, receive, drain, issueLink, queueAppointment, queueReminder }
}
let delivery: ReturnType<typeof createMaxDelivery> | null = null
function getDelivery() { return delivery || (delivery = createMaxDelivery()) }
export async function ensureMaxWebhook(scope:Scope,account:number) { return getDelivery().subscribe(scope,account) }
export async function removeMaxWebhook(scope:Scope,account:number) { return getDelivery().unsubscribe(scope,account) }
export function queueMaxReminder(account:number,visit:any,kind:'reminder24h'|'reminder2h',version?:number) {
  const service=getDelivery()
  return service.queueReminder(account,visit,kind,version)>0
}
export function queueMaxAppointment(account:number,visit:any,event:'created'|'changed'|'cancelled',cancelReminders=true) {
  const service=getDelivery()
  service.queueAppointment(account,visit,event,cancelReminders)
  void service.drain()
}
export function registerMaxDeliveryRoutes(app:Express) {
  const service=getDelivery()
  app.post('/api/max/webhook/:botKey',(req:any,res)=>{
    const result=service.receive(String(req.params.botKey||''),String(req.get('X-Max-Bot-Api-Secret')||''),req.body)
    if(!result.ok){res.sendStatus(result.status);return}
    void service.drain()
    res.status(200).json({success:true})
  })
  const worker=setInterval(()=>{void service.drain()},5000);worker.unref?.()
  void service.drain()
}
export function registerMaxLinkRoute(app:Express) {
  app.post('/api/private/max/link',(req,res)=>{
    const parsed=z.object({role:z.enum(['client','staff','owner']),phone:z.string().trim().max(22).optional().default(''),staffId:z.number().int().positive().optional().default(0)}).strict().safeParse(req.body)
    if(!parsed.success){res.status(400).json({error:'Проверьте параметры привязки MAX.'});return}
    const result=getDelivery().issueLink(Number(res.locals.id),parsed.data.role,parsed.data.phone,parsed.data.staffId)
    if(!result.ok){res.status(400).json({error:result.error});return}
    res.json(result)
  })
}

export function getMaxWebhookInfo(scope: Scope, account: number) { return getDelivery().webhookInfo(scope, account) }
export async function checkMaxWebhookSubscription(scope: Scope, account: number) { return getDelivery().checkSubscription(scope, account) }
