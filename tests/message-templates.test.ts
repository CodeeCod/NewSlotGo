import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderMessageTemplate, DEFAULT_MESSAGE_TEMPLATES, resolveOrganizationTemplateMode } from '../server/message-templates'

test('message templates substitute supported values and preserve ordinary text', () => {
  const result = renderMessageTemplate('Здравствуйте, {{ client_name }}! Запись: {{booking_date}} в {{booking_time}}.', {
    client_name: 'Анна', booking_date: '28.12.2026', booking_time: '14:30',
  })
  assert.equal(result, 'Здравствуйте, Анна! Запись: 28.12.2026 в 14:30.')
})

test('message templates replace missing values with an empty string', () => {
  assert.equal(renderMessageTemplate('Клиент: {{client_name}}; филиал: {{branch_name}}', {client_name:'Анна'}), 'Клиент: Анна; филиал: ')
})

test('message templates do not interpret unsupported template syntax', () => {
  assert.equal(renderMessageTemplate('Цена: ${price}; {{client-name}}', {price:100,client_name:'Анна'}), 'Цена: ${price}; {{client-name}}')
})

test('default message pack covers all booking lifecycle and reminder channels', () => {
  const keys = new Set(DEFAULT_MESSAGE_TEMPLATES.map((item) => `${item.event}:${item.channel}`))
  for (const event of ['booking_created','booking_changed','booking_cancelled','reminder_24h','reminder_2h']) {
    for (const channel of ['sms','viber','telegram','email']) assert.ok(keys.has(`${event}:${channel}`))
  }
  for (const event of ['email_verification','staff_invitation','password_recovery']) assert.ok(keys.has(`${event}:email`))
  assert.equal(DEFAULT_MESSAGE_TEMPLATES.length, 27)
  assert.ok(DEFAULT_MESSAGE_TEMPLATES.every((item) => item.enabled && item.language === 'ru'))
  assert.ok(DEFAULT_MESSAGE_TEMPLATES.every((item) => item.channel !== 'whatsapp'))
})

test('organization template mode defaults to system but preserves legacy custom templates', () => {
  assert.equal(resolveOrganizationTemplateMode(undefined), 'system')
  assert.equal(resolveOrganizationTemplateMode(undefined,true), 'organization')
  assert.equal(resolveOrganizationTemplateMode('system',true), 'system')
  assert.equal(resolveOrganizationTemplateMode('organization'), 'organization')
  assert.equal(resolveOrganizationTemplateMode('invalid'), 'system')
})

test('owner message templates hide obsolete MAX connection settings', () => {
  const source = readFileSync(new URL('../client/src/MessageTemplates.tsx', import.meta.url), 'utf8')
  assert.match(source, /function isVisibleOwnerMessageTemplate/)
  assert.match(source, /String\(row\.channel\)\.trim\(\)\.toLowerCase\(\)!=='max'/)
  assert.match(source, /legacyName!=='уведомления через max'/)
  assert.match(source, /\.filter\(isVisibleOwnerMessageTemplate\)/)
  assert.match(source, /channels = \[\['sms','SMS'\],\['email','Email'\],\['telegram','Telegram'\],\['viber','Viber'\],\['whatsapp','WhatsApp'\]\]/)
})
