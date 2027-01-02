import { createHash, randomUUID } from 'node:crypto'
import type { AppointmentDatabase, AppointmentContext, AppointmentEventType, AppointmentOutcome, AppointmentSnapshot, AppointmentTransactionalHook } from './types'
import { appointmentFailure } from './errors'
import { AppointmentRepository } from './repository'
import { validateAppointmentContext } from './policies'
import { getAvailableSlots as calculateAvailableSlots, type AvailabilityRequest } from './availability'
import { cancelAppointmentReminderJobs, syncAppointmentReminderJobs } from './reminder-scheduler'

class CrmVersionConflict extends Error {}

type Operation = 'create' | 'update' | 'reschedule' | 'cancel'
interface ServiceDependencies {
  isAllowed?: (context: AppointmentContext, operation: Operation, current?: AppointmentSnapshot) => boolean
  validate?: (context: AppointmentContext, operation: Operation, current: AppointmentSnapshot | undefined, details: Record<string, unknown>) => import('./types').AppointmentFailure | null
  isAvailable?: (input: { context: AppointmentContext; operation: Operation; previous?: AppointmentSnapshot; details: Record<string, unknown>; db: AppointmentDatabase }) => boolean
  syncCrm?: AppointmentTransactionalHook
  syncReminders?: AppointmentTransactionalHook
  syncAudit?: AppointmentTransactionalHook
  enqueueDelivery?: (eventId: string, eventType: AppointmentEventType, current?: AppointmentSnapshot, previous?: AppointmentSnapshot) => void
  dispatchNotifications?: boolean
  now?: () => number
}

export class AppointmentService {
  private readonly repository: AppointmentRepository
  private readonly now: () => number

  constructor(private readonly db: AppointmentDatabase, private readonly dependencies: ServiceDependencies = {}) {
    this.repository = new AppointmentRepository(db)
    this.now = dependencies.now ?? Date.now
  }

  getAppointment(context: AppointmentContext, appointmentId: number): AppointmentSnapshot | null {
    return this.repository.get(context.accountId, appointmentId)
  }

  getAvailableSlots(context: AppointmentContext, input: Omit<AvailabilityRequest, 'accountId'>): number[] {
    return calculateAvailableSlots(this.db, { ...input, accountId: context.accountId })
  }

  validateAppointment(context: AppointmentContext, details: Record<string, unknown>, excludeAppointmentId?: number): AppointmentOutcome<Record<string, unknown>> {
    const contextFailure = validateAppointmentContext(context)
    if (contextFailure) return contextFailure
    if (!details || typeof details !== 'object') return appointmentFailure('INVALID_APPOINTMENT')
    if (typeof details.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(details.day)) return appointmentFailure('INVALID_DATE')
    if (!Number.isInteger(details.start) || Number(details.start) < 0 || Number(details.start) > 1439) return appointmentFailure('INVALID_TIME')
    if (this.dependencies.isAvailable && !this.dependencies.isAvailable({
      context, operation: excludeAppointmentId === undefined ? 'create' : 'update',
      previous: excludeAppointmentId === undefined ? undefined : this.repository.get(context.accountId, excludeAppointmentId) ?? undefined,
      details, db: this.db,
    })) return appointmentFailure('SLOT_NOT_AVAILABLE')
    return { ok: true, data: details, operationId: context.requestId ?? 'validation' }
  }

