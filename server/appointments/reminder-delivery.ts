import type Database from 'better-sqlite3'
import { getAppointmentReminderSchedule, moscowAppointmentTimestamp, type AppointmentReminderKind } from './reminders'

export const STALE_REMINDER = 'Напоминание отменено: запись, получатель или окно отправки больше не актуальны.'

type ReminderIdentity = {
  appointmentId: number
  event: AppointmentReminderKind
  startsAt: number
  version?: number
  phone?: string
}

export function currentReminderAppointment(db: InstanceType<typeof Database>, account: number, identity: ReminderIdentity, now: number) {
  if (!Number.isFinite(identity.startsAt) || !Number.isFinite(now)) return null
  const window = getAppointmentReminderSchedule(identity.startsAt).find(item => item.event === identity.event)
  if (!window || now < window.dueAt || now >= window.latestAt) return null
  // SELECT * supports legacy databases/fixtures without the version column.
  const row = db.prepare('SELECT * FROM appointments WHERE account=? AND id=?').get(account,identity.appointmentId) as { details:string; version?:number } | undefined
  if (!row || (identity.version !== undefined && Number(row.version) !== identity.version)) return null
  try {
    const details = JSON.parse(row.details) as { day:string; start:number; phone?:string; staff?:number }
    if (moscowAppointmentTimestamp(details.day,details.start) !== identity.startsAt) return null
    if (identity.phone !== undefined && String(details.phone || '').replace(/\D/g,'') !== identity.phone.replace(/\D/g,'')) return null
    return details
  } catch { return null }
}

/** Existing non-appointment SMS keys remain supported; malformed appointment reminders fail closed. */
export function isCurrentSmsReminder(db: InstanceType<typeof Database>, account: number, event: string, key: string, phone: string, now: number) {
  if (event !== 'reminder24h' && event !== 'reminder2h') return true
  if (!key.startsWith('appointment-')) return true
  const match = /^appointment-(\d+)-(reminder24h|reminder2h)-(\d{4}-\d{2}-\d{2})-(\d+)(?:-v(\d+))?$/.exec(key)
  if (!match || match[2] !== event) return false
  try {
    return !!currentReminderAppointment(db,account,{
      appointmentId:Number(match[1]),event,startsAt:moscowAppointmentTimestamp(match[3],Number(match[4])),
      version:match[5] === undefined ? undefined : Number(match[5]),phone,
    },now)
  } catch { return false }
}
