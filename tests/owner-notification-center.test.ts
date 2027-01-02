import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client/src/Owner.tsx', import.meta.url), 'utf8')
const shell = readFileSync(new URL('../client/src/OwnerShell.tsx', import.meta.url), 'utf8')
const navigation = readFileSync(new URL('../client/src/owner-navigation.ts', import.meta.url), 'utf8')

test('owner navigation groups notification channels and message templates in one workspace', () => {
  assert.match(navigation, /id:'communications',label:'Коммуникации',tabs:\[\['notifications','Каналы связи'\],\['templates','Шаблоны сообщений'\]\]/)
  assert.match(shell, /current\.tabs\.length>1/)
  assert.match(source, /extra==='notifications'\?<section/)
  assert.match(source, /extra==='templates'\?<section/)
})

test('notification integrations and message templates use their dedicated tabs, not general settings', () => {
  const templatesStart = source.indexOf("extra==='templates'?<section")
  const notificationsStart = source.indexOf("extra==='notifications'?<section")
  const settingsStart = source.indexOf(":extra==='settings'?<section")
  assert.ok(templatesStart >= 0 && notificationsStart > templatesStart && settingsStart > notificationsStart)

  const templates = source.slice(templatesStart, notificationsStart)
  const notifications = source.slice(notificationsStart, settingsStart)
  const settings = source.slice(settingsStart, source.indexOf(":extra==='clients'?"))

  assert.match(notifications, /<MaxOwnerSettings key=\{a\.token\} token=\{a\.token\}\/>/)
  assert.match(notifications, /<GreenSmsSettings key=\{a\.token\} token=\{a\.token\}\/>/)
  assert.match(notifications, /<SmsTrafficOwnerSettings key=\{a\.token\} token=\{a\.token\}\/>/)
  assert.match(notifications, /<TelegramSettings key=\{a\.token\} token=\{a\.token\}\/>/)
  assert.match(notifications, /<PushSettings key=\{a\.token\} token=\{a\.token\}\/>/)
  assert.doesNotMatch(notifications, /<MessageTemplatesOwner/)
  assert.match(templates, /<MessageTemplatesOwner key=\{a\.token\} token=\{a\.token\} greenSmsEnabled=\{greenSmsEnabled\}\/>/)
  assert.doesNotMatch(settings, /<GreenSmsSettings|<MessageTemplatesOwner|<TelegramSettings|<PushSettings/)
  assert.match(settings, /<h1>Настройки<\/h1>/)
})

test('global GreenSMS disable hides provider settings and provider template channels for owners', () => {
  assert.match(source, /greenSmsEnabled&&<GreenSmsSettings key=\{a\.token\} token=\{a\.token\}\/>/)
  assert.match(source, /greenSmsEnabled=\{greenSmsEnabled\}/)
  const templates = readFileSync(new URL('../client/src/MessageTemplates.tsx', import.meta.url), 'utf8')
  assert.match(templates, /channels\.filter\(\(\[key\]\)=>!\['sms','viber','whatsapp'\]\.includes\(String\(key\)\)\)/)
  assert.match(templates, /activeRows\.filter\(row=>!\['sms','viber','whatsapp'\]\.includes\(row\.channel\)\)/)
})
