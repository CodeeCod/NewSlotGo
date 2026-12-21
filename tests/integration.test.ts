import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createServer } from 'node:http';

// Set the database path before importing server modules: storage opens SQLite
// as part of its module initialization.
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

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  sql.close();
  await rm(directory, { recursive: true, force: true });
});

test('HTTP booking API validates, creates, lists, rejects conflicts and cancels a visit', async (t) => {
  const day = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  await t.test('rejects malformed booking data', async () => {
    const response = await fetch(`${baseUrl}/api/visits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(response.status, 400);
  });

  const booking = {
    id: 0,
    biz: 0,
    staff: 0,
    service: 0,
    start: 600,
    day,
    name: 'Интеграционный тест',
    phone: '+79991234567',
    cancel: false,
  };

  let createdId = 0;

  await t.test('creates a visit through the HTTP endpoint', async () => {
    const response = await fetch(`${baseUrl}/api/visits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(booking),
    });

    assert.equal(response.status, 200);
    const result = await response.json() as { id: number; name: string; day: string };
    assert.ok(result.id > 0);
    assert.equal(result.name, booking.name);
    assert.equal(result.day, day);
    createdId = result.id;
  });

  await t.test('returns the persisted visit from the list endpoint', async () => {
    const response = await fetch(`${baseUrl}/api/visits`);
    assert.equal(response.status, 200);
    const rows = await response.json() as Array<{ id: number; name: string }>;
    assert.ok(rows.some((row) => row.id === createdId && row.name === booking.name));
  });

  await t.test('rejects an overlapping booking with HTTP 409', async () => {
    const response = await fetch(`${baseUrl}/api/visits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(booking),
    });
    assert.equal(response.status, 409);
  });

  await t.test('cancels the visit and confirms it is removed', async () => {
    const response = await fetch(`${baseUrl}/api/visits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...booking, id: createdId, cancel: true }),
    });
    assert.equal(response.status, 200);

    const listResponse = await fetch(`${baseUrl}/api/visits`);
    const rows = await listResponse.json() as Array<{ id: number }>;
    assert.ok(!rows.some((row) => row.id === createdId));
  });
});
