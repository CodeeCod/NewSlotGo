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
