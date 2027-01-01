import test from 'node:test';
import assert from 'node:assert/strict';
import { working, type Employee } from '../shared/team';

const employee: Employee = {
  id: 1,
  name: 'Тестовый сотрудник',
  role: 'Мастер',
  days: [0, 1, 2, 3, 4],
  from: 540,
  to: 1020,
  active: true,
  branch: 0,
};

test('working accepts a slot fully inside an active employee schedule', () => {
  assert.equal(working(employee, '2026-12-21', 600, 60), true); // Monday
});

test('working rejects inactive employees', () => {
  assert.equal(working({ ...employee, active: false }, '2026-12-21', 600, 60), false);
});

test('working rejects days outside the employee work week', () => {
  assert.equal(working(employee, '2026-12-26', 600, 60), false); // Saturday
});

test('working accepts a slot starting exactly at opening time', () => {
  assert.equal(working(employee, '2026-12-21', 540, 30), true);
});

test('working rejects a slot ending after closing time', () => {
  assert.equal(working(employee, '2026-12-21', 990, 60), false);
});

test('working rejects a slot that starts before opening time', () => {
  assert.equal(working(employee, '2026-12-21', 510, 30), false);
});

test('working rejects a missing employee', () => {
  assert.equal(working(undefined, '2026-12-21', 600, 30), false);
});


test('per-day schedule uses each weekday interval independently', () => {
  const individual: Employee = {
    ...employee,
    schedule: [
      { day: 0, from: 540, to: 720 },
      { day: 1, from: 720, to: 1080 },
      { day: 2, from: 600, to: 900 },
    ],
  };
  assert.equal(working(individual, '2026-12-21', 600, 60), true); // Monday
  assert.equal(working(individual, '2026-12-21', 750, 30), false);
  assert.equal(working(individual, '2026-12-22', 750, 30), true); // Tuesday
  assert.equal(working(individual, '2026-12-22', 600, 30), false);
  assert.equal(working(individual, '2026-12-23', 870, 30), true); // Wednesday, closes at 15:00
  assert.equal(working(individual, '2026-12-23', 885, 30), false);
});

test('an empty per-day schedule means no working days', () => {
  assert.equal(working({ ...employee, schedule: [] }, '2026-12-21', 600, 30), false);
});

test('legacy employee profiles retain their previous weekly schedule semantics', () => {
  const { schedule: _schedule, ...legacy } = {
    ...employee,
    schedule: undefined,
  };
  assert.equal(working(legacy, '2026-12-21', 600, 60), true);
  assert.equal(working(legacy, '2026-12-26', 600, 60), false);
});

test('weekly capacity sums each weekday duration rather than one shared duration', async () => {
  const { weeklyCapacity } = await import('../shared/team');
  const individual: Employee = {
    ...employee,
    schedule: [
      { day: 0, from: 540, to: 720 },
      { day: 1, from: 720, to: 1080 },
    ],
  };
  assert.equal(weeklyCapacity(individual, [4, 3, 0, 0, 0, 0, 0]), 180 * 4 + 360 * 3);
});
