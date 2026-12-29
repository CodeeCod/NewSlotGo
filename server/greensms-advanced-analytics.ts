import type { Express } from 'express'
import { sendApiError, sendApiErrorResponse } from './api-error'
import { sql } from './storage'

type Channel = 'sms' | 'viber' | 'whatsapp'
type CurrencyTotal = {
  currency: string
  pricedDeliveredMessages: number
  unpricedDeliveredMessages: number
  costMinor: number
  costPerDeliveredMinor: number | null
}
const CHANNELS: Channel[] = ['sms', 'viber', 'whatsapp']

function classifyFailure(status: string, error: string | null): string {
  const value = (error || '').toLowerCase()
  if (status === 'unknown') return 'uncertain_result'
  if (/insufficient|balance|funds|денег|баланс/.test(value)) return 'insufficient_funds'
  if (/token|unauthori[sz]ed|forbidden|auth|credential|токен|авторизац/.test(value)) return 'authentication'
  if (/rate.?limit|too many|429|лимит запрос/.test(value)) return 'rate_limited'
  if (/timeout|timed out|408|таймаут/.test(value)) return 'timeout'
  if (/invalid|bad request|400|422|некоррект/.test(value)) return 'invalid_request'
  if (status === 'undelivered') return 'not_delivered'
  if (status === 'failed') return 'provider_failure'
  return 'other'
}

function getAdvancedAnalytics(account: number | null, days: 7 | 30 | 90, now = Date.now()) {
  const since = now - days * 24 * 60 * 60_000
  const params = account === null ? [since, now] : [since, now, account]

  const rows = sql.prepare(`
    SELECT channel, status, error, provider_cost_minor, provider_cost_currency
    FROM greensms_outbox
    WHERE created_at>=? AND created_at<=? ${account === null ? '' : 'AND account=?'}
  `).all(...params) as Array<{
    channel: string; status: string; error: string | null
    provider_cost_minor: number | null; provider_cost_currency: string | null
  }>

  const byChannel = CHANNELS.map(channel => {
    const channelRows = rows.filter(row => row.channel === channel)
    const count = (status: string) => channelRows.filter(row => row.status === status).length
    const read = count('read')
    const delivered = count('delivered') + read
    const undelivered = count('undelivered')
    const failed = count('failed')
    const terminal = delivered + undelivered + failed
    const pricedDelivered = channelRows.filter(row => ['delivered','read'].includes(row.status) && row.provider_cost_minor !== null && !!row.provider_cost_currency)
    const costCurrencies = new Map<string, { pricedDeliveredMessages: number; unpricedDeliveredMessages: number; costMinor: number }>()
    for (const row of channelRows.filter(item => ['delivered','read'].includes(item.status))) {
      const currency = row.provider_cost_currency || 'UNCONFIRMED'
      const item = costCurrencies.get(currency) || { pricedDeliveredMessages: 0, unpricedDeliveredMessages: 0, costMinor: 0 }
      if (row.provider_cost_minor !== null && row.provider_cost_currency) {
        item.pricedDeliveredMessages++
        item.costMinor += Number(row.provider_cost_minor)
      } else {
        item.unpricedDeliveredMessages++
      }
      costCurrencies.set(currency, item)
    }
    const costs: CurrencyTotal[] = Array.from(costCurrencies.entries()).map(([currency, value]) => ({
      currency,
      ...value,
      costPerDeliveredMinor: value.pricedDeliveredMessages
        ? Math.round(value.costMinor / value.pricedDeliveredMessages)
        : null,
    }))
    return {
      channel,
      total: channelRows.length,
      queued: count('queued') + count('budget_blocked'),
      sending: count('sending'),
      accepted: count('accepted'),
      delivered,
      read,
      undelivered,
      failed,
      unknown: count('unknown'),
      cancelled: count('cancelled'),
      terminal,
      deliveryRate: terminal ? Math.round(delivered / terminal * 1000) / 10 : null,
      pricedDeliveredMessages: pricedDelivered.length,
      costs,
    }
  })

  const failures = new Map<string, number>()
  for (const row of rows.filter(item => ['failed', 'undelivered', 'unknown'].includes(item.status))) {
    const key = row.channel + ':' + classifyFailure(row.status, row.error)
    failures.set(key, (failures.get(key) || 0) + 1)
  }
  const failureReasons = Array.from(failures.entries()).map(([key, total]) => {
    const [channel, reason] = key.split(':')
    return { channel, reason, total }
  }).sort((a, b) => b.total - a.total || a.channel.localeCompare(b.channel) || a.reason.localeCompare(b.reason))

  const currencyTotals = new Map<string, { messages: number; costMinor: number }>()
  for (const row of rows.filter(item => item.provider_cost_minor !== null && item.provider_cost_currency)) {
    const currency = row.provider_cost_currency!
    const current = currencyTotals.get(currency) || { messages: 0, costMinor: 0 }
    current.messages++
    current.costMinor += Number(row.provider_cost_minor)
    currencyTotals.set(currency, current)
  }

  return {
    days,
    since: new Date(since).toISOString(),
    total: rows.length,
    byChannel,
    failureReasons,
    costs: Array.from(currencyTotals.entries()).map(([currency, value]) => ({ currency, ...value })),
    notes: {
      deliveryRate: 'Доля delivered среди финальных статусов delivered, undelivered и failed.',
      costPerDelivered: 'Средняя стоимость рассчитывается только по доставленным сообщениям с подтверждённой стоимостью в одной валюте.',
      unknownCost: 'Неизвестная стоимость не оценивается и не включается в денежные суммы.',
    },
  }
}

export function registerGreenSmsAdvancedAnalyticsRoutes(app: Express) {
  const parseDays = (value: unknown): 7 | 30 | 90 | null => {
    if (value === undefined) return 30
    const days = Number(value)
    return days === 7 || days === 30 || days === 90 ? days : null
  }
  app.get('/api/admin/greensms/advanced-analytics', (req, res) => {
    const days = parseDays(req.query.days)
    if (!days) { sendApiError(res,400,'Период аналитики должен быть 7, 30 или 90 дней.'); return }
    res.json(getAdvancedAnalytics(null, days))
  })
  app.get('/api/private/greensms/advanced-analytics', (req, res) => {
    const days = parseDays(req.query.days)
    if (!days) { sendApiError(res,400,'Период аналитики должен быть 7, 30 или 90 дней.'); return }
    res.json(getAdvancedAnalytics(Number(res.locals.id), days))
  })
}
