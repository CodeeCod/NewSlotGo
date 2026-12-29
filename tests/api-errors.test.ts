import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, apiErrorFromResponse, getApiErrorMessage } from '../client/src/lib/api-error';

test('API errors preserve a server-provided message and structured metadata', async () => {
  const response = new Response(JSON.stringify({
    error: { code: 'PHONE_INVALID', message: 'Укажите корректный номер телефона.', details: { field: 'phone' } },
  }), { status: 422, headers: { 'content-type': 'application/json' } });
  const error = await apiErrorFromResponse(response);
  assert.ok(error instanceof ApiError);
  assert.equal(error.status, 422);
  assert.equal(error.code, 'PHONE_INVALID');
  assert.equal(error.message, 'Укажите корректный номер телефона.');
  assert.deepEqual(error.details, { field: 'phone' });
});

test('API errors support the legacy error and message response formats', async () => {
  const legacyError = await apiErrorFromResponse(new Response(JSON.stringify({ error: 'Конфликт записи.' }), { status: 409 }));
  assert.equal(legacyError.message, 'Конфликт записи.');
  const legacyMessage = await apiErrorFromResponse(new Response(JSON.stringify({ message: 'Доступ закрыт.' }), { status: 403 }));
  assert.equal(legacyMessage.message, 'Доступ закрыт.');
});

test('empty and non-JSON 4xx responses get actionable Russian messages', async () => {
  const cases: Array<[number, string]> = [
    [400, 'Проверьте корректность введённых данных.'],
    [401, 'Сессия истекла или недействительна. Войдите в SlotGo заново.'],
    [403, 'Недостаточно прав для выполнения этого действия.'],
    [404, 'Запрашиваемые данные или раздел не найдены.'],
    [409, 'Данные изменились или действие конфликтует с текущим состоянием. Обновите страницу и повторите попытку.'],
    [422, 'Проверьте поля формы: часть данных заполнена некорректно.'],
    [429, 'Слишком много запросов. Подождите немного и повторите попытку.'],
  ];
  for (const [status, message] of cases) {
    const error = await apiErrorFromResponse(new Response(null, { status }));
    assert.equal(error.message, message);
  }
  const textError = await apiErrorFromResponse(new Response('Not found', { status: 404 }));
  assert.equal(textError.message, 'Not found');
  const htmlError = await apiErrorFromResponse(new Response('<html><body>Bad Request</body></html>', { status: 400 }));
  assert.equal(htmlError.message, cases[0][1]);
});

test('Retry-After and network errors are normalized', async () => {
  const error = await apiErrorFromResponse(new Response('', { status: 429, headers: { 'Retry-After': '3' } }));
  assert.equal(error.retryAfterMs, 3000);
  assert.match(getApiErrorMessage(new TypeError('Failed to fetch')), /Проверьте подключение/);
});
