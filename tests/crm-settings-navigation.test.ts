import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'

test('CRM configuration and client transfer tools live in owner Settings, not Clients',async()=>{
 const [owner,clients,settings]=await Promise.all([
  readFile(new URL('../client/src/Owner.tsx',import.meta.url),'utf8'),
  readFile(new URL('../client/src/Clients.tsx',import.meta.url),'utf8'),
  readFile(new URL('../client/src/ClientSettings.tsx',import.meta.url),'utf8')
 ])
 assert.match(owner,/extra==='crm'\?<[Ss]ection className="ownerSettings"><h1>Настройки CRM<\/h1><ClientSettings key=\{a\.token\} token=\{a\.token\}\/>/)
 assert.doesNotMatch(clients,/Подтверждение телефона при записи|Импорт и экспорт клиентской базы|clients\/import\/preview|clients\/settings/)
 assert.match(settings,/Подтверждение телефона при записи/)
 assert.match(settings,/Импорт и экспорт клиентской базы/)
 assert.match(settings,/clients\/import\/preview/)
 assert.match(settings,/clients\/import\/commit/)
 assert.match(settings,/clients\/export\?format=/)
})
