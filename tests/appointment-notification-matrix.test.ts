import test from 'node:test'
import assert from 'node:assert/strict'
import { dispatchAppointmentNotification } from '../server/appointments/notification-routing'
import type { AppointmentSource } from '../server/appointments/types'

const visit = { id: 91, staff: 3, day: '2027-01-20', start: 600, phone: '+79990000001' }
const templateValues = { service_name: 'Консультация', company_name: 'SlotGo' }

function run(source: AppointmentSource, eventName: 'created' | 'changed' | 'cancelled') {
  const calls: string[] = []
  const notificationArgs: unknown[] = []
  const adapters = {
    notifyVk: () => { calls.push('vk') },
    queueMax: () => { calls.push('max') },
    notifyPush: () => { calls.push('push') },
    cancelPendingGreenSmsReminders: () => { calls.push('cancel-green-reminders') },
    queueClientBookingConfirmation: (input: unknown) => { calls.push('client-email'); notificationArgs.push(input) },
    cancelClientBookingConfirmation: () => { calls.push('cancel-client-email') },
    queueGreenSms: (...args: unknown[]) => { calls.push('green-sms'); notificationArgs.push(args) },
    enqueueNotification: (...args: unknown[]) => { calls.push('owner-email'); notificationArgs.push(args) },
  }
  dispatchAppointmentNotification({
    source, eventName, account: 7, eventId: 'event-123', visit, when: '2027-01-20 в 10:00',
    clientConfirmation: source === 'public_web' && eventName === 'created' ? { appointmentId: 91, consent: true } : undefined,
    greenSms: {
      eventKey: 'appointment-91-event-123', phone: visit.phone, message: 'SlotGo: запись',
      templateValues,
    },
  }, adapters)
  return { calls, notificationArgs }
}

test('appointment notification routing covers create/update/cancel for every supported source', () => {
  const sources: AppointmentSource[] = ['public_web', 'owner', 'staff', 'telegram', 'vk', 'max', 'system']
  for (const source of sources) {
    const created = run(source, 'created')
    if (source === 'telegram') assert.deepEqual(created.calls, ['vk'])
    else {
      assert.deepEqual(created.calls, ['vk', 'max', 'push', ...(source === 'public_web' ? ['client-email'] : []), 'green-sms', 'owner-email'])
    }

    const changed = run(source, 'changed')
    if (source === 'telegram') assert.deepEqual(changed.calls, ['vk'])
    else assert.deepEqual(changed.calls, ['vk', 'max', 'cancel-green-reminders', 'cancel-client-email', 'green-sms', 'owner-email'])

    const cancelled = run(source, 'cancelled')
    if (source === 'telegram') assert.deepEqual(cancelled.calls, ['vk'])
    else assert.deepEqual(cancelled.calls, ['vk', 'max', 'cancel-green-reminders', 'cancel-client-email', 'green-sms', 'owner-email'])
  }
})

test('client email confirmation is only routed for an explicitly consented public web creation', () => {
  const publicCreation = run('public_web', 'created')
  assert.equal(publicCreation.calls.filter(call => call === 'client-email').length, 1)
  assert.deepEqual(publicCreation.notificationArgs[0], { appointmentId: 91, consent: true })

  for (const source of ['owner', 'staff', 'telegram', 'vk', 'max', 'system'] as AppointmentSource[]) {
    assert.equal(run(source, 'created').calls.includes('client-email'), false)
  }
  for (const eventName of ['changed', 'cancelled'] as const) {
    assert.equal(run('public_web', eventName).calls.includes('client-email'), false)
    assert.equal(run('public_web', eventName).calls.includes('cancel-client-email'), true)
  }
})

test('owner email dedupe remains tied to the immutable appointment event id', () => {
  const result = run('owner', 'created')
  const args = result.notificationArgs.find(value => Array.isArray(value) && value[0] === 'created') as unknown[]
  assert.ok(args)
  assert.equal(args[3], 'appointment:event-123')
})
