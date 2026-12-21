import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createServer } from 'node:http';

const directory = await mkdtemp(join(tmpdir(), 'newslotgo-critical-security-'));
process.env.SLOTGO_DB = join(directory, 'critical-security.sqlite');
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
const baseUrl = `http://127.0.0.1:${address.port}`;

async function api(path: string, options: RequestInit = {}) {
  return fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
  });
}

function json(body: unknown): RequestInit {
  return { method: 'POST', body: JSON.stringify(body) };
}

async function register(email: string, company: string) {
  const response = await api('/api/account/register', json({
    email,
    password: 'Critical-test-password-2026',
    owner: 'Тестовый владелец',
    company,
    biz: 0,
  }));
  assert.equal(response.status, 200);
  return (await response.json()) as { token: string };
}

async function createVisit(token: string, name: string, staff: number) {
  const dayDate = new Date();
  dayDate.setUTCDate(dayDate.getUTCDate() + 21);
  const day = dayDate.toISOString().slice(0, 10);
  const response = await api('/api/private/visits', {
    ...json({
      id: 0,
      biz: 0,
      staff,
      service: 0,
      start: 600,
      day,
      name,
      phone: '+79991234567',
      cancel: false,
    }),
    headers: { 'X-Slot': token },
  });
  assert.equal(response.status, 200);
  return (await response.json()) as { id: number; day: string; staff: number };
}

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  sql.close();
  await rm(directory, { recursive: true, force: true });
});

test('owner sessions cannot read or cancel another organization appointments', async () => {
  const first = await register('tenant-a@example.test', 'Организация А');
  const second = await register('tenant-b@example.test', 'Организация Б');

  const addStaff = async (token: string, name: string) => {
    const response = await api('/api/private/team', {
      ...json({
        id: 0,
        name,
        role: 'Мастер',
        days: [0, 1, 2, 3, 4, 5, 6],
        from: 540,
        to: 1200,
        active: true,
      }),
      headers: { 'X-Slot': token },
    });
    assert.equal(response.status, 200);
    const team = await response.json() as Array<{ id: number; name: string }>;
    const member = team.find((item) => item.name === name);
    assert.ok(member);
    return member.id;
  };

  const firstStaff = await addStaff(first.token, 'Мастер организации А');
  const secondStaff = await addStaff(second.token, 'Мастер организации Б');
  const firstVisit = await createVisit(first.token, 'Клиент организации А', firstStaff);
  const secondVisit = await createVisit(second.token, 'Клиент организации Б', secondStaff);

  const firstList = await api('/api/private/visits', {
    headers: { 'X-Slot': first.token },
  });
  assert.equal(firstList.status, 200);
  const firstRows = await firstList.json() as Array<{ id: number; name: string }>;
  assert.ok(firstRows.some((row) => row.id === firstVisit.id));
  assert.ok(!firstRows.some((row) => row.id === secondVisit.id));

  const forgedCancel = await api('/api/private/visits', {
    ...json({
      id: secondVisit.id,
      biz: 0,
      staff: firstStaff,
      service: 0,
      start: 600,
      day: secondVisit.day,
      name: 'Попытка чужой отмены',
      phone: '+79991234567',
      cancel: true,
    }),
    headers: { 'X-Slot': first.token },
  });
  assert.equal(forgedCancel.status, 409);

  const secondList = await api('/api/private/visits', {
    headers: { 'X-Slot': second.token },
  });
  assert.equal(secondList.status, 200);
  const secondRows = await secondList.json() as Array<{ id: number }>;
  assert.ok(secondRows.some((row) => row.id === secondVisit.id));
});

test('password reset rejects expired and wrong-purpose tokens and revokes active sessions', async () => {
  const email = 'password-reset@example.test';
  const registration = await register(email, 'Восстановление пароля');
  const owner = sql.prepare('SELECT id FROM owners WHERE email=?').get(email) as { id: number };
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');

  const expiredToken = 'expired-owner-reset-token-2026-with-valid-length';
  sql.prepare('INSERT INTO password_resets VALUES(?,?,?,?,?)')
    .run(digest(expiredToken), 'owner', owner.id, null, Date.now() - 1);

  const expired = await api('/api/account/password/reset', json({
    token: expiredToken,
    password: 'Another-critical-password-2026',
  }));
  assert.equal(expired.status, 400);

  const wrongPurposeToken = 'staff-purpose-reset-token-2026-with-valid-length';
  sql.prepare('INSERT INTO password_resets VALUES(?,?,?,?,?)')
    .run(digest(wrongPurposeToken), 'staff', owner.id, 1, Date.now() + 60_000);

  const wrongPurpose = await api('/api/account/password/reset', json({
    token: wrongPurposeToken,
    password: 'Another-critical-password-2026',
  }));
  assert.equal(wrongPurpose.status, 400);
  assert.equal(
    sql.prepare('SELECT count(*) AS count FROM password_resets WHERE token=?')
      .get(digest(wrongPurposeToken))?.count,
    1,
  );

  const activeLogin = await api('/api/account/login', json({
    email,
    password: 'Critical-test-password-2026',
  }));
  assert.equal(activeLogin.status, 200);
  const active = await activeLogin.json() as { token: string };

  const validToken = 'valid-owner-reset-token-2026-with-valid-length';
  sql.prepare('INSERT INTO password_resets VALUES(?,?,?,?,?)')
    .run(digest(validToken), 'owner', owner.id, null, Date.now() + 60_000);

  const reset = await api('/api/account/password/reset', json({
    token: validToken,
    password: 'Replacement-critical-password-2026',
  }));
  assert.equal(reset.status, 200);

  const revokedSession = await api('/api/private/me', {
    headers: { 'X-Slot': active.token },
  });
  assert.equal(revokedSession.status, 401);

  const oldPassword = await api('/api/account/login', json({
    email,
    password: 'Critical-test-password-2026',
  }));
  assert.equal(oldPassword.status, 401);

  const newPassword = await api('/api/account/login', json({
    email,
    password: 'Replacement-critical-password-2026',
  }));
  assert.equal(newPassword.status, 200);

  const reused = await api('/api/account/password/reset', json({
    token: validToken,
    password: 'Third-critical-password-2026',
  }));
  assert.equal(reused.status, 400);

  // The registration session is also invalidated by a successful password reset.
  const registrationSession = await api('/api/private/me', {
    headers: { 'X-Slot': registration.token },
  });
  assert.equal(registrationSession.status, 401);
});
