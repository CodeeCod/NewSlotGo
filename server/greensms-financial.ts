import type { Express } from 'express'
import { sendApiError, sendApiErrorResponse } from './api-error'
import { sql } from './storage'

type Service = 'sms' | 'viber' | 'whatsapp' | 'call_password' | 'incoming_call' | 'hlr'
type Operation = { service: Service; createdAt: number; status: string; costMinor: number | null; currency: string | null }

const SERVICE_LABELS: Record<Service, string> = {
  sms: 'SMS', viber: 'Viber', whatsapp: 'WhatsApp',
  call_password: 'Call Password', incoming_call: 'Входящие звонки', hlr: 'HLR',
}
const SUCCESS = new Set(['delivered', 'completed', 'success', 'succeeded'])
const FAILED = new Set(['failed', 'undelivered', 'error', 'rejected'])

function readOperations(since: number, until: number): Operation[] {
  const messages = sql.prepare(`SELECT channel AS service,created_at,status,provider_cost_minor,provider_cost_currency
    FROM greensms_outbox WHERE created_at>=? AND created_at<=?`).all(since, until) as any[]
  const calls = sql.prepare(`SELECT kind,created_at,status,provider_cost_minor,provider_cost_currency
    FROM greensms_call_requests WHERE created_at>=? AND created_at<=?`).all(since, until) as any[]
  const hlr = sql.prepare(`SELECT created_at,status,provider_cost_minor,provider_cost_currency
    FROM greensms_hlr_requests WHERE created_at>=? AND created_at<=?`).all(since, until) as any[]
  return [
    ...messages.map(row => ({ service: (row.service || 'sms') as Service, createdAt: Number(row.created_at), status: String(row.status), costMinor: row.provider_cost_minor === null ? null : Number(row.provider_cost_minor), currency: row.provider_cost_currency || null })),
    ...calls.map(row => ({ service: (row.kind === 'call_password' ? 'call_password' : 'incoming_call') as Service, createdAt: Number(row.created_at), status: String(row.status), costMinor: row.provider_cost_minor === null ? null : Number(row.provider_cost_minor), currency: row.provider_cost_currency || null })),
    ...hlr.map(row => ({ service: 'hlr' as Service, createdAt: Number(row.created_at), status: String(row.status), costMinor: row.provider_cost_minor === null ? null : Number(row.provider_cost_minor), currency: row.provider_cost_currency || null })),
  ]
}

function moneyTotals(operations: Operation[]) {
  const totals = new Map<string, { currency: string; amountMinor: number; pricedOperations: number }>()
  for (const operation of operations) {
    if (operation.costMinor === null || !operation.currency) continue
    const row = totals.get(operation.currency) || { currency: operation.currency, amountMinor: 0, pricedOperations: 0 }
    row.amountMinor += operation.costMinor
    row.pricedOperations++
    totals.set(operation.currency, row)
  }
  return Array.from(totals.values()).sort((a, b) => a.currency.localeCompare(b.currency))
}

function groupOperations(operations: Operation[], period: 'day' | 'month') {
  const groups = new Map<string, { period: string; service: Service; currency: string; amountMinor: number; operations: number }>()
  for (const operation of operations) {
    if (operation.costMinor === null || !operation.currency) continue
    const date = new Date(operation.createdAt)
    const keyDate = period === 'day'
      ? date.toISOString().slice(0, 10)
      : date.toISOString().slice(0, 7)
    const key = [keyDate, operation.service, operation.currency].join('|')
    const row = groups.get(key) || { period: keyDate, service: operation.service, currency: operation.currency, amountMinor: 0, operations: 0 }
    row.amountMinor += operation.costMinor
    row.operations++
    groups.set(key, row)
  }
  return Array.from(groups.values()).sort((a, b) => a.period.localeCompare(b.period) || a.service.localeCompare(b.service) || a.currency.localeCompare(b.currency))
}

