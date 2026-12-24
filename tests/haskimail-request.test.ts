import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHaskimailRequestDiagnostic } from '../server/haskimail-request';

test('Haskimail request diagnostics show the actual request shape without exposing the API token', () => {
  const body = {
    From: 'SlotGo <noreply@example.test>',
    To: 'support@example.test',
    Subject: 'SlotGo · Проверка Haskimail API',
    TextBody: 'Тестовое письмо',
    MessageStream: 'outbound',
  };
  const diagnostic = buildHaskimailRequestDiagnostic(body);
  assert.equal(diagnostic.method, 'POST');
  assert.equal(diagnostic.url, 'https://api.haskimail.ru/email');
  assert.deepEqual(diagnostic.headers, {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-Haskimail-Server-Token': '[СКРЫТ — Server API Token]',
  });
  assert.deepEqual(diagnostic.body, body);
  assert.equal(JSON.stringify(diagnostic).includes('secret-token'), false);
});

test('Haskimail request diagnostics omit MessageStream when the request body omits it', () => {
  const body = {
    From: 'noreply@example.test',
    To: 'support@example.test',
    Subject: 'Test',
    TextBody: 'Test body',
  };
  assert.deepEqual(buildHaskimailRequestDiagnostic(body).body, body);
});
