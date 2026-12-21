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
