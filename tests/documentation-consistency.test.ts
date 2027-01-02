import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path:string) => readFileSync(new URL('../'+path, import.meta.url), 'utf8')

test('owner help uses current navigation and separate settings areas', () => {
  const help = read('client/src/Help.tsx')
  for (const section of ['Главная','Работа с клиентами','Организация','Коммуникации','Аналитика','Настройки']) {
    assert.ok(help.includes('«'+section+'»'), 'help should describe '+section)
  }
  assert.match(help, /каналы связи и шаблоны/)
  assert.doesNotMatch(help, /«Бизнесе»|«Уведомления»/)
  assert.match(help, /пропорциональный перерасчёт/)
  assert.doesNotMatch(help, /полную месячную стоимость сразу/)
})

test('owner guides describe current navigation, VK and tariff proration', () => {
  for (const path of ['docs/USER-GUIDE-OWNER.md', 'client/public/docs/USER-GUIDE-OWNER.md']) {
    const guide = read(path)
    for (const section of ['Главная','Работа с клиентами','Организация','Коммуникации','Аналитика','Настройки']) {
      assert.ok(guide.includes('**'+section+'**'), 'guide should describe '+section)
    }
    assert.match(guide, /Подключение MAX находится только в каналах связи/)
    assert.match(guide, /VK — уведомления владельцу/)
    assert.match(guide, /пропорциональным перерасчётом/)
  }
})

test('VK client history flow is marked implemented while live community validation remains manual', () => {
  const flows = read('FLOWS.md')
  assert.match(flows, /\[x\] Клиент может запросить список будущих записей/)
  assert.match(flows, /\[ \] Проверить Callback API, права сообщений и реальную доставку/)
})

test('GreenSMS documentation distinguishes tariff option from module master switch', () => {
  const greensms = read('docs/GREENSMS.md')
  assert.match(greensms, /Тарифная опция `sms` \/ общий аккаунт SlotGo/)
  assert.match(greensms, /Главный переключатель модуля GreenSMS/)
  assert.match(greensms, /собственные аккаунты организаций при этом продолжают работать/i)
})

test('private visit API documents and enforces owner tenant isolation', () => {
  const security = read('docs/PUBLIC-BOOKING-SECURITY.md')
  const owners = read('server/owners.ts')
  const repository = read('server/appointments/repository.ts')
  const service = read('server/appointments/service.ts')
  const integration = read('tests/integration.test.ts')
  assert.match(security, /\/api\/private\/visits.*аккаунт.*id/i)
  assert.match(owners, /AppointmentService/)
  assert.match(owners, /operationService\.(createAppointment|updateAppointment|cancelAppointment)/)
  assert.match(repository, /WHERE account=\? AND id=\?/)
  assert.match(service, /expectedVersion/)
  assert.match(integration, /owner cannot edit or cancel another organization appointment by forged ID/)
})

test('README no longer describes tariff changes as an immediate full-month charge', () => {
  const readme = read('README.md')
  assert.match(readme, /пропорциональным перерасчётом стоимости оставшейся части текущего периода/)
  assert.doesNotMatch(readme, /сразу списывается полная месячная стоимость выбранного тарифа/)
})


test('public booking security documentation matches the anonymous booking API', () => {
  const readme = read('README.md');
  const security = read('docs/PUBLIC-BOOKING-SECURITY.md');
  const routes = read('server/routes.ts');
  assert.match(readme, /PUBLIC-BOOKING-SECURITY\.md/);
  assert.match(security, /\`GET \/api\/visits\` и \`POST \/api\/visits\` отключены/);
  assert.match(security, /\`POST \/api\/book\/:slug\`/);
  assert.match(security, /без регистрации и авторизации/i);
  assert.match(routes, /app\.all\('\/api\/visits'/);
  assert.doesNotMatch(routes, /app\.get\('\/api\/visits'/);
  assert.doesNotMatch(routes, /app\.post\('\/api\/visits'/);
});
