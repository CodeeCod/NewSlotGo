import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

test('SMS Traffic documentation describes the current Superadmin and owner settings', () => {
  const docs = read('docs/SMSTRAFFIC.md')
  const admin = read('client/src/SmsTrafficSettings.tsx')
  const routes = read('server/smstraffic.ts')
  const rates = read('client/src/Rates.tsx')

  assert.match(docs, /Superadmin → SMS Traffic/)
  assert.match(docs, /Кабинет владельца → Уведомления → SMS через SMS Traffic/)
  assert.match(docs, /доступ к общему аккаунту определяется сохранённым тарифом/)
  assert.match(docs, /Тарифы и опции → SMS через SMS Traffic/)
  assert.match(docs, /последние 100 операций/)
  assert.match(admin, /Общий аккаунт SlotGo/)
  assert.match(rates, /SMS Traffic включён/)
  assert.match(rates, /smstraffic/)
  assert.match(rates, /'sms','smstraffic','crm'/)
  assert.doesNotMatch(admin, /Глобально включить общий аккаунт SMS Traffic/)
  assert.match(admin, /Основной SMS-провайдер/)
  assert.match(admin, /Тестовое SMS/)
  assert.match(routes, /\/api\/admin\/smstraffic\/settings/)
  assert.match(routes, /isOptionGloballyEnabled\('smstraffic'\)/)
  assert.match(routes, /\/api\/admin\/smstraffic\/module/)
  assert.match(admin, /Полностью отключить SMS Traffic/)
  assert.match(routes, /\/api\/private\/smstraffic\/settings/)
  assert.match(routes, /\/api\/private\/smstraffic\/history/)
  assert.match(routes, /\/api\/private\/smstraffic\/test/)
})

test('SMS Traffic callback setup is documented and uses the encrypted admin setting', () => {
  const docs = read('docs/SMSTRAFFIC.md')
  const env = read('.env.example')
  const admin = read('client/src/SmsTrafficSettings.tsx')
  const routes = read('server/smstraffic.ts')

  assert.match(docs, /секрет callback не задаётся в `\.env`/i)
  assert.match(docs, /не менее 32 символов/)
  assert.match(docs, /X-SMSTRAFFIC-SECRET/)
  assert.doesNotMatch(env, /SLOTGO_SMSTRAFFIC_WEBHOOK_SECRET/)
  assert.doesNotMatch(routes, /process\.env\.SLOTGO_SMSTRAFFIC_WEBHOOK_SECRET/)
  assert.match(routes, /callback_secret/)
  assert.match(routes, /encryptPlatformSecret\(parsed\.data\.callbackSecret\)/)
  assert.match(admin, /Сохранить секрет callback/)
  assert.match(routes, /res\.status\(503\)/)
  assert.match(routes, /res\.status\(401\)/)
})

test('SMS Traffic docs distinguish platform tariff entitlement from organization-owned accounts', () => {
  const docs = read('docs/SMSTRAFFIC.md')
  const routes = read('server/smstraffic.ts')

  assert.match(docs, /системной опции/)
  assert.match(docs, /не зависит от переключателя общего аккаунта/)
  assert.match(docs, /глобальным выключателем модуля/)
  assert.match(routes, /hasOption\(account, 'smstraffic'\)/)
  assert.match(routes, /if \(!moduleEnabled\(\)\) return false/)
  assert.match(routes, /own\.mode === 'organization' \? resolveAccount\(account\)\.available/)
  assert.match(routes, /own\.mode === 'platform' && hasOption\(account, 'smstraffic'\)/)
})
