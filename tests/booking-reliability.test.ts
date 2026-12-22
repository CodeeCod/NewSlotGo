import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createServer } from 'node:http';

const directory = await mkdtemp(join(tmpdir(), 'newslotgo-booking-'));
process.env.SLOTGO_DB = join(directory, 'booking.sqlite');
process.env.NODE_ENV = 'test';
const { registerRoutes } = await import('../server/routes');
const { sql } = await import('../server/storage');
const app = express();
app.use(express.json());
const server = createServer(app);
await registerRoutes(server, app);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}`;

async function api(path: string, body?: unknown, token?: string, extraHeaders: Record<string, string> = {}) {
  return fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { 'X-Slot': token } : {}),
      ...extraHeaders,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  sql.close();
  await rm(directory, { recursive: true, force: true });
});

test('parallel booking, branch isolation, move and cancellation', async () => {
  const registration = await api('/api/account/register', {
    email: 'booking-reliability@example.test', password: 'Booking-reliability-2026',
    owner: 'Тестовый владелец', company: 'Надёжность бронирования', biz: 0,
  });
  assert.equal(registration.status, 200);
  const { token } = await registration.json() as { token: string };
  // This scenario explicitly tests multi-branch booking, so enable that plan option.
  const pricingRow = sql.prepare('SELECT document FROM pricing WHERE id=1').get() as { document: string };
  const pricing = JSON.parse(pricingRow.document);
  pricing.plans = pricing.plans.map((plan: { id: string; options: string[] }) =>
    plan.id === 'start' ? { ...plan, options: [...new Set([...plan.options, 'branches'])] } : plan,
  );
  sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing));

  const branchResponse = await api('/api/private/branches', {
    id: -1, name: 'Второй филиал', address: 'Тестовый адрес', active: true,
  }, token);
  assert.equal(branchResponse.status, 200);
  const branches = await branchResponse.json() as Array<{ id: number; name: string }>;
  const branch = branches.find((item) => item.name === 'Второй филиал');
  assert.ok(branch);

  const addStaff = async (name: string, branchId: number) => {
    const response = await api('/api/private/team', {
      id: 0, name, role: 'Мастер', days: [0, 1, 2, 3, 4, 5, 6],
      from: 540, to: 1200, active: true, branch: branchId,
    }, token);
    assert.equal(response.status, 200);
    const team = await response.json() as Array<{ id: number; name: string }>;
    const member = team.find((item) => item.name === name);
    assert.ok(member);
    return member.id;
  };
  const staffA = await addStaff('Мастер первого филиала', 0);
  const staffB = await addStaff('Мастер второго филиала', branch.id);

  const pageResponse = await api('/api/private/page', undefined, token);
  assert.equal(pageResponse.status, 200);
  const { slug } = await pageResponse.json() as { slug: string };
  assert.equal((await api('/api/private/page', { enabled: true }, token)).status, 200);

  const date = new Date();
  date.setUTCDate(date.getUTCDate() + 14);
  while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
  const day = date.toISOString().slice(0, 10);
  const common = { day, service: 0, start: 600, name: 'Клиент', phone: '+79991234567' };

  const parallel = await Promise.all([
    api(`/api/book/${slug}`, { ...common, staff: staffA, branch: 0 }, undefined, { 'Idempotency-Key': 'parallel-booking-attempt-0001' }),
    api(`/api/book/${slug}`, { ...common, staff: staffA, branch: 0, name: 'Другой клиент' }, undefined, { 'Idempotency-Key': 'parallel-booking-attempt-0002' }),
  ]);
  assert.deepEqual(parallel.map((response) => response.status).sort(), [201, 409]);

  // A retried public booking request must return the original appointment.
  const idempotencyKey = 'booking-retry-test-key-2026';
  const idempotentBody = { ...common, start: 900, staff: staffA, branch: 0 };
  const firstAttempt = await api(`/api/book/${slug}`, idempotentBody, undefined, { 'Idempotency-Key': idempotencyKey });
  assert.equal(firstAttempt.status, 201);
  const firstResult = await firstAttempt.json() as { id: number };
  const retryAttempt = await api(`/api/book/${slug}`, idempotentBody, undefined, { 'Idempotency-Key': idempotencyKey });
  assert.equal(retryAttempt.status, 200);
  const retryResult = await retryAttempt.json() as { id: number };
  assert.equal(retryResult.id, firstResult.id);
  const conflictingRetry = await api(`/api/book/${slug}`, { ...idempotentBody, name: 'Другой клиент' }, undefined, { 'Idempotency-Key': idempotencyKey });
  assert.equal(conflictingRetry.status, 409);

  const otherBranch = await api(`/api/book/${slug}`, {
    ...common, staff: staffB, branch: branch.id, name: 'Клиент второго филиала',
  }, undefined, { 'Idempotency-Key': 'second-branch-booking-0001' });
  assert.equal(otherBranch.status, 201);

  const created = await api('/api/private/visits', {
    id: 0, biz: 0, staff: staffA, service: 0, start: 660,
    day, name: 'Запись для переноса', phone: '+79991234567', cancel: false,
  }, token);
  assert.equal(created.status, 200);
  const appointment = await created.json() as { id: number };
  const moved = await api('/api/private/visits', {
    id: appointment.id, biz: 0, staff: staffA, service: 0, start: 690,
    day, name: 'Запись для переноса', phone: '+79991234567', cancel: false,
  }, token);
  assert.equal(moved.status, 200);
  assert.equal((await moved.json() as { start: number }).start, 690);

  // A failed reschedule must leave the original appointment untouched.
  const blockerResponse = await api('/api/private/visits', {
    id: 0, biz: 0, staff: staffA, service: 0, start: 780,
    day, name: 'Занятый интервал', phone: '+79991234567', cancel: false,
  }, token);
  assert.equal(blockerResponse.status, 200);
  const blocker = await blockerResponse.json() as { id: number };
  const rejectedMove = await api('/api/private/visits', {
    id: appointment.id, biz: 0, staff: staffA, service: 0, start: 780,
    day, name: 'Запись для переноса', phone: '+79991234567', cancel: false,
  }, token);
  assert.equal(rejectedMove.status, 409);
  const afterRejectedMove = await api('/api/private/visits', undefined, token);
  const unchangedRows = await afterRejectedMove.json() as Array<{ id: number; start: number }>;
  assert.ok(unchangedRows.some((row) => row.id === appointment.id && row.start === 690));
  assert.ok(unchangedRows.some((row) => row.id === blocker.id && row.start === 780));

  const cancelled = await api('/api/private/visits', {
    id: appointment.id, biz: 0, staff: staffA, service: 0, start: 690,
    day, name: 'Запись для переноса', phone: '+79991234567', cancel: true,
  }, token);
  assert.equal(cancelled.status, 200);
  const list = await api('/api/private/visits', undefined, token);
  const rows = await list.json() as Array<{ id: number }>;
  assert.ok(!rows.some((row) => row.id === appointment.id));
});

test('date-only values round-trip unchanged on daylight-saving transition dates', () => {
  for (const day of ['2027-03-28', '2027-10-31']) {
    assert.equal(new Date(`${day}T00:00:00.000Z`).toISOString().slice(0, 10), day);
  }
});
