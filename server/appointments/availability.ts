import { assigned, shift, type Service } from '../../shared/model'
import { working, type Employee } from '../../shared/team'
import { moscowAppointmentTimestamp } from './reminders'
import type { AppointmentDatabase } from './types'

export interface AvailabilityRequest {
  accountId: number
  day: string
  staffId: number
  serviceId: number
  durationMinutes: number
  openingMinute?: number
  closingMinute?: number
  stepMinutes?: number
  nowDay: string
  nowMinute: number
  excludeAppointmentId?: number
  isWorking: (day: string, start: number, duration: number) => boolean
  isServiceAvailable: () => boolean
  getServiceDuration: (serviceId: number) => number | null
  isStaffAvailable: () => boolean
}

export function getAvailableSlots(db: AppointmentDatabase, input: AvailabilityRequest): number[] {
  const { accountId, day, staffId, durationMinutes, nowDay, nowMinute } = input
  if (!Number.isSafeInteger(accountId) || accountId <= 0 ||
      !Number.isSafeInteger(staffId) || staffId <= 0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !Number.isInteger(durationMinutes) || durationMinutes <= 0 ||
      !input.isServiceAvailable() || !input.isStaffAvailable()) return []

  try { moscowAppointmentTimestamp(day,0) } catch { return [] }
  if (day > shift(nowDay,90)) return []
  const opening = input.openingMinute ?? 540
  const closing = input.closingMinute ?? 1200
  const step = input.stepMinutes ?? 15
  if (!Number.isInteger(opening) || !Number.isInteger(closing) || !Number.isInteger(step) ||
      step <= 0 || closing <= opening) return []

  const rows = db.prepare(`SELECT id,details FROM appointments
    WHERE account=? AND json_extract(details,'$.staff')=? AND json_extract(details,'$.day')=?`)
    .all(accountId, staffId, day) as Array<{ id: number; details: string }>
  const busy = rows.flatMap(row => {
    if (row.id === input.excludeAppointmentId) return []
    try {
      const details = JSON.parse(row.details) as { start?: number; service?: number; duration?: number }
      if (!Number.isInteger(details.start)) return []
      const duration = Number.isInteger(details.duration) && Number(details.duration) > 0
        ? Number(details.duration) : input.getServiceDuration(Number(details.service))
      if (!duration || !Number.isInteger(duration) || duration <= 0) return []
      return [{ start: Number(details.start), end: Number(details.start) + duration }]
    } catch { return [] }
  })

  const slots: number[] = []
  for (let start = opening; start + durationMinutes <= closing; start += step) {
    if (day < nowDay || (day === nowDay && start <= nowMinute)) continue
    if (!input.isWorking(day, start, durationMinutes)) continue
    if (busy.some(interval => interval.start < start + durationMinutes && interval.end > start)) continue
    slots.push(start)
  }
  return slots
}

/** Adapters supply tenant-scoped data. All channels use the same local clock and schedule. */
export function scheduledSlots(db: AppointmentDatabase, input: {
  accountId: number; day: string; staffId: number; serviceId: number; branchId: number
  employee?: Employee; items: Service[]; branchActive: boolean; now: number
  excludeAppointmentId?: number; allowInactiveCurrent?: boolean
}) {
  const {accountId,day,staffId,serviceId,branchId,employee,items,excludeAppointmentId}=input
  const service=items[serviceId]
  if (!input.branchActive || !employee?.active || employee.id !== staffId ||
      (employee.branch ?? 0) !== branchId || !service || (!service.active && !(input.allowInactiveCurrent && excludeAppointmentId)) ||
      !assigned(service,staffId,branchId)) return []
  const local=new Date(input.now+3*60*60_000)
  return getAvailableSlots(db,{
    accountId, day, staffId, serviceId, durationMinutes:service.minutes, excludeAppointmentId,
    nowDay:local.toISOString().slice(0,10), nowMinute:local.getUTCHours()*60+local.getUTCMinutes(),
    isWorking:(date,start,duration)=>working(employee,date,start,duration),
    isServiceAvailable:()=>true, isStaffAvailable:()=>true,
    getServiceDuration:id=>items[id]?.minutes??null,
  })
}
