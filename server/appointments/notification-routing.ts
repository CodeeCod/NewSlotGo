import type { AppointmentSource } from './types'

export type AppointmentNotificationName = 'created' | 'changed' | 'cancelled'

export interface AppointmentNotificationRoutingInput<TVisit, TClientConfirmation = unknown> {
  source: AppointmentSource
  eventName: AppointmentNotificationName
  account: number
  eventId: string
  visit: TVisit
  when: string
  clientConfirmation?: TClientConfirmation
  greenSms: {
    eventKey: string
    phone: string
    message: string
    templateValues: Record<string, string>
  }
}

export interface AppointmentNotificationRoutingAdapters<TVisit, TClientConfirmation = unknown> {
  notifyVk: (account: number, visit: TVisit, eventName: AppointmentNotificationName) => unknown
  queueMax: (account: number, visit: TVisit, eventName: AppointmentNotificationName) => unknown
  notifyPush: (account: number, visit: TVisit) => unknown
  cancelPendingGreenSmsReminders: (account: number, appointmentId: number) => unknown
  queueClientBookingConfirmation: (input: TClientConfirmation) => unknown
  cancelClientBookingConfirmation: (account: number, appointmentId: number) => unknown
  queueGreenSms: (
    account: number, eventName: AppointmentNotificationName, eventKey: string,
    phone: string, message: string, templateValues: Record<string, string>,
  ) => unknown
  enqueueNotification: (
    eventName: AppointmentNotificationName, account: number, detail: string, dedupeKey: string,
  ) => unknown
}

/**
 * Routes one committed appointment event to the channel adapters.
 * Provider adapters remain responsible for their own tariff and consent checks.
 */
export function dispatchAppointmentNotification<TVisit extends { id: number }, TClientConfirmation = unknown>(
  input: AppointmentNotificationRoutingInput<TVisit, TClientConfirmation>,
  adapters: AppointmentNotificationRoutingAdapters<TVisit, TClientConfirmation>,
) {
  adapters.notifyVk(input.account, input.visit, input.eventName)

  // Telegram has its own transactional hooks for MAX/Push/SMS/email confirmations
  // and reminders. Keep only the VK fanout here for Telegram-originated events.
  if (input.source === 'telegram') return

  adapters.queueMax(input.account, input.visit, input.eventName)

  if (input.eventName === 'created') adapters.notifyPush(input.account, input.visit)
  if (input.eventName === 'changed' || input.eventName === 'cancelled') {
    adapters.cancelPendingGreenSmsReminders(input.account, input.visit.id)
  }

  if (input.eventName === 'created' && input.source === 'public_web' && input.clientConfirmation !== undefined) {
    adapters.queueClientBookingConfirmation(input.clientConfirmation)
  }
  if (input.eventName === 'changed' || input.eventName === 'cancelled') {
    adapters.cancelClientBookingConfirmation(input.account, input.visit.id)
  }

  adapters.queueGreenSms(
    input.account, input.eventName, input.greenSms.eventKey, input.greenSms.phone,
    input.greenSms.message, input.greenSms.templateValues,
  )
  adapters.enqueueNotification(input.eventName, input.account, input.when + ' МСК', 'appointment:' + input.eventId)
}
