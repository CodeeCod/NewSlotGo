import { createHash } from 'node:crypto'
import { sql } from './storage'

export type GreenSmsStatementOperation = {
  operationId: string
  occurredAt: number
  direction: 'debit' | 'credit'
  amountMinor: number
  currency: string
  requestId: string | null
  description: string
}

sql.exec(`
  CREATE TABLE IF NOT EXISTS greensms_provider_operations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operation_id TEXT NOT NULL UNIQUE,
    occurred_at INTEGER NOT NULL,
    direction TEXT NOT NULL CHECK(direction IN ('debit','credit')),
    amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0),
    currency TEXT NOT NULL,
    request_id TEXT,
    description TEXT NOT NULL DEFAULT '',
    imported_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS greensms_provider_operations_date ON greensms_provider_operations(occurred_at);
  CREATE INDEX IF NOT EXISTS greensms_provider_operations_request ON greensms_provider_operations(request_id);
  CREATE TABLE IF NOT EXISTS greensms_balance_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    balance TEXT NOT NULL,
    currency TEXT,
    checked_at INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'api'
  );
  CREATE INDEX IF NOT EXISTS greensms_balance_snapshots_date ON greensms_balance_snapshots(checked_at);
`)

// The GreenSMS SMS detail export is always denominated in Russian rubles.
sql.exec("UPDATE greensms_provider_operations SET currency='RUB' WHERE currency='UNK'")

function parseCsvRows(input: string): string[][] {
  const firstLine = input.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] || ''
  const delimiters: string[] = [';', ',', '\t']
  const delimiter = delimiters.sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0]
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < input.length; i++) {
    const char = input[i]
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { cell += '"'; i++ }
      else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"' && cell.length === 0) quoted = true
    else if (char === delimiter) { row.push(cell.trim()); cell = '' }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i++
      row.push(cell.trim()); cell = ''
      if (row.some(value => value !== '')) rows.push(row)
      row = []
    } else cell += char
  }
  if (quoted) throw new Error('CSV содержит незакрытое поле в кавычках.')
  row.push(cell.trim())
  if (row.some(value => value !== '')) rows.push(row)
  return rows
}

function parseDate(value: string): number {
  const normalized = value.trim()
  const ru = /^(\d{2})\.(\d{2})\.(\d{4})(?:[ ,T]+(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(normalized)
  const date = ru
    ? new Date(Number(ru[3]), Number(ru[2]) - 1, Number(ru[1]), Number(ru[4] || 0), Number(ru[5] || 0), Number(ru[6] || 0))
    : new Date(normalized)
  const timestamp = date.getTime()
  if (!Number.isFinite(timestamp)) throw new Error('Некорректная дата операции: ' + normalized)
  return timestamp
}

function parseAmount(value: string): number {
  const normalized = value.replace(/\s/g, '').replace(',', '.')
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) throw new Error('Некорректная сумма операции: ' + value)
  const amount = Number(normalized)
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000_000) throw new Error('Сумма операции вне допустимого диапазона.')
  return Math.round(amount * 100)
}

