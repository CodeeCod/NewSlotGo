import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMessageTemplate } from '../server/message-templates'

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