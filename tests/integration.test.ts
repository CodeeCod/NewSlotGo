import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createServer } from 'node:http';

const directory = await mkdtemp(join(tmpdir(), 'newslotgo-integration-'));
process.env.SLOTGO_DB = join(directory, 'integration.sqlite');
process.env.NODE_ENV = 'test';

const { registerRoutes } = await import('../server/routes');
const { sql } = await import('../server/storage');

const app = express();
app.use(express.json());
const server = createServer(app);
await registerRoutes(server, app);

await new Promise<void>((resolve) => {
  server.listen(0, '127.0.0.1', resolve);
});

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

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  sql.close();
  await rm(directory, { recursive: true, force: true });
});

test('legacy public visits API is disabled and cannot mutate records', async () => {
  const before = (sql.prepare('SELECT count(*) AS count FROM visits').get() as { count: number }).count;

  const publicList = await api('/api/visits');
  assert.equal(publicList.status, 410);
  const listBody = await publicList.text();
  assert.ok(!listBody.includes('phone'));
  assert.ok(!listBody.includes('name'));

  const forgedCreate = await api('/api/visits', json({
    id: 0, biz: 0, staff: 0, service: 0, start: 600,
    day: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    name: 'External client', phone: '+79991234567', cancel: false,
  }));
  assert.equal(forgedCreate.status, 410);

  const forgedCancel = await api('/api/visits', json({
    id: 1, biz: 0, staff: 0, service: 0, start: 600,
    day: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    name: 'Forged cancellation', phone: '+79991234567', cancel: true,
  }));
  assert.equal(forgedCancel.status, 410);

  const after = (sql.prepare('SELECT count(*) AS count FROM visits').get() as { count: number }).count;
  assert.equal(after, before, 'retired endpoint must not create, update or delete records');
});
test('owner registration, authentication, workspace and public booking flow', async (t) => {
  const email = 'owner.integration@example.test';
  const password = 'Integration-password-2026';
  let token = '';
  let verificationUrl = '';
  let branchId = 0;
  let staffId = 0;
  let slug = '';
  let appointmentDay = '';
  let appointmentId = 0;

  await t.test('requires authentication for private owner endpoints', async () => {
    const response = await api('/api/private/page');
    assert.equal(response.status, 401);
  });

  await t.test('registers a new owner and requires email confirmation', async () => {
    const response = await api('/api/account/register', json({
      email, password, owner: 'Тестовый владелец',
      company: 'Тестовая организация', biz: 0,
    }));
    assert.equal(response.status, 200);
    const result = await response.json() as { verificationRequired: boolean; email: string; message: string };
    assert.equal(result.verificationRequired, true);
    assert.equal(result.email, email);
    assert.match(result.message, /подтверждения/i);
    const denied = await api('/api/account/login', json({ email, password }));
    assert.equal(denied.status, 403);
    const mail = await import('../server/mail');
    verificationUrl = mail.getLastVerificationLinkForTests();
    assert.ok(verificationUrl.includes('/api/account/email/verify?token='));
    const mailBody = mail.getLastVerificationMailBodyForTests();
    assert.ok(mailBody.includes('\n'), 'verification email must contain real line breaks');
    assert.ok(!mailBody.includes('\\n'), 'verification email must not contain literal \\n sequences');
    assert.ok(mailBody.split('\n').includes(verificationUrl), 'verification URL must be on its own line');
    await mail.sendRecoveryMail(email, 'https://slotgo.ru/?recover=owner&token=recovery-test');
    const recoveryMail = mail.getLastTestMailForTests();
    assert.ok(recoveryMail);
    assert.ok(recoveryMail.text.includes('\n'));
    assert.ok(!recoveryMail.text.includes('\\n'));
    assert.ok(recoveryMail.text.split('\n').includes('https://slotgo.ru/?recover=owner&token=recovery-test'));
    await mail.sendStaffInvitationMail(email, 'Тестовая организация', 'Тестовый сотрудник', 'INVITE-123');
    const invitationMail = mail.getLastTestMailForTests();
    assert.ok(invitationMail);
    assert.ok(invitationMail.text.includes('\n'));
    assert.ok(!invitationMail.text.includes('\\n'));
    assert.ok(invitationMail.text.includes('INVITE-123'));
    // This flow exercises branch management; grant that capability in its fixture plan.
    const pricingRow = sql.prepare('SELECT document FROM pricing WHERE id=1').get() as { document: string };
    const pricing = JSON.parse(pricingRow.document);
    pricing.plans = pricing.plans.map((plan: { id: string; options: string[] }) =>
      plan.id === 'start' ? { ...plan, options: [...new Set([...plan.options, 'branches', 'reports'])] } : plan,
    );
    sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing));
  });

  await t.test('throttles resend, expires old links and verifies the latest one only once', async () => {
    assert.ok(verificationUrl);
    const original = verificationUrl;
    const throttled = await api('/api/account/email/resend', json({ email }));
    assert.equal(throttled.status, 200);
    const mail = await import('../server/mail');
    assert.equal(mail.getLastVerificationLinkForTests(), original);
    const owner = sql.prepare('SELECT id FROM owners WHERE email=?').get(email) as { id: number };
    sql.prepare('UPDATE owner_email_verifications SET last_sent=? WHERE account=?').run(Date.now()-61_000,owner.id);
    const resent = await api('/api/account/email/resend', json({ email }));
    assert.equal(resent.status, 200);
    const latest = mail.getLastVerificationLinkForTests();
    assert.notEqual(latest, original);
    const oldLink = new URL(original);
    assert.equal((await api(oldLink.pathname+oldLink.search)).status,410);
    const parsed = new URL(latest);
    sql.prepare('UPDATE owner_email_verifications SET expires=? WHERE account=?').run(Date.now()-1,owner.id);
    assert.equal((await api(parsed.pathname+parsed.search)).status,410);
    sql.prepare('UPDATE owner_email_verifications SET last_sent=? WHERE account=?').run(Date.now()-61_000,owner.id);
    const finalResend = await api('/api/account/email/resend',json({email}));
    assert.equal(finalResend.status,200);
    const finalLink = new URL(mail.getLastVerificationLinkForTests());
    const verified = await api(finalLink.pathname+finalLink.search);
    assert.equal(verified.status,200);
    const replay = await api(finalLink.pathname+finalLink.search);
    assert.equal(replay.status,410);
    const login = await api('/api/account/login', json({ email, password }));
    assert.equal(login.status, 200);
    const result = await login.json() as { token: string; email: string; company: string; plan: { id: string }; billing: { trialActive: boolean; trialEndsAt: number; nextChargeAt: number } };
    assert.ok(result.token.length >= 32);
    assert.equal(result.email, email);
    assert.equal(result.company, 'Тестовая организация');
    assert.equal(result.plan.id, 'professional');
    assert.equal(result.billing.trialActive, true);
    assert.equal(result.billing.trialEndsAt, result.billing.nextChargeAt);
    token = result.token;
  });

  const ownerHeaders = { 'X-Slot': token };

  await t.test('owner billing endpoint returns the latest wallet after an administrator top-up', async () => {
    const owner = sql.prepare('SELECT id FROM owners WHERE email=?').get(email) as { id: number };
    const { credit } = await import('../server/billing');
    credit(owner.id, 50000, 'Суперадминистратор');
    const response = await api('/api/private/billing', { headers: ownerHeaders });
    assert.equal(response.status, 200);
    const result = await response.json() as { wallet: { balanceKop: number }; ledger: Array<{ kind: string; amountKop: number }> };
    assert.equal(result.wallet.balanceKop, 50000);
    assert.equal(result.ledger[0]?.kind, 'topup');
    assert.equal(result.ledger[0]?.amountKop, 50000);
  });

  await t.test('repeating the currently active plan is an idempotent success', async () => {
    const response = await api('/api/private/plan', {
      ...json({ plan: 'professional' }),
      headers: { ...ownerHeaders, 'content-type': 'application/json' },
    });
    assert.equal(response.status, 200);
    const result = await response.json() as { plan: { id: string }; chargedKop: number; creditedKop: number };
    assert.equal(result.plan.id, 'professional');
    assert.equal(result.chargedKop, 0);
    assert.equal(result.creditedKop, 0);
  });

  await t.test('rejects duplicate registration and incorrect password', async () => {
    const duplicate = await api('/api/account/register', json({
      email, password, owner: 'Другой владелец',
      company: 'Другая организация', biz: 0,
    }));
    assert.equal(duplicate.status, 409);

    const wrongPassword = await api('/api/account/login', json({
      email, password: 'Wrong-password-2026',
    }));
    assert.equal(wrongPassword.status, 401);
  });

  await t.test('authenticates the owner and protects private routes', async () => {
    const login = await api('/api/account/login', json({ email, password }));
    assert.equal(login.status, 200);
    const result = await login.json() as { token: string };
    assert.ok(result.token);
    const privateResponse = await api('/api/private/page', { headers: ownerHeaders });
    assert.equal(privateResponse.status, 200);
  });

  await t.test('creates and updates a branch, rejecting duplicate names', async () => {
    const created = await api('/api/private/branches', {
      ...json({ id: -1, name: 'Северный филиал', address: 'Тестовая улица, 1', active: true }),
      headers: ownerHeaders,
    });
    assert.equal(created.status, 200);
    const branches = await created.json() as Array<{ id: number; name: string }>;
    const branch = branches.find((item) => item.name === 'Северный филиал');
    assert.ok(branch);
    branchId = branch.id;

    const duplicate = await api('/api/private/branches', {
      ...json({ id: -1, name: 'Северный филиал', address: '', active: true }),
      headers: ownerHeaders,
    });
    assert.equal(duplicate.status, 409);

    const updated = await api('/api/private/branches', {
      ...json({ id: branchId, name: 'Северный филиал 2', address: 'Новый адрес', active: true }),
      headers: ownerHeaders,
    });
    assert.equal(updated.status, 200);
    const updatedBranches = await updated.json() as Array<{ id: number; name: string }>;
    assert.ok(updatedBranches.some((item) => item.id === branchId && item.name === 'Северный филиал 2'));
  });

  await t.test('creates and updates an employee in the selected branch', async () => {
    const employee = {
      id: 0, name: 'Тестовый мастер', role: 'Мастер',
      days: [0, 1, 2, 3, 4, 5, 6], from: 540, to: 1200,
      active: true, branch: branchId,
    };
    const created = await api('/api/private/team', {
      ...json(employee), headers: ownerHeaders,
    });
    assert.equal(created.status, 200);
    const team = await created.json() as Array<{ id: number; name: string; branch: number; version: number }>;
    const member = team.find((item) => item.name === employee.name);
    assert.ok(member);
    staffId = member.id;
    assert.equal(member.branch, branchId);

    const refreshedOwner = await api('/api/private/me', { headers: ownerHeaders });
    assert.equal(refreshedOwner.status, 200);
    const refreshedAccount = await refreshedOwner.json() as { team: Array<{ id: number; name: string }> };
    assert.ok(refreshedAccount.team.some((item) => item.id === member.id && item.name === employee.name),
      'a newly created employee must be present in the owner account after a fresh API read');

    const updated = await api('/api/private/team', {
      ...json({ ...employee, id: staffId, version: member.version, name: 'Тестовый мастер обновлён' }),
      headers: ownerHeaders,
    });
    assert.equal(updated.status, 200);
    const updatedTeam = await updated.json() as Array<{ id: number; name: string; version: number }>;
    const updatedMember = updatedTeam.find((item) => item.id === staffId);
    assert.ok(updatedMember && updatedMember.name === 'Тестовый мастер обновлён');
    assert.equal(updatedMember.version, member.version + 1);
    const staleUpdate = await api('/api/private/team', {
      ...json({ ...employee, id: staffId, version: member.version, role: 'Устаревшая должность' }),
      headers: ownerHeaders,
    });
    assert.equal(staleUpdate.status, 409, 'a stale employee version must be rejected');
    const afterConflict = await api('/api/private/me', { headers: ownerHeaders });
    const currentAccount = await afterConflict.json() as { team: Array<{ id: number; name: string; role: string }> };
    assert.ok(currentAccount.team.some(item => item.id === staffId && item.name === 'Тестовый мастер обновлён' && item.role === 'Мастер'),
      'a stale update must not overwrite the latest employee profile');
  });

  await t.test('concurrent employee edits with the same version allow exactly one update', async () => {
    const accountResponse = await api('/api/private/me', { headers: ownerHeaders });
    assert.equal(accountResponse.status, 200);
    const account = await accountResponse.json() as {
      team: Array<{ id: number; name: string; role: string; days: number[]; from: number; to: number; active: boolean; branch: number; version: number }>;
    };
    const employee = account.team.find(item => item.id === staffId);
    assert.ok(employee);
    const [first, second] = await Promise.all([
      api('/api/private/team', {
        ...json({ ...employee, name: 'Параллельное изменение A' }),
        headers: ownerHeaders,
      }),
      api('/api/private/team', {
        ...json({ ...employee, name: 'Параллельное изменение B' }),
        headers: ownerHeaders,
      }),
    ]);
    assert.deepEqual([first.status, second.status].sort((a, b) => a - b), [200, 409],
      'only one concurrent update using the same employee version may succeed');

    const refreshed = await api('/api/private/me', { headers: ownerHeaders });
    assert.equal(refreshed.status, 200);
    const latest = await refreshed.json() as { team: Array<{ id: number; name: string; version: number }> };
    const saved = latest.team.find(item => item.id === staffId);
    assert.ok(saved);
    assert.ok(['Параллельное изменение A', 'Параллельное изменение B'].includes(saved.name));
    assert.equal(saved.version, employee.version + 1,
      'the employee version must advance exactly once for competing updates');
  });

  await t.test('concurrent employee move and branch archive never leave an active employee in an archived branch', async () => {
    const accountResponse = await api('/api/private/me', { headers: ownerHeaders });
    assert.equal(accountResponse.status, 200);
    const account = await accountResponse.json() as {
      team: Array<{ id: number; name: string; role: string; days: number[]; from: number; to: number; active: boolean; branch: number; version: number }>;
      branches: Array<{ id: number; name: string; address: string; active: boolean }>;
    };
    const employee = account.team.find(item => item.id === staffId);
    const branch = account.branches.find(item => item.id === branchId);
    assert.ok(employee && branch?.active);

    const [move, archive] = await Promise.all([
      api('/api/private/team', {
        ...json({ ...employee, branch: 0, name: 'Мастер — перевод филиала' }),
        headers: ownerHeaders,
      }),
      api('/api/private/branches', {
        ...json({ ...branch, active: false }),
        headers: ownerHeaders,
      }),
    ]);
    assert.ok([200, 409].includes(move.status), 'the employee move must either succeed or be rejected by the branch state');
    assert.ok([200, 409].includes(archive.status), 'branch archiving must either succeed after the move or be rejected while the employee remains there');

    let refreshed = await api('/api/private/me', { headers: ownerHeaders });
    assert.equal(refreshed.status, 200);
    let latest = await refreshed.json() as {
      team: Array<{ id: number; name: string; role: string; days: number[]; from: number; to: number; active: boolean; branch: number; version: number }>;
      branches: Array<{ id: number; name: string; address: string; active: boolean }>;
    };
    let currentEmployee = latest.team.find(item => item.id === staffId);
    let currentBranch = latest.branches.find(item => item.id === branchId);
    assert.ok(currentEmployee && currentBranch);
    assert.ok(currentBranch.active || !currentEmployee.active || currentEmployee.branch !== branchId,
      'an active employee must never remain assigned to an archived branch');

    if (!currentBranch.active) {
      const restoredBranch = await api('/api/private/branches', {
        ...json({ ...currentBranch, active: true }),
        headers: ownerHeaders,
      });
      assert.equal(restoredBranch.status, 200);
    }
    refreshed = await api('/api/private/me', { headers: ownerHeaders });
    latest = await refreshed.json() as typeof latest;
    currentEmployee = latest.team.find(item => item.id === staffId);
    assert.ok(currentEmployee);
    if (currentEmployee.branch !== branchId) {
      const returned = await api('/api/private/team', {
        ...json({ ...currentEmployee, branch: branchId }),
        headers: ownerHeaders,
      });
      assert.equal(returned.status, 200, 'the employee fixture must be returned to its original active branch');
    }
  });

  await t.test('employee restoration validates assigned-service branch compatibility', async () => {
    const accountResponse = await api('/api/private/me', { headers: ownerHeaders });
    assert.equal(accountResponse.status, 200);
    const account = await accountResponse.json() as {
      team: Array<{ id: number; name: string; role: string; days: number[]; from: number; to: number; active: boolean; branch: number; version: number }>;
      catalog: Array<{ id: number; name: string; price: number; minutes: number; active: boolean }>;
    };
    const employee = account.team.find(item => item.id === staffId);
    const service = account.catalog.find(item => item.id === 0);
    assert.ok(employee?.active && service?.active);

    const assignment = await api('/api/private/services', {
      ...json({ ...service, staffIds: [staffId], branchIds: [branchId] }),
      headers: ownerHeaders,
    });
    assert.equal(assignment.status, 200, 'the service should be assigned to the employee and their current branch');

    const archivedResponse = await api('/api/private/team', {
      ...json({ ...employee, active: false }),
      headers: ownerHeaders,
    });
    assert.equal(archivedResponse.status, 200);
    const archivedTeam = await archivedResponse.json() as typeof account.team;
    const archivedEmployee = archivedTeam.find(item => item.id === staffId);
    assert.ok(archivedEmployee && !archivedEmployee.active);

    const incompatibleRestore = await api('/api/private/team', {
      ...json({ ...archivedEmployee, active: true, branch: 0 }),
      headers: ownerHeaders,
    });
    assert.equal(incompatibleRestore.status, 409,
      'restoration into a branch excluded by an explicitly assigned service must be rejected');
    const incompatibleBody = await incompatibleRestore.text();
    assert.match(incompatibleBody, /назначенные услуги недоступны/i);

    const compatibleRestore = await api('/api/private/team', {
      ...json({ ...archivedEmployee, active: true, branch: branchId }),
      headers: ownerHeaders,
    });
    assert.equal(compatibleRestore.status, 200, 'restoration into the service-compatible branch must succeed');
  });

  await t.test('employee restoration respects the active employee tariff limit', async () => {
    const pricingRow = sql.prepare('SELECT document FROM pricing WHERE id=1').get() as { document: string };
    const originalPricing = JSON.parse(pricingRow.document);
    const limitedPricing = {
      ...originalPricing,
      plans: originalPricing.plans.map((plan: { id: string; limit?: number | null }) =>
        plan.id === 'professional' ? { ...plan, limit: 1 } : plan,
      ),
    };
    sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(limitedPricing));
    let temporaryStaffId = 0;
    try {
      const accountResponse = await api('/api/private/me', { headers: ownerHeaders });
      assert.equal(accountResponse.status, 200);
      const account = await accountResponse.json() as {
        team: Array<{ id: number; name: string; role: string; days: number[]; from: number; to: number; active: boolean; branch: number; version: number }>;
      };
      const employee = account.team.find(item => item.id === staffId);
      assert.ok(employee?.active);

      const archivedResponse = await api('/api/private/team', {
        ...json({ ...employee, active: false }),
        headers: ownerHeaders,
      });
      assert.equal(archivedResponse.status, 200);
      const archivedTeam = await archivedResponse.json() as typeof account.team;
      const archivedEmployee = archivedTeam.find(item => item.id === staffId);
      assert.ok(archivedEmployee && !archivedEmployee.active);

      const created = await api('/api/private/team', {
        ...json({
          id: 0, name: 'Временный сотрудник для лимита', role: 'Мастер',
          days: [0, 1, 2, 3, 4, 5, 6], from: 540, to: 1200,
          active: true, branch: branchId,
        }),
        headers: ownerHeaders,
      });
      assert.equal(created.status, 200);
      const createdTeam = await created.json() as typeof account.team;
      const temporary = createdTeam.find(item => item.name === 'Временный сотрудник для лимита');
      assert.ok(temporary);
      temporaryStaffId = temporary.id;

      const deniedRestore = await api('/api/private/team', {
        ...json({ ...archivedEmployee, active: true }),
        headers: ownerHeaders,
      });
      assert.equal(deniedRestore.status, 409, 'restoration must not exceed the current plan employee limit');
      assert.match(await deniedRestore.text(), /лимит активных сотрудников/i);

      const currentTeam = await api('/api/private/me', { headers: ownerHeaders });
      const currentAccount = await currentTeam.json() as typeof account;
      const temporaryCurrent = currentAccount.team.find(item => item.id === temporaryStaffId);
      assert.ok(temporaryCurrent);
      const archivedTemporary = await api('/api/private/team', {
        ...json({ ...temporaryCurrent, active: false }),
        headers: ownerHeaders,
      });
      assert.equal(archivedTemporary.status, 200);
      const restored = await api('/api/private/team', {
        ...json({ ...archivedEmployee, active: true }),
        headers: ownerHeaders,
      });
      assert.equal(restored.status, 200, 'restoration should succeed after an active seat is freed');
    } finally {
      const currentTeam = await api('/api/private/me', { headers: ownerHeaders });
      const currentAccount = await currentTeam.json() as { team: Array<{ id: number; name: string; role: string; days: number[]; from: number; to: number; active: boolean; branch: number; version: number }> };
      if (temporaryStaffId) {
        const temporary = currentAccount.team.find(item => item.id === temporaryStaffId && item.active);
        if (temporary) await api('/api/private/team', { ...json({ ...temporary, active: false }), headers: ownerHeaders });
      }
      const originalEmployee = currentAccount.team.find(item => item.id === staffId && !item.active);
      if (originalEmployee) await api('/api/private/team', { ...json({ ...originalEmployee, active: true }), headers: ownerHeaders });
      sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(originalPricing));
    }
  });

  await t.test('returns all 50 employees after creation and after archiving one', async () => {
    const createdIds: number[] = [];
    for (let index = 1; index <= 50; index++) {
      const response = await api('/api/private/team', {
        ...json({
          id: 0,
          name: 'Массовый тест ' + String(index).padStart(2, '0'),
          role: 'Мастер',
          days: [0, 1, 2, 3, 4, 5, 6],
          from: 540,
          to: 1200,
          active: true,
          branch: branchId,
        }),
        headers: ownerHeaders,
      });
      assert.equal(response.status, 200, 'employee ' + index + ' should be created');
      const team = await response.json() as Array<{ id: number; name: string }>;
      const created = team.find((item) => item.name === 'Массовый тест ' + String(index).padStart(2, '0'));
      assert.ok(created, 'employee ' + index + ' should be returned by the team endpoint');
      createdIds.push(created.id);
    }

    const readTeam = async () => {
      const response = await api('/api/private/me', { headers: ownerHeaders });
      assert.equal(response.status, 200);
      const account = await response.json() as { team: Array<{ id: number; name: string; active: boolean }> };
      return account.team;
    };

    let team = await readTeam();
    assert.equal(team.filter((item) => createdIds.includes(item.id)).length, 50,
      'a fresh owner account read must include all 50 employees');

    const archivedId = createdIds[0];
    const archived = team.find((item) => item.id === archivedId);
    assert.ok(archived);
    const archiveResponse = await api('/api/private/team', {
      ...json({ ...archived, active: false }),
      headers: ownerHeaders,
    });
    assert.equal(archiveResponse.status, 200);

    team = await readTeam();
    assert.equal(team.filter((item) => createdIds.includes(item.id)).length, 50,
      'archiving one employee must not hide or delete the other employees');
    assert.equal(team.filter((item) => createdIds.includes(item.id) && item.active).length, 49);
    assert.equal(team.find((item) => item.id === archivedId)?.active, false);

    for (const id of createdIds.slice(1)) {
      const employee = team.find((item) => item.id === id);
      assert.ok(employee);
      const response = await api('/api/private/team', {
        ...json({ ...employee, active: false }),
        headers: ownerHeaders,
      });
      assert.equal(response.status, 200, 'test employee ' + id + ' should be archived during cleanup');
    }
  });

  await t.test('enables public booking and exposes the organization catalog', async () => {
    const pageResponse = await api('/api/private/page', { headers: ownerHeaders });
    assert.equal(pageResponse.status, 200);
    const page = await pageResponse.json() as { slug: string; enabled: boolean };
    slug = page.slug;
    assert.equal(slug, 'testovaya-organizatsiya');
    assert.equal(page.enabled, false);

    const hidden = await api(`/api/book/${slug}`);
    assert.equal(hidden.status, 404);

    const enabled = await api('/api/private/page', {
      ...json({ enabled: true }), headers: ownerHeaders,
    });
    assert.equal(enabled.status, 200);
    const enabledPage = await enabled.json() as { enabled: boolean };
    assert.equal(enabledPage.enabled, true);

    const oldSlug = slug;
    const availability = await api('/api/private/page/check?slug=testovaya-organizatsiya-booking', {
      headers: ownerHeaders,
    });
    assert.deepEqual(await availability.json(), { available: true });

    const changedSlug = await api('/api/private/page', {
      method: 'PUT',
      headers: { ...ownerHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'testovaya-organizatsiya-booking' }),
    });
    assert.equal(changedSlug.status, 200);
    const changedPage = await changedSlug.json() as { slug: string };
    slug = changedPage.slug;
    assert.equal(slug, 'testovaya-organizatsiya-booking');

    const oldLink = await api(`/api/book/${oldSlug}`);
    assert.equal(oldLink.status, 200);

    const publicPage = await api(`/api/book/${slug}`);
    assert.equal(publicPage.status, 200);
    const catalog = await publicPage.json() as {
      company: string;
      services: Array<{ id: number; minutes: number; people: Array<{ id: number; branch: number }> }>;
    };
    assert.equal(catalog.company, 'Тестовая организация');
    assert.ok(catalog.services.length > 0);
    assert.ok(catalog.services.some((service) =>
      service.people.some((person) => person.id === staffId && person.branch === branchId)));
  });

  await t.test('owner API returns all 500 employees without truncation', async () => {
    const ownerId = (sql.prepare('SELECT id FROM owners WHERE email=?').get(email) as { id: number }).id;
    const insert = sql.prepare('INSERT INTO members(account,profile,version) VALUES(?,?,1)');
    const createBatch = sql.transaction(() => {
      for (let index = 1; index <= 500; index++) {
        insert.run(ownerId, JSON.stringify({
          name: 'Стресс-сотрудник ' + String(index).padStart(3, '0'),
          role: 'Мастер', days: [0, 1, 2, 3, 4, 5, 6],
          from: 540, to: 1080, active: false, branch: 0,
        }));
      }
    });
    createBatch();

    const response = await api('/api/private/me', { headers: ownerHeaders });
    assert.equal(response.status, 200);
    const account = await response.json() as { team: Array<{ id: number; name: string; active: boolean }> };
    const stressTeam = account.team.filter(item => item.name.startsWith('Стресс-сотрудник '));
    assert.equal(stressTeam.length, 500, 'the owner API must return every stored employee');
    assert.equal(stressTeam.filter(item => item.active).length, 0,
      'archived stress fixtures must not become eligible for new bookings');
    assert.ok(stressTeam.some(item => item.name === 'Стресс-сотрудник 001'));
    assert.ok(stressTeam.some(item => item.name === 'Стресс-сотрудник 500'));
  });

  await t.test('returns available slots and accepts a public booking exactly once', async () => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + 14);
    // Pick a future weekday and keep the date inside the public 90-day window.
    while (date.getUTCDay() === 0 || date.getUTCDay() === 6) {
      date.setUTCDate(date.getUTCDate() + 1);
    }
    appointmentDay = date.toISOString().slice(0, 10);

    const serviceResponse = await api(`/api/book/${slug}`);
    const catalog = await serviceResponse.json() as {
      services: Array<{ id: number; minutes: number; people: Array<{ id: number }> }>;
    };
    const service = catalog.services.find((item) => item.people.some((person) => person.id === staffId));
    assert.ok(service);

    const query = new URLSearchParams({
      day: appointmentDay, staff: String(staffId), service: String(service.id),
    });
    const timesResponse = await api(`/api/book/${slug}/times?${query}`);
    assert.equal(timesResponse.status, 200);
    const times = await timesResponse.json() as number[];
    assert.ok(times.includes(600));

    const analyticsSession = 'analytics-session-integration-001';
    const attribution = { sourceType: 'staff', sourceId: staffId, branch: branchId, staff: staffId };
    const analyticsDay = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const trackedPage = await api(`/api/book/${slug}?sg_source=qr&sg_qr=staff&branch=${branchId}&staff=${staffId}&sg_sid=${analyticsSession}`);
    assert.equal(trackedPage.status, 200);
    const repeatedPage = await api(`/api/book/${slug}?sg_source=qr&sg_qr=staff&branch=${branchId}&staff=${staffId}&sg_sid=${analyticsSession}`);
    assert.equal(repeatedPage.status, 200);
    const started = await api(`/api/book/${slug}/analytics`, json({
      event: 'booking_start', sessionId: analyticsSession, attribution,
    }));
    assert.equal(started.status, 200);
    const repeatedStart = await api(`/api/book/${slug}/analytics`, json({
      event: 'booking_start', sessionId: analyticsSession, attribution,
    }));
    assert.equal(repeatedStart.status, 200);
    // QR links printed before analytics tags were introduced must remain attributable.
    const legacySession = 'analytics-session-legacy-0001';
    const legacyQrPage = await api(`/api/book/${slug}?branch=${branchId}&staff=${staffId}&sg_sid=${legacySession}`);
    assert.equal(legacyQrPage.status, 200);

    const payload = {
      day: appointmentDay, staff: staffId, service: service.id,
      branch: branchId, name: 'Клиент интеграционного теста',
      phone: '+79991234567', start: 600, analyticsSession, attribution,
      // Public clients cannot select another tenant or turn a create request into an update/cancel.
      biz: 4, id: 999999, cancel: true,
    };
    const idempotencyHeaders = { 'Idempotency-Key': 'integration-public-booking-key-0001' };
    const created = await api(`/api/book/${slug}`, {
      ...json(payload), headers: idempotencyHeaders,
    });
    assert.equal(created.status, 201);
    const first = await created.json() as { id: number };
    assert.ok(first.id > 0);
    appointmentId = first.id;
    const ownerId = (sql.prepare('SELECT id FROM owners WHERE email=?').get(email) as { id: number }).id;
    const stored = sql.prepare('SELECT account,details FROM appointments WHERE id=?').get(first.id) as { account: number; details: string };
    assert.equal(stored.account, ownerId);
    assert.equal((JSON.parse(stored.details) as { biz: number }).biz, 0);

    const retry = await api(`/api/book/${slug}`, {
      ...json(payload), headers: idempotencyHeaders,
    });
    assert.equal(retry.status, 200);
    const replay = await retry.json() as { id: number };
    assert.equal(replay.id, first.id);

    const conflictingKeyReuse = await api(`/api/book/${slug}`, {
      ...json({ ...payload, name: 'Другой клиент' }), headers: idempotencyHeaders,
    });
    assert.equal(conflictingKeyReuse.status, 409);

    const ownerVisits = await api('/api/private/visits', { headers: ownerHeaders });
    assert.equal(ownerVisits.status, 200);
    const visits = await ownerVisits.json() as Array<{ name: string; day: string; staff: number }>;
    assert.ok(visits.some((visit) =>
      visit.name === payload.name && visit.day === appointmentDay && visit.staff === staffId));

    const analyticsResponse = await api(
      `/api/private/qr-analytics?from=${analyticsDay}&to=${analyticsDay}&branch=${branchId}&staff=${staffId}`,
      { headers: ownerHeaders },
    );
    assert.equal(analyticsResponse.status, 200);
    const analytics = await analyticsResponse.json() as {
      totals: { scans: number; visits: number; starts: number; bookings: number; visitToBookingRate: number };
      sources: Array<{ sourceType: string; sourceId: number; bookings: number }>;
    };
    assert.deepEqual(
      { scans: analytics.totals.scans, visits: analytics.totals.visits, starts: analytics.totals.starts, bookings: analytics.totals.bookings },
      { scans: 2, visits: 2, starts: 1, bookings: 1 },
    );
    assert.equal(analytics.totals.visitToBookingRate, 50);
    assert.ok(analytics.sources.some(source =>
      source.sourceType === 'staff' && source.sourceId === staffId && source.bookings === 1));
  });


  await t.test('owner cannot edit or cancel another organization appointment by forged ID', async () => {
    const ownerA = sql.prepare('SELECT id FROM owners WHERE email=?').get(email) as { id: number };
    const ownerB = sql.prepare(
      'INSERT INTO owners(email,owner,company,biz,salt,pass) VALUES(?,?,?,?,?,?)',
    ).run('other-owner.integration@example.test', 'Другой владелец', 'Другая организация', 0, 'test-salt', Buffer.from('test-password'));
    const foreignAccount = Number(ownerB.lastInsertRowid);
    const foreignDetails = {
      id: 0, biz: 0, staff: staffId, service: 0, start: 900,
      day: appointmentDay, name: 'Запись другой организации',
      phone: '+79991234568', cancel: false, branch: 0,
    };
    const foreignInsert = sql.prepare('INSERT INTO appointments(account,details) VALUES(?,?)')
      .run(foreignAccount, JSON.stringify(foreignDetails));
    const foreignAppointmentId = Number(foreignInsert.lastInsertRowid);
    const before = sql.prepare('SELECT account,details FROM appointments WHERE id=?')
      .get(foreignAppointmentId) as { account: number; details: string };

    const forgedEdit = await api('/api/private/visits', {
      ...json({ ...foreignDetails, id: foreignAppointmentId, version:1, start: 930, name: 'Подменённая запись', cancel: false }),
      headers: ownerHeaders,
    });
    assert.equal(forgedEdit.status, 409);

    const forgedCancel = await api('/api/private/visits', {
      ...json({ ...foreignDetails, id: foreignAppointmentId, version:1, cancel: true }),
      headers: ownerHeaders,
    });
    assert.equal(forgedCancel.status, 409);

    const after = sql.prepare('SELECT account,details FROM appointments WHERE id=?')
      .get(foreignAppointmentId) as { account: number; details: string };
    assert.equal(after.account, foreignAccount);
    assert.equal(after.account, before.account);
    assert.equal(after.details, before.details, 'foreign appointment must remain byte-for-byte unchanged');
    assert.notEqual(foreignAccount, ownerA.id);
  });

  await t.test('owner cannot create an overlapping appointment', async () => {
    const payload = {
      id: 0, biz: 0, staff: staffId, service: 0, start: 600,
      day: appointmentDay, name: 'Проверка конфликта',
      phone: '+79991234567', cancel: false,
    };
    const response = await api('/api/private/visits', {
      ...json(payload), headers: ownerHeaders,
    });
    assert.equal(response.status, 409);
  });

  await t.test('archiving an employee preserves historical appointments in the owner calendar API', async () => {
    const stored = sql.prepare('SELECT details FROM appointments WHERE id=? AND account=(SELECT id FROM owners WHERE email=?)')
      .get(appointmentId, email) as { details: string };
    const details = JSON.parse(stored.details) as { day: string; staff: number; name: string };
    assert.equal(details.staff, staffId);
    const past = new Date();
    past.setUTCDate(past.getUTCDate() - 2);
    details.day = past.toISOString().slice(0, 10);
    sql.prepare('UPDATE appointments SET details=? WHERE id=?')
      .run(JSON.stringify(details), appointmentId);

    const accountResponse = await api('/api/private/me', { headers: ownerHeaders });
    assert.equal(accountResponse.status, 200);
    const account = await accountResponse.json() as { team: Array<{ id: number; active: boolean; version: number }> };
    const employee = account.team.find(item => item.id === staffId);
    assert.ok(employee && employee.active);

    const archived = await api('/api/private/team', {
      ...json({ ...employee, active: false }),
      headers: ownerHeaders,
    });
    assert.equal(archived.status, 200);
    const archivedTeam = await archived.json() as Array<{ id: number; name: string; role: string; days: number[]; from: number; to: number; active: boolean; branch: number; version: number }>;
    assert.ok(archivedTeam.some(item => item.id === staffId && !item.active));

    const calendar = await api('/api/private/calendar', { headers: ownerHeaders });
    assert.equal(calendar.status, 200);
    const result = await calendar.json() as { rows: Array<{ staff: number; name: string; day: string }> };
    assert.ok(result.rows.some(item => item.staff === staffId && item.name === details.name && item.day === details.day),
      'archiving an employee must not remove historical appointments from the calendar API');

    const archivedEmployee = archivedTeam.find(item => item.id === staffId);
    assert.ok(archivedEmployee);
    const restored = await api('/api/private/team', {
      ...json({ ...archivedEmployee, active: true }),
      headers: ownerHeaders,
    });
    assert.equal(restored.status, 200, 'the fixture employee is restored for subsequent password-reset tests');
  });


  await t.test('logs out the owner and revokes the private session', async () => {
    const logout = await api('/api/private/logout', {
      method: 'POST', headers: ownerHeaders,
    });
    assert.equal(logout.status, 200);
    const denied = await api('/api/private/page', { headers: ownerHeaders });
    assert.equal(denied.status, 401);
  });

  await t.test('resets owner and employee passwords with one-time tokens', async () => {
    const digest = (value: string) => createHash('sha256').update(value).digest('hex');
    const owner = sql.prepare('SELECT id FROM owners WHERE email=?').get('owner.integration@example.test') as { id: number };
    const ownerResetToken = 'owner-reset-integration-token-2026';
    sql.prepare('INSERT INTO password_resets VALUES(?,?,?,?,?)')
      .run(digest(ownerResetToken), 'owner', owner.id, null, Date.now() + 60000);

    const ownerReset = await api('/api/account/password/reset', json({
      token: ownerResetToken, password: 'Owner-new-password-2026',
    }));
    assert.equal(ownerReset.status, 200);
    const oldOwnerLogin = await api('/api/account/login', json({
      email: 'owner.integration@example.test', password: 'Integration-password-2026',
    }));
    assert.equal(oldOwnerLogin.status, 401);
    const newOwnerLogin = await api('/api/account/login', json({
      email: 'owner.integration@example.test', password: 'Owner-new-password-2026',
    }));
    assert.equal(newOwnerLogin.status, 200);

    const staffResetToken = 'staff-reset-integration-token-2026';
    sql.prepare('INSERT OR REPLACE INTO staff_login(staff,account,email,invite,until,salt,pass,email_verified) VALUES(?,?,?,NULL,NULL,NULL,NULL,0)')
      .run(staffId, owner.id, 'employee.integration@example.test');
    sql.prepare('INSERT INTO password_resets VALUES(?,?,?,?,?)')
      .run(digest(staffResetToken), 'staff', owner.id, staffId, Date.now() + 60000);
    const staffReset = await api('/api/staff/password/reset', json({
      token: staffResetToken, password: 'Employee-new-password-2026',
    }));
    assert.equal(staffReset.status, 200);
    const staffLogin = await api('/api/staff/login', json({
      email: 'employee.integration@example.test', password: 'Employee-new-password-2026',
    }));
    assert.equal(staffLogin.status, 200);

    const reused = await api('/api/staff/password/reset', json({
      token: staffResetToken, password: 'Another-password-2026',
    }));
    assert.equal(reused.status, 400);
    const platformReset = await api('/api/platform/password/request', json({ email: 'superadmin@example.test' }));
    assert.equal(platformReset.status, 404);
  });
});
