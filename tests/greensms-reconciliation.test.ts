import test from 'node:test'
import assert from 'node:assert/strict'

test('GreenSMS statement import is validated, idempotent and reconciles exact request IDs', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-greensms-reconcile-'))
  const previousDb = process.env.SLOTGO_DB
  const previousKey = process.env.SLOTGO_KEY_FILE
  process.env.SLOTGO_DB = join(directory, 'reconcile.sqlite')
  process.env.SLOTGO_KEY_FILE = join(directory, 'slotgo-key')
  try {
    const { sql } = await import('../server/storage')
    sql.exec(`CREATE TABLE greensms_outbox(
      id INTEGER PRIMARY KEY, provider_request_id TEXT, provider_cost_minor INTEGER,
      provider_cost_currency TEXT, status TEXT NOT NULL
    )`)
    const reconcile = await import('../server/greensms-reconciliation')
    const requestId = '12345678-1234-1234-1234-123456789012'
    sql.prepare('INSERT INTO greensms_outbox(id,provider_request_id,provider_cost_minor,provider_cost_currency,status) VALUES(1,?,?,?,?)')
      .run(requestId, 160, 'RUB', 'delivered')
    reconcile.recordGreenSmsBalanceSnapshot('125.50', 'RUB', Date.parse('2026-12-26T09:00:00Z'))
    const csv = [
      'operation_id;date;direction;amount;currency;request_id;description',
      `charge-1;2026-12-26T10:30:00Z;debit;1,60;RUB;${requestId};SMS delivery`,
      'topup-1;26.12.2026 11:00;credit;100,00;RUB;;Account top up',
    ].join('\n')
    const imported = reconcile.importGreenSmsStatement(csv, 1_798_000_000_000)
    assert.deepEqual(imported, { rows: 2, inserted: 2, duplicates: 0 })
    const duplicateImport = reconcile.importGreenSmsStatement(csv, 1_798_000_000_001)
    assert.deepEqual(duplicateImport, { rows: 2, inserted: 0, duplicates: 2 })
    const summary = reconcile.getGreenSmsReconciliation()
    assert.equal(summary.importedOperations, 2)
    assert.equal(summary.currencies[0].debitsMinor, 160)
    assert.equal(summary.currencies[0].creditsMinor, 10000)
    assert.equal(summary.currencies[0].matchedDebits, 1)
    assert.equal(summary.currencies[0].matchedDebitMinor, 160)
    assert.equal(summary.currencies[0].outboxConfirmedMinor, 160)
    assert.equal(summary.currencies[0].differenceMinor, 0)
    assert.equal(summary.unmatchedDebits.length, 0)
    assert.equal(reconcile.recordGreenSmsBalanceSnapshot('223.90', 'RUB', Date.parse('2026-12-26T12:00:00Z')), true)
    const afterSnapshots = reconcile.getGreenSmsReconciliation()
    assert.equal(afterSnapshots.latestBalance.balance, '223.90')
    assert.equal(afterSnapshots.balanceComparisons[0].observedDeltaMinor, 9840)
    assert.equal(afterSnapshots.balanceComparisons[0].importedNetMinor, 9840)
    assert.equal(afterSnapshots.balanceComparisons[0].differenceMinor, 0)
    const greensmsExport = [
      'Телефон;"Дата отправки";Статус;Отправитель;Текст;Страна;Оператор;Регион;Тэг;SMS;Цена',
      '79990000001;"2026-12-26 13:12:57";"Не доставлено";greensms;"Тестовое сообщение";Russia;Beeline;Region;slotgo-test;1;12,9',
      '79990000002;"2026-12-26 13:14:32";Доставлено;GREENSMS;"Тестовое сообщение";Russia;Beeline;Region;slotgo-test;1;12,9',
    ].join('\n')
    const providerRows = reconcile.parseGreenSmsStatementCsv('\uFEFF' + greensmsExport)
    assert.equal(providerRows.length, 2)
    assert.equal(providerRows[0].direction, 'debit')
    assert.equal(providerRows[0].amountMinor, 1290)
    assert.equal(providerRows[0].currency, 'RUB')
    const providerFields = JSON.parse(providerRows[0].description).fields
    assert.deepEqual(Object.keys(providerFields), ['Телефон', 'Дата отправки', 'Статус', 'Отправитель', 'Текст', 'Страна', 'Оператор', 'Регион', 'Тэг', 'SMS', 'Цена'])
    assert.equal(providerFields['Телефон'], '79990000001')

    assert.equal(providerFields['Цена'], '12,9')
    const variedHeaders = [
      'Номер телефона;Дата отправки;Статус отправки;Имя отправителя;Текст сообщения;Страна;Мобильный оператор;Регион;Тег;SMS;Стоимость',
      '79990000003;"26.12.2026, 22:54:21";"Доставлено";"SLOTGO";"Полный текст";"Россия";"Билайн";"Москва";"slotgo-test";"2";"12,90"',
    ].join(String.fromCharCode(10))
    const varied = reconcile.parseGreenSmsStatementCsv(variedHeaders)
    const variedFields = JSON.parse(varied[0].description).fields
    assert.deepEqual(Object.values(variedFields), [
      '79990000003', '26.12.2026, 22:54:21', 'Доставлено', 'SLOTGO', 'Полный текст',
      'Россия', 'Билайн', 'Москва', 'slotgo-test', '2', '12,90',
    ])
    reconcile.importGreenSmsStatement(variedHeaders)
    const unmatched = reconcile.getGreenSmsReconciliation().unmatchedDebits
    const importedVaried = unmatched.find((row: any) => row.operation_id === varied[0].operationId)
    assert.ok(importedVaried, 'unmatched debit should be returned with its provider fields')
    assert.deepEqual(Object.values(JSON.parse(importedVaried.description).fields), Object.values(variedFields))
    assert.equal(providerRows[0].requestId, null)
    assert.deepEqual(reconcile.importGreenSmsStatement(greensmsExport), { rows: 2, inserted: 2, duplicates: 0 })
    assert.deepEqual(reconcile.importGreenSmsStatement(greensmsExport), { rows: 2, inserted: 0, duplicates: 2 })
    assert.equal(reconcile.getGreenSmsReconciliation().currencies.find((row: any) => row.currency === 'RUB').debitsMinor, 2740)
    assert.throws(() => reconcile.parseGreenSmsStatementCsv('foo,bar\na,b'), /обязательные столбцы/)
    assert.throws(() => reconcile.parseGreenSmsStatementCsv([
      'operation_id,date,direction,amount,currency',
      'same,2026-12-26,debit,1.00,RUB',
      'same,2026-12-26,debit,2.00,RUB',
    ].join('\n')), /повторяется operation_id/)
    assert.throws(() => reconcile.parseGreenSmsStatementCsv([
      'operation_id,date,direction,amount,currency',
      'bad,2026-12-26,debit,-1.00,RUB',
    ].join('\n')), /Некорректная сумма/)
  } finally {
    const { sql } = await import('../server/storage').catch(() => ({ sql: null as any }))
    try { sql?.close?.() } catch {}
    if (previousDb === undefined) delete process.env.SLOTGO_DB
    else process.env.SLOTGO_DB = previousDb
    if (previousKey === undefined) delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE = previousKey
    await rm(directory, { recursive: true, force: true })
  }
})
