import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createServer } from 'node:http';

const directory = await mkdtemp(join(tmpdir(), 'newslotgo-yandex-profile-'));
process.env.SLOTGO_DB = join(directory, 'yandex-profile.sqlite');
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

async function register(email: string) {
  const response = await api('/api/account/register', {
    method: 'POST',
    body: JSON.stringify({
      email,
      password: 'Yandex-profile-test-password-2026',
      owner: 'Владелец теста',
      company: 'Организация теста',
      biz: 0,
    }),
  });
  assert.equal(response.status, 200);
  return (await response.json()) as { token: string };
}

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  sql.close();
  await rm(directory, { recursive: true, force: true });
});

test('private owner profile returns all persisted Yandex ID fields', async () => {
  const { token } = await register('yandex-profile@example.test');
  const owner = sql.prepare('SELECT id FROM owners WHERE email=?')
    .get('yandex-profile@example.test') as { id: number };

  sql.prepare(`
    UPDATE owners SET
      yandex_login=?, yandex_first_name=?, yandex_last_name=?,
      yandex_sex=?, yandex_phone=?, yandex_avatar=?, yandex_email=?
    WHERE id=?
  `).run(
    'slotgo-user', 'Иван', 'Иванов', 'male', '+79991234567',
    'https://avatars.example.test/yandex-user', 'ivan@yandex.example', owner.id,
  );

  const response = await api('/api/private/me', { headers: { 'X-Slot': token } });
  assert.equal(response.status, 200);
  const profile = await response.json() as Record<string, unknown>;

  assert.equal(profile.yandex_login, 'slotgo-user');
  assert.equal(profile.yandex_first_name, 'Иван');
  assert.equal(profile.yandex_last_name, 'Иванов');
  assert.equal(profile.yandex_sex, 'male');
  assert.equal(profile.yandex_phone, '+79991234567');
  assert.equal(profile.yandex_avatar, 'https://avatars.example.test/yandex-user');
  assert.equal(profile.yandex_email, 'ivan@yandex.example');
});

test('Yandex ID profile fields remain isolated between owner sessions', async () => {
  const first = await register('yandex-first@example.test');
  const second = await register('yandex-second@example.test');
  const firstOwner = sql.prepare('SELECT id FROM owners WHERE email=?')
    .get('yandex-first@example.test') as { id: number };
  const secondOwner = sql.prepare('SELECT id FROM owners WHERE email=?')
    .get('yandex-second@example.test') as { id: number };

  sql.prepare('UPDATE owners SET yandex_login=?,yandex_email=? WHERE id=?')
    .run('first-yandex-login', 'first@yandex.example', firstOwner.id);
  sql.prepare('UPDATE owners SET yandex_login=?,yandex_email=? WHERE id=?')
    .run('second-yandex-login', 'second@yandex.example', secondOwner.id);

  const firstResponse = await api('/api/private/me', { headers: { 'X-Slot': first.token } });
  const secondResponse = await api('/api/private/me', { headers: { 'X-Slot': second.token } });
  assert.equal(firstResponse.status, 200);
  assert.equal(secondResponse.status, 200);

  const firstProfile = await firstResponse.json() as Record<string, unknown>;
  const secondProfile = await secondResponse.json() as Record<string, unknown>;
  assert.equal(firstProfile.yandex_login, 'first-yandex-login');
  assert.equal(firstProfile.yandex_email, 'first@yandex.example');
  assert.equal(secondProfile.yandex_login, 'second-yandex-login');
  assert.equal(secondProfile.yandex_email, 'second@yandex.example');
  assert.notEqual(firstProfile.yandex_login, secondProfile.yandex_login);
});

test('owner profile endpoint preserves missing optional Yandex fields as null', async () => {
  const { token } = await register('yandex-partial@example.test');
  const response = await api('/api/private/me', { headers: { 'X-Slot': token } });
  assert.equal(response.status, 200);
  const profile = await response.json() as Record<string, unknown>;

  for (const field of [
    'yandex_login', 'yandex_first_name', 'yandex_last_name',
    'yandex_sex', 'yandex_phone', 'yandex_avatar', 'yandex_email',
  ]) {
    assert.equal(profile[field], null, `${field} should be null when Yandex did not provide it`);
  }
});
