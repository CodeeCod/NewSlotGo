import type Database from 'better-sqlite3'

export type AppointmentSource = 'public_web' | 'owner' | 'staff' | 'telegram' | 'vk' | 'max' | 'system'
export type AppointmentActorRole = 'guest' | 'client' | 'owner' | 'staff' | 'system'
export type AppointmentEventType = 'appointment.created' | 'appointment.updated' | 'appointment.rescheduled' | 'appointment.cancelled'
export type AppointmentStatus = 'scheduled' | 'arrived' | 'no_show' | 'completed' | 'cancelled'

export interface AppointmentContext {
  accountId: number
  source: AppointmentSource
  actor: { role: AppointmentActorRole; actorId?: number; clientId?: number; staffId?: number }
  requestId?: string
  idempotencyKey?: string
  expectedVersion?: number
}

export interface AppointmentSnapshot {
  id: number
  accountId: number
  version: number
  details: Record<string, unknown>
}

export interface AppointmentEvent {
  eventId: string
  eventType: AppointmentEventType
  accountId: number
  appointmentId: number
  appointmentVersion: number
  source: AppointmentSource
  actorRole: AppointmentActorRole
  occurredAt: number
  previousState?: AppointmentSnapshot
  currentState?: AppointmentSnapshot
  correlationId?: string
}

export interface AppointmentOperationData {
  appointmentId?: number
  details: Record<string, unknown>
}

export interface AppointmentResult<T> {
  ok: true
  data: T
  operationId: string
  replayed?: boolean
}

export interface AppointmentFailure {
  ok: false
  error: { code: AppointmentErrorCode; message: string }
}

export type AppointmentErrorCode =
  | 'APPOINTMENT_NOT_FOUND' | 'APPOINTMENT_ALREADY_CANCELLED' | 'APPOINTMENT_ALREADY_STARTED'
  | 'APPOINTMENT_VERSION_CONFLICT' | 'SLOT_NOT_AVAILABLE' | 'STAFF_UNAVAILABLE'
  | 'SERVICE_UNAVAILABLE' | 'BRANCH_UNAVAILABLE' | 'INVALID_DATE' | 'INVALID_TIME'
  | 'INVALID_APPOINTMENT' | 'PLAN_RESTRICTION' | 'ORGANIZATION_UNAVAILABLE'
  | 'VERIFICATION_REQUIRED' | 'OPERATION_NOT_ALLOWED' | 'IDEMPOTENCY_CONFLICT' | 'INTERNAL_ERROR'

export type AppointmentOutcome<T> = AppointmentResult<T> | AppointmentFailure
export type AppointmentDatabase = InstanceType<typeof Database>
export type AppointmentAvailability = (input: {
  accountId: number; details: Record<string, unknown>; excludeAppointmentId?: number
}) => boolean
export type AppointmentPolicy = (context: AppointmentContext, operation: 'create' | 'update' | 'reschedule' | 'cancel', current?: AppointmentSnapshot) => AppointmentFailure | null
export type AppointmentTransactionalHook = (input: {
  context: AppointmentContext; operation: 'create' | 'update' | 'reschedule' | 'cancel'
  previous?: AppointmentSnapshot; current?: AppointmentSnapshot; db: AppointmentDatabase
}) => Record<string, unknown> | void
