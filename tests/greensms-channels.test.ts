import test from 'node:test'
import assert from 'node:assert/strict'
import { sendGreenSmsChannelMessage, getGreenSmsChannelStatus } from '../server/greensms-channels'

const requestId = '12345678-1234-4234-8234-123456789012'
const template = '@template: 2265f0d8-1481-4fb5-a236-55aa63cd4ac1 { [[client]]; [[date]] }'

test('GreenSMS Viber uses the documented endpoint and requires consent', async () => {
  const originalFetch = globalThis.fetch
  let captured = ''
  globalThis.fetch = (async (input: string | URL | Request) => {
    captured = String(input)
    return new Response(JSON.stringify({ request_id: requestId }), { status: 200 })
  }) as typeof fetch
  try {
    await assert.rejects(sendGreenSmsChannelMessage({
      channel: 'viber', token: 'token', recipient: '+7 999 000-00-00',
      message: 'Напоминаем о записи', sender: 'SlotGo',
    }), /согласие/)
    const result = await sendGreenSmsChannelMessage({
      channel: 'viber', token: 'token', recipient: '+7 999 000-00-00',
      message: 'Напоминаем о записи', sender: 'SlotGo',
      recipientConsentConfirmed: true, cascade: 'sms',
    })
    assert.equal(result.requestId, requestId)
    assert.match(captured, /\/viber\/send\?/)
    assert.equal(new URL(captured).searchParams.get('cascade'), 'sms')
  } finally { globalThis.fetch = originalFetch }
})

test('GreenSMS WhatsApp accepts only an approved template payload', async () => {
  const originalFetch = globalThis.fetch
  let captured = ''
  globalThis.fetch = (async (input: string | URL | Request) => {
    captured = String(input)
    return new Response(JSON.stringify({ request_id: requestId }), { status: 200 })
  }) as typeof fetch
  try {
    await assert.rejects(sendGreenSmsChannelMessage({
      channel: 'whatsapp', token: 'token', recipient: '79990000000',
      message: 'Свободный текст', sender: '79991112233',
    }), /одобренного шаблона/)
    const result = await sendGreenSmsChannelMessage({
      channel: 'whatsapp', token: 'token', recipient: '79990000000',
      message: template, sender: '79991112233',
    })
    assert.equal(result.channel, 'whatsapp')
    assert.match(captured, /\/whatsapp\/send\?/)
    assert.equal(new URL(captured).searchParams.get('txt'), template)
  } finally { globalThis.fetch = originalFetch }
})

test('GreenSMS VK sends to a phone using the documented VK endpoint and requires consent', async () => {
  const originalFetch = globalThis.fetch
  let captured = ''
  globalThis.fetch = (async (input: string | URL | Request) => {
    captured = String(input)
    return new Response(JSON.stringify({ request_id: requestId }), { status: 200 })
  }) as typeof fetch
  try {
    await assert.rejects(sendGreenSmsChannelMessage({
      channel: 'vk', token: 'token', recipient: '79990000000',
      message: 'Напоминаем о записи', sender: 'SlotGo',
    }), /согласие/)
    const result = await sendGreenSmsChannelMessage({
      channel: 'vk', token: 'token', recipient: '+7 999 000-00-00',
      message: 'Напоминаем о записи', sender: 'SlotGo', recipientConsentConfirmed: true,
    })
    assert.equal(result.channel, 'vk')
    assert.match(captured, /\/vk\/send\?/)
    assert.equal(new URL(captured).searchParams.get('from'), 'SlotGo')
    await assert.rejects(sendGreenSmsChannelMessage({
      channel: 'vk', token: 'token', recipient: '79990000000',
      message: 'x'.repeat(2049), sender: 'SlotGo', recipientConsentConfirmed: true,
    }), /2048/)
  } finally { globalThis.fetch = originalFetch }
})

test('GreenSMS Viber, WhatsApp and VK status use channel-specific methods', async () => {
  const originalFetch = globalThis.fetch
  const paths: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    paths.push(new URL(String(input)).pathname)
    return new Response(JSON.stringify({ status: 'delivered' }), { status: 200 })
  }) as typeof fetch
  try {
    await getGreenSmsChannelStatus('token', 'viber', requestId)
    await getGreenSmsChannelStatus('token', 'whatsapp', requestId)
    await getGreenSmsChannelStatus('token', 'vk', requestId)
    assert.deepEqual(paths, ['/viber/status', '/whatsapp/status', '/vk/status'])
    await assert.rejects(getGreenSmsChannelStatus('token', 'viber', 'not-an-id'), /идентификатор/)
  } finally { globalThis.fetch = originalFetch }
})
