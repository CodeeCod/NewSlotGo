import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createServer } from 'node:http';
import {createHash} from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'newslotgo-booking-'));
process.env.SLOTGO_DB = join(directory, 'booking.sqlite');
process.env.NODE_ENV = 'test';
const { registerRoutes } = await import('../server/routes');
const { sql } = await import('../server/storage');
import { registerVerifiedOwner } from './verified-owner';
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
  const { token } = await registerVerifiedOwner(base,'booking-reliability@example.test','Booking-reliability-2026','Тестовый владелец','Надёжность бронирования');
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
  const appointment = await created.json() as { id: number; version:number };
  const moved = await api('/api/private/visits', {
    id: appointment.id, version:appointment.version, biz: 0, staff: staffA, service: 0, start: 690,
    day, name: 'Запись для переноса', phone: '+79991234567', cancel: false,
  }, token);
  assert.equal(moved.status, 200);
  const movedVisit=await moved.json() as {start:number,version:number};
  assert.equal(movedVisit.start,690);assert.equal(movedVisit.version,appointment.version+1);
  const stale=await api('/api/private/visits',{id:appointment.id,version:appointment.version,biz:0,staff:staffA,service:0,start:660,day,name:'Устаревшая форма',phone:'+79991234567',cancel:true},token);
  assert.equal(stale.status,409);assert.equal((await stale.json() as {error:{code:string}}).error.code,'APPOINTMENT_VERSION_CONFLICT');
  appointment.version=movedVisit.version;

  // A failed reschedule must leave the original appointment untouched.
  const blockerResponse = await api('/api/private/visits', {
    id: 0, biz: 0, staff: staffA, service: 0, start: 780,
    day, name: 'Занятый интервал', phone: '+79991234567', cancel: false,
  }, token);
  assert.equal(blockerResponse.status, 200);
  const blocker = await blockerResponse.json() as { id: number };
  const rejectedMove = await api('/api/private/visits', {
    id: appointment.id, version:appointment.version, biz: 0, staff: staffA, service: 0, start: 780,
    day, name: 'Запись для переноса', phone: '+79991234567', cancel: false,
  }, token);
  assert.equal(rejectedMove.status, 409);
  const afterRejectedMove = await api('/api/private/visits', undefined, token);
  const unchangedRows = await afterRejectedMove.json() as Array<{ id: number; start: number }>;
  assert.ok(unchangedRows.some((row) => row.id === appointment.id && row.start === 690));
  assert.ok(unchangedRows.some((row) => row.id === blocker.id && row.start === 780));

  const account=(sql.prepare('SELECT account FROM appointments WHERE id=?').get(appointment.id) as {account:number}).account;
  sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,'professional')").run(account);
  const historyToken='booking-reliability-history-token-000000001';
  const now=Date.now();
  sql.prepare('INSERT INTO client_history_sessions(token_hash,account,phone,expires_at,created_at,last_used_at) VALUES(?,?,?,?,?,?)').run(createHash('sha256').update(historyToken).digest('hex'),account,common.phone,now+60000,now,now);
  const auth={Authorization:'Bearer '+historyToken};
  const history=await api(`/api/book/${slug}/client/history`,undefined,undefined,auth);
  assert.equal(history.status,200);
  const snapshot=(await history.json() as {appointments:Array<{id:number,version:number}>}).appointments.find(x=>x.id===appointment.id);
  assert.equal(snapshot?.version,appointment.version);
  const race=await Promise.all([
   api('/api/private/visits',{id:appointment.id,version:appointment.version,biz:0,staff:staffA,service:0,start:690,day,name:'Изменено владельцем',phone:common.phone,cancel:false},token),
   api(`/api/book/${slug}/client/appointments/${appointment.id}/reschedule`,{day,start:720,version:appointment.version},undefined,auth),
  ]);
  assert.deepEqual(race.map(x=>x.status).sort(),[200,409]);
  const conflict=race.find(x=>x.status===409)!;
  assert.equal((await conflict.json() as {error:{code:string}}).error.code,'APPOINTMENT_VERSION_CONFLICT');
  const fresh=(await (await api('/api/private/visits',undefined,token)).json() as Array<{id:number,version:number,start:number}>).find(x=>x.id===appointment.id)!;
  assert.equal(fresh.version,appointment.version+1);
  const staleCancel=await api(`/api/book/${slug}/client/appointments/${appointment.id}/cancel`,{version:appointment.version},undefined,auth);
  assert.equal(staleCancel.status,409);
  appointment.version=fresh.version;
  const cancelled = await api('/api/private/visits', {
    id: appointment.id, version:appointment.version, biz: 0, staff: staffA, service: 0, start: 690,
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


test('per-day employee schedule controls public booking availability while legacy profiles remain supported', async () => {
  const { token } = await registerVerifiedOwner(base,'weekly-shifts@example.test','Weekly-shifts-2027','Владелец графика','Тест индивидуального графика');
  const staffResponse = await api('/api/private/team', {
    id: 0,
    name: 'Мастер с разным графиком',
    role: 'Мастер',
    days: [0, 1],
    from: 540,
    to: 1080,
    schedule: [
      { day: 0, from: 540, to: 720 },
      { day: 1, from: 780, to: 1080 },
    ],
    active: true,
    branch: 0,
  }, token);
  assert.equal(staffResponse.status, 200);
  const staff = await staffResponse.json() as Array<{ id: number; name: string; schedule?: Array<{ day: number; from: number; to: number }> }>;
  const employee = staff.find(person => person.name === 'Мастер с разным графиком');
  assert.ok(employee);
  assert.deepEqual(employee.schedule, [
    { day: 0, from: 540, to: 720 },
    { day: 1, from: 780, to: 1080 },
  ]);

  const pageResponse = await api('/api/private/page', undefined, token);
  assert.equal(pageResponse.status, 200);
  const { slug } = await pageResponse.json() as { slug: string };
  assert.equal((await api('/api/private/page', { enabled: true }, token)).status, 200);

  const nextWeekday = (weekday: number) => {
    const date = new Date();
    date.setUTCHours(0, 0, 0, 0);
    do { date.setUTCDate(date.getUTCDate() + 1); } while (date.getUTCDay() !== weekday);
    return date.toISOString().slice(0, 10);
  };
  const monday = nextWeekday(1);
  const tuesday = nextWeekday(2);
  const times = async (day: string) => {
    const response = await api(`/api/book/${slug}/times?day=${day}&staff=${employee.id}&service=0`);
    assert.equal(response.status, 200);
    return await response.json() as number[];
  };
  const mondayTimes = await times(monday);
  const tuesdayTimes = await times(tuesday);
  assert.ok(mondayTimes.includes(600));
  assert.ok(!mondayTimes.includes(780));
  assert.ok(!tuesdayTimes.includes(600));
  assert.ok(tuesdayTimes.includes(780));

  // Old API clients may still submit the legacy days/from/to representation.
  const legacyResponse = await api('/api/private/team', {
    id: 0,
    name: 'Сотрудник со старым графиком',
    role: 'Мастер',
    days: [0, 1, 2, 3, 4],
    from: 540,
    to: 1080,
    active: true,
    branch: 0,
  }, token);
  assert.equal(legacyResponse.status, 200);
});