  private execute(operation: Operation, context: AppointmentContext, appointmentId: number | undefined,
    details: Record<string, unknown>): AppointmentOutcome<AppointmentSnapshot> {
    const contextFailure = validateAppointmentContext(context)
    if (contextFailure) return contextFailure
    if (!details || typeof details !== 'object') return appointmentFailure('INVALID_APPOINTMENT')
    const operationId = context.idempotencyKey || context.requestId || randomUUID()
    const requestHash = createHash('sha256').update(JSON.stringify({ operation, appointmentId: appointmentId ?? null, details })).digest('hex')
    try {
      return this.db.transaction((): AppointmentOutcome<AppointmentSnapshot> => {
        const replay = this.repository.getOperation(context.accountId, operationId)
        if (replay) {
          if (replay.requestHash !== requestHash) return appointmentFailure('IDEMPOTENCY_CONFLICT')
          return { ok: true, data: JSON.parse(replay.response) as AppointmentSnapshot, operationId, replayed: true }
        }
        const previous = appointmentId === undefined ? undefined : this.repository.get(context.accountId, appointmentId) ?? undefined
        if (appointmentId !== undefined && !previous) return appointmentFailure('APPOINTMENT_NOT_FOUND')
        if (previous && context.expectedVersion !== undefined && previous.version !== context.expectedVersion) {
          return appointmentFailure('APPOINTMENT_VERSION_CONFLICT')
        }
        if (this.dependencies.isAllowed && !this.dependencies.isAllowed(context, operation, previous)) {
          return appointmentFailure('OPERATION_NOT_ALLOWED')
        }
        if (operation !== 'cancel' && this.dependencies.isAvailable &&
            !this.dependencies.isAvailable({ context, operation, previous, details, db: this.db })) {
          return appointmentFailure('SLOT_NOT_AVAILABLE')
        }
        const validationFailure = this.dependencies.validate?.(context, operation, previous, details)
        if (validationFailure) return validationFailure
        if (previous?.details.status === 'cancelled') return appointmentFailure('APPOINTMENT_ALREADY_CANCELLED')
        const now = this.now()
        let current: AppointmentSnapshot | null
        if (operation === 'create') current = this.repository.insert(context.accountId, details)
        else if (operation === 'cancel') current = this.repository.delete(previous!) ? previous! : null
        else current = this.repository.update(previous!, { ...previous!.details, ...details })
        if (!current) return appointmentFailure('APPOINTMENT_VERSION_CONFLICT')
        const eventType: AppointmentEventType = operation === 'create' ? 'appointment.created'
          : operation === 'cancel' ? 'appointment.cancelled'
          : operation === 'reschedule' ? 'appointment.rescheduled' : 'appointment.updated'
        const hookInput = { context, operation, previous, current, db: this.db }
        const crmPatch = this.dependencies.syncCrm?.(hookInput)
        if (operation !== 'cancel' && crmPatch && !this.repository.replaceDetails(current, { ...current.details, ...crmPatch })) {
          throw new CrmVersionConflict()
        }
        this.dependencies.syncReminders?.(hookInput)
        this.dependencies.syncAudit?.(hookInput)
        current = this.repository.get(context.accountId, current.id) ?? current
        if (operation === 'cancel') cancelAppointmentReminderJobs(this.db, context.accountId, current.id, now)
        else syncAppointmentReminderJobs(this.db, current, now, previous?.version)
        const event = this.repository.saveEvent({
          eventType, accountId: context.accountId, appointmentId: current.id, appointmentVersion: current.version,
          source: context.source, actorRole: context.actor.role, occurredAt: now,
          ...(previous ? { previousState: previous } : {}), ...(operation === 'cancel' ? {} : { currentState: current }),
          correlationId: context.requestId,
        })
        if (this.dependencies.dispatchNotifications) {
          this.repository.enqueue(event.eventId, 'slotgo_fanout', 'account:' + context.accountId, event, now)
        }
        this.dependencies.enqueueDelivery?.(event.eventId, event.eventType, current, previous)
        this.repository.saveOperation(context.accountId, operationId, requestHash, current, now)
        return { ok: true, data: current, operationId }
      }).immediate()
    } catch (error) {
      if (error instanceof CrmVersionConflict) return appointmentFailure('APPOINTMENT_VERSION_CONFLICT')
      return appointmentFailure('INTERNAL_ERROR')
    }
  }

  createAppointment(context: AppointmentContext, details: Record<string, unknown>) {
    return this.execute('create', context, undefined, details)
  }

  updateAppointment(context: AppointmentContext, appointmentId: number, details: Record<string, unknown>) {
    return this.execute('update', context, appointmentId, details)
  }

  rescheduleAppointment(context: AppointmentContext, appointmentId: number, details: Record<string, unknown>) {
    return this.execute('reschedule', context, appointmentId, details)
  }

  cancelAppointment(context: AppointmentContext, appointmentId: number) {
    return this.execute('cancel', context, appointmentId, {})
  }
}