export function parseGreenSmsStatementCsv(input: string): GreenSmsStatementOperation[] {
  if (input.length > 1_000_000) throw new Error('Файл детализации слишком большой (максимум 1 МБ).')
  const rows = parseCsvRows(input)
  if (rows.length < 2) throw new Error('В CSV нет строк операций.')
  const normalizeHeader = (value: string) => value
    .replace(/^\uFEFF/, '')
    .normalize('NFKC')
    .trim()
    .toLocaleLowerCase('ru-RU')
    .replace(/[ё]/g, 'е')
    .replace(/[\s_№#().:/-]+/g, '')
  const headers = rows[0].map(normalizeHeader)
  const find = (...names: string[]) => {
    const aliases = new Set(names.map(normalizeHeader))
    return headers.findIndex(header => aliases.has(header))
  }
  const idIndex = find('operation_id', 'transaction_id', 'id', 'номер операции')
  const dateIndex = find('date', 'datetime', 'date_time', 'дата', 'дата операции', 'дата отправки')
  const directionIndex = find('direction', 'type', 'тип', 'операция')
  const amountIndex = find('amount', 'sum', 'сумма', 'цена')
  const currencyIndex = find('currency', 'валюта')
  const requestIndex = find('request_id', 'message_id', 'uuid', 'id сообщения')
  const descriptionIndex = find('description', 'comment', 'описание', 'комментарий')
  const findHeader = find
  const smsHeaderAliases = ['телефон', 'номер телефона', 'номер', 'номер получателя', 'phone', 'recipient']
  const statusHeaderAliases = ['статус', 'статус отправки', 'status']
  const senderHeaderAliases = ['отправитель', 'имя отправителя', 'sender']
  const smsCountHeaderAliases = ['sms', 'количество sms', 'sms count']
  const priceHeaderAliases = ['цена', 'стоимость', 'сумма', 'price', 'amount']
  const greensmsSmsExport = [
    smsHeaderAliases.some(name => headers.includes(normalizeHeader(name))),
    statusHeaderAliases.some(name => headers.includes(normalizeHeader(name))),
    senderHeaderAliases.some(name => headers.includes(normalizeHeader(name))),
    smsCountHeaderAliases.some(name => headers.includes(normalizeHeader(name))),
    priceHeaderAliases.some(name => headers.includes(normalizeHeader(name))),
  ].every(Boolean)
  if (greensmsSmsExport) {
    // GreenSMS keeps a stable 11-column order. Prefer named headers, but retain
    // positional fallbacks for provider exports whose localized captions vary.
    const columns = [
      { key: 'Телефон', aliases: ['телефон', 'номер телефона', 'номер', 'номер получателя', 'phone', 'recipient'], position: 0 },
      { key: 'Дата отправки', aliases: ['дата отправки', 'дата', 'дата и время', 'время отправки', 'date', 'datetime'], position: 1 },
      { key: 'Статус', aliases: ['статус', 'статус отправки', 'status'], position: 2 },
      { key: 'Отправитель', aliases: ['отправитель', 'имя отправителя', 'sender'], position: 3 },
      { key: 'Текст', aliases: ['текст', 'текст сообщения', 'сообщение', 'message', 'text'], position: 4 },
      { key: 'Страна', aliases: ['страна', 'country'], position: 5 },
      { key: 'Оператор', aliases: ['оператор', 'мобильный оператор', 'operator'], position: 6 },
      { key: 'Регион', aliases: ['регион', 'region'], position: 7 },
      { key: 'Тэг', aliases: ['тэг', 'тег', 'tag'], position: 8 },
      { key: 'SMS', aliases: ['sms', 'количество sms', 'sms count'], position: 9 },
      { key: 'Цена', aliases: ['цена', 'стоимость', 'сумма', 'price', 'amount'], position: 10 },
    ]
    const indexes = columns.map(column => {
      const byName = findHeader(...column.aliases)
      return byName >= 0 ? byName : (column.position < headers.length ? column.position : -1)
    })
    const seen = new Set<string>()
    return rows.slice(1).map((row, index) => {
      const line = index + 2
      const get = (column: number) => column < 0 ? '' : row[column] || ''
      const values = Object.fromEntries(columns.map((column, i) => [column.key, get(indexes[i])])) as Record<string, string>
      const occurredAt = parseDate(values['Дата отправки'])
      const amountMinor = parseAmount(values['Цена'])
      const fingerprint = [occurredAt, values['Телефон'], values['Статус'], values['Отправитель'], values['Тэг'], values['SMS'], values['Цена']].join('\\u001f')
      const operationId = 'greensms-csv-' + createHash('sha256').update(fingerprint).digest('hex')
      if (seen.has(operationId)) throw new Error('Строка ' + line + ': повторяется одинаковая запись детализации.')
      seen.add(operationId)
      const description = JSON.stringify({ source: 'greensms_sms_detail', fields: values })
      return { operationId, occurredAt, direction: 'debit' as const, amountMinor,
        currency: 'RUB', requestId: null, description }
    })
  }
  if ([idIndex, dateIndex, directionIndex, amountIndex, currencyIndex].some(index => index < 0)) {
    throw new Error('Не найдены обязательные столбцы. Нужны operation_id, date, direction, amount, currency; request_id — для связи с сообщением.')
  }
  const seen = new Set<string>()
  return rows.slice(1).map((row, index) => {
    const line = index + 2
    const get = (column: number) => column < 0 ? '' : row[column] || ''
    const operationId = get(idIndex).trim()
    if (!operationId || operationId.length > 160) throw new Error('Строка ' + line + ': отсутствует или слишком длинный operation_id.')
    if (seen.has(operationId)) throw new Error('Строка ' + line + ': повторяется operation_id ' + operationId + '.')
    seen.add(operationId)
    const rawDirection = get(directionIndex).trim().toLowerCase()
    const direction = ['debit', 'списание', 'расход', 'списано'].includes(rawDirection) ? 'debit'
      : ['credit', 'пополнение', 'возврат', 'зачисление'].includes(rawDirection) ? 'credit' : null
    if (!direction) throw new Error('Строка ' + line + ': direction должен быть debit или credit.')
    const currency = get(currencyIndex).trim().toUpperCase()
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Строка ' + line + ': некорректная валюта.')
    const requestId = get(requestIndex).trim()
    return { operationId, occurredAt: parseDate(get(dateIndex)), direction,
      amountMinor: parseAmount(get(amountIndex)), currency, requestId: requestId || null,
      description: get(descriptionIndex).slice(0, 240) }
  })
}

export function importGreenSmsStatement(input: string, now = Date.now()) {
  const operations = parseGreenSmsStatementCsv(input)
  const insert = sql.prepare(`INSERT OR IGNORE INTO greensms_provider_operations
    (operation_id,occurred_at,direction,amount_minor,currency,request_id,description,imported_at)
    VALUES(?,?,?,?,?,?,?,?)`)
  let inserted = 0
  for (const operation of operations) {
    inserted += insert.run(operation.operationId, operation.occurredAt, operation.direction,
      operation.amountMinor, operation.currency, operation.requestId, operation.description, now).changes
  }
  return { rows: operations.length, inserted, duplicates: operations.length - inserted }
}

export function recordGreenSmsBalanceSnapshot(balance: string, currency: string | null = null, now = Date.now()) {
  const normalized = balance.trim()
  if (!normalized || normalized.length > 80) return false
  const safeCurrency = currency && /^[A-Z]{3}$/.test(currency) ? currency : null
  sql.prepare('INSERT INTO greensms_balance_snapshots(balance,currency,checked_at,source) VALUES(?,?,?,?)')
    .run(normalized, safeCurrency, now, 'api')
  return true
}

export function getGreenSmsReconciliation() {
  const statement = sql.prepare(`SELECT p.currency,
    SUM(CASE WHEN p.direction='debit' THEN p.amount_minor ELSE 0 END) AS debitsMinor,
    SUM(CASE WHEN p.direction='credit' THEN p.amount_minor ELSE 0 END) AS creditsMinor,
    COUNT(*) AS operations,
    SUM(CASE WHEN p.direction='debit' THEN 1 ELSE 0 END) AS debitOperations,
    SUM(CASE WHEN p.direction='debit' AND p.request_id IS NOT NULL AND EXISTS(
      SELECT 1 FROM greensms_outbox o WHERE o.provider_request_id=p.request_id
    ) THEN 1 ELSE 0 END) AS matchedDebits,
    SUM(CASE WHEN p.direction='debit' AND p.request_id IS NOT NULL AND EXISTS(
      SELECT 1 FROM greensms_outbox o WHERE o.provider_request_id=p.request_id
    ) THEN p.amount_minor ELSE 0 END) AS matchedDebitMinor
    FROM greensms_provider_operations p GROUP BY p.currency ORDER BY p.currency`).all() as any[]
  const outboxCosts = sql.prepare(`SELECT provider_cost_currency AS currency,
    SUM(provider_cost_minor) AS amountMinor, COUNT(*) AS messages
    FROM greensms_outbox o WHERE o.provider_cost_minor IS NOT NULL AND EXISTS(
      SELECT 1 FROM greensms_provider_operations p WHERE p.request_id=o.provider_request_id
        AND p.direction='debit' AND p.currency=o.provider_cost_currency
    ) GROUP BY provider_cost_currency`).all() as any[]
  const outboxByCurrency = new Map(outboxCosts.map(row => [row.currency, row]))
  const unmatched = sql.prepare(`SELECT operation_id,occurred_at,direction,amount_minor,currency,request_id,description
    FROM greensms_provider_operations p WHERE direction='debit' AND
    (request_id IS NULL OR NOT EXISTS(SELECT 1 FROM greensms_outbox o WHERE o.provider_request_id=p.request_id))
    ORDER BY occurred_at DESC LIMIT 100`).all() as any[]
  const unpriced = sql.prepare(`SELECT COUNT(*) AS count FROM greensms_outbox
    WHERE status NOT IN ('cancelled','queued','budget_blocked') AND provider_cost_minor IS NULL`).get() as any
  const recent = sql.prepare('SELECT balance,currency,checked_at FROM greensms_balance_snapshots ORDER BY checked_at DESC LIMIT 20').all() as any[]
  const last = recent[0] || null
  const balanceComparisons: any[] = []
  for (let index = 0; index + 1 < recent.length; index++) {
    const newer = recent[index], older = recent[index + 1]
    if (!newer.currency || newer.currency !== older.currency) continue
    const olderBalance = Number(String(older.balance).replace(',', '.'))
    const newerBalance = Number(String(newer.balance).replace(',', '.'))
    if (!Number.isFinite(olderBalance) || !Number.isFinite(newerBalance)) continue
    const movement = sql.prepare(`SELECT
      COALESCE(SUM(CASE WHEN direction='credit' THEN amount_minor ELSE -amount_minor END),0) AS netMinor
      FROM greensms_provider_operations WHERE currency=? AND occurred_at>? AND occurred_at<=?`)
      .get(newer.currency, older.checked_at, newer.checked_at) as any
    const observedDeltaMinor = Math.round((newerBalance - olderBalance) * 100)
    const expectedDeltaMinor = Number(movement?.netMinor || 0)
    balanceComparisons.push({
      currency: newer.currency, from: older.checked_at, to: newer.checked_at,
      observedDeltaMinor, importedNetMinor: expectedDeltaMinor,
      differenceMinor: observedDeltaMinor - expectedDeltaMinor,
    })
  }
  const importCount = sql.prepare('SELECT COUNT(*) AS count FROM greensms_provider_operations').get() as any
  return {
    currencies: statement.map(row => {
      const outbox = outboxByCurrency.get(row.currency)
      const matchedDebitMinor = Number(row.matchedDebitMinor || 0)
      const outboxAmountMinor = Number(outbox?.amountMinor || 0)
      return { currency: row.currency, debitsMinor: Number(row.debitsMinor || 0),
        creditsMinor: Number(row.creditsMinor || 0), operations: Number(row.operations || 0),
        debitOperations: Number(row.debitOperations || 0), matchedDebits: Number(row.matchedDebits || 0), matchedDebitMinor,
        outboxConfirmedMinor: outboxAmountMinor, differenceMinor: matchedDebitMinor - outboxAmountMinor }
    }),
    unmatchedDebits: unmatched,
    unpricedOutboxMessages: Number(unpriced?.count || 0),
    importedOperations: Number(importCount?.count || 0),
    latestBalance: last,
    balanceSnapshots: recent,
    balanceComparisons,
  }
}
