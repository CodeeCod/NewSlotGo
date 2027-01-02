import type { Express, Request, Response } from 'express'
import { sendApiError, sendApiErrorResponse } from './api-error'
import type Database from 'better-sqlite3'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { encryptPlatformSecret, decryptPlatformSecret } from './secret-storage'
import { publicSite } from './config'
import { assigned, minute } from '../shared/model'
import { working } from '../shared/team'
import { hasOption, isOptionGloballyEnabled } from './plans'
import { getMessageTemplate } from './message-templates'
import { recordClientInteraction } from './client-interactions'
import type { AppointmentTransactionalHook } from './appointments/types'
import { AppointmentService, getAvailableSlots } from './appointments'
import { moscowAppointmentTimestamp } from './appointments/reminders'
import { currentReminderAppointment } from './appointments/reminder-delivery'

type TelegramConfig = { token?: string; username?: string; webhookSecret?: string; publicUrl?: string; enabled?: boolean }
type TelegramUpdate = {
  update_id?: number
  message?: {
    text?: string
    chat?: { id?: number; type?: string }
    from?: { id?: number; username?: string; first_name?: string }
  }
  callback_query?: {
    id?: string
    data?: string
    from?: { id?: number }
    message?: { chat?: { id?: number; type?: string } }
  }
}
type TelegramReplyMarkup = { inline_keyboard: Array<Array<{ text: string; url?: string; callback_data?: string }>> }
type SendMessage = (chatId: number, text: string, replyMarkup?: TelegramReplyMarkup) => Promise<void>
type AnswerCallbackQuery = (callbackQueryId: string) => Promise<void>
type Appointment = {
  id: number
  biz: number
  branch?: number
  service: number
  staff: number
  day: string
  start: number
  name: string
  phone: string
}
type TelegramEvent = 'created' | 'changed' | 'cancelled' | 'reminder_24h' | 'reminder_2h'
export type TelegramTeamService = {
  issueTeamLink(account: number, role: 'owner' | 'staff', staff?: number): { url: string; expiresAt: number } | null
  getTeamSettings(account: number, role: 'owner' | 'staff', staff?: number): { enabled: boolean; linked: boolean; configured: boolean; role: 'owner' | 'staff' }
  saveTeamSettings(account: number, role: 'owner' | 'staff', staff: number | undefined, enabled: boolean): ReturnType<TelegramTeamService['getTeamSettings']>
  notifyTeamAppointment(account: number, appointment: Appointment, event: 'created' | 'changed' | 'cancelled'): void
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const digits = (value: string) => value.replace(/\D/g, '')
const safeEqual = (left: string, right: string) => {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}
const time = (minutes: number) =>
  String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
const dateLabel = (day: string) =>
  new Date(day + 'T00:00:00.000Z').toLocaleDateString('ru-RU', {
    day: 'numeric', month: 'long', weekday: 'long', timeZone: 'UTC',
  })
const startTimestamp = (appointment: Appointment) => moscowAppointmentTimestamp(appointment.day, appointment.start)

export function createTelegramClientService(
  db: InstanceType<typeof Database>,
  config: TelegramConfig,
  sendMessage: SendMessage,
  auditAction?: (event: string, detail?: string) => void,
  answerCallbackQuery?: AnswerCallbackQuery,
  featureEnabled: (account: number) => boolean = () => true,
  recordInteraction: typeof recordClientInteraction = recordClientInteraction,
  onAppointmentEvent?: (account:number,appointment:Appointment,event:'created'|'changed'|'cancelled')=>void,
  syncCrm?: AppointmentTransactionalHook,
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS telegram_client_link_tokens(
      token_hash TEXT PRIMARY KEY,
      account INTEGER NOT NULL,
      phone TEXT NOT NULL,
      appointment_id INTEGER NOT NULL,
      expires INTEGER NOT NULL,
      created INTEGER NOT NULL,
      used_at INTEGER,
      used_chat_id TEXT
    );
    CREATE INDEX IF NOT EXISTS telegram_client_link_tokens_expiry
      ON telegram_client_link_tokens(expires);
    CREATE TABLE IF NOT EXISTS telegram_client_links(
      account INTEGER NOT NULL,
      phone TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      username TEXT,
      first_name TEXT,
      consent_at INTEGER NOT NULL,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      PRIMARY KEY(account, phone),
      UNIQUE(account, chat_id)
    );
    CREATE INDEX IF NOT EXISTS telegram_client_links_chat
      ON telegram_client_links(chat_id);
    CREATE TABLE IF NOT EXISTS telegram_notification_outbox(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event TEXT NOT NULL,
      account INTEGER NOT NULL,
      appointment_id INTEGER NOT NULL,
      phone TEXT NOT NULL,
      payload TEXT NOT NULL,
      due_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL,
      dedupe_key TEXT NOT NULL UNIQUE
    );
    CREATE INDEX IF NOT EXISTS telegram_notification_outbox_due
      ON telegram_notification_outbox(due_at,next_attempt,id);
    CREATE TABLE IF NOT EXISTS telegram_notification_settings(
      account INTEGER PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      confirmations INTEGER NOT NULL DEFAULT 1,
      reminders_24h INTEGER NOT NULL DEFAULT 1,
      reminders_2h INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS telegram_team_link_tokens(
      token_hash TEXT PRIMARY KEY, account INTEGER NOT NULL, role TEXT NOT NULL,
      staff_id INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL, created INTEGER NOT NULL,
      used_at INTEGER, used_chat_id TEXT
    );
    CREATE INDEX IF NOT EXISTS telegram_team_link_tokens_expiry ON telegram_team_link_tokens(expires);
    CREATE TABLE IF NOT EXISTS telegram_team_links(
      account INTEGER NOT NULL, role TEXT NOT NULL, staff_id INTEGER NOT NULL DEFAULT 0,
      chat_id TEXT NOT NULL, username TEXT, first_name TEXT, consent_at INTEGER NOT NULL,
      created INTEGER NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY(account,role,staff_id), UNIQUE(account,chat_id)
    );
    CREATE INDEX IF NOT EXISTS telegram_team_links_chat ON telegram_team_links(chat_id);
    CREATE TABLE IF NOT EXISTS telegram_team_notification_settings(
      account INTEGER NOT NULL, role TEXT NOT NULL, staff_id INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(account,role,staff_id)
    );
    CREATE TABLE IF NOT EXISTS telegram_team_notification_outbox(
      id INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL, account INTEGER NOT NULL,
      role TEXT NOT NULL, staff_id INTEGER NOT NULL DEFAULT 0, appointment_id INTEGER NOT NULL,
      payload TEXT NOT NULL, due_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, dedupe_key TEXT NOT NULL UNIQUE
    );
    CREATE INDEX IF NOT EXISTS telegram_team_notification_due
      ON telegram_team_notification_outbox(due_at,next_attempt,id);
    CREATE TABLE IF NOT EXISTS telegram_pending_actions(
      token_hash TEXT PRIMARY KEY, chat_id TEXT NOT NULL, account INTEGER NOT NULL,
      appointment_id INTEGER NOT NULL, action TEXT NOT NULL, payload TEXT NOT NULL,
      expected_hash TEXT NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS telegram_pending_actions_expiry ON telegram_pending_actions(expires);
  `)
  for (const table of ['telegram_notification_outbox', 'telegram_team_notification_outbox']) {
    const columns = db.prepare('PRAGMA table_info(' + table + ')').all() as Array<{ name: string }>
    if (!columns.some(column => column.name === 'delivery_state')) {
      db.exec("ALTER TABLE " + table + " ADD COLUMN delivery_state TEXT NOT NULL DEFAULT 'ready'")
    }
    if (!columns.some(column => column.name === 'processing_until')) {
      db.exec('ALTER TABLE ' + table + ' ADD COLUMN processing_until INTEGER NOT NULL DEFAULT 0')
    }
  }
  const pendingColumns = db.prepare('PRAGMA table_info(telegram_pending_actions)').all() as Array<{ name: string }>
  if (!pendingColumns.some(column => column.name === 'expected_version')) db.exec('ALTER TABLE telegram_pending_actions ADD COLUMN expected_version INTEGER NOT NULL DEFAULT 1')
  const appointmentService = new AppointmentService(db)

  db.exec(`
    CREATE TABLE IF NOT EXISTS telegram_event_logs(
      id INTEGER PRIMARY KEY AUTOINCREMENT, category TEXT NOT NULL, event TEXT NOT NULL,
      status TEXT NOT NULL, message TEXT, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS telegram_event_logs_created ON telegram_event_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS telegram_event_logs_category ON telegram_event_logs(category,created_at DESC);
    CREATE TABLE IF NOT EXISTS telegram_incoming_updates(
      update_id INTEGER PRIMARY KEY,
      payload TEXT NOT NULL,
      received_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt INTEGER NOT NULL DEFAULT 0,
      last_error TEXT
    );
    CREATE INDEX IF NOT EXISTS telegram_incoming_updates_due ON telegram_incoming_updates(next_attempt,received_at);
  `)

  function logEvent(category: string, event: string, status: string, message: string | null = null, now = Date.now()) {
    const safeCategory = ['incoming','outgoing','webhook','link','action'].includes(category) ? category : 'system'
    const safeStatus = ['received','success','error','expired','reused','attempt'].includes(status) ? status : 'received'
    const safeEvent = event.replace(/[^a-z0-9_:-]/gi, '').slice(0, 64) || 'event'
    const safeMessage = message ? message.replace(/[\r\n\t]/g, ' ').slice(0, 240) : null
    db.prepare('INSERT INTO telegram_event_logs(category,event,status,message,created_at) VALUES(?,?,?,?,?)').run(safeCategory,safeEvent,safeStatus,safeMessage,now)
    db.prepare('DELETE FROM telegram_event_logs WHERE created_at<? OR id NOT IN (SELECT id FROM telegram_event_logs ORDER BY id DESC LIMIT 5000)').run(now - 30 * 24 * 60 * 60_000)
  }

  async function trackedSendMessage(chatId: number, messageText: string, event = 'bot_reply', replyMarkup?: TelegramReplyMarkup) {
    logEvent('outgoing', event, 'attempt', 'Вызов Telegram Bot API sendMessage')
    const startedAt = Date.now()
    try {
      await sendMessage(chatId, messageText, replyMarkup)
      logEvent('outgoing', event, 'success', `Telegram принял сообщение; ${Date.now() - startedAt} мс`)
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Telegram send failed'
      logEvent('outgoing', event, 'error', reason)
      throw error
    }
  }

  let draining = false
  let teamDraining = false
  let incomingDraining = false

  // A SQLite lease prevents two application instances from sending the same
  // Telegram outbox row concurrently. Expired leases are reclaimed after a crash.
  function claimOutboxRow(table: 'telegram_notification_outbox' | 'telegram_team_notification_outbox', now: number) {
    return db.transaction(() => {
      // Only a claim that never reached the network boundary may be reclaimed.
      const expired = db.prepare("UPDATE " + table + " SET delivery_state='unknown',processing_until=0 WHERE delivery_state='sending' AND processing_until<=?").run(now)
      if (expired.changes) logEvent('outgoing','send_interrupted','error',String(expired.changes)+' отправок без подтверждения',now)
      const row = db.prepare('SELECT * FROM ' + table +
        " WHERE delivery_state='ready' AND due_at<=? AND next_attempt<=? AND processing_until<=? ORDER BY due_at,id LIMIT 1")
        .get(now, now, now) as { id: number } | undefined
      if (!row) return undefined
      const claimed = db.prepare('UPDATE ' + table + ' SET processing_until=? WHERE id=? AND processing_until<=?')
        .run(now + 5 * 60_000, row.id, now)
      if (!claimed.changes) return undefined
      return db.prepare('SELECT * FROM ' + table + ' WHERE id=?').get(row.id) as Record<string, unknown> | undefined
    }).immediate()
  }

  type OutboundRow = { id: number; processing_until: number; attempts: number }
  type OutboundTable = 'telegram_notification_outbox' | 'telegram_team_notification_outbox'
  async function sendClaimed(table: OutboundTable, row: OutboundRow, now: number, send: () => Promise<void>) {
    const claimed = db.prepare("UPDATE " + table + " SET delivery_state='sending' WHERE id=? AND processing_until=? AND delivery_state='ready'")
      .run(row.id,row.processing_until)
    if (!claimed.changes) return 'busy' as const
    try {
      await send()
    } catch (error) {
      const status = (error as { httpStatus?: number } | null)?.httpStatus
      const attempts = row.attempts + 1
      const retry = status === 429 && attempts < 8
      const state = retry ? 'ready' : status && status >= 400 && status < 500 && status !== 408 ? 'failed' : 'unknown'
      const next = retry ? now + Math.min(6*60*60_000,30_000*2**(attempts-1)) : 0
      db.prepare("UPDATE " + table + " SET delivery_state=?,attempts=?,next_attempt=?,processing_until=0 WHERE id=? AND processing_until=? AND delivery_state='sending'")
        .run(state,attempts,next,row.id,row.processing_until)
      if (!retry) logEvent('outgoing','send_'+state,'error','Задание № '+row.id,now)
      return retry ? 'retry' as const : state === 'failed' ? 'failed' as const : 'unknown' as const
    }
    // Finalize before writing CRM history so a local logging failure cannot replay the send.
    db.prepare("DELETE FROM " + table + " WHERE id=? AND processing_until=? AND delivery_state='sending'").run(row.id,row.processing_until)
    return 'sent' as const
  }

  function teamIdentity(role: 'owner' | 'staff', staff?: number) {
    return role === 'owner' ? 0 : Number(staff)
  }

  function issueTeamLink(account: number, role: 'owner' | 'staff', staff = 0, now = Date.now()) {
    if (!featureEnabled(account)) return null;
    if (!config.enabled || !config.token || !config.webhookSecret || !config.username ||
        !Number.isSafeInteger(account) || account <= 0 ||
        (role === 'staff' && (!Number.isSafeInteger(staff) || staff <= 0))) return null
    const staffId = teamIdentity(role, staff)
    const token = randomBytes(32).toString('base64url')
    const expiresAt = now + 15 * 60_000
    db.transaction(() => {
      db.prepare('DELETE FROM telegram_team_link_tokens WHERE account=? AND role=? AND staff_id=? AND used_at IS NULL')
        .run(account, role, staffId)
      db.prepare('INSERT INTO telegram_team_link_tokens(token_hash,account,role,staff_id,expires,created) VALUES(?,?,?,?,?,?)')
        .run(hash(token), account, role, staffId, expiresAt, now)
    }).immediate()
    logEvent('link', 'team_link_issued', 'success')
    return { url: 'https://t.me/' + config.username + '?start=' + token, expiresAt }
  }

  function getTeamSettings(account: number, role: 'owner' | 'staff', staff = 0) {
    const staffId = teamIdentity(role, staff)
    const row = db.prepare('SELECT enabled FROM telegram_team_notification_settings WHERE account=? AND role=? AND staff_id=?')
      .get(account, role, staffId) as { enabled: number } | undefined
    const linked = !!db.prepare('SELECT 1 FROM telegram_team_links WHERE account=? AND role=? AND staff_id=?')
      .get(account, role, staffId)
    return { enabled: row ? !!row.enabled : true, linked, configured: !!config.enabled && !!config.token && !!config.username && !!config.webhookSecret, role }
  }

  function saveTeamSettings(account: number, role: 'owner' | 'staff', staff: number | undefined, enabled: boolean) {
    if (!featureEnabled(account)) return getTeamSettings(account, role, staff);
    const staffId = teamIdentity(role, staff)
    db.prepare(`INSERT INTO telegram_team_notification_settings(account,role,staff_id,enabled)
      VALUES(?,?,?,?) ON CONFLICT(account,role,staff_id) DO UPDATE SET enabled=excluded.enabled`)
      .run(account, role, staffId, +enabled)
    if (!enabled) db.prepare('DELETE FROM telegram_team_notification_outbox WHERE account=? AND role=? AND staff_id=?')
      .run(account, role, staffId)
    return getTeamSettings(account, role, staff)
  }

  function teamAppointmentText(account: number, appointment: Appointment, event: 'created' | 'changed' | 'cancelled') {
    const owner = db.prepare('SELECT company FROM owners WHERE id=?').get(account) as { company: string } | undefined
    const catalog = db.prepare('SELECT items FROM catalogs WHERE account=?').get(account) as { items: string } | undefined
    const member = db.prepare('SELECT profile FROM members WHERE account=? AND id=?').get(account, appointment.staff) as { profile: string } | undefined
    let serviceName = 'Услуга', staffName = 'Специалист'
    try { serviceName = JSON.parse(catalog?.items || '[]')[appointment.service]?.name || serviceName } catch {}
    try { staffName = JSON.parse(member?.profile || '{}').name || staffName } catch {}
    const title = event === 'created' ? 'Новая запись' : event === 'changed' ? 'Запись изменена' : 'Запись отменена'
    return [
      title, 'Организация: ' + (owner?.company || 'SlotGo'),
      'Клиент: ' + appointment.name, 'Телефон: ' + appointment.phone,
      'Дата: ' + dateLabel(appointment.day), 'Время: ' + time(appointment.start) + ' (МСК)',
      'Услуга: ' + serviceName, 'Сотрудник: ' + staffName,
      ...(appointment.branch !== undefined ? ['Филиал № ' + (appointment.branch + 1)] : []),
    ].join('\n')
  }

  function notifyTeamAppointment(account: number, appointment: Appointment, event: 'created' | 'changed' | 'cancelled', now = Date.now()) {
    if (!featureEnabled(account)) return;
    for (const [role, staffId] of [['owner', 0], ['staff', appointment.staff]] as const) {
      const preference = db.prepare('SELECT enabled FROM telegram_team_notification_settings WHERE account=? AND role=? AND staff_id=?')
        .get(account, role, staffId) as { enabled: number } | undefined
      const enabled = preference ? !!preference.enabled : true
      const linked = db.prepare('SELECT 1 FROM telegram_team_links WHERE account=? AND role=? AND staff_id=?')
        .get(account, role, staffId)
      if (!enabled || !linked) continue
      const dedupeKey = [account, role, staffId, appointment.id, event, now].join(':')
      db.prepare(`INSERT OR IGNORE INTO telegram_team_notification_outbox
        (event,account,role,staff_id,appointment_id,payload,due_at,created,dedupe_key)
        VALUES(?,?,?,?,?,?,?,?,?)`)
        .run(event, account, role, staffId, appointment.id, JSON.stringify(appointment), now, now, dedupeKey)
    }
  }

  async function processTeamPending(now = Date.now()): Promise<'sent' | 'retry' | 'empty' | 'busy' | 'unknown' | 'failed'> {
    if (!config.enabled || !config.token) return 'empty'
    if (teamDraining) return 'busy'
    teamDraining = true
    try {
      const row = claimOutboxRow('telegram_team_notification_outbox', now) as {
          id: number; event: 'created' | 'changed' | 'cancelled'; account: number; role: 'owner' | 'staff';
          staff_id: number; appointment_id: number; payload: string; attempts: number; processing_until: number
        } | undefined
      if (!row) return 'empty'
      if (!featureEnabled(row.account)) { db.prepare('DELETE FROM telegram_team_notification_outbox WHERE id=? AND processing_until=?').run(row.id,row.processing_until); return 'sent' }
      const link = db.prepare('SELECT chat_id FROM telegram_team_links WHERE account=? AND role=? AND staff_id=?')
        .get(row.account, row.role, row.staff_id) as { chat_id: string } | undefined
      const preference = db.prepare('SELECT enabled FROM telegram_team_notification_settings WHERE account=? AND role=? AND staff_id=?')
        .get(row.account, row.role, row.staff_id) as { enabled: number } | undefined
      if (!link || preference?.enabled === 0) {
        db.prepare('DELETE FROM telegram_team_notification_outbox WHERE id=? AND processing_until=?').run(row.id,row.processing_until)
        return 'sent'
      }
      let appointment: Appointment
      try { appointment = JSON.parse(row.payload) as Appointment } catch {
        db.prepare('DELETE FROM telegram_team_notification_outbox WHERE id=? AND processing_until=?').run(row.id,row.processing_until)
        return 'sent'
      }
      if (row.event !== 'cancelled') {
        const current = db.prepare('SELECT details FROM appointments WHERE id=? AND account=?').get(row.appointment_id, row.account) as { details: string } | undefined
        let active: Appointment | null = null
        try { if (current) active = { ...JSON.parse(current.details), id: row.appointment_id } as Appointment } catch {}
        if (!active || active.day !== appointment.day || active.start !== appointment.start ||
            active.service !== appointment.service || active.staff !== appointment.staff ||
            active.branch !== appointment.branch || active.name !== appointment.name ||
            digits(active.phone) !== digits(appointment.phone)) {
          db.prepare('DELETE FROM telegram_team_notification_outbox WHERE id=? AND processing_until=?').run(row.id,row.processing_until)
          return 'sent'
        }
      }
      const text = teamAppointmentText(row.account, appointment, row.event)
      return await sendClaimed('telegram_team_notification_outbox',row,now,() =>
        trackedSendMessage(Number(link.chat_id),text,'team_' + row.event))
    } finally { teamDraining = false }
  }

  function enqueueIncoming(update: TelegramUpdate, now = Date.now()) {
    if (!Number.isSafeInteger(update.update_id) || update.update_id! < 0) {
      throw new Error('Telegram update_id is missing or invalid')
    }
    const result = db.prepare(`INSERT OR IGNORE INTO telegram_incoming_updates
      (update_id,payload,received_at,next_attempt) VALUES(?,?,?,?)`)
      .run(update.update_id!, JSON.stringify(update), now, now)
    if (result.changes > 0) logEvent('webhook', 'update_queued', 'success', `Обновление ${update.update_id} сохранено в SQLite`)
    else logEvent('webhook', 'update_duplicate', 'reused', `Повтор update_id ${update.update_id} проигнорирован`)
    return result.changes > 0
  }

  async function processIncoming(now = Date.now()): Promise<'processed' | 'retry' | 'empty' | 'busy'> {
    if (incomingDraining) return 'busy'
    incomingDraining = true
    try {
      const row = db.prepare(`SELECT update_id,payload,attempts FROM telegram_incoming_updates
        WHERE next_attempt<=? ORDER BY received_at,update_id LIMIT 1`).get(now) as
        { update_id: number; payload: string; attempts: number } | undefined
      if (!row) return 'empty'
      try {
        await handleUpdate(JSON.parse(row.payload) as TelegramUpdate)
        db.prepare('DELETE FROM telegram_incoming_updates WHERE update_id=?').run(row.update_id)
        logEvent('webhook', 'update_processed', 'success', `Обновление ${row.update_id} обработано`)
        return 'processed'
      } catch (error) {
        const attempts = row.attempts + 1
        const delay = Math.min(6 * 60 * 60_000, 5_000 * 2 ** Math.min(attempts - 1, 10))
        const message = error instanceof Error ? error.message : 'Telegram update processing failed'
        db.prepare('UPDATE telegram_incoming_updates SET attempts=?,next_attempt=?,last_error=? WHERE update_id=?')
          .run(attempts, now + delay, message.slice(0, 240), row.update_id)
        logEvent('webhook', 'update_processing_retry', 'error', message)
        return 'retry'
      }
    } finally {
      incomingDraining = false
    }
  }

  async function drainIncoming() {
    for (;;) {
      const result = await processIncoming()
      if (result !== 'processed') return result
    }
  }

  function issueLink(account: number, phone: string, appointmentId: number, now = Date.now()) {
    if (!featureEnabled(account)) return null;
    if (!config.enabled || !config.token || !config.webhookSecret || !config.username || !/^[A-Za-z0-9_]{5,32}$/.test(config.username) || !readSettings(account).enabled) return null
    if (!Number.isSafeInteger(account) || account <= 0 ||
        !Number.isSafeInteger(appointmentId) || appointmentId <= 0 ||
        !/^\+?[0-9 ()-]{10,22}$/.test(phone) ||
        !/^\d{10,15}$/.test(digits(phone))) return null

    const token = randomBytes(32).toString('base64url')
    const expires = now + 15 * 60_000
    db.transaction(() => {
      db.prepare('DELETE FROM telegram_client_link_tokens WHERE account=? AND phone=? AND used_at IS NULL')
        .run(account, phone)
      db.prepare(`INSERT INTO telegram_client_link_tokens
        (token_hash,account,phone,appointment_id,expires,created)
        VALUES(?,?,?,?,?,?)`).run(hash(token), account, phone, appointmentId, expires, now)
    }).immediate()
    logEvent('link', 'link_issued', 'success')
    return { url: 'https://t.me/' + config.username + '?start=' + token, expiresAt: expires }
  }

  function readSettings(account: number) {
    const row = db.prepare('SELECT enabled,confirmations,reminders_24h,reminders_2h FROM telegram_notification_settings WHERE account=?')
      .get(account) as { enabled: number; confirmations: number; reminders_24h: number; reminders_2h: number } | undefined
    return {
      enabled: row ? !!row.enabled : true,
      confirmations: row ? !!row.confirmations : true,
      reminders24h: row ? !!row.reminders_24h : true,
      reminders2h: row ? !!row.reminders_2h : true,
      configured: !!config.enabled && !!config.token && !!config.username && !!config.webhookSecret,
    }
  }

  function saveSettings(account: number, input: { enabled: boolean; confirmations: boolean; reminders24h: boolean; reminders2h: boolean }) {
    if (!featureEnabled(account)) return readSettings(account);
    db.prepare(`INSERT INTO telegram_notification_settings(account,enabled,confirmations,reminders_24h,reminders_2h)
      VALUES(?,?,?,?,?) ON CONFLICT(account) DO UPDATE SET
      enabled=excluded.enabled,confirmations=excluded.confirmations,
      reminders_24h=excluded.reminders_24h,reminders_2h=excluded.reminders_2h`)
      .run(account, +input.enabled, +input.confirmations, +input.reminders24h, +input.reminders2h)
    if (!input.enabled) {
      db.prepare('DELETE FROM telegram_notification_outbox WHERE account=?').run(account)
    } else {
      if (!input.confirmations) db.prepare("DELETE FROM telegram_notification_outbox WHERE account=? AND event IN ('created','changed','cancelled')").run(account)
      if (!input.reminders24h) db.prepare("DELETE FROM telegram_notification_outbox WHERE account=? AND event='reminder_24h'").run(account)
      if (!input.reminders2h) db.prepare("DELETE FROM telegram_notification_outbox WHERE account=? AND event='reminder_2h'").run(account)
      const rows = db.prepare('SELECT id,details FROM appointments WHERE account=?').all(account) as { id: number; details: string }[]
      for (const row of rows) {
        try {
          const appointment = { ...JSON.parse(row.details), id: row.id } as Appointment
          if (linkedClient(account, appointment.phone) && startTimestamp(appointment) > Date.now()) scheduleReminders(account, appointment)
        } catch {}
      }
    }
    return readSettings(account)
  }

  function linkedClient(account: number, phone: string) {
    const rows = db.prepare('SELECT phone,chat_id FROM telegram_client_links WHERE account=?').all(account) as {
      phone: string; chat_id: string
    }[]
    return rows.find(row => digits(row.phone) === digits(phone))
  }

  function appointmentText(account: number, appointment: Appointment, event: TelegramEvent) {
    const owner = db.prepare('SELECT company FROM owners WHERE id=?').get(account) as { company: string } | undefined
    const catalog = db.prepare('SELECT items FROM catalogs WHERE account=?').get(account) as { items: string } | undefined
    const member = db.prepare('SELECT profile FROM members WHERE account=? AND id=?').get(account, appointment.staff) as { profile: string } | undefined
    let serviceName = 'Услуга'
    let staffName = 'Специалист'
    try { serviceName = JSON.parse(catalog?.items || '[]')[appointment.service]?.name || serviceName } catch {}
    try { staffName = JSON.parse(member?.profile || '{}').name || staffName } catch {}
    const titles: Record<TelegramEvent, string> = {
      created: 'Запись подтверждена',
      changed: 'Запись изменена',
      cancelled: 'Запись отменена',
      reminder_24h: 'Напоминание: до записи 24 часа',
      reminder_2h: 'Напоминание: до записи 2 часа',
    }
    const lines = [
      titles[event],
      'Организация: ' + (owner?.company || 'SlotGo'),
      'Дата: ' + dateLabel(appointment.day),
      'Время: ' + time(appointment.start) + ' (МСК)',
      'Услуга: ' + serviceName,
      'Специалист: ' + staffName,
    ]
    if (appointment.branch !== undefined) lines.push('Филиал № ' + (appointment.branch + 1))
    if (event === 'reminder_24h' || event === 'reminder_2h') lines.push('Если планы изменились, свяжитесь с организацией для переноса или отмены.')
    const fallback=lines.join('\n')
    const templateEvent = event === 'created' ? 'booking_created' : event === 'changed' ? 'booking_changed' : event === 'cancelled' ? 'booking_cancelled' : event === 'reminder_24h' ? 'reminder_24h' : 'reminder_2h'
    const template=getMessageTemplate(account,templateEvent,'telegram',{
      client_name:appointment.name,service_name:serviceName,employee_name:staffName,
      booking_date:dateLabel(appointment.day),booking_time:time(appointment.start)+' (МСК)',
      company_name:owner?.company||'SlotGo',branch_name:appointment.branch===undefined?'':('Филиал № '+(appointment.branch+1)),
    })
    return template?.body || fallback
  }

  function enqueue(event: TelegramEvent, account: number, appointment: Appointment, dueAt: number, dedupeKey: string, now = Date.now()) {
    db.prepare(`INSERT OR IGNORE INTO telegram_notification_outbox
      (event,account,appointment_id,phone,payload,due_at,created,dedupe_key)
      VALUES(?,?,?,?,?,?,?,?)`).run(event, account, appointment.id, appointment.phone, JSON.stringify(appointment), dueAt, now, dedupeKey)
  }

  function scheduleReminders(account: number, appointment: Appointment, _now = Date.now()) {
    // Legacy provider jobs are removed; future occurrences now live in appointment_reminder_jobs.
    db.prepare("DELETE FROM telegram_notification_outbox WHERE account=? AND appointment_id=? AND event LIKE 'reminder_%'")
      .run(account, appointment.id)
  }

  function queueReminder(account: number, appointment: Appointment, kind: 'reminder24h' | 'reminder2h', now = Date.now(), version?: number) {
    if (!featureEnabled(account)) return false
    const preferences = readSettings(account)
    const event: TelegramEvent = kind === 'reminder24h' ? 'reminder_24h' : 'reminder_2h'
    if (!preferences.enabled || (kind === 'reminder24h' ? !preferences.reminders24h : !preferences.reminders2h) ||
        !linkedClient(account, appointment.phone)) return false
    const begins = startTimestamp(appointment)
    enqueue(event, account, appointment, now, appointment.id + ':' + event + ':' + begins + (version===undefined?'':':v'+version), now)
    return true
  }

  function syncAppointmentReminders(account: number, appointment: Appointment, event: 'created' | 'changed' | 'cancelled', now = Date.now()) {
    if (!featureEnabled(account)) return
    if (event === 'cancelled') {
      db.prepare("DELETE FROM telegram_notification_outbox WHERE account=? AND appointment_id=? AND event LIKE 'reminder_%'")
        .run(account, appointment.id)
    } else {
      scheduleReminders(account, appointment, now)
    }
  }

  function notifyAppointment(account: number, appointment: Appointment, event: 'created' | 'changed' | 'cancelled', now = Date.now()) {
    if (!featureEnabled(account)) return
    syncAppointmentReminders(account, appointment, event, now)
    const preferences = readSettings(account)
    if (!preferences.enabled || !preferences.confirmations || !linkedClient(account, appointment.phone)) return
    enqueue(event, account, appointment, now, appointment.id + ':' + event + ':' + now, now)
  }

  function moscowDay(now: number) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now))
    const part = (type: string) => parts.find(item => item.type === type)?.value || ''
    return part('year') + '-' + part('month') + '-' + part('day')
  }

  function commandAppointmentText(account: number, appointment: Appointment, role: 'owner' | 'staff') {
    const catalog = db.prepare('SELECT items FROM catalogs WHERE account=?').get(account) as { items: string } | undefined
    const member = db.prepare('SELECT profile FROM members WHERE account=? AND id=?').get(account, appointment.staff) as { profile: string } | undefined
    let serviceName = 'Услуга', staffName = 'Специалист'
    try { serviceName = JSON.parse(catalog?.items || '[]')[appointment.service]?.name || serviceName } catch {}
    try { staffName = JSON.parse(member?.profile || '{}').name || staffName } catch {}
    return [time(appointment.start) + ' — ' + serviceName, 'Клиент: ' + appointment.name,
      ...(role === 'owner' ? ['Телефон: ' + appointment.phone] : []), 'Сотрудник: ' + staffName,
      ...(appointment.branch !== undefined ? ['Филиал № ' + (appointment.branch + 1)] : [])].join('\n')
  }

  async function sendTeamDay(chatId: number, role: 'owner' | 'staff', account: number, staffId: number, day: string, now: number) {
    const rows = db.prepare('SELECT id,details FROM appointments WHERE account=?').all(account) as { id: number; details: string }[]
    const appointments: Appointment[] = []
    for (const row of rows) {
      try {
        const item = { ...JSON.parse(row.details), id: row.id } as Appointment
        if (item.day === day && (role === 'owner' || item.staff === staffId)) appointments.push(item)
      } catch {}
    }
    appointments.sort((a, b) => a.start - b.start || a.id - b.id)
    const label = day === moscowDay(now) ? 'сегодня' : 'завтра'
    if (!appointments.length) { await trackedSendMessage(chatId, 'На ' + label + ' записей нет.', 'team_schedule'); return }
    const company = (db.prepare('SELECT company FROM owners WHERE id=?').get(account) as { company: string } | undefined)?.company || 'SlotGo'
    const lines = appointments.slice(0, 20).map((item, index) => (index + 1) + ') №' + item.id + '\n' + commandAppointmentText(account, item, role))
    const more = appointments.length > 20 ? '\n\nПоказаны первые 20 из ' + appointments.length + ' записей.' : ''
    const keyboard = appointments.slice(0, 20).map(item => [
      { text: '✖ Отменить №' + item.id, callback_data: 'cancel:' + item.id },
      { text: '↔ Перенести №' + item.id, callback_data: 'move:' + item.id },
    ])
    await trackedSendMessage(chatId, company + ' — ' + label + ' (' + dateLabel(day) + ')\n\n' + lines.join('\n\n') + more,
      'team_schedule', { inline_keyboard: [...keyboard, [{ text: '🏠 Главное меню', callback_data: 'menu:menu' }]] })
  }

  async function sendTeamWeek(chatId: number, role: 'owner' | 'staff', account: number, staffId: number, now: number) {
    const today = moscowDay(now)
    const [year, month, date] = today.split('-').map(Number)
    const days = Array.from({ length: 7 }, (_, index) =>
      new Date(Date.UTC(year, month - 1, date + index)).toISOString().slice(0, 10))
    const rows = db.prepare('SELECT id,details FROM appointments WHERE account=?').all(account) as { id: number; details: string }[]
    const grouped = new Map<string, Appointment[]>(days.map(day => [day, []]))
    for (const row of rows) {
      try {
        const item = { ...JSON.parse(row.details), id: row.id } as Appointment
        if (grouped.has(item.day) && (role === 'owner' || item.staff === staffId)) grouped.get(item.day)!.push(item)
      } catch {}
    }
    const total = Array.from(grouped.values()).reduce((sum, items) => sum + items.length, 0)
    const company = (db.prepare('SELECT company FROM owners WHERE id=?').get(account) as { company: string } | undefined)?.company || 'SlotGo'
    if (!total) {
      await trackedSendMessage(chatId, company + ' — на ближайшие 7 дней записей нет.', 'team_week')
      return
    }
    const sections: string[] = []
    let shown = 0
    for (const day of days) {
      const items = grouped.get(day)!.sort((a, b) => a.start - b.start || a.id - b.id)
      if (!items.length) continue
      sections.push(dateLabel(day) + ' · ' + items.length + ' ' + (items.length === 1 ? 'запись' : items.length < 5 ? 'записи' : 'записей'))
      for (const item of items) {
        if (shown >= 35) break
        sections.push('№' + item.id + ' · ' + time(item.start) + ' — ' + commandAppointmentText(account, item, role).replace(/\n/g, ' · '))
        shown++
      }
      if (shown >= 35) break
    }
    const more = total > shown ? '\nПоказаны первые ' + shown + ' из ' + total + ' записей.' : ''
    const header = company + ' — расписание на 7 дней (' + total + ' записей)'
    const messages: string[] = []
    let current = header
    for (const line of [...sections, more].filter(Boolean)) {
      if (current.length + line.length + 1 > 3500 && current !== header) {
        messages.push(current)
        current = header + ' (продолжение)'
      }
      current += '\n' + line
    }
    if (current) messages.push(current)
    for (const message of messages) await trackedSendMessage(chatId, message, 'team_week')
  }

  async function sendTeamStats(chatId: number, role: 'owner' | 'staff', account: number, staffId: number, now: number) {
    const today = moscowDay(now)
    const monthStart = today.slice(0, 7) + '-01'
    const catalogRow = db.prepare('SELECT items FROM catalogs WHERE account=?').get(account) as { items: string } | undefined
    let catalog: Array<{ name?: string; minutes?: number; price?: number }> = []
    try { catalog = JSON.parse(catalogRow?.items || '[]') } catch {}
    const rows = db.prepare('SELECT id,details FROM appointments WHERE account=?').all(account) as { id: number; details: string }[]
    let count = 0, minutes = 0, amount = 0
    const services = new Map<string, { count: number; amount: number }>()
    const days = new Map<string, number>()
    for (const row of rows) {
      try {
        const appointment = JSON.parse(row.details) as Appointment
        if (appointment.day < monthStart || appointment.day > today || (role === 'staff' && appointment.staff !== staffId)) continue
        const service = catalog[appointment.service]
        if (!service) continue
        count++
        minutes += Number(service.minutes) || 0
        amount += Number(service.price) || 0
        const name = service.name || 'Услуга'
        const summary = services.get(name) || { count: 0, amount: 0 }
        summary.count++; summary.amount += Number(service.price) || 0; services.set(name, summary)
        days.set(appointment.day, (days.get(appointment.day) || 0) + 1)
      } catch {}
    }
    const company = (db.prepare('SELECT company FROM owners WHERE id=?').get(account) as { company: string } | undefined)?.company || 'SlotGo'
    const top = Array.from(services.entries()).sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0], 'ru')).slice(0, 3)
    const lastDays = Array.from(days.entries()).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 7).reverse()
    const money = (value: number) => value.toLocaleString('ru-RU') + ' ₽'
    const lines = [
      company + ' — статистика с начала месяца (' + monthStart + ' — ' + today + ')',
      'Записей: ' + count,
      'Занято: ' + Math.floor(minutes / 60) + ' ч ' + (minutes % 60) + ' мин',
      'Сумма услуг: ' + money(amount),
      '',
      'Популярные услуги:',
      ...(top.length ? top.map(([name, value]) => '• ' + name + ' — ' + value.count + ' (' + money(value.amount) + ')') : ['• Пока нет записей']),
      '',
      'Записи по дням:',
      ...(lastDays.length ? lastDays.map(([day, total]) => '• ' + dateLabel(day) + ' — ' + total) : ['• Нет данных'])
    ]
    await trackedSendMessage(chatId, lines.join('\n'), 'team_stats')
  }

  async function sendMainMenu(chatId: number) {
    const teamLinks = db.prepare('SELECT role FROM telegram_team_links WHERE chat_id=?').all(String(chatId)) as { role: 'owner' | 'staff' }[]
    const clientLinks = db.prepare('SELECT account FROM telegram_client_links WHERE chat_id=?').all(String(chatId)) as { account: number }[]
    const rows: TelegramReplyMarkup['inline_keyboard'] = []
    if (teamLinks.length) {
      rows.push([{ text: '📅 Сегодня', callback_data: 'menu:today' }, { text: 'Завтра', callback_data: 'menu:tomorrow' }])
      rows.push([{ text: '🗓 Неделя', callback_data: 'menu:week' }, { text: '📊 Статистика', callback_data: 'menu:stats' }])
    }
    if (clientLinks.length) rows.push([{ text: '👤 Мои записи', callback_data: 'menu:next' }])
    rows.push([{ text: '✍️ Онлайн-запись', callback_data: 'menu:book' }])
    rows.push([{ text: 'ℹ️ Помощь', callback_data: 'menu:help' }, { text: '⚙️ Отключить', callback_data: 'menu:stop' }])
    const audience = teamLinks.length && clientLinks.length ? 'Команда и клиент'
      : teamLinks.length ? (teamLinks.some(link => link.role === 'owner') ? 'Кабинет владельца' : 'Кабинет сотрудника')
      : clientLinks.length ? 'Личный кабинет клиента' : 'Быстрый доступ'
    const intro = [
      '🟣 SLOTGO',
      audience,
      '',
      teamLinks.length ? 'Управляйте расписанием и смотрите статистику.' : '',
      clientLinks.length ? 'Просматривайте свои записи и управляйте бронированием.' : '',
      !teamLinks.length && !clientLinks.length ? 'Подключите Telegram в личном кабинете SlotGo или откройте онлайн-запись организации.' : '',
      '',
      'Выберите нужный раздел:'
    ].filter(Boolean).join('\n')
    await trackedSendMessage(chatId, intro, 'main_menu', { inline_keyboard: rows })
  }

  async function sendClientNext(chatId: number, now: number) {
    const links = db.prepare('SELECT account,phone FROM telegram_client_links WHERE chat_id=?').all(String(chatId)) as { account: number; phone: string }[]
    if (!links.length) { await trackedSendMessage(chatId, 'Telegram ещё не подключён к вашим записям. Откройте ссылку подключения из SlotGo и нажмите Start.', 'client_next'); return }
    const today = moscowDay(now)
    const results: Array<{ account: number; appointment: Appointment }> = []
    for (const link of links) {
      const rows = db.prepare('SELECT id,details FROM appointments WHERE account=?').all(link.account) as { id: number; details: string }[]
      for (const row of rows) {
        try {
          const item = { ...JSON.parse(row.details), id: row.id } as Appointment
          if (item.day >= today && startTimestamp(item) > now && digits(item.phone) === digits(link.phone)) results.push({ account: link.account, appointment: item })
        } catch {}
      }
    }
    results.sort((a, b) => a.appointment.day.localeCompare(b.appointment.day) || a.appointment.start - b.appointment.start)
    if (!results.length) { await trackedSendMessage(chatId, 'У вас пока нет предстоящих записей.', 'client_next'); return }
    const lines = results.slice(0, 5).map(({ account, appointment }) => {
      const company = (db.prepare('SELECT company FROM owners WHERE id=?').get(account) as { company: string } | undefined)?.company || 'SlotGo'
      const catalog = db.prepare('SELECT items FROM catalogs WHERE account=?').get(account) as { items: string } | undefined
      let serviceName = 'Услуга'
      try { serviceName = JSON.parse(catalog?.items || '[]')[appointment.service]?.name || serviceName } catch {}
      return company + '\n№' + appointment.id + ' · ' + dateLabel(appointment.day) + ', ' + time(appointment.start) + ' (МСК)\n' + serviceName
    })
    const keyboard = results.slice(0, 5).flatMap(({ appointment }) => [[
      { text: '✖ Отменить №' + appointment.id, callback_data: 'cancel:' + appointment.id },
      { text: '↔ Перенести №' + appointment.id, callback_data: 'move:' + appointment.id },
    ]])
    await trackedSendMessage(chatId, '📋 ВАШИ БЛИЖАЙШИЕ ЗАПИСИ\n\n' + lines.join('\n\n') + '\n\nВыберите действие под нужной записью:', 'client_next',
      keyboard.length ? { inline_keyboard: keyboard } : undefined)
  }

  function authorizedAppointment(chatId: number, appointmentId: number) {
    const row = db.prepare('SELECT account,details FROM appointments WHERE id=?').get(appointmentId) as { account: number; details: string } | undefined
    if (!row) return null
    let appointment: Appointment
    try { appointment = { ...JSON.parse(row.details), id: appointmentId } as Appointment } catch { return null }
    const team = db.prepare('SELECT role,staff_id FROM telegram_team_links WHERE account=? AND chat_id=?').all(row.account, String(chatId)) as { role: 'owner' | 'staff'; staff_id: number }[]
    const teamActor = team.find(link => link.role === 'owner' || (link.role === 'staff' && link.staff_id === appointment.staff))
    if (teamActor) return { account: row.account, appointment, actor: teamActor.role as 'owner' | 'staff' }
    const client = db.prepare('SELECT phone FROM telegram_client_links WHERE account=? AND chat_id=?').get(row.account, String(chatId)) as { phone: string } | undefined
    if (client && digits(client.phone) === digits(appointment.phone)) return { account: row.account, appointment, actor: 'client' as const }
    return null
  }

  function validateMove(account: number, appointment: Appointment, day: string, start: number, now: number) {
    const today = moscowDay(now)
    const parsedDay = new Date(day + 'T00:00:00Z')
    if (day.length !== 10 || day[4] !== '-' || day[7] !== '-' || !Number.isFinite(parsedDay.getTime()) ||
        parsedDay.toISOString().slice(0, 10) !== day ||
        day > new Date(Date.parse(today + 'T00:00:00Z') + 90 * 86400000).toISOString().slice(0, 10)) return false
    const catalogRow = db.prepare('SELECT items FROM catalogs WHERE account=?').get(account) as { items: string } | undefined
    const memberRow = db.prepare('SELECT profile FROM members WHERE account=? AND id=?').get(account, appointment.staff) as { profile: string } | undefined
    let items: Array<{ minutes: number; active?: boolean; staffIds?: number[]; branchIds?: number[] }>
    let employee: { active?: boolean; days?: number[]; from?: number; to?: number; [key: string]: unknown }
    try { items = JSON.parse(catalogRow?.items || '[]'); employee = JSON.parse(memberRow?.profile || '{}') } catch { return false }
    const service = items[appointment.service]
    const branch = appointment.branch ?? 0
    if (!service || !service.active || !employee.active || !assigned(service as any, appointment.staff, branch)) return false
    const local = new Date(now + 3 * 60 * 60_000)
    const nowMinute = local.getUTCHours() * 60 + local.getUTCMinutes()
    return getAvailableSlots(db, {
      accountId: account, day, staffId: appointment.staff, serviceId: appointment.service,
      durationMinutes: service.minutes, nowDay: today, nowMinute, excludeAppointmentId: appointment.id,
      isWorking: (slotDay, slotStart, duration) => working(employee as any, slotDay, slotStart, duration),
      isServiceAvailable: () => !!service.active && assigned(service as any, appointment.staff, branch),
      isStaffAvailable: () => !!employee.active,
      getServiceDuration: serviceId => items[serviceId]?.minutes ?? null,
    }).includes(start)
  }

  async function prepareBookingAction(chatId: number, appointmentId: number, action: 'cancel' | 'move', payload: { day?: string; start?: number }, now: number) {
    const authorized = authorizedAppointment(chatId, appointmentId)
    if (!authorized) { await trackedSendMessage(chatId, 'Запись не найдена или у вас нет прав на это действие.', 'booking_action'); return }
    if (startTimestamp(authorized.appointment) <= now) { await trackedSendMessage(chatId, 'Нельзя изменить запись, которая уже началась или завершилась.', 'booking_action'); return }
    if (action === 'move' && (!payload.day || payload.start === undefined || !validateMove(authorized.account, authorized.appointment, payload.day, payload.start, now))) {
      await trackedSendMessage(chatId, 'Это время недоступно. Проверьте дату, график специалиста и свободный интервал.', 'booking_action'); return
    }
    const token = randomBytes(18).toString('base64url')
    const expires = now + 5 * 60_000
    db.prepare('DELETE FROM telegram_pending_actions WHERE expires<=?').run(now)
    db.prepare('DELETE FROM telegram_pending_actions WHERE chat_id=?').run(String(chatId))
    db.prepare('INSERT INTO telegram_pending_actions(token_hash,chat_id,account,appointment_id,action,payload,expected_hash,expires,created,expected_version) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(hash(token), String(chatId), authorized.account, appointmentId, action, JSON.stringify(payload), hash(JSON.stringify(authorized.appointment)), expires, now, appointmentService.getAppointment({accountId:authorized.account,source:'telegram',actor:{role:authorized.actor}},appointmentId)?.version ?? 1)
    const description = action === 'cancel' ? 'отменить запись №' + appointmentId : 'перенести запись №' + appointmentId + ' на ' + payload.day + ' в ' + time(payload.start!)
    await trackedSendMessage(chatId, '⚠️ ПОДТВЕРЖДЕНИЕ\n\nВы действительно хотите ' + description + '?\n\nПодтверждение действует 5 минут.', 'booking_action', {
      inline_keyboard: [[{ text: '✅ Подтвердить', callback_data: 'confirm:' + token }, { text: '↩ Отмена', callback_data: 'no' }]],
    })
  }

  async function confirmBookingAction(chatId: number, token: string, now: number) {
    const pending = db.prepare('SELECT * FROM telegram_pending_actions WHERE token_hash=? AND chat_id=? AND expires>?')
      .get(hash(token), String(chatId), now) as { token_hash: string; account: number; appointment_id: number; action: 'cancel' | 'move'; payload: string; expected_hash: string; expected_version: number } | undefined
    if (!pending) { await trackedSendMessage(chatId, 'Подтверждение не найдено или срок действия истёк. Начните действие заново.', 'booking_action'); return }
    const current = appointmentService.getAppointment({ accountId: pending.account, source: 'telegram', actor: { role: 'system' } }, pending.appointment_id)
    const authorized = authorizedAppointment(chatId, pending.appointment_id)
    if (!current || !authorized || hash(JSON.stringify(authorized.appointment)) !== pending.expected_hash ||
        current.version !== pending.expected_version) {
      db.prepare('DELETE FROM telegram_pending_actions WHERE token_hash=?').run(pending.token_hash)
      await trackedSendMessage(chatId, 'Запись изменилась или больше недоступна. Запросите актуальное расписание и повторите действие.', 'booking_action')
      return
    }
    if (startTimestamp(authorized.appointment) <= now) {
      db.prepare('DELETE FROM telegram_pending_actions WHERE token_hash=?').run(pending.token_hash)
      await trackedSendMessage(chatId, 'Запись уже началась или завершилась. Изменение не выполнено.', 'booking_action')
      return
    }
    let payload: { day?: string; start?: number }
    try { payload = JSON.parse(pending.payload) as { day?: string; start?: number } } catch {
      db.prepare('DELETE FROM telegram_pending_actions WHERE token_hash=?').run(pending.token_hash)
      await trackedSendMessage(chatId, 'Не удалось прочитать подтверждение. Начните действие заново.', 'booking_action')
      return
    }
    const actor = authorized.actor
    const context = {
      accountId: pending.account,
      source: 'telegram' as const,
      actor: {
        role: actor as 'owner' | 'staff' | 'client',
        ...(actor === 'staff' ? { staffId: authorized.appointment.staff } : {}),
        ...(actor === 'owner' ? { actorId: pending.account } : {}),
      },
      requestId: 'telegram:' + pending.token_hash,
      idempotencyKey: 'telegram:' + pending.token_hash,
      expectedVersion: pending.expected_version,
    }
    const service = new AppointmentService(db, { dispatchNotifications: true,
      isAllowed: (ctx, _operation, snapshot) => {
        if (!snapshot) return ctx.actor.role === 'owner' || ctx.actor.role === 'staff' || ctx.actor.role === 'client'
        const fresh = authorizedAppointment(chatId, snapshot.id)
        return !!fresh && fresh.account === ctx.accountId && fresh.actor === ctx.actor.role
      },
      syncCrm,
      syncAudit: ({ operation, current }) => {
        auditAction?.(operation === 'cancel' ? 'Отмена записи через Telegram' : 'Перенос записи через Telegram',
          'Организация № ' + pending.account + ' · Запись № ' + current!.id)
      },
      syncReminders: ({ context: ctx, operation, previous, current }) => {
        const snapshot = operation === 'cancel' ? previous : current
        if (!snapshot) return
        const appointment = { ...snapshot.details, id: snapshot.id } as Appointment
        const event = operation === 'cancel' ? 'cancelled' : operation === 'create' ? 'created' : 'changed'
        syncAppointmentReminders(ctx.accountId, appointment, event)
        notifyTeamAppointment(ctx.accountId, appointment, event)
      },
      isAvailable: ({ context: ctx, previous, details: next }) => {
        if (!previous) return false
        const currentAppointment = { ...previous.details, id: previous.id } as Appointment
        return typeof next.day === 'string' && Number.isInteger(next.start) &&
          validateMove(ctx.accountId, currentAppointment, next.day, Number(next.start), Date.now())
      },
    })
    const result = pending.action === 'cancel'
      ? service.cancelAppointment(context, pending.appointment_id)
      : payload.day && payload.start !== undefined
        ? service.rescheduleAppointment(context, pending.appointment_id, { day: payload.day, start: payload.start })
        : null
    db.prepare('DELETE FROM telegram_pending_actions WHERE token_hash=?').run(pending.token_hash)
    if (!result || !result.ok) {
      const code = result && !result.ok ? result.error.code : 'INVALID_APPOINTMENT'
      const message = code === 'SLOT_NOT_AVAILABLE'
        ? 'Не удалось перенести запись: выбранное время больше недоступно. Выберите другой интервал.'
        : code === 'APPOINTMENT_ALREADY_STARTED'
          ? 'Запись уже началась или завершилась. Изменение не выполнено.'
          : 'Запись изменилась или больше недоступна. Запросите актуальное расписание и повторите действие.'
      await trackedSendMessage(chatId, message, 'booking_action')
      return
    }
    const appointment = { ...result.data.details, id: result.data.id } as Appointment
    if (pending.action === 'cancel') {
      onAppointmentEvent?.(pending.account, appointment, 'cancelled')
      logEvent('action', 'booking_cancelled', 'success', null, now)
      await trackedSendMessage(chatId, 'Запись №' + appointment.id + ' отменена.', 'booking_action')
    } else {
      onAppointmentEvent?.(pending.account, appointment, 'changed')
      logEvent('action', 'booking_rescheduled', 'success', null, now)
      await trackedSendMessage(chatId, 'Запись №' + appointment.id + ' перенесена на ' + appointment.day + ' в ' + time(appointment.start), 'booking_action')
    }
  }
  async function handleUpdate(update: TelegramUpdate, now = Date.now()) {
    const message = update.message
    const callback = update.callback_query
    const callbackData = callback?.data || ''
    const callbackText = callbackData.startsWith('menu:') ? '/' + callbackData.slice(5)
      : callbackData.startsWith('cancel:') ? '/cancel ' + callbackData.slice(7)
      : callbackData.startsWith('move:') ? '/movehelp ' + callbackData.slice(5)
      : callbackData.startsWith('confirm:') ? '/confirm ' + callbackData.slice(8)
      : callbackData === 'no' ? '/no' : ''
    const chatId = message?.chat?.id ?? callback?.message?.chat?.id
    const fromId = message?.from?.id ?? callback?.from?.id
    const text = message?.text?.trim() || callbackText
    const chatType = message?.chat?.type || callback?.message?.chat?.type
    if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(fromId) || fromId !== chatId ||
        (chatType && chatType !== 'private') || !text.startsWith('/')) return
    if (callback?.id && answerCallbackQuery) {
      try { await answerCallbackQuery(callback.id) } catch {}
    }
    const command = text.match(/^\/([a-z0-9_]+)/i)?.[1]?.toLowerCase() || 'unknown'
    logEvent('incoming', command, 'received', `Команда /${command} получена${callback?.id ? ' через inline-кнопку' : ''}`)
    const teamCommand = ['today','tomorrow','week','stats','cancel','move','movehelp','confirm'].includes(command)
    if (teamCommand) {
      const linkedAccounts = db.prepare('SELECT DISTINCT account FROM telegram_team_links WHERE chat_id=?')
        .all(String(chatId)) as { account: number }[]
      if (linkedAccounts.some(link => !featureEnabled(link.account))) {
        await trackedSendMessage(chatId!, 'Функции Telegram для вашей организации не входят в подключённый тариф. Обратитесь к владельцу или администратору SlotGo.', 'plan_restriction')
        return
      }
    }

    if (command === 'help' || command === 'menu') {
      await sendMainMenu(chatId!)
      return
    }
    if (command === 'today' || command === 'tomorrow' || command === 'week') {
      const teamLinks = db.prepare('SELECT account,role,staff_id FROM telegram_team_links WHERE chat_id=?')
        .all(String(chatId)) as { account: number; role: 'owner' | 'staff'; staff_id: number }[]
      if (!teamLinks.length) {
        await trackedSendMessage(chatId!, 'Команда доступна владельцу или сотруднику после подключения Telegram в кабинете. Клиент может использовать /next.', 'team_schedule')
        return
      }
      const day = moscowDay(now)
      if (command === 'week') {
        for (const link of teamLinks) await sendTeamWeek(chatId!, link.role, link.account, link.staff_id, now)
      } else {
        const target = command === 'tomorrow'
          ? new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)) + 1)).toISOString().slice(0, 10)
          : day
        for (const link of teamLinks) await sendTeamDay(chatId!, link.role, link.account, link.staff_id, target, now)
      }
      return
    }
    if (command === 'stats') {
      const teamLinks = db.prepare('SELECT account,role,staff_id FROM telegram_team_links WHERE chat_id=?')
        .all(String(chatId)) as { account: number; role: 'owner' | 'staff'; staff_id: number }[]
      if (!teamLinks.length) {
        await trackedSendMessage(chatId!, 'Статистика доступна владельцу или сотруднику после подключения Telegram в кабинете.', 'team_stats')
        return
      }
      for (const link of teamLinks) await sendTeamStats(chatId!, link.role, link.account, link.staff_id, now)
      return
    }
    if (command === 'next') { await sendClientNext(chatId!, now); return }
    if (command === 'movehelp') {
      const appointmentId = Number(text.split(/\s+/)[1])
      const authorized = Number.isSafeInteger(appointmentId) && appointmentId > 0 ? authorizedAppointment(chatId!, appointmentId) : null
      if (!authorized) await trackedSendMessage(chatId!, 'Запись не найдена или у вас нет прав на это действие.', 'booking_action')
      else await trackedSendMessage(chatId!, '↔ ПЕРЕНОС ЗАПИСИ №' + appointmentId + '\n\nОтправьте дату и время в формате:\n/move ' + appointmentId + ' ГГГГ-ММ-ДД ЧЧ:ММ\n\nВремя указывается по Москве. SlotGo проверит график специалиста и доступность интервала.', 'booking_action')
      return
    }

    if (command === 'book') {
      const args = text.trim().split(/\s+/).slice(1)
      const raw = args[0] || ''
      let slug = raw
      try {
        if (/^https:\/\//i.test(raw)) {
          const parsed = new URL(raw)
          const match = parsed.pathname.match(/^\/book\/([a-z0-9-]{3,40})\/?$/i)
          slug = match?.[1] || ''
        }
      } catch { slug = '' }
      if (!/^[a-z0-9-]{3,40}$/i.test(slug)) {
        await trackedSendMessage(chatId!, 'Чтобы записаться, отправьте команду /book АДРЕС_ЗАПИСИ. Например: /book salon-name. Адрес можно скопировать из ссылки организации SlotGo.', 'client_booking')
        return
      }
      slug = slug.toLowerCase()
      const page = db.prepare(`SELECT p.slug,o.company FROM booking_pages p JOIN owners o ON o.id=p.account
        WHERE p.slug=? AND p.enabled=1
        UNION ALL SELECT p.slug,o.company FROM booking_page_aliases a JOIN booking_pages p ON p.account=a.account
        JOIN owners o ON o.id=p.account WHERE a.slug=? AND p.enabled=1 LIMIT 1`).get(slug, slug) as { slug: string; company: string } | undefined
      if (!page || !config.publicUrl) {
        await trackedSendMessage(chatId!, 'Не удалось открыть онлайн-запись. Проверьте адрес организации или свяжитесь с ней напрямую.', 'client_booking')
        return
      }
      let bookingUrl = ''
      try { bookingUrl = new URL('/book/' + encodeURIComponent(slug), config.publicUrl).toString() } catch {}
      if (!bookingUrl || !/^https:\/\//i.test(bookingUrl)) {
        await trackedSendMessage(chatId!, 'Онлайн-запись временно недоступна. Попробуйте позже.', 'client_booking')
        return
      }
      await trackedSendMessage(chatId!, 'Онлайн-запись в организации «' + page.company + '». Нажмите кнопку ниже, чтобы выбрать филиал, услугу, специалиста и свободное время. После оформления записи вы сможете подключить Telegram для уведомлений и управления бронированием.', 'client_booking', {
        inline_keyboard: [[{ text: 'Открыть онлайн-запись', url: bookingUrl }]],
      })
      return
    }

    if (command === 'cancel' || command === 'move') {
      const args = text.trim().split(' ').filter(Boolean).slice(1)
      const appointmentId = Number(args[0])
      if (!Number.isSafeInteger(appointmentId) || appointmentId <= 0 || (command === 'cancel' && args.length !== 1) || (command === 'move' && args.length !== 3)) {
        await trackedSendMessage(chatId!, command === 'cancel' ? 'Формат: /cancel ID' : 'Формат: /move ID ГГГГ-ММ-ДД ЧЧ:ММ', 'booking_action'); return
      }
      if (command === 'cancel') await prepareBookingAction(chatId!, appointmentId, 'cancel', {}, now)
      else {
        const match = args[1] && args[1].length === 10 && args[1][4] === '-' && args[1][7] === '-' ? args[1] : ''
        const clock = (args[2] || '').split(':')
        if (!match || clock.length !== 2 || !/^[0-9]{2}$/.test(clock[0]) || !/^[0-9]{2}$/.test(clock[1]) || Number(clock[0]) > 23 || Number(clock[1]) > 59) {
          await trackedSendMessage(chatId!, 'Формат: /move ID ГГГГ-ММ-ДД ЧЧ:ММ', 'booking_action'); return
        }
        await prepareBookingAction(chatId!, appointmentId, 'move', { day: match, start: Number(clock[0]) * 60 + Number(clock[1]) }, now)
      }
      return
    }
    if (command === 'confirm') {
      const commandArgs = text.trim().split(' ').filter(Boolean)
      const token = commandArgs.length === 2 ? commandArgs[1] : ''
      if (!token) { await trackedSendMessage(chatId!, 'Формат: /confirm КОД', 'booking_action'); return }
      await confirmBookingAction(chatId!, token, now); return
    }
    if (command === 'no') {
      const deleted = db.prepare('DELETE FROM telegram_pending_actions WHERE chat_id=?').run(String(chatId))
      await trackedSendMessage(chatId!, deleted.changes ? 'Действие отменено. Запись не изменена.' : 'Нет ожидающего действия.', 'booking_action'); return
    }

    if (/^\/(?:stop|unsubscribe)(?:@\w+)?(?:\s|$)/i.test(text)) {
      const linked = db.prepare('SELECT account,phone FROM telegram_client_links WHERE chat_id=?').all(String(chatId)) as { account: number; phone: string }[]
      for (const item of linked) {
        db.prepare('DELETE FROM telegram_notification_outbox WHERE account=? AND phone=?').run(item.account, item.phone)
      }
      const teamLinks = db.prepare('SELECT account,role,staff_id FROM telegram_team_links WHERE chat_id=?').all(String(chatId)) as {account:number;role:string;staff_id:number}[]
      for (const item of teamLinks) db.prepare('DELETE FROM telegram_team_notification_outbox WHERE account=? AND role=? AND staff_id=?')
        .run(item.account, item.role, item.staff_id)
      db.prepare('DELETE FROM telegram_team_links WHERE chat_id=?').run(String(chatId))
      db.prepare('DELETE FROM telegram_client_links WHERE chat_id=?').run(String(chatId))
      logEvent('link', 'link_disconnected', 'success')
      await trackedSendMessage(chatId!, 'Уведомления SlotGo отключены. Вы можете подключить их снова по ссылке после записи.')
      return
    }

    const start = text.match(/^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{40,64}))?$/i)
    if (command === 'start' && !start?.[1]) {
      await sendMainMenu(chatId!)
      return
    }
    if (start?.[1]) {
      const tokenHash = hash(start[1])
      const token = db.prepare(`SELECT token_hash,account,phone,appointment_id,expires,used_at,used_chat_id
        FROM telegram_client_link_tokens WHERE token_hash=?`).get(tokenHash) as {
          token_hash: string; account: number; phone: string; appointment_id: number
          expires: number; used_at: number | null; used_chat_id: string | null
        } | undefined

      if (!token) {
        const teamToken = db.prepare(`SELECT token_hash,account,role,staff_id,expires,used_at,used_chat_id
          FROM telegram_team_link_tokens WHERE token_hash=?`).get(tokenHash) as {
            token_hash: string; account: number; role: 'owner' | 'staff'; staff_id: number;
            expires: number; used_at: number | null; used_chat_id: string | null
          } | undefined
        if (teamToken && teamToken.expires >= now && (teamToken.role === 'owner' || teamToken.role === 'staff' && teamToken.staff_id > 0)) {
          if (teamToken.used_at !== null) {
            await trackedSendMessage(chatId!, teamToken.used_chat_id === String(chatId)
              ? 'Telegram уже подключён к вашему кабинету SlotGo. Для отключения отправьте /stop.'
              : 'Ссылка уже использована. Создайте новую ссылку в кабинете SlotGo.')
            return
          }
          const claimed = db.transaction(() => {
            const current = db.prepare('SELECT used_at,expires FROM telegram_team_link_tokens WHERE token_hash=?').get(tokenHash) as {used_at:number|null;expires:number}|undefined
            if (!current || current.expires < now || current.used_at !== null) return false
            db.prepare('DELETE FROM telegram_team_links WHERE account=? AND chat_id=?').run(teamToken.account, String(chatId))
            db.prepare(`INSERT INTO telegram_team_links
              (account,role,staff_id,chat_id,username,first_name,consent_at,created,updated)
              VALUES(?,?,?,?,?,?,?,?,?)
              ON CONFLICT(account,role,staff_id) DO UPDATE SET
                chat_id=excluded.chat_id,username=excluded.username,first_name=excluded.first_name,
                consent_at=excluded.consent_at,updated=excluded.updated`)
              .run(teamToken.account, teamToken.role, teamToken.staff_id, String(chatId),
                message?.from?.username || null, message?.from?.first_name || null, now, now, now)
            db.prepare('UPDATE telegram_team_link_tokens SET used_at=?,used_chat_id=? WHERE token_hash=?')
              .run(now, String(chatId), tokenHash)
            return true
          }).immediate()
          if (!claimed) {
            await trackedSendMessage(chatId!, 'Ссылка уже использована или устарела. Создайте новую ссылку в кабинете SlotGo.')
            return
          }
          logEvent('link', 'team_link_connected', 'success')
          await trackedSendMessage(chatId!, 'Готово! Telegram подключён к вашему кабинету SlotGo. Вы будете получать уведомления о новых и изменённых записях. Для отключения отправьте /stop.')
          return
        }
      }
      if (!token || token.expires < now) {
        logEvent('link', 'link_expired', 'expired')
        await trackedSendMessage(chatId!, 'Ссылка подключения устарела. Откройте страницу записи SlotGo и запросите новую ссылку.')
        return
      }
      if (token.used_at !== null) {
        logEvent('link', 'link_reused', 'reused')
        if (token.used_chat_id === String(chatId)) {
          await trackedSendMessage(chatId!, 'Telegram уже подключён. Вы будете получать уведомления о записях этой организации. Для отключения отправьте /stop.')
        } else {
          await trackedSendMessage(chatId!, 'Эта ссылка уже использована. Запросите новую ссылку на странице записи.')
        }
        return
      }

      const appointmentRow = db.prepare('SELECT details FROM appointments WHERE id=? AND account=?')
        .get(token.appointment_id, token.account) as { details: string } | undefined
      let appointment: Appointment | null = null
      try {
        if (appointmentRow) appointment = { ...JSON.parse(appointmentRow.details), id: token.appointment_id } as Appointment
      } catch {}
      if (!appointment || digits(appointment.phone) !== digits(token.phone)) {
        await trackedSendMessage(chatId!, 'Не удалось подтвердить запись. Запросите новую ссылку на странице записи.')
        return
      }

      const result = db.transaction(() => {
        const current = db.prepare('SELECT used_at,expires FROM telegram_client_link_tokens WHERE token_hash=?')
          .get(tokenHash) as { used_at: number | null; expires: number } | undefined
        if (!current || current.expires < now || current.used_at !== null) return false
        db.prepare('DELETE FROM telegram_client_links WHERE account=? AND chat_id=?')
          .run(token.account, String(chatId))
        db.prepare(`INSERT INTO telegram_client_links
          (account,phone,chat_id,username,first_name,consent_at,created,updated)
          VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(account,phone) DO UPDATE SET
            chat_id=excluded.chat_id,username=excluded.username,first_name=excluded.first_name,
            consent_at=excluded.consent_at,updated=excluded.updated`)
          .run(token.account, token.phone, String(chatId), message?.from?.username || null,
            message?.from?.first_name || null, now, now, now)
        db.prepare('UPDATE telegram_client_link_tokens SET used_at=?,used_chat_id=? WHERE token_hash=?')
          .run(now, String(chatId), tokenHash)
        return true
      }).immediate()

      if (!result) {
        logEvent('link', 'link_claim_conflict', 'reused')
        await trackedSendMessage(chatId!, 'Ссылка уже использована или устарела. Запросите новую на странице записи.')
        return
      }
      logEvent('link', 'link_connected', 'success')
      await trackedSendMessage(chatId!, 'Готово! Telegram подключён для уведомлений о записях этой организации. Подключение добровольное; отключить уведомления можно командой /stop.')
      const future = db.prepare('SELECT id,details FROM appointments WHERE account=?').all(token.account) as { id: number; details: string }[]
      for (const row of future) {
        try {
          const item = { ...JSON.parse(row.details), id: row.id } as Appointment
          if (digits(item.phone) === digits(token.phone) && startTimestamp(item) > now) scheduleReminders(token.account, item, now)
        } catch {}
      }
      return
    }

    await sendMainMenu(chatId!)
  }

  async function processPending(now = Date.now()): Promise<'sent' | 'retry' | 'empty' | 'busy' | 'unknown' | 'failed'> {
    if (!config.enabled || !config.token) return 'empty'
    if (draining) return 'busy'
    draining = true
    try {
      const row = claimOutboxRow('telegram_notification_outbox', now) as {
          id: number; event: TelegramEvent; account: number; appointment_id: number
          phone: string; payload: string; attempts: number; dedupe_key: string; processing_until: number
        } | undefined
      if (!row) return 'empty'
      const remove = () => db.prepare('DELETE FROM telegram_notification_outbox WHERE id=? AND processing_until=?').run(row.id,row.processing_until)
      const ownsClaim = () => !!db.prepare('SELECT 1 FROM telegram_notification_outbox WHERE id=? AND processing_until=?').get(row.id,row.processing_until)
      if (!featureEnabled(row.account)) { remove(); return 'sent' }
      const client = linkedClient(row.account, row.phone)
      const preferences = readSettings(row.account)
      const allowed = preferences.enabled && (row.event === 'reminder_24h' ? preferences.reminders24h : row.event === 'reminder_2h' ? preferences.reminders2h : preferences.confirmations)
      if (!client || !allowed) {
        remove()
        return 'sent'
      }
      let appointment: Appointment
      try { appointment = JSON.parse(row.payload) as Appointment } catch {
        remove()
        return 'sent'
      }
      if (row.event !== 'cancelled') {
        const current = db.prepare('SELECT details FROM appointments WHERE id=? AND account=?')
          .get(row.appointment_id, row.account) as { details: string } | undefined
        let active: Appointment | null = null
        try { if (current) active = { ...JSON.parse(current.details), id: row.appointment_id } as Appointment } catch {}
        if (!active || active.day !== appointment.day || active.start !== appointment.start ||
            active.service !== appointment.service || active.staff !== appointment.staff || active.branch !== appointment.branch ||
            active.name !== appointment.name || digits(active.phone) !== digits(appointment.phone)) {
          remove()
          return 'sent'
        }
      }
      const validReminder = (at: number) => {
        if (row.event !== 'reminder_24h' && row.event !== 'reminder_2h') return true
        const match = /^(\d+):(reminder_24h|reminder_2h):(\d+)(?::v(\d+))?$/.exec(row.dedupe_key)
        return !!match && Number(match[1]) === row.appointment_id && match[2] === row.event &&
          !!currentReminderAppointment(db,row.account,{
            appointmentId:row.appointment_id,event:row.event==='reminder_24h'?'reminder24h':'reminder2h',
            startsAt:Number(match[3]),version:match[4]===undefined?undefined:Number(match[4]),phone:row.phone,
          },at)
      }
      if (!ownsClaim() || !validReminder(now)) { remove(); return 'sent' }
      const text = appointmentText(row.account, appointment, row.event)
      const outcome = await sendClaimed('telegram_notification_outbox',row,now,() =>
        trackedSendMessage(Number(client.chat_id),text,row.event))
      if (outcome !== 'sent') return outcome
      try {
        recordInteraction({
          account: row.account, phone: row.phone, eventType: 'telegram_' + row.event,
          channel: 'telegram', direction: 'outbound', status: 'accepted',
          summary: 'Уведомление Telegram принято',
          provider: 'telegram', providerEventId: 'telegram:' + row.dedupe_key + ':accepted',
          occurredAt: now, metadata: { appointmentId: row.appointment_id, template: row.event },
        })
      } catch {
        logEvent('outgoing','interaction_write_failed','error','Задание № '+row.id,now)
      }
      return 'sent'
    } finally {
      draining = false
    }
  }

  async function drain() {
    for (;;) {
      const result = await processPending()
      if (result === 'sent' || result === 'unknown' || result === 'failed') continue
      const teamResult = await processTeamPending()
      if (teamResult === 'sent' || teamResult === 'unknown' || teamResult === 'failed') continue
      return result === 'retry' || teamResult === 'retry' ? 'retry' : result === 'busy' || teamResult === 'busy' ? 'busy' : 'empty'
    }
  }

  function getDiagnostics(now = Date.now()) {
    const incoming = db.prepare('SELECT count(*) AS count, min(received_at) AS oldest FROM telegram_incoming_updates')
      .get() as { count: number; oldest: number | null }
    const incomingDue = (db.prepare('SELECT count(*) AS count FROM telegram_incoming_updates WHERE next_attempt<=?')
      .get(now) as { count: number }).count
    const clientOutbox = (db.prepare("SELECT count(*) AS count FROM telegram_notification_outbox WHERE delivery_state IN ('ready','sending')")
      .get() as { count: number }).count
    const clientDue = (db.prepare("SELECT count(*) AS count FROM telegram_notification_outbox WHERE delivery_state='ready' AND due_at<=? AND next_attempt<=?")
      .get(now, now) as { count: number }).count
    const teamOutbox = (db.prepare("SELECT count(*) AS count FROM telegram_team_notification_outbox WHERE delivery_state IN ('ready','sending')")
      .get() as { count: number }).count
    const teamDue = (db.prepare("SELECT count(*) AS count FROM telegram_team_notification_outbox WHERE delivery_state='ready' AND due_at<=? AND next_attempt<=?")
      .get(now, now) as { count: number }).count
    return {
      incoming: { pending: incoming.count, due: incomingDue, oldestReceivedAt: incoming.oldest,
        oldestAgeMs: incoming.oldest === null ? 0 : Math.max(0, now - incoming.oldest) },
      notifications: { pending: clientOutbox + teamOutbox, due: clientDue + teamDue,
        clientPending: clientOutbox, teamPending: teamOutbox },
      workers: { incomingBusy: incomingDraining, clientBusy: draining, teamBusy: teamDraining },
    }
  }

  function start(intervalMs = 15_000) {
    // Drain persisted work immediately after process startup, then keep polling.
    void drain()
    void drainIncoming()
    const timer = setInterval(() => { void drain(); void drainIncoming() }, intervalMs)
    timer.unref()
    return timer
  }

  return { issueLink, handleUpdate, enqueueIncoming, processIncoming, drainIncoming, notifyAppointment, syncAppointmentReminders, queueReminder, processPending, drain, start, getDiagnostics, getSettings: readSettings, saveSettings, logEvent,
    issueTeamLink, getTeamSettings, saveTeamSettings, notifyTeamAppointment, processTeamPending }
}

export type TelegramWebhookInfo = {
  url?: string
  pending_update_count?: number
  last_error_date?: number
  last_error_message?: string
  max_connections?: number
  allowed_updates?: string[]
}

// Expose only safe, useful diagnostics; never echo query strings or credentials from a URL.
export function sanitizeTelegramWebhookInfo(info: TelegramWebhookInfo) {
  let url = ''
  try {
    const parsed = new URL(info.url || '')
    if (parsed.protocol === 'https:') url = parsed.origin + parsed.pathname
  } catch {}
  return {
    url,
    pendingUpdateCount: Number.isSafeInteger(info.pending_update_count) && info.pending_update_count! >= 0 ? info.pending_update_count! : 0,
    lastErrorDate: Number.isSafeInteger(info.last_error_date) ? info.last_error_date! : null,
    lastErrorMessage: info.last_error_message || null,
    maxConnections: Number.isSafeInteger(info.max_connections) ? info.max_connections! : null,
    allowedUpdates: Array.isArray(info.allowed_updates) ? info.allowed_updates.filter((item): item is string => typeof item === 'string') : [],
  }
}

export function telegramRoutes(
  app: Express,
  db: InstanceType<typeof Database>,
  audit: (event: string, detail?: string) => void,
  onAppointmentEvent?: (account:number,appointment:Appointment,event:'created'|'changed'|'cancelled')=>void,
  syncCrm?: AppointmentTransactionalHook,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS telegram_platform_settings(
    id INTEGER PRIMARY KEY CHECK(id=1),
    enabled INTEGER NOT NULL DEFAULT 0,
    username TEXT NOT NULL,
    token_encrypted TEXT NOT NULL,
    webhook_secret_encrypted TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`)

  const config: TelegramConfig = { publicUrl: publicSite.url, enabled: false }
  function loadConfig() {
    const row = db.prepare('SELECT enabled,username,token_encrypted,webhook_secret_encrypted FROM telegram_platform_settings WHERE id=1')
      .get() as { enabled: number; username: string; token_encrypted: string; webhook_secret_encrypted: string } | undefined
    config.enabled = !!row?.enabled
    config.username = row?.username
    config.token = row ? decryptPlatformSecret(row.token_encrypted) : undefined
    config.webhookSecret = row ? decryptPlatformSecret(row.webhook_secret_encrypted) : undefined
    return row
  }
  loadConfig()

  const sendMessage: SendMessage = async (chatId, text, replyMarkup) => {
    if (!config.token) throw new Error('Telegram bot is not configured')
    const response = await fetch('https://api.telegram.org/bot' + config.token + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) }),
      signal: AbortSignal.timeout(8_000),
    })
    if (!response.ok) throw Object.assign(new Error('Telegram API request failed'),{httpStatus:response.status})
    const payload = await response.json() as { ok?: boolean; error_code?: number }
    if (payload.ok !== true) throw Object.assign(new Error('Telegram API rejected the message'),{httpStatus:payload.error_code})
  }
  const answerCallbackQuery: AnswerCallbackQuery = async (callbackQueryId) => {
    if (!config.token) return
    const response = await fetch('https://api.telegram.org/bot' + config.token + '/answerCallbackQuery', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callback_query_id: callbackQueryId }),
      signal: AbortSignal.timeout(8_000),
    })
    if (!response.ok) throw new Error('Telegram callback acknowledgement failed')
  }
  const service = createTelegramClientService(db, config, sendMessage, audit, answerCallbackQuery, account => hasOption(account, 'telegram'), undefined, onAppointmentEvent, syncCrm)
  service.start()

  async function telegramApi(token: string, method: string, body?: object) {
    const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8_000),
    })
    const result = await response.json() as { ok?: boolean; result?: { username?: string; url?: string; pending_update_count?: number; last_error_date?: number; last_error_message?: string; max_connections?: number; allowed_updates?: string[] }; description?: string }
    if (!response.ok || !result.ok) throw new Error(result.description || 'Telegram API request failed')
    return result
  }
  async function registerWebhook(token: string, username: string, secret: string) {
    if (!publicSite.url) throw new Error('В настройках сайта не задан публичный URL (SITE_URL).')
    const me = await telegramApi(token, 'getMe')
    if (me.result?.username?.toLowerCase() !== username.toLowerCase()) {
      throw new Error('Имя бота не совпадает с именем, которое вернул Telegram.')
    }
    await telegramApi(token, 'setWebhook', {
      url: publicSite.url.replace(/\/$/, '') + '/api/telegram/webhook',
      secret_token: secret,
      // Keep concurrent webhook deliveries conservative for a single Amvera instance.
      max_connections: 10,
      allowed_updates: ['message', 'callback_query'],
    })
    await registerBotCommands(token)
  }

  async function registerBotCommands(token: string) {
    try {
      await telegramApi(token, 'setMyCommands', { commands: [
        { command: 'start', description: 'Открыть главное меню SlotGo' },
        { command: 'menu', description: 'Показать разделы и действия' },
        { command: 'help', description: 'Помощь и поддержка' },
        { command: 'stop', description: 'Отключить Telegram-уведомления' },
      ] })
    } catch {
      // The command menu is optional; webhook and notifications must keep working.
    }
  }

  if (config.enabled && config.token && config.username && config.webhookSecret) {
    void registerWebhook(config.token, config.username, config.webhookSecret).catch(() => {
      // Keep the running bot available even if Telegram temporarily rejects webhook refresh.
    })
  }

  app.get('/api/admin/telegram', (_, res) => {
    const row = db.prepare('SELECT enabled,username,token_encrypted,webhook_secret_encrypted,updated_at FROM telegram_platform_settings WHERE id=1')
      .get() as { enabled: number; username: string; token_encrypted: string; webhook_secret_encrypted: string; updated_at: number } | undefined
    const tokenSaved = !!row && !!decryptPlatformSecret(row.token_encrypted)
    const secretSaved = !!row && !!decryptPlatformSecret(row.webhook_secret_encrypted)
    res.json({
      configured: tokenSaved && secretSaved,
      enabled: !!row?.enabled,
      username: row?.username || '',
      tokenSaved,
      secretSaved,
      updatedAt: row?.updated_at || null,
      publicUrlConfigured: !!publicSite.url,
    })
  })
  app.post('/api/admin/telegram/save', async (req, res) => {
    const parsed = z.object({
      enabled: z.boolean(),
      username: z.string().trim().regex(/^[A-Za-z0-9_]{5,32}$/),
      token: z.string().trim().max(256).optional().default(''),
      webhookSecret: z.string().trim().max(256).optional().default(''),
    }).strict().safeParse(req.body)
    if (!parsed.success) {
      sendApiError(res,400,'Укажите корректное имя бота, токен и секрет webhook.')
      return
    }
    const old = db.prepare('SELECT token_encrypted,webhook_secret_encrypted FROM telegram_platform_settings WHERE id=1')
      .get() as { token_encrypted: string; webhook_secret_encrypted: string } | undefined
    const token = parsed.data.token || (old ? decryptPlatformSecret(old.token_encrypted) : '')
    const secret = parsed.data.webhookSecret || (old ? decryptPlatformSecret(old.webhook_secret_encrypted) : '')
    if (parsed.data.enabled && (!token || !secret || !/^[A-Za-z0-9_-]{1,256}$/.test(secret))) {
      sendApiError(res,400,'Для включения интеграции нужны токен бота и секрет webhook (латиница, цифры, _ или -).')
      return
    }
    if (parsed.data.enabled) {
      try {
        await registerWebhook(token, parsed.data.username, secret)
      } catch (error) {
        sendApiError(res,422,error instanceof Error ? error.message : 'Не удалось проверить Telegram-бота.')
        return
      }
    } else if (token) {
      try { await telegramApi(token, 'deleteWebhook', { drop_pending_updates: false }) } catch {}
    }
    db.prepare(`INSERT INTO telegram_platform_settings(id,enabled,username,token_encrypted,webhook_secret_encrypted,updated_at)
      VALUES(1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      enabled=excluded.enabled,username=excluded.username,token_encrypted=excluded.token_encrypted,
      webhook_secret_encrypted=excluded.webhook_secret_encrypted,updated_at=excluded.updated_at`)
      .run(+parsed.data.enabled, parsed.data.username, encryptPlatformSecret(token), encryptPlatformSecret(secret), Date.now())
    config.enabled = parsed.data.enabled
    config.username = parsed.data.username
    config.token = token
    config.webhookSecret = secret
    if (!parsed.data.enabled) {
      db.prepare('DELETE FROM telegram_notification_outbox').run()
      db.prepare('DELETE FROM telegram_team_notification_outbox').run()
    }
    audit(parsed.data.enabled ? 'Настроена интеграция Telegram' : 'Интеграция Telegram отключена')
    res.json({ ok: true, enabled: config.enabled, username: config.username })
  })
  app.post('/api/admin/telegram/verify', async (req, res) => {
    const parsed = z.object({
      username: z.string().trim().regex(/^[A-Za-z0-9_]{5,32}$/),
      token: z.string().trim().max(256).optional().default(''),
      webhookSecret: z.string().trim().max(256).optional().default(''),
    }).strict().safeParse(req.body)
    if (!parsed.success) { sendApiError(res,400,'Проверьте имя бота и секрет webhook.'); return }
    const row = db.prepare('SELECT token_encrypted,webhook_secret_encrypted FROM telegram_platform_settings WHERE id=1')
      .get() as { token_encrypted: string; webhook_secret_encrypted: string } | undefined
    const token = parsed.data.token || (row ? decryptPlatformSecret(row.token_encrypted) : '')
    const secret = parsed.data.webhookSecret || (row ? decryptPlatformSecret(row.webhook_secret_encrypted) : '')
    if (!token || !secret || !/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
      sendApiError(res,400,'Сначала сохраните токен и секрет webhook.')
      return
    }
    try {
      const me = await telegramApi(token, 'getMe')
      if (me.result?.username?.toLowerCase() !== parsed.data.username.toLowerCase()) {
        sendApiError(res,422,'Имя бота не совпадает с именем, которое вернул Telegram.')
        return
      }
      res.json({ ok: true, username: me.result.username })
    } catch (error) {
      sendApiError(res,422,error instanceof Error ? error.message : 'Не удалось подключиться к Telegram.')
    }
  })
  app.get('/api/admin/telegram/webhook-info', async (_, res) => {
    // Refresh encrypted settings from SQLite so diagnostics always use the persisted token.
    loadConfig()
    if (!config.token) {
      sendApiErrorResponse(res,409,{ error: 'Сначала сохраните токен Telegram-бота.' })
      return
    }
    try {
      const result = await telegramApi(config.token, 'getWebhookInfo')
      res.json(sanitizeTelegramWebhookInfo(result.result || {}))
    } catch (error) {
      sendApiErrorResponse(res,502,{ error: error instanceof Error ? error.message : 'Не удалось получить состояние webhook от Telegram.' })
    }
  })

  app.post('/api/admin/telegram/disconnect', async (_, res) => {
    if (config.token) {
      try { await telegramApi(config.token, 'deleteWebhook', { drop_pending_updates: false }) } catch {}
    }
    db.prepare('DELETE FROM telegram_platform_settings WHERE id=1').run()
    db.prepare('DELETE FROM telegram_notification_outbox').run()
    db.prepare('DELETE FROM telegram_team_notification_outbox').run()
    config.enabled = false
    config.token = undefined
    config.username = undefined
    config.webhookSecret = undefined
    audit('Интеграция Telegram отключена и настройки удалены')
    res.json({ ok: true })
  })

  app.get('/api/admin/telegram/queue-status', (_req, res) => {
    res.json(service.getDiagnostics())
  })

  app.get('/api/admin/telegram/logs', (req, res) => {
    const category = typeof req.query.category === 'string' && ['incoming','outgoing','webhook','link','action'].includes(req.query.category) ? req.query.category : ''
    const status = typeof req.query.status === 'string' && ['received','success','error','expired','reused','attempt'].includes(req.query.status) ? req.query.status : ''
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 80) : ''
    const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? Date.parse(req.query.from + 'T00:00:00.000Z') : null
    const to = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? Date.parse(req.query.to + 'T23:59:59.999Z') : null
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50))
    const where: string[] = []; const params: (string | number)[] = []
    if (category) { where.push('category=?'); params.push(category) }
    if (status) { where.push('status=?'); params.push(status) }
    if (search) { where.push('(event LIKE ? OR message LIKE ?)'); params.push('%' + search + '%', '%' + search + '%') }
    if (from !== null && Number.isFinite(from)) { where.push('created_at>=?'); params.push(from) }
    if (to !== null && Number.isFinite(to)) { where.push('created_at<=?'); params.push(to) }
    const clause = where.length ? ' WHERE ' + where.join(' AND ') : ''
    const rows = db.prepare('SELECT id,category,event,status,message,created_at AS createdAt FROM telegram_event_logs' + clause + ' ORDER BY id DESC LIMIT ?').all(...params, limit)
    const total = (db.prepare('SELECT count(*) AS count FROM telegram_event_logs' + clause).get(...params) as {count:number}).count
    res.json({ rows, total, retentionDays: 30, maxEntries: 5000 })
  })

  app.post('/api/telegram/webhook', async (req: Request, res: Response) => {
    // Telegram is globally unavailable while its system tariff option is disabled.
    // Acknowledge updates without processing them so Telegram does not retry indefinitely.
    if (!isOptionGloballyEnabled('telegram')) { sendApiError(res,200,'Некорректный запрос.'); return }
    if (!config.enabled || !config.token || !config.webhookSecret) {
      service.logEvent('webhook', 'not_configured', 'error', 'Telegram bot is not configured')
      sendApiErrorResponse(res,503,{ error: 'Telegram bot is not configured.' })
      return
    }
    const supplied = req.get('X-Telegram-Bot-Api-Secret-Token') || ''
    if (!safeEqual(supplied, config.webhookSecret)) {
      service.logEvent('webhook', 'secret_rejected', 'error', 'Webhook secret validation failed')
      sendApiError(res,401,'Требуется авторизация.')
      return
    }
    try {
      const update = req.body as TelegramUpdate
      if (!update || typeof update !== 'object' || !Number.isSafeInteger(update.update_id) || update.update_id! < 0) {
        service.logEvent('webhook', 'invalid_update', 'error', 'Telegram update_id is missing or invalid')
        sendApiError(res,400,'Некорректный запрос.')
        return
      }
      // Persist before acknowledging Telegram. The worker processes the durable queue separately.
      service.enqueueIncoming(update)
      sendApiError(res,200,'Некорректный запрос.')
      setImmediate(() => { void service.drainIncoming() })
    } catch {
      audit('Ошибка сохранения Telegram webhook')
      service.logEvent('webhook', 'update_enqueue', 'error', 'Webhook update could not be persisted')
      sendApiError(res,503,'Некорректный запрос.')
    }
  })

  return service
}
