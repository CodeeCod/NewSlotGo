import { normalizePhone } from '../../shared/phone'
import { moscowAppointmentTimestamp } from './reminders'
import type { AppointmentSnapshot, AppointmentPolicy } from './types'
import type { AppointmentContext, AppointmentFailure } from './types'
import { appointmentFailure } from './errors'

const sources = new Set(['public_web', 'owner', 'staff', 'telegram', 'vk', 'max', 'system'])
const roles = new Set(['guest', 'client', 'owner', 'staff', 'system'])

export function validateAppointmentContext(context: AppointmentContext): AppointmentFailure | null {
  if (!context || !Number.isSafeInteger(context.accountId) || context.accountId <= 0 ||
      !sources.has(String(context.source)) || !context.actor || !roles.has(String(context.actor.role))) {
    return appointmentFailure('INVALID_APPOINTMENT')
  }
  if (context.actor.actorId !== undefined &&
      (!Number.isSafeInteger(context.actor.actorId) || context.actor.actorId <= 0)) {
    return appointmentFailure('OPERATION_NOT_ALLOWED')
  }
  if (context.actor.role === 'staff' &&
      (!Number.isSafeInteger(context.actor.staffId) || Number(context.actor.staffId) <= 0)) {
    return appointmentFailure('OPERATION_NOT_ALLOWED')
  }
  // Telegram clients are authorized by the linked chat/phone + appointment lookup in the adapter;
  // public-web client actions must carry the CRM client identity in the trusted context.
  if (context.actor.role === 'client' && context.source !== 'telegram' &&
      (!Number.isSafeInteger(context.actor.clientId) || Number(context.actor.clientId) <= 0)) {
    return appointmentFailure('OPERATION_NOT_ALLOWED')
  }
  return null
}

type Operation = Parameters<AppointmentPolicy>[1]
export type AppointmentAccess = (accountId:number) => {
  blocked:boolean; calendar:boolean; online:boolean; crm:boolean; telegram:boolean
  staffActive:(staffId:number)=>boolean
}

export function checkAppointmentAccess(context:AppointmentContext, operation:Operation, access?:AppointmentAccess) {
  const {actor,source}=context
  if (actor.role==='guest' && operation!=='create') return appointmentFailure('OPERATION_NOT_ALLOWED')
  if (actor.role==='client' && operation==='update') return appointmentFailure('OPERATION_NOT_ALLOWED')
  if (source==='owner' && actor.role!=='owner' || source==='staff' && actor.role!=='staff' ||
      source==='public_web' && actor.role!=='guest' && actor.role!=='client') return appointmentFailure('OPERATION_NOT_ALLOWED')
  if (!access) return null
  const flags=access(context.accountId)
  if (flags.blocked || (source==='public_web' && !flags.online)) return appointmentFailure('ORGANIZATION_UNAVAILABLE')
  if (!flags.calendar || (source==='telegram' && !flags.telegram) ||
      (source==='public_web' && actor.role==='client' && !flags.crm)) return appointmentFailure('PLAN_RESTRICTION')
  if (actor.role==='staff' && !flags.staffActive(actor.staffId!)) return appointmentFailure('STAFF_UNAVAILABLE')
  return null
}

export function checkAppointmentDetails(context:AppointmentContext, operation:Operation,
  previous:AppointmentSnapshot|undefined, patch:Record<string,unknown>, now:number): AppointmentFailure|null {
  const actor=context.actor
  const current=previous?.details
  const candidate={...current,...patch}
  if (actor.role==='staff' && ((current && current.staff!==actor.staffId) || candidate.staff!==actor.staffId))
    return appointmentFailure('OPERATION_NOT_ALLOWED')
  if (actor.role==='client' && current) {
    if (actor.clientId!==undefined && current.clientId!==actor.clientId) return appointmentFailure('OPERATION_NOT_ALLOWED')
    if (Object.keys(patch).some(key=>key!=='day' && key!=='start')) return appointmentFailure('OPERATION_NOT_ALLOWED')
  }
  if (current?.status==='cancelled') return appointmentFailure('APPOINTMENT_ALREADY_CANCELLED')
  if (current && (actor.role==='client'||context.source==='telegram') && (operation==='cancel'||operation==='reschedule')) {
    try {
      if (moscowAppointmentTimestamp(String(current.day),current.start as number)<=now) return appointmentFailure('APPOINTMENT_ALREADY_STARTED')
    } catch { return appointmentFailure('INVALID_DATE') }
  }
  if (operation==='cancel') return null
  if (typeof candidate.day!=='string') return appointmentFailure('INVALID_DATE')
  try { moscowAppointmentTimestamp(candidate.day,0) } catch { return appointmentFailure('INVALID_DATE') }
  if (!Number.isInteger(candidate.start)||Number(candidate.start)<0||Number(candidate.start)>1439) return appointmentFailure('INVALID_TIME')
  if (!Number.isSafeInteger(candidate.staff)||Number(candidate.staff)<=0) return appointmentFailure('STAFF_UNAVAILABLE')
  if (!Number.isSafeInteger(candidate.service)||Number(candidate.service)<0) return appointmentFailure('SERVICE_UNAVAILABLE')
  if (candidate.branch!==undefined && (!Number.isSafeInteger(candidate.branch)||Number(candidate.branch)<0)) return appointmentFailure('BRANCH_UNAVAILABLE')
  // Legacy visits can lack contact fields. A status-only transition never edits them.
  if (operation==='update' && current && actor.role==='owner' &&
      Object.keys(patch).every(key=>key==='visitStatus'||key==='visitStatusUpdatedAt') &&
      ['arrived','completed','no_show'].includes(String(patch.visitStatus))) {
    const allowed = patch.visitStatus==='completed' ? current.visitStatus==='arrived' : current.visitStatus===undefined
    return allowed ? null : appointmentFailure('OPERATION_NOT_ALLOWED')
  }
  if ('visitStatus' in patch || 'visitStatusUpdatedAt' in patch) return appointmentFailure('OPERATION_NOT_ALLOWED')
  if (typeof candidate.name!=='string'||!candidate.name.trim()||typeof candidate.phone!=='string'||!normalizePhone(candidate.phone))
    return appointmentFailure('INVALID_APPOINTMENT')
  return null
}
