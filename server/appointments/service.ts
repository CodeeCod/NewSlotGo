import { createHash, randomUUID } from 'node:crypto'
import type { AppointmentDatabase, AppointmentContext, AppointmentEventType, AppointmentOutcome, AppointmentSnapshot, AppointmentTransactionalHook } from './types'
import { appointmentFailure } from './errors'
import { AppointmentRepository } from './repository'
import { normalizePhone } from '../../shared/phone'
import { checkAppointmentAccess, checkAppointmentDetails, type AppointmentAccess, validateAppointmentContext } from './policies'
import { getAvailableSlots as calculateAvailableSlots, type AvailabilityRequest } from './availability'
import { cancelAppointmentReminderJobs, syncAppointmentReminderJobs } from './reminder-scheduler'

class CrmVersionConflict extends Error {}

type Operation = 'create' | 'update' | 'reschedule' | 'cancel'
interface ServiceDependencies {
  access?: AppointmentAccess
  phoneVerification?: {
    required: (accountId:number)=>boolean
    consume: (accountId:number,phone:string)=>boolean
  }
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
    if (validateAppointmentContext(context) || context.actor.role==='guest') return null
    const row=this.repository.get(context.accountId, appointmentId)
    if (!row || (context.actor.role==='staff' && row.details.staff!==context.actor.staffId) ||
        (context.actor.role==='client' && (!context.actor.clientId || row.details.clientId!==context.actor.clientId))) return null
    return row
  }

  getAvailableSlots(context: AppointmentContext, input: Omit<AvailabilityRequest, 'accountId'>): number[] {
    return calculateAvailableSlots(this.db, { ...input, accountId: context.accountId })
  }

  private check(context: AppointmentContext, operation: Operation, previous: AppointmentSnapshot|undefined, details: Record<string, unknown>) {
    if (previous && context.expectedVersion !== undefined && previous.version !== context.expectedVersion)
      return appointmentFailure('APPOINTMENT_VERSION_CONFLICT')
    if (this.dependencies.isAllowed && !this.dependencies.isAllowed(context,operation,previous))
      return appointmentFailure('OPERATION_NOT_ALLOWED')
    const invalid=checkAppointmentDetails(context,operation,previous,details,this.now())
    if (invalid) return invalid
    if (operation!=='cancel' && this.dependencies.isAvailable &&
        !this.dependencies.isAvailable({context,operation,previous,details,db:this.db}))
      return appointmentFailure('SLOT_NOT_AVAILABLE')
    return null
  }

  validateAppointment(context: AppointmentContext, details: Record<string, unknown>, excludeAppointmentId?: number): AppointmentOutcome<Record<string, unknown>> {
    const operation=excludeAppointmentId===undefined?'create':'update'
    const denied=validateAppointmentContext(context) || checkAppointmentAccess(context,operation,this.dependencies.access)
    if (denied) return denied
    if (!details || typeof details!=='object' || Array.isArray(details)) return appointmentFailure('INVALID_APPOINTMENT')
    const previous=excludeAppointmentId===undefined?undefined:this.repository.get(context.accountId,excludeAppointmentId)??undefined
    if (excludeAppointmentId!==undefined && !previous) return appointmentFailure('APPOINTMENT_NOT_FOUND')
    const invalid=this.check(context,operation,previous,details)
    if (invalid) return invalid
    return {ok:true,data:details,operationId:context.requestId??'validation'}
  }

  private execute(operation: Operation, context: AppointmentContext, appointmentId: number | undefined,
    details: Record<string, unknown>): AppointmentOutcome<AppointmentSnapshot> {
    const contextFailure = validateAppointmentContext(context)
    if (contextFailure) return contextFailure
    if (!details || typeof details !== 'object' || Array.isArray(details)) return appointmentFailure('INVALID_APPOINTMENT')
    if (typeof details.phone==='string') details={...details,phone:normalizePhone(details.phone)??details.phone}
    const operationId = context.idempotencyKey || context.requestId || randomUUID()
    const requestHash = createHash('sha256').update(JSON.stringify({
      operation, appointmentId: appointmentId ?? null, details, source:context.source,
      expectedVersion:context.expectedVersion, role:context.actor.role, actorId:context.actor.actorId, staffId:context.actor.staffId, clientId:context.actor.clientId,
    })).digest('hex')
    try {
      return this.db.transaction((): AppointmentOutcome<AppointmentSnapshot> => {
        const denied=checkAppointmentAccess(context,operation,this.dependencies.access)
        if (denied) return denied
        if (operation!=='create' && (!Number.isSafeInteger(context.expectedVersion) || Number(context.expectedVersion)<1))
           return appointmentFailure('APPOINTMENT_VERSION_CONFLICT')
         const replay = this.repository.getOperation(context.accountId, operationId)
        if (replay) {
          if (replay.requestHash !== requestHash) return appointmentFailure('IDEMPOTENCY_CONFLICT')
          return { ok: true, data: JSON.parse(replay.response) as AppointmentSnapshot, operationId, replayed: true }
        }
        const previous = appointmentId === undefined ? undefined : this.repository.get(context.accountId, appointmentId) ?? undefined
        if (appointmentId !== undefined && !previous) return appointmentFailure('APPOINTMENT_NOT_FOUND')
        const invalid=this.check(context,operation,previous,details)
        if (invalid) return invalid
        const validationFailure = this.dependencies.validate?.(context, operation, previous, details)
        if (validationFailure) return validationFailure
        const verification=this.dependencies.phoneVerification
        if (operation==='create' && context.actor.role==='guest' && verification?.required(context.accountId) &&
            !verification.consume(context.accountId,String(details.phone)))
          return appointmentFailure('VERIFICATION_REQUIRED','Сначала подтвердите номер телефона по SMS.')
        const now = this.now()
        let current: AppointmentSnapshot | null
        if (operation === 'create') current = this.repository.insert(context.accountId, details)
        else if (operation === 'cancel') current = this.repository.delete(previous!) ? previous! : null
        else current = this.repository.update(previous!, { ...previous!.details, ...details })
        if (!current) return appointmentFailure('APPOINTMENT_VERSION_CONFLICT')
        const eventType: AppointmentEventType = operation === 'create' ? 'appointment.created'
          : operation === 'cancel' ? 'appointment.cancelled'
          : (operation === 'reschedule' || (operation === 'update' && (previous!.details.day!==current.details.day || previous!.details.start!==current.details.start))) ? 'appointment.rescheduled' : 'appointment.updated'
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