function statementAnalytics(since: number, until: number) {
  const rows = sql.prepare(`SELECT occurred_at,direction,amount_minor,currency,request_id,description
    FROM greensms_provider_operations WHERE occurred_at>=? AND occurred_at<=?`).all(since, until) as any[]
  const grouped = new Map<string, { currency: string; direction: string; source: string; operations: number; amountMinor: number; matched: number }>()
  for (const row of rows) {
    let source = 'Финансовая детализация'
    try {
      if (JSON.parse(row.description || '{}').source === 'greensms_sms_detail') source = 'SMS → Детализация'
    } catch {}
    const key = [row.currency, row.direction, source].join('|')
    const item = grouped.get(key) || { currency: row.currency, direction: row.direction, source, operations: 0, amountMinor: 0, matched: 0 }
    item.operations++
    item.amountMinor += Number(row.amount_minor)
    if (row.direction === 'debit' && row.request_id) {
      const match = sql.prepare('SELECT 1 FROM greensms_outbox WHERE provider_request_id=? LIMIT 1').get(row.request_id)
      if (match) item.matched++
    }
    grouped.set(key, item)
  }
  const timeGroups = (period: 'day' | 'month') => {
    const buckets = new Map<string, { period: string; source: string; direction: string; currency: string; operations: number; amountMinor: number }>()
    for (const row of rows) {
      const date = new Date(Number(row.occurred_at))
      const periodKey = period === 'day' ? date.toISOString().slice(0, 10) : date.toISOString().slice(0, 7)
      let source = 'Финансовая детализация'
      try { if (JSON.parse(row.description || '{}').source === 'greensms_sms_detail') source = 'SMS → Детализация' } catch {}
      const key = [periodKey, source, row.direction, row.currency].join('|')
      const item = buckets.get(key) || { period: periodKey, source, direction: row.direction, currency: row.currency, operations: 0, amountMinor: 0 }
      item.operations++; item.amountMinor += Number(row.amount_minor); buckets.set(key, item)
    }
    return Array.from(buckets.values()).sort((a, b) => a.period.localeCompare(b.period) || a.currency.localeCompare(b.currency) || a.source.localeCompare(b.source))
  }
  return {
    importedOperations: rows.length,
    groups: Array.from(grouped.values()).sort((a, b) => a.currency.localeCompare(b.currency) || a.source.localeCompare(b.source) || a.direction.localeCompare(b.direction)),
    daily: timeGroups('day'),
    monthly: timeGroups('month'),
    note: 'Импортированная детализация — отдельный источник сверки. Не складывайте её с подтверждёнными API-ценами: строки SMS → Детализация могут описывать те же отправки, но не содержат request ID.',
  }
}

export function getGreenSmsFinancialAnalytics(days: 7 | 30 | 90 | 365 = 30, now = Date.now()) {
  const since = now - days * 24 * 60 * 60_000
  const operations = readOperations(since, now)
  const byService = (['sms', 'viber', 'whatsapp', 'call_password', 'incoming_call', 'hlr'] as Service[]).map(service => {
    const rows = operations.filter(row => row.service === service)
    const successful = rows.filter(row => SUCCESS.has(row.status)).length
    const failed = rows.filter(row => FAILED.has(row.status)).length
    const priced = rows.filter(row => row.costMinor !== null && !!row.currency)
    const costs = moneyTotals(rows)
    return {
      service, label: SERVICE_LABELS[service], operations: rows.length, successful, failed,
      pendingOrOther: rows.length - successful - failed,
      pricedOperations: priced.length, unconfirmedCostOperations: rows.filter(row => row.costMinor === null && !['cancelled', 'queued', 'budget_blocked'].includes(row.status)).length,
      costs: costs.map(row => ({ ...row, averageMinor: row.pricedOperations ? Math.round(row.amountMinor / row.pricedOperations) : null })),
    }
  })
  const totalSuccessful = operations.filter(row => SUCCESS.has(row.status)).length
  const totalFailed = operations.filter(row => FAILED.has(row.status)).length
  return {
    days, since: new Date(since).toISOString(), until: new Date(now).toISOString(),
    summary: {
      operations: operations.length, successful: totalSuccessful, failed: totalFailed,
      pendingOrOther: operations.length - totalSuccessful - totalFailed,
      unconfirmedCostOperations: operations.filter(row => row.costMinor === null && !['cancelled', 'queued', 'budget_blocked'].includes(row.status)).length,
      confirmedCosts: moneyTotals(operations).map(row => ({ ...row, averageMinor: row.pricedOperations ? Math.round(row.amountMinor / row.pricedOperations) : null })),
    },
    byService,
    daily: groupOperations(operations, 'day'),
    monthly: groupOperations(operations, 'month'),
    providerStatement: statementAnalytics(since, now),
    notes: {
      confirmedCosts: 'Подтверждённые расходы — только суммы и валюты, явно возвращённые GreenSMS в ответах операций.',
      averages: 'Средняя стоимость = подтверждённая сумма / количество операций с подтверждённой стоимостью; расчёт ведётся отдельно по валютам.',
      statuses: 'Успешные: delivered/completed/success. Ошибки: failed/undelivered/error/rejected. Остальные статусы не считаются успешными или ошибочными.',
    },
  }
}

