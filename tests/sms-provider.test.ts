import test from 'node:test'
import assert from 'node:assert/strict'
import { registerSmsProvider, listSmsProviders, sendSms } from '../server/sms-provider'

test('SMS delivery uses a provider-neutral adapter contract', async () => {
  const calls: unknown[] = []
  registerSmsProvider({
    id: 'test-provider',
    name: 'Test SMS',
    async send(input) {
      calls.push(input)
      return { providerId: 'test-provider', providerMessageId: 'message-123', status: 'accepted' }
    },
  })
  assert.ok(listSmsProviders().some(provider => provider.id === 'test-provider'))
  const result = await sendSms({
    providerId: 'test-provider',
    account: 42,
    recipient: '+79991234567',
    message: 'Код подтверждения: 123456',
    idempotencyKey: 'otp-challenge-123456',
  })
  assert.deepEqual(result, {
    providerId: 'test-provider',
    providerMessageId: 'message-123',
    status: 'accepted',
  })
  assert.equal(calls.length, 1)
  assert.equal((calls[0] as { account: number }).account, 42)
})

test('SMS delivery rejects invalid recipient, account and unknown provider before dispatch', async () => {
  await assert.rejects(sendSms({
    providerId: 'not-installed', account: 42, recipient: '+79991234567',
    message: 'test', idempotencyKey: 'otp-challenge-123456',
  }), /не подключён/)
  await assert.rejects(sendSms({
    providerId: 'test-provider', account: 0, recipient: '+79991234567',
    message: 'test', idempotencyKey: 'otp-challenge-123456',
  }), /организац/)
  await assert.rejects(sendSms({
    providerId: 'test-provider', account: 42, recipient: '79991234567',
    message: 'test', idempotencyKey: 'otp-challenge-123456',
  }), /E\.164/)
})
