import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client/src/Owner.tsx', import.meta.url), 'utf8')

test('owner has a dedicated notifications menu entry', () => {
  assert.match(source, /extra==='notifications'\?'selected'/)
  assert.match(source, /<Bell\/>Уведомления/)
})

test('notification integrations are grouped in the notifications workspace, not general settings', () => {
  const notifications = source.slice(source.indexOf("extra==='notifications'?<section"), source.indexOf(":extra==='settings'?<section"))
  const settings = source.slice(source.indexOf(":extra==='settings'?<section"), source.indexOf(":extra==='branches'?"))
  assert.match(notifications, /<GreenSmsSettings token=\{a\.token\}\/>/)
  assert.match(notifications, /<MessageTemplatesOwner token=\{a\.token\} greenSmsEnabled=\{greenSmsEnabled\}\/>/)
  assert.match(notifications, /<TelegramSettings token=\{a\.token\}\/>/)
  assert.doesNotMatch(settings, /<GreenSmsSettings|<MessageTemplatesOwner|<TelegramSettings|<PushSettings/)
  assert.match(settings, /<h1>Настройки<\/h1>/)
})

test('global GreenSMS disable hides provider settings and provider template channels for owners', () => {
  assert.match(source, /greenSmsEnabled&&<GreenSmsSettings token=\{a\.token\}\/>/)
  assert.match(source, /greenSmsEnabled=\{greenSmsEnabled\}/)
  const templates = readFileSync(new URL('../client/src/MessageTemplates.tsx', import.meta.url), 'utf8')
  assert.match(templates, /channels\.filter\(\(\[key\]\)=>!\['sms','viber','whatsapp'\]\.includes\(String\(key\)\)\)/)
  assert.match(templates, /activeRows\.filter\(row=>!\['sms','viber','whatsapp'\]\.includes\(row\.channel\)\)/)
})
