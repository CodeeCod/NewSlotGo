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
import { registerVerifiedOwner } from './verified-owner';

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
  return await registerVerifiedOwner(baseUrl,email,'Critical-test-password-2026','Тестовый владелец',company);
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
      version:1,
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


test('GreenSMS endpoints enforce owner sessions, superadmin sessions and tenant-scoped reads', async () => {
  const first = await register('greensms-tenant-a@example.test', 'GreenSMS организация А');
  const second = await register('greensms-tenant-b@example.test', 'GreenSMS организация Б');
  const firstAccount = sql.prepare('SELECT id FROM owners WHERE email=?').get('greensms-tenant-a@example.test') as { id: number };
  const secondAccount = sql.prepare('SELECT id FROM owners WHERE email=?').get('greensms-tenant-b@example.test') as { id: number };
  const now = Date.now();

  const insertMessage = (account: number, eventKey: string, recipient: string, cost: number) => sql.prepare(`
    INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,
      status,attempts,next_attempt,created_at,updated_at,channel,
      provider_cost_minor,provider_cost_currency,provider_cost_source
    ) VALUES(?,'platform',?,'Тестовое сообщение','SlotGo','created',?,'test-secret',
      'delivered',1,0,?,?, 'sms',?,'RUB','provider_response')
  `).run(account, recipient, eventKey, now, now, cost).lastInsertRowid;

  const firstMessageId = Number(insertMessage(firstAccount.id, 'greensms-tenant-a', '79990000001', 125));
  const secondMessageId = Number(insertMessage(secondAccount.id, 'greensms-tenant-b', '79990000002', 250));

  // Every superadmin route must reject a normal owner session and anonymous access.
  for (const path of [
    '/api/admin/greensms',
    '/api/admin/greensms/messages',
    '/api/admin/greensms/reliability',
    '/api/admin/greensms/analytics',
    '/api/admin/greensms/costs',
    '/api/admin/greensms/advanced-analytics',
  ]) {
    const anonymous = await api(path);
    assert.equal(anonymous.status, 401, path + ' must reject anonymous requests');
    const owner = await api(path, { headers: { 'X-Slot': first.token } });
    assert.equal(owner.status, 401, path + ' must reject owner sessions');
  }

  // GreenSMS private endpoints must reject requests without a valid owner session.
  for (const path of [
    '/api/private/greensms',
    '/api/private/greensms/messages',
    '/api/private/greensms/reliability',
    '/api/private/greensms/analytics',
    '/api/private/greensms/costs',
    '/api/private/greensms/advanced-analytics',
    '/api/private/greensms/cost-settings',
  ]) {
    assert.equal((await api(path)).status, 401, path + ' must reject anonymous requests');
  }

  const firstMessages = await api('/api/private/greensms/messages?account=' + secondAccount.id, {
    headers: { 'X-Slot': first.token },
  });
  assert.equal(firstMessages.status, 200);
  const firstRows = await firstMessages.json() as { rows: Array<{ id: number }> };
  assert.deepEqual(firstRows.rows.map(row => row.id), [firstMessageId]);
  assert.ok(!firstRows.rows.some(row => row.id === secondMessageId));

  const secondMessages = await api('/api/private/greensms/messages?account=' + firstAccount.id, {
    headers: { 'X-Slot': second.token },
  });
  assert.equal(secondMessages.status, 200);
  const secondRows = await secondMessages.json() as { rows: Array<{ id: number }> };
  assert.deepEqual(secondRows.rows.map(row => row.id), [secondMessageId]);
  assert.ok(!secondRows.rows.some(row => row.id === firstMessageId));

  const firstAnalytics = await api('/api/private/greensms/analytics?days=7', {
    headers: { 'X-Slot': first.token },
  });
  assert.equal(firstAnalytics.status, 200);
  assert.equal((await firstAnalytics.json() as { total: number }).total, 1);

  const firstCosts = await api('/api/private/greensms/costs?days=7', {
    headers: { 'X-Slot': first.token },
  });
  assert.equal(firstCosts.status, 200);
  const costData = await firstCosts.json() as { messages: number; currencies: Array<{ amountMinor: number }> };
  assert.equal(costData.messages, 1);
  assert.equal(costData.currencies[0].amountMinor, 125);

  const firstAdvanced = await api('/api/private/greensms/advanced-analytics?days=7', {
    headers: { 'X-Slot': first.token },
  });
  assert.equal(firstAdvanced.status, 200);
  assert.equal((await firstAdvanced.json() as { total: number }).total, 1);

  // The account identity is always derived from the authenticated session, never request data.
  const forgedSettings = await api('/api/private/greensms/cost-settings', {
    ...json({ account: secondAccount.id, monthlyLimitMinor: 1000, currency: 'RUB', warningPercent: 80 }),
    headers: { 'X-Slot': first.token },
  });
  assert.equal(forgedSettings.status, 400);
  assert.equal(sql.prepare('SELECT 1 FROM greensms_cost_settings WHERE account=?').get(secondAccount.id), undefined);
});
