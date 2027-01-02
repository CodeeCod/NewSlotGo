import test from 'node:test'
import assert from 'node:assert/strict'
import { getAppointmentReminderSchedule, getDueAppointmentReminder, moscowAppointmentTimestamp } from '../server/appointments/reminders'

const HOUR = 60 * 60_000

test('Moscow wall-clock appointment time is converted to a stable UTC timestamp', () => {
  assert.equal(moscowAppointmentTimestamp('2027-01-03', 10 * 60 + 30), Date.UTC(2027, 0, 3, 7, 30))
})

test('shared reminder schedule exposes the same 24-hour and 2-hour windows to all channels', () => {
  const startAt = Date.UTC(2027, 0, 3, 7, 30)
  assert.deepEqual(getAppointmentReminderSchedule(startAt), [
    { event: 'reminder24h', dueAt: startAt - 24 * HOUR, latestAt: startAt - 3 * HOUR },
    { event: 'reminder2h', dueAt: startAt - 2 * HOUR, latestAt: startAt - 15 * 60_000 },
  ])
})

test('reminder eligibility preserves the existing delivery windows and strict boundaries', () => {
  const startAt = Date.UTC(2027, 0, 3, 7, 30)
  const schedule = getAppointmentReminderSchedule(startAt)
  assert.equal(getDueAppointmentReminder(startAt, schedule[0].dueAt - 1), null)
  assert.equal(getDueAppointmentReminder(startAt, schedule[0].dueAt)?.event, 'reminder24h')
  assert.equal(getDueAppointmentReminder(startAt, schedule[0].latestAt), null)
  assert.equal(getDueAppointmentReminder(startAt, schedule[1].dueAt)?.event, 'reminder2h')
  assert.equal(getDueAppointmentReminder(startAt, schedule[1].latestAt), null)
})

test('reminder schedule rejects invalid appointment timestamps and wall-clock input', () => {
  assert.throws(() => moscowAppointmentTimestamp('2027-13-40', 600), /Invalid appointment/)
  assert.throws(() => moscowAppointmentTimestamp('2027-01-03', 1440), /Invalid appointment/)
  assert.throws(() => getAppointmentReminderSchedule(Number.NaN), /Invalid appointment/)
})