function csvCell(value: unknown) {
  const text = String(value ?? '')
  return /[;"\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
}

export function exportGreenSmsFinancialAnalytics(days: 7 | 30 | 90 | 365 = 30, now = Date.now()) {
  const report = getGreenSmsFinancialAnalytics(days, now)
  const lines: unknown[][] = [
    ['Раздел', 'Период', 'Сервис', 'Валюта', 'Операций', 'Сумма_в_минимальных_единицах', 'Успешно', 'Ошибки', 'Средняя_стоимость_в_минимальных_единицах'],
  ]
  for (const service of report.byService) {
    for (const cost of service.costs) lines.push(['Сервисы', 'За период', service.label, cost.currency, cost.pricedOperations, cost.amountMinor, service.successful, service.failed, cost.averageMinor])
  }
  for (const row of report.daily) lines.push(['По дням', row.period, SERVICE_LABELS[row.service], row.currency, row.operations, row.amountMinor, '', '', ''])
  for (const row of report.monthly) lines.push(['По месяцам', row.period, SERVICE_LABELS[row.service], row.currency, row.operations, row.amountMinor, '', '', ''])
  for (const row of report.providerStatement.groups) lines.push(['Детализация GreenSMS', 'За период', row.source + ' · ' + row.direction, row.currency, row.operations, row.amountMinor, '', '', ''])
  for (const row of report.providerStatement.daily) lines.push(['Детализация по дням', row.period, row.source + ' · ' + row.direction, row.currency, row.operations, row.amountMinor, '', '', ''])
  for (const row of report.providerStatement.monthly) lines.push(['Детализация по месяцам', row.period, row.source + ' · ' + row.direction, row.currency, row.operations, row.amountMinor, '', '', ''])
  return { filename: 'greensms-financial-report-' + new Date(now).toISOString().slice(0, 10) + '.csv', content: '\uFEFF' + lines.map(row => row.map(csvCell).join(';')).join('\r\n') }
}

export function registerGreenSmsFinancialRoutes(app: Express) {
  const parseDays = (value: unknown): 7 | 30 | 90 | 365 | null => {
    if (value === undefined) return 30
    const days = Number(value)
    return days === 7 || days === 30 || days === 90 || days === 365 ? days : null
  }
  app.get('/api/admin/greensms/financial-analytics', (req, res) => {
    const days = parseDays(req.query.days)
    if (!days) { sendApiErrorResponse(res,400,{ error: 'Период финансовой аналитики должен быть 7, 30, 90 или 365 дней.' }); return }
    res.json(getGreenSmsFinancialAnalytics(days))
  })
  app.get('/api/admin/greensms/financial-analytics/export', (req, res) => {
    const days = parseDays(req.query.days)
    if (!days) { sendApiErrorResponse(res,400,{ error: 'Период экспорта должен быть 7, 30, 90 или 365 дней.' }); return }
    res.json(exportGreenSmsFinancialAnalytics(days))
  })
}
