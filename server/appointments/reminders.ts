export type AppointmentReminderKind = 'reminder24h' | 'reminder2h'

export interface AppointmentReminderScheduleItem {
  event: AppointmentReminderKind
  dueAt: number
  latestAt: number
}

const HOUR = 60 * 60_000

/** SlotGo appointment wall-clock values are currently stored in Europe/Moscow (UTC+3). */
export function moscowAppointmentTimestamp(day: string, startMinutes: number): number {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(day) || !Number.isInteger(startMinutes) || startMinutes < 0 || startMinutes > 1439) {
    throw new TypeError('Invalid appointment date or start time')
  }
  const [year, month, date] = day.split('-').map(Number)
  const calendarDate = new Date(Date.UTC(year, month - 1, date))
  if (calendarDate.getUTCFullYear() !== year || calendarDate.getUTCMonth() !== month - 1 || calendarDate.getUTCDate() !== date) {
    throw new TypeError('Invalid appointment date or start time')
  }
  return Date.UTC(year, month - 1, date, Math.floor(startMinutes / 60) - 3, startMinutes % 60)
}

/** One shared timing policy for every reminder channel. */
export function getAppointmentReminderSchedule(startAt: number): AppointmentReminderScheduleItem[] {
  if (!Number.isFinite(startAt)) throw new TypeError('Invalid appointment timestamp')
  return [
    { event: 'reminder24h', dueAt: startAt - 24 * HOUR, latestAt: startAt - 3 * HOUR },
    { event: 'reminder2h', dueAt: startAt - 2 * HOUR, latestAt: startAt - 15 * 60_000 },
  ]
}

/** Returns the reminder window currently eligible for enqueueing, if any. */
export function getDueAppointmentReminder(startAt: number, now: number): AppointmentReminderScheduleItem | null {
  return getAppointmentReminderSchedule(startAt).find(item => now >= item.dueAt && now < item.latestAt) ?? null
}
