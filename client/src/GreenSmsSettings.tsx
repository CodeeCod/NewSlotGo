import { useEffect, useState, type FormEvent } from 'react'
import { Plug, ShieldCheck, Send } from 'lucide-react'
import { API_BASE } from './lib/queryClient'

type GreenSmsServiceKey = 'sms' | 'viber' | 'whatsapp' | 'calls' | 'incoming' | 'hlr'
type GreenSmsServiceTab = 'overview' | 'operations' | 'history' | 'settings'
type GreenSmsEvents = {
  created: boolean
  changed: boolean
  cancelled: boolean
  reminder24h: boolean
  reminder2h: boolean
}
const DEFAULT_EVENTS: GreenSmsEvents = {
  created: true, changed: true, cancelled: true, reminder24h: true, reminder2h: true,
}
const EVENT_LABELS: { key: keyof GreenSmsEvents; label: string }[] = [
  { key: 'created', label: 'Новая запись' },
  { key: 'changed', label: 'Изменение или перенос записи' },
  { key: 'cancelled', label: 'Отмена записи' },
  { key: 'reminder24h', label: 'Напоминание за 24 часа' },
  { key: 'reminder2h', label: 'Напоминание за 2 часа' },
]

async function request(path: string, token = '', body?: unknown) {
  const response = await fetch(API_BASE + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'X-Slot': token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) {
    const raw = await response.text()
    let message = raw
    try { const parsed = JSON.parse(raw); message = parsed.error || parsed.message || raw } catch {}
    throw Object.assign(new Error(message), { status: response.status })
  }
  return response.json()
}

function EventSelector({ value, onChange }: { value: GreenSmsEvents; onChange: (value: GreenSmsEvents) => void }) {
  return <fieldset className="settingsFieldset">
    <legend>Какие уведомления отправлять</legend>
    {EVENT_LABELS.map(event => <label key={event.key}>
      <input type="checkbox" checked={value[event.key]} onChange={e => onChange({ ...value, [event.key]: e.target.checked })}/>
      {event.label}
    </label>)}
  </fieldset>
}

function TestSmsForm({ phone, setPhone, message, setMessage, onSend, busy, disabled = false }: {
  phone: string; setPhone: (value: string) => void
  message: string; setMessage: (value: string) => void
  onSend: () => void; busy: boolean; disabled?: boolean
}) {
  return <div className="greenSmsTest">
    <h3><Send/> Тестовое SMS</h3>
    <p>Будет отправлено реальное платное SMS на указанный номер.</p>
    <label>Номер получателя<input type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+7 999 000-00-00" maxLength={30}/></label>
    <label>Текст сообщения<input value={message} onChange={e => setMessage(e.target.value)} maxLength={400}/></label>
    <button type="button" className="border wide" disabled={disabled || busy || !phone.trim() || !message.trim()} onClick={onSend}>{busy ? 'Отправка…' : 'Отправить тестовое SMS'}</button>
  </div>
}


function GreenSmsReliability({ token, admin = false }: { token: string; admin?: boolean }) {
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    request((admin ? 'admin' : 'private') + '/greensms/reliability', token)
      .then(value => { if (active) setData(value) })
      .catch(e => { if (active) setError(e.message || 'Не удалось загрузить состояние очереди.') })
    return () => { active = false }
  }, [token, admin])
  return <section className="greenSmsAnalytics" aria-live="polite">
    <h3>Надёжность доставки и состояние очереди</h3>
    {error ? <p role="alert">{error}</p> : !data ? <p>Загрузка состояния очереди…</p> : <>
      <div className="greenSmsMetricGrid">
        <p><strong>{data.pending}</strong><span>Ожидают отправки</span></p>
        <p><strong>{data.staleSending}</strong><span>Зависшие отправки</span></p>
        <p><strong>{data.awaitingProviderStatus}</strong><span>Ожидают статуса GreenSMS</span></p>
        <p><strong>{data.requiresReview}</strong><span>Требуют ручной проверки</span></p>
      </div>
      <p>{data.oldestPendingAgeMs === null ? 'Ожидающих заданий нет.' : 'Самое старое ожидающее задание: ' + Math.floor(data.oldestPendingAgeMs / 60000) + ' мин.'}</p>
      <p>{data.averageFinalizationMs === null ? 'Среднее время завершения пока не рассчитано.' : 'Среднее время до итогового статуса: ' + Math.round(data.averageFinalizationMs / 1000) + ' сек.'}</p>
      <small>Обновлено: {new Date(data.measuredAt).toLocaleString('ru-RU')}</small>
      {data.staleSending > 0 || data.requiresReview > 0 ? <p role="alert">Есть задания с неопределённым результатом. Они не отправляются повторно автоматически, чтобы избежать дублей.</p> : null}
    </>}
  </section>
}

function GreenSmsAccountOverview({ token, admin = false }: { token: string; admin?: boolean }) {
  const [data, setData] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [tariffSearch, setTariffSearch] = useState('')
  async function refresh() {
    setBusy(true); setError('')
    try { setData(await request((admin ? 'admin' : 'private') + '/greensms/account-info', token)) }
    catch (e: any) { setError(e.message || 'Не удалось получить сведения аккаунта GreenSMS.') }
    finally { setBusy(false) }
  }
  useEffect(() => { void refresh() }, [token, admin])
  const balance = data?.balance?.data || {}
  const tariffData = data?.tariff?.data || {}
  const tariffRows: any[] = Array.isArray(tariffData.tariff) ? tariffData.tariff : Array.isArray(tariffData) ? tariffData : []
  const filteredTariffRows = tariffRows.filter(row => [
    row.country_name, row.country_code, row.operator_name, row.mcc, row.mnc,
  ].some(value => String(value ?? '').toLocaleLowerCase('ru').includes(tariffSearch.trim().toLocaleLowerCase('ru'))))
  const priceColumns = [
    ['price_sms', 'SMS'], ['price_sms_template', 'SMS по шаблону'],
    ['price_call', 'Звонок'], ['price_call_receive', 'Входящий звонок'],
    ['price_voice', 'Голос'], ['price_simpush', 'SIMPush'], ['price_telegram', 'Telegram'],
  ] as const
  const formatPrice = (value: unknown) => value === null || value === undefined || value === '' ? '—' : String(value)
  const serviceStatus = data?.serviceStatus?.data || {}
  const statusValue = serviceStatus.status ?? serviceStatus.general_status ?? serviceStatus.result
  return <section className="greenSmsAnalytics" aria-live="polite" data-testid={admin ? 'greensms-admin-account-info' : 'greensms-owner-account-info'}>
    <h3>Сведения аккаунта GreenSMS</h3>
    <p>Баланс, тарифы операторов и доступность API загружаются независимо друг от друга.</p>
    <button type="button" className="border" disabled={busy} onClick={refresh}>{busy ? 'Проверка…' : 'Обновить сведения аккаунта'}</button>
    {error && <p role="alert">{error}</p>}
    {data && <>
      <div className="greenSmsAccountDetails">
        <section className="greenSmsAccountCard" data-testid="greensms-account-balance">
          <span>Баланс аккаунта</span>
          {data.balance?.ok
            ? <strong>{balance.balance ?? '—'}{balance.currency ? ' ' + balance.currency : ''}</strong>
            : <p role="status">{data.balance?.error || 'Баланс недоступен.'}</p>}
        </section>
        <section className="greenSmsAccountCard" data-testid="greensms-account-api-status">
          <span>Состояние API GreenSMS</span>
          {data.serviceStatus?.ok
            ? <strong className={String(statusValue ?? '').toLowerCase() === 'ok' ? 'isAvailable' : ''}>{statusValue === undefined ? 'Ответ получен' : String(statusValue)}</strong>
            : <p role="status">{data.serviceStatus?.error || 'Статус API недоступен.'}</p>}
        </section>
      </div>
      <div className="greenSmsTariffSection" data-testid="greensms-account-tariff">
        <div className="settingsHeading">
          <div><h4>Тариф и доступные услуги</h4><p>{tariffRows.length ? 'Тарифы по странам и мобильным операторам.' : 'Сведения о тарифе и услугах аккаунта.'}</p></div>
          {tariffRows.length > 0 && <strong>{filteredTariffRows.length.toLocaleString('ru-RU')} из {tariffRows.length.toLocaleString('ru-RU')}</strong>}
        </div>
        {!data.tariff?.ok
          ? <p role="status">{data.tariff?.error || 'Тарифы недоступны.'}</p>
          : tariffRows.length > 0 ? <>
            <label className="greenSmsTariffSearch">Поиск по стране, оператору или MCC/MNC
              <input type="search" value={tariffSearch} onChange={event => setTariffSearch(event.target.value)} placeholder="Например, Belarus или MTS" aria-label="Поиск по стране, оператору или MCC/MNC"/>
            </label>
            <div className="tableWrap greenSmsTariffTableWrap">
              <table className="greenSmsTariffTable" data-testid="greensms-tariff-table">
                <thead><tr><th>Страна</th><th>Код</th><th>Оператор</th><th>MCC</th><th>MNC</th>{priceColumns.map(([key,label]) => <th key={key}>{label}</th>)}</tr></thead>
                <tbody>{filteredTariffRows.map((row,index) => <tr key={String(row.country_code)+'-'+String(row.mcc)+'-'+String(row.mnc)+'-'+index}>
                  <td>{row.country_name || '—'}</td><td>{row.country_code || '—'}</td><td>{row.operator_name || '—'}</td><td>{row.mcc ?? '—'}</td><td>{row.mnc ?? '—'}</td>
                  {priceColumns.map(([key]) => <td key={key}>{formatPrice(row[key])}</td>)}
                </tr>)}</tbody>
              </table>
              {filteredTariffRows.length === 0 && <p role="status">По вашему запросу тарифы не найдены.</p>}
            </div>
          </> : <div className="greenSmsTariffSummary">
            {tariffData.tariff !== undefined && typeof tariffData.tariff !== 'object' && <p><b>Тариф:</b> {String(tariffData.tariff)}</p>}
            {Array.isArray(tariffData.services) && <p><b>Услуги:</b> {tariffData.services.map(String).join(', ') || 'Не указаны'}</p>}
            {!Array.isArray(tariffData.services) && tariffData.tariff === undefined && <p>Ответ по тарифам получен, но список услуг пуст.</p>}
          </div>}
      </div>
    </>}
    {data?.checkedAt && <small>Проверено: {new Date(data.checkedAt).toLocaleString('ru-RU')}</small>}
  </section>
}
function GreenSmsAnalytics({ data, days, onDaysChange }: {
  data: any
  days: 7 | 30 | 90
  onDaysChange: (value: 7 | 30 | 90) => void
}) {
  if (!data) return <section><h3>Статистика GreenSMS</h3><p>Загрузка аналитики…</p></section>
  const labels: Record<string, string> = {
    queued: 'В очереди', budgetBlocked: 'Остановлено лимитом', sending: 'Отправляется', accepted: 'Принято провайдером',
    delivered: 'Доставлено', undelivered: 'Не доставлено', failed: 'Ошибка',
    unknown: 'Требует проверки', cancelled: 'Отменено',
  }
  const eventLabels: Record<string, string> = {
    created: 'Новая запись', changed: 'Изменение записи', cancelled: 'Отмена записи',
    reminder24h: 'Напоминание за 24 часа', reminder2h: 'Напоминание за 2 часа',
  }
  return <section className="greenSmsAnalytics">
    <div className="settingsHeading"><div><h3>Статистика GreenSMS</h3><p>Сводка по сообщениям, созданным за выбранный период. Статус доставки обновляется по ответам GreenSMS.</p></div>
      <label>Период<select value={days} onChange={e => onDaysChange(Number(e.target.value) as 7 | 30 | 90)}>
        <option value={7}>7 дней</option><option value={30}>30 дней</option><option value={90}>90 дней</option>
      </select></label>
    </div>
    <div className="greenSmsMetricGrid">
      <p><strong>{data.total}</strong><span>Всего сообщений</span></p>
      <p><strong>{data.statuses.delivered}</strong><span>Доставлено</span></p>
      <p><strong>{data.delivery.rate === null ? '—' : data.delivery.rate + '%'}</strong><span>Успешная доставка среди проверенных</span></p>
      <p><strong>{data.statuses.failed + data.statuses.undelivered}</strong><span>Ошибки и недоставка</span></p>
    </div>
    <h4>Текущие статусы</h4>
    <div className="tableWrap"><table><tbody>{Object.entries(labels).map(([key, label]) =>
      <tr key={key}><th>{label}</th><td>{data.statuses[key] || 0}</td></tr>)}</tbody></table></div>
    <h4>По событиям</h4>
    {data.events.length ? <div className="tableWrap"><table><thead><tr><th>Событие</th><th>Всего</th><th>Доставлено</th><th>Ошибки</th></tr></thead><tbody>
      {data.events.map((row: any) => <tr key={row.eventType}><td>{eventLabels[row.eventType] || row.eventType}</td><td>{row.total}</td><td>{row.delivered}</td><td>{row.failed}</td></tr>)}
    </tbody></table></div> : <p>За этот период сообщений нет.</p>}
    <h4>Источники оплаты</h4>
    {data.accounts.length ? <div className="tableWrap"><table><thead><tr><th>Источник</th><th>Сообщений</th></tr></thead><tbody>
      {data.accounts.map((row: any) => <tr key={row.scope}><td>{row.scope === 'platform' ? 'Общий аккаунт SlotGo' : 'Аккаунт организации'}</td><td>{row.total}</td></tr>)}
    </tbody></table></div> : <p>За этот период сообщений нет.</p>}
    <h4>По каналам</h4>
    {data.channels?.length ? <div className="tableWrap"><table><thead><tr><th>Канал</th><th>Всего</th><th>Доставлено</th><th>Ошибки</th></tr></thead><tbody>
      {data.channels.map((row: any) => <tr key={row.channel}><td>{row.channel === 'sms' ? 'SMS' : row.channel === 'viber' ? 'Viber' : row.channel === 'whatsapp' ? 'WhatsApp' : row.channel}</td><td>{row.total}</td><td>{row.delivered}</td><td>{row.failed}</td></tr>)}
    </tbody></table></div> : <p>За этот период сообщений нет.</p>}
    <h4>Динамика по дням</h4>
    {data.daily.length ? <div className="greenSmsDailyChart" role="img" aria-label="Ежедневное количество сообщений: доставленные и с ошибками">
      {data.daily.slice(-14).map((row: any) => {
        const peak = Math.max(1, ...data.daily.slice(-14).map((item: any) => item.total))
        return <div className="greenSmsDailyBar" key={row.day} title={new Date(row.day + 'T00:00:00').toLocaleDateString('ru-RU') + ': ' + row.total + ' всего, ' + row.delivered + ' доставлено, ' + row.failed + ' ошибок'}>
          <div className="greenSmsDailyTrack"><span className="greenSmsDailyDelivered" style={{ height: (row.delivered / peak * 100) + '%' }}/><span className="greenSmsDailyFailed" style={{ height: (row.failed / peak * 100) + '%' }}/></div>
          <small>{new Date(row.day + 'T00:00:00').toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })}</small>
          <b>{row.total}</b>
        </div>
      })}
    </div> : <p>Нет данных для графика за выбранный период.</p>}
    <div className="greenSmsChartLegend"><span><i className="delivered"/>Доставлено</span><span><i className="failed"/>Ошибки</span></div>
    <div className="tableWrap"><table><thead><tr><th>Дата</th><th>Всего</th><th>Доставлено</th><th>Ошибки</th></tr></thead><tbody>
      {data.daily.slice(-14).map((row: any) => <tr key={row.day}><td>{new Date(row.day + 'T00:00:00').toLocaleDateString('ru-RU')}</td><td>{row.total}</td><td>{row.delivered}</td><td>{row.failed}</td></tr>)}
    </tbody></table></div>
  </section>
}


function GreenSmsAdvancedAnalytics({ token, admin = false }: { token: string; admin?: boolean }) {
  const [days, setDays] = useState<7 | 30 | 90>(30)
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    request((admin ? 'admin' : 'private') + '/greensms/advanced-analytics?days=' + days, token)
      .then(value => { if (active) setData(value) })
      .catch(e => { if (active) setError(e.message || 'Не удалось загрузить расширенную аналитику GreenSMS.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [token, admin, days, reload])
  const channelLabels: Record<string, string> = { sms: 'SMS', viber: 'Viber', whatsapp: 'WhatsApp' }
  const failureLabels: Record<string, string> = {
    insufficient_funds: 'Недостаточно средств', authentication: 'Ошибка авторизации',
    rate_limited: 'Ограничение частоты запросов', timeout: 'Тайм-аут',
    invalid_request: 'Некорректный запрос', not_delivered: 'Не доставлено',
    provider_failure: 'Ошибка провайдера', uncertain_result: 'Неопределённый результат', other: 'Другая причина',
  }
  const money = (minor: number | null, currency: string) => minor === null ? '—' : (minor / 100).toFixed(2) + ' ' + currency
  return <section className="greenSmsAnalytics" aria-live="polite">
    <div className="settingsHeading">
      <div><h3>Расширенная аналитика каналов</h3><p>Сравнение SMS, Viber и WhatsApp по доставке, ошибкам и подтверждённой стоимости.</p></div>
      <label>Период<select value={days} onChange={e => setDays(Number(e.target.value) as 7 | 30 | 90)}>
        <option value={7}>7 дней</option><option value={30}>30 дней</option><option value={90}>90 дней</option>
      </select></label>
    </div>
    {loading ? <p>Загрузка расширенной аналитики…</p> : error ? <div role="alert"><p>{error}</p><button type="button" className="border" onClick={() => setReload(value => value + 1)}>Повторить</button></div> : data ? <>
      <div className="greenSmsMetricGrid">
        <p><strong>{data.total}</strong><span>Всего сообщений за период</span></p>
        <p><strong>{data.byChannel.reduce((sum: number, row: any) => sum + row.delivered, 0)}</strong><span>Доставлено</span></p>
        <p><strong>{data.byChannel.reduce((sum: number, row: any) => sum + row.undelivered + row.failed, 0)}</strong><span>Недоставка и ошибки</span></p>
        <p><strong>{data.byChannel.reduce((sum: number, row: any) => sum + row.unknown, 0)}</strong><span>Требуют проверки</span></p>
      </div>
      <h4>Сравнение каналов</h4>
      {data.total === 0 ? <p>За выбранный период сообщений нет.</p> : <div className="tableWrap"><table>
        <thead><tr><th>Канал</th><th>Всего</th><th>В очереди</th><th>Принято</th><th>Доставлено</th><th>Недоставка</th><th>Ошибки</th><th>Неизвестно</th><th>Доставка</th></tr></thead>
        <tbody>{data.byChannel.map((row: any) => <tr key={row.channel}><th>{channelLabels[row.channel] || row.channel}</th><td>{row.total}</td><td>{row.queued + row.sending}</td><td>{row.accepted}</td><td>{row.delivered}</td><td>{row.undelivered}</td><td>{row.failed}</td><td>{row.unknown}</td><td>{row.deliveryRate === null ? '—' : row.deliveryRate + '%'}</td></tr>)}</tbody>
      </table></div>}
      <h4>Подтверждённые расходы и стоимость доставки</h4>
      {data.costs.length ? <div className="tableWrap"><table><thead><tr><th>Валюта</th><th>Сообщений с ценой</th><th>Расходы</th></tr></thead><tbody>
        {data.costs.map((row: any) => <tr key={row.currency}><td>{row.currency}</td><td>{row.messages}</td><td>{money(row.costMinor, row.currency)}</td></tr>)}
      </tbody></table></div> : <p>Подтверждённых расходов за период нет.</p>}
      <h4>Средняя стоимость доставленного сообщения по каналам</h4>
      {data.byChannel.some((row: any) => row.costs.length) ? <div className="tableWrap"><table><thead><tr><th>Канал</th><th>Валюта</th><th>Расходы</th><th>Доставлено с ценой</th><th>Без подтверждённой цены</th><th>Средняя стоимость</th></tr></thead><tbody>
        {data.byChannel.flatMap((row: any) => row.costs.map((cost: any) => <tr key={row.channel + ':' + cost.currency}><td>{channelLabels[row.channel] || row.channel}</td><td>{cost.currency === 'UNCONFIRMED' ? 'Не указана' : cost.currency}</td><td>{money(cost.costMinor, cost.currency === 'UNCONFIRMED' ? '' : cost.currency)}</td><td>{cost.pricedDeliveredMessages}</td><td>{cost.unpricedDeliveredMessages}</td><td>{money(cost.costPerDeliveredMinor, cost.currency === 'UNCONFIRMED' ? '' : cost.currency)}</td></tr>))}
      </tbody></table></div> : <p>Нет доставленных сообщений с данными о стоимости.</p>}
      <h4>Причины недоставки и ошибок</h4>
      {data.failureReasons.length ? <div className="tableWrap"><table><thead><tr><th>Канал</th><th>Причина</th><th>Количество</th></tr></thead><tbody>
        {data.failureReasons.map((row: any) => <tr key={row.channel + ':' + row.reason}><td>{channelLabels[row.channel] || row.channel}</td><td>{failureLabels[row.reason] || 'Другая причина'}</td><td>{row.total}</td></tr>)}
      </tbody></table></div> : <p>Ошибок и недоставленных сообщений за период нет.</p>}
      <p><small>Процент доставки рассчитывается среди финальных статусов: доставлено, не доставлено и ошибка. Стоимость учитывается только при явном подтверждении GreenSMS и отдельно по каждой валюте. Неизвестная стоимость не оценивается.</small></p>
    </> : <p>Нет данных для отображения.</p>}
  </section>
}

function GreenSmsFinancialAnalytics({ token }: { token: string }) {
  const [days, setDays] = useState<7 | 30 | 90 | 365>(30)
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    setLoading(true); setError('')
    request('admin/greensms/financial-analytics?days=' + days, token)
      .then(value => { if (active) setData(value) })
      .catch(e => { if (active) setError(e.message || 'Не удалось загрузить финансовую аналитику.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [token, days])
  const money = (minor: number | null, currency: string) => minor === null ? '—' : (minor / 100).toFixed(2) + ' ' + currency
  async function exportReport() {
    setBusy(true); setError('')
    try {
      const report = await request('admin/greensms/financial-analytics/export?days=' + days, token)
      const blob = new Blob([report.content], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url; link.download = report.filename
      document.body.appendChild(link); link.click(); link.remove()
      URL.revokeObjectURL(url)
    } catch (e: any) { setError(e.message || 'Не удалось экспортировать финансовый отчёт.') }
    finally { setBusy(false) }
  }
  return <section className="greenSmsAnalytics" aria-live="polite" data-testid="greensms-financial-analytics">
    <div className="settingsHeading">
      <div><h3>Финансовая аналитика GreenSMS</h3><p>Все сервисы, подтверждённые расходы, динамика и сверка с детализацией провайдера.</p></div>
      <label>Период<select value={days} onChange={event => setDays(Number(event.target.value) as 7 | 30 | 90 | 365)}>
        <option value={7}>7 дней</option><option value={30}>30 дней</option><option value={90}>90 дней</option><option value={365}>12 месяцев</option>
      </select></label>
    </div>
    <div className="row" style={{ justifyContent: 'flex-end' }}>
      <button type="button" className="border" disabled={busy || loading || !data} onClick={exportReport}>{busy ? 'Подготовка…' : 'Экспорт CSV'}</button>
    </div>
    {loading ? <p>Загрузка финансовой аналитики…</p> : error ? <div role="alert"><p>{error}</p></div> : data ? <>
      <div className="greenSmsMetricGrid">
        <p><strong>{data.summary.operations}</strong><span>Всего операций</span></p>
        <p><strong>{data.summary.successful}</strong><span>Успешные</span></p>
        <p><strong>{data.summary.failed}</strong><span>Неуспешные</span></p>
        <p><strong>{data.summary.unconfirmedCostOperations}</strong><span>Без подтверждённой стоимости</span></p>
      </div>
      <h4>Подтверждённые расходы по валютам</h4>
      {data.summary.confirmedCosts.length ? <div className="tableWrap"><table><thead><tr><th>Валюта</th><th>Операций с ценой</th><th>Общие расходы</th><th>Средняя стоимость операции</th></tr></thead><tbody>
        {data.summary.confirmedCosts.map((row: any) => <tr key={row.currency}><td>{row.currency}</td><td>{row.pricedOperations}</td><td>{money(row.amountMinor,row.currency)}</td><td>{money(row.averageMinor,row.currency)}</td></tr>)}
      </tbody></table></div> : <p>За выбранный период нет операций с подтверждённой стоимостью.</p>}
      <h4>Расходы и операции по сервисам</h4>
      <div className="tableWrap"><table><thead><tr><th>Сервис</th><th>Всего операций</th><th>Успешно</th><th>Ошибки</th><th>Ожидают / другие статусы</th><th>Расходы</th><th>Средняя стоимость</th></tr></thead><tbody>
        {data.byService.map((service: any) => <tr key={service.service}><th>{service.label}</th><td>{service.operations}</td><td>{service.successful}</td><td>{service.failed}</td><td>{service.pendingOrOther}</td><td>{service.costs.length ? service.costs.map((row: any) => money(row.amountMinor,row.currency)).join(', ') : '—'}</td><td>{service.costs.length ? service.costs.map((row: any) => money(row.averageMinor,row.currency)).join(', ') : '—'}</td></tr>)}
      </tbody></table></div>
      <h4>Расходы по дням</h4>
      {data.daily.length ? <div className="tableWrap"><table><thead><tr><th>Дата</th><th>Сервис</th><th>Валюта</th><th>Операций</th><th>Сумма</th></tr></thead><tbody>
        {data.daily.slice(-60).map((row: any) => <tr key={row.period + row.service + row.currency}><td>{new Date(row.period + 'T00:00:00Z').toLocaleDateString('ru-RU')}</td><td>{data.byService.find((item: any) => item.service === row.service)?.label || row.service}</td><td>{row.currency}</td><td>{row.operations}</td><td>{money(row.amountMinor,row.currency)}</td></tr>)}
      </tbody></table></div> : <p>Дневных расходов с подтверждённой стоимостью нет.</p>}
      <h4>Расходы по месяцам</h4>
      {data.monthly.length ? <div className="tableWrap"><table><thead><tr><th>Месяц</th><th>Сервис</th><th>Валюта</th><th>Операций</th><th>Сумма</th></tr></thead><tbody>
        {data.monthly.map((row: any) => <tr key={row.period + row.service + row.currency}><td>{row.period}</td><td>{data.byService.find((item: any) => item.service === row.service)?.label || row.service}</td><td>{row.currency}</td><td>{row.operations}</td><td>{money(row.amountMinor,row.currency)}</td></tr>)}
      </tbody></table></div> : <p>Месячных расходов с подтверждённой стоимостью нет.</p>}
      <h4>Импортированная детализация GreenSMS</h4>
      <div className="greenSmsMetricGrid"><p><strong>{data.providerStatement.importedOperations}</strong><span>Импортировано операций</span></p></div>
      {data.providerStatement.groups?.length ? <div className="tableWrap"><table><thead><tr><th>Источник</th><th>Направление</th><th>Валюта</th><th>Операций</th><th>Сумма</th><th>Сопоставлено по request ID</th></tr></thead><tbody>
        {data.providerStatement.groups.map((row: any) => <tr key={row.source + row.direction + row.currency}><td>{row.source}</td><td>{row.direction === 'debit' ? 'Списание' : 'Зачисление / возврат'}</td><td>{row.currency}</td><td>{row.operations}</td><td>{money(row.amountMinor,row.currency)}</td><td>{row.matched}</td></tr>)}
      </tbody></table></div> : <p>Детализация не импортирована за выбранный период.</p>}
      <h4>Детализация GreenSMS по дням</h4>
      {data.providerStatement.daily?.length ? <div className="tableWrap"><table><thead><tr><th>Дата</th><th>Источник</th><th>Направление</th><th>Валюта</th><th>Операций</th><th>Сумма</th></tr></thead><tbody>
        {(data.providerStatement.daily || []).slice(-60).map((row: any) => <tr key={row.period + row.source + row.direction + row.currency}><td>{new Date(row.period + 'T00:00:00Z').toLocaleDateString('ru-RU')}</td><td>{row.source}</td><td>{row.direction === 'debit' ? 'Списание' : 'Зачисление / возврат'}</td><td>{row.currency}</td><td>{row.operations}</td><td>{money(row.amountMinor,row.currency)}</td></tr>)}
      </tbody></table></div> : <p>Нет импортированных операций за выбранный период.</p>}
      <h4>Детализация GreenSMS по месяцам</h4>
      {data.providerStatement.monthly?.length ? <div className="tableWrap"><table><thead><tr><th>Месяц</th><th>Источник</th><th>Направление</th><th>Валюта</th><th>Операций</th><th>Сумма</th></tr></thead><tbody>
        {(data.providerStatement.monthly || []).map((row: any) => <tr key={row.period + row.source + row.direction + row.currency}><td>{row.period}</td><td>{row.source}</td><td>{row.direction === 'debit' ? 'Списание' : 'Зачисление / возврат'}</td><td>{row.currency}</td><td>{row.operations}</td><td>{money(row.amountMinor,row.currency)}</td></tr>)}
      </tbody></table></div> : <p>Нет импортированных операций за выбранный период.</p>}
      <p><small>{data.providerStatement.note} {data.notes.averages} Успешные и неуспешные операции классифицируются по финальному статусу; остальные остаются отдельной категорией.</small></p>
    </> : <p>Нет данных для отображения.</p>}
  </section>
}

function GreenSmsHlrPanel({ token, enabled, tab }: { token: string; enabled: boolean; tab: GreenSmsServiceTab }) {
  const [phone, setPhone] = useState('')
  const [rows, setRows] = useState<any[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function load() {
    try {
      const result = await request('admin/greensms/hlr', token)
      setRows(result.rows || [])
    } catch (e: any) { setError(e.message || 'Не удалось загрузить историю HLR.') }
  }
  useEffect(() => { void load() }, [token])
  async function check() {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('admin/greensms/hlr/check', token, { phone })
      setNotice('HLR-запрос принят GreenSMS. ID: ' + result.requestId + '. Результат можно получить кнопкой «Обновить статус».')
      setPhone('')
      await load()
    } catch (e: any) { setError(e.message || 'Не удалось выполнить HLR-запрос.'); await load() }
    finally { setBusy(false) }
  }
  async function refreshStatus(row: any) {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('admin/greensms/hlr/' + row.id + '/status', token, {})
      setNotice(result.status === 'pending' ? 'GreenSMS пока не подготовил результат. Попробуйте позже.' : 'Результат HLR обновлён.')
      await load()
    } catch (e: any) { setError(e.message || 'Не удалось обновить статус HLR.'); await load() }
    finally { setBusy(false) }
  }
  const labels: Record<string,string> = {
    status: 'Статус', country: 'Страна', network: 'Сеть', operator: 'Оператор',
    imsi: 'IMSI', msc: 'MSC', mcc: 'MCC', mnc: 'MNC', is_ported: 'Перенесён номер',
    is_transferred: 'Перенос номера', region: 'Регион',
  }
  return <section className="greenSmsSection" id="greensms-hlr" data-testid="greensms-hlr-panel">
    <h3>Проверка номеров HLR</h3>
    <p>Платная проверка доступности мобильного номера без звонка и SMS. Каждый запрос сохраняется в истории. Повторно отправлять запрос при неопределённом результате нельзя.</p>
    {!enabled && <p role="status">HLR отключён. Включите сервис в настройках доступности GreenSMS.</p>}
    <div hidden={tab !== 'operations'}>
    <label>Номер телефона<input data-testid="greensms-hlr-phone" type="tel" inputMode="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+7 999 000-00-00" maxLength={30}/></label>
    <button type="button" className="primary" data-testid="greensms-hlr-check" disabled={!enabled || busy || !phone.trim()} onClick={check}>{busy ? 'Проверка…' : 'Проверить номер через HLR'}</button>
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    </div>
    <div hidden={tab !== 'history'}>
    <h4>История HLR-запросов</h4>
    {rows.length ? <div className="tableWrap"><table><thead><tr><th>Дата</th><th>Номер</th><th>ID GreenSMS</th><th>Статус</th><th>Результат API</th><th>Стоимость</th><th>Действие</th></tr></thead><tbody>
      {rows.map(row => {
        const result = row.result || {}
        const detailKeys = Object.keys(result).filter(key => key !== 'request_id')
        return <tr key={row.id}>
          <td>{new Date(row.created_at).toLocaleString('ru-RU')}</td><td>{row.phone_masked}</td>
          <td><code>{row.provider_request_id || '—'}</code></td>
          <td>{row.status === 'accepted' ? 'Принят, ожидает результата' : row.status === 'pending' ? 'Результат ещё готовится' : row.status === 'completed' ? 'Завершён' : row.status === 'unknown' ? 'Требует сверки' : row.status === 'failed' ? 'Ошибка' : row.status}</td>
          <td>{detailKeys.length ? <details><summary>Показать {detailKeys.length} полей</summary><dl>{detailKeys.map(key => <div key={key}><dt>{labels[key] || key}</dt><dd>{typeof result[key] === 'object' ? JSON.stringify(result[key]) : String(result[key] ?? '—')}</dd></div>)}</dl></details> : row.error || 'Ожидает результата'}</td>
          <td>{row.provider_cost_minor === null ? 'Не подтверждена' : (row.provider_cost_minor / 100).toFixed(2) + ' ' + row.provider_cost_currency}</td>
          <td>{row.provider_request_id && ['accepted','pending','unknown'].includes(row.status) ? <button type="button" className="border" disabled={!enabled || busy} onClick={() => refreshStatus(row)}>Обновить статус</button> : '—'}</td>
        </tr>
      })}
    </tbody></table></div> : <p>HLR-запросов пока нет.</p>}
    </div>
  </section>
}


function GreenSmsCallPanel({ token, callPasswordEnabled, incomingCallEnabled, mode, tab, moduleEnabled = true }: {
  token: string; callPasswordEnabled: boolean; incomingCallEnabled: boolean; mode: 'password' | 'incoming'; tab: GreenSmsServiceTab; moduleEnabled?: boolean
}) {
  const [phone, setPhone] = useState('')
  const [language, setLanguage] = useState<'ru' | 'en'>('ru')
  const [tollFree, setTollFree] = useState(false)
  const [rows, setRows] = useState<any[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function load() {
    try {
      const result = await request('admin/greensms/calls', token)
      setRows(result.rows || [])
    } catch (e: any) { setError(e.message || 'Не удалось загрузить историю звонков.') }
  }
  useEffect(() => { void load() }, [token])
  async function submit(kind: 'password' | 'incoming') {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('admin/greensms/calls/' + kind, token,
        kind === 'password' ? { phone, language } : { phone, tollFree })
      setNotice(kind === 'password'
        ? 'Call Password принят GreenSMS. ID: ' + result.requestId + '. Получатель увидит входящий звонок.'
        : 'Запрос принят. Абоненту нужно позвонить на номер ' + result.number + '. ID: ' + result.requestId)
      await load()
    } catch (e: any) { setError(e.message || 'Не удалось выполнить запрос GreenSMS.'); await load() }
    finally { setBusy(false) }
  }
  async function refreshStatus(row: any) {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('admin/greensms/calls/' + row.id + '/status', token, {})
      setNotice(result.status === 'pending' ? 'GreenSMS пока не подготовил итоговый статус. Попробуйте позже.' : 'Статус звонка обновлён.')
      await load()
    } catch (e: any) { setError(e.message || 'Не удалось обновить статус звонка.'); await load() }
    finally { setBusy(false) }
  }
  const statusLabel: Record<string,string> = {
    sending: 'Отправляется', accepted: 'Принят, ожидает результата', pending: 'Ожидает результата',
    completed: 'Завершён', unknown: 'Требует ручной сверки', failed: 'Ошибка',
  }
  return <section className="greenSmsSection" id="greensms-calls" data-testid="greensms-call-panel">
    <h3>{mode === 'password' ? 'Call Password' : 'Входящие звонки'}</h3>
    <p>Call Password подтверждает номер входящим звонком: код — последние четыре цифры номера звонящего. В режиме входящего звонка GreenSMS возвращает номер, на который должен позвонить абонент.</p>
    {!moduleEnabled && <p role="alert">Модуль GreenSMS отключён суперадминистратором. Запросы к провайдеру недоступны.</p>}
    <div hidden={tab !== 'operations'}>
    <label>Номер абонента<input data-testid="greensms-call-phone" type="tel" inputMode="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+7 999 000-00-00" maxLength={30}/></label>
    <div className="greenSmsCallActions">
      {mode === 'password' && <div>
        <h4>Call Password</h4>
        {!callPasswordEnabled && <p role="status">Сервис отключён в настройках доступности GreenSMS.</p>}
        <label>Язык голосового сообщения<select value={language} onChange={e => setLanguage(e.target.value as 'ru' | 'en')}><option value="ru">Русский</option><option value="en">English</option></select></label>
        <button type="button" className="primary" data-testid="greensms-call-password" disabled={!moduleEnabled || !callPasswordEnabled || busy || !phone.trim()} onClick={() => submit('password')}>Позвонить и получить код</button>
      </div>}
      {mode === 'incoming' && <div>
        <h4>Приём входящего звонка</h4>
        {!incomingCallEnabled && <p role="status">Сервис отключён в настройках доступности GreenSMS.</p>}
        <label><input type="checkbox" checked={tollFree} onChange={e => setTollFree(e.target.checked)}/> Запросить бесплатный для абонента номер (если доступно)</label>
        <button type="button" className="border" data-testid="greensms-call-incoming" disabled={!moduleEnabled || !incomingCallEnabled || busy || !phone.trim()} onClick={() => submit('incoming')}>Получить номер для звонка</button>
      </div>}
    </div>
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    </div>
    <div hidden={tab !== 'history'}>
    <h4>История {mode === 'password' ? 'Call Password' : 'входящих звонков'}</h4>
    {rows.filter(row => mode === 'password' ? row.kind === 'call_password' : row.kind !== 'call_password').length ? <div className="tableWrap"><table><thead><tr><th>Дата</th><th>Услуга</th><th>Абонент</th><th>ID GreenSMS</th><th>Номер для звонка</th><th>Статус</th><th>Стоимость</th><th>Действие</th></tr></thead><tbody>
      {rows.filter(row => mode === 'password' ? row.kind === 'call_password' : row.kind !== 'call_password').map(row => <tr key={row.id}>
        <td>{new Date(row.created_at).toLocaleString('ru-RU')}</td>
        <td>{row.kind === 'call_password' ? 'Call Password' : 'Входящий звонок'}</td>
        <td>{row.phone_masked}</td>
        <td><code>{row.provider_request_id || '—'}</code></td>
        <td>{row.provider_number || '—'}</td>
        <td>{statusLabel[row.status] || row.status}{row.error ? <details><summary>Ошибка</summary>{row.error}</details> : null}</td>
        <td>{row.provider_cost_minor === null ? 'Не подтверждена' : (row.provider_cost_minor / 100).toFixed(2) + ' ' + row.provider_cost_currency}</td>
        <td>{row.provider_request_id && ['accepted','pending','unknown'].includes(row.status) ? <button type="button" className="border" disabled={!moduleEnabled || busy} onClick={() => refreshStatus(row)}>Обновить статус</button> : '—'}</td>
      </tr>)}
    </tbody></table></div> : <p>{mode === 'password' ? 'Запросов Call Password пока нет.' : 'Запросов входящих звонков пока нет.'}</p>}
    </div>
  </section>
}

export function GreenSmsAdminPanel({ token }: { token: string }) {
  const [config, setConfig] = useState<any>(null)
  const [platformSmsProviders, setPlatformSmsProviders] = useState<any>({ providers: [], providerId: 'greensms' })
  const [platformSmsProviderId, setPlatformSmsProviderId] = useState('greensms')
  const [messages, setMessages] = useState<any[]>([])
  const [analytics, setAnalytics] = useState<any>(null)
  const [costAnalytics, setCostAnalytics] = useState<any>(null)
  const [reconciliation, setReconciliation] = useState<any>(null)
  const [statementCsv, setStatementCsv] = useState('')
  const [statementFileName, setStatementFileName] = useState('')
  const [statementDragActive, setStatementDragActive] = useState(false)
  const [importResult, setImportResult] = useState<any>(null)
  const [days, setDays] = useState<7 | 30 | 90>(30)
  const [apiToken, setApiToken] = useState('')
  const [sender, setSender] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [moduleEnabled, setModuleEnabled] = useState(true)
  const [moduleBusy, setModuleBusy] = useState(false)
  const [channelAvailability, setChannelAvailability] = useState({ viberEnabled: false, whatsappEnabled: false, hlrEnabled: false, callPasswordEnabled: false, incomingCallEnabled: false })
  const [testPhone, setTestPhone] = useState('')
  const [testMessage, setTestMessage] = useState('Проверка связи SlotGo. Это тестовое SMS.')
  const [testChannelSender, setTestChannelSender] = useState('')
  const [testChannelCascade, setTestChannelCascade] = useState<'' | 'sms' | 'voice'>('')
  const [testChannel, setTestChannel] = useState<'viber' | 'whatsapp'>('viber')
  const [testChannelMessage, setTestChannelMessage] = useState('Проверка связи SlotGo. Это тестовое сообщение.')
  const [testConsentConfirmed, setTestConsentConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [balance, setBalance] = useState<string | number | null>(null)
  const [balanceCheckedAt, setBalanceCheckedAt] = useState<number | null>(null)
  const [activeSection, setActiveSection] = useState<'overview' | 'sms' | 'viber' | 'whatsapp' | 'analytics' | 'history' | 'settings' | 'calls' | 'incoming' | 'hlr'>('overview')
  const [serviceTabs, setServiceTabs] = useState<Record<GreenSmsServiceKey, GreenSmsServiceTab>>({ sms: 'overview', viber: 'overview', whatsapp: 'overview', calls: 'overview', incoming: 'overview', hlr: 'overview' })
  const [error, setError] = useState('')
  function selectServiceTab(service: GreenSmsServiceKey, tab: GreenSmsServiceTab) {
    setServiceTabs(current => ({ ...current, [service]: tab }))
  }
  const isServicePage = ['sms', 'viber', 'whatsapp', 'calls', 'incoming', 'hlr'].includes(activeSection)
  const currentServiceTab = isServicePage ? serviceTabs[activeSection as GreenSmsServiceKey] : 'overview'
  async function load() {
    const [value, history, stats, channels, costs, reconcile, module, smsProviders] = await Promise.all([request('admin/greensms', token), request('admin/greensms/messages', token), request('admin/greensms/analytics?days=' + days, token), request('admin/greensms/channels', token), request('admin/greensms/costs?days=' + days, token), request('admin/greensms/reconciliation', token), request('admin/greensms/module', token), request('admin/sms/providers', token)])
    setModuleEnabled(module.enabled !== false)
    setPlatformSmsProviders(smsProviders); setPlatformSmsProviderId(smsProviders.providerId || 'greensms')
    setMessages(history.rows || []); setAnalytics(stats); setCostAnalytics(costs); setReconciliation(reconcile); if (reconcile.latestBalance) { setBalance(reconcile.latestBalance.balance); setBalanceCheckedAt(reconcile.latestBalance.checked_at) }; setConfig(value); setSender(value.sender || ''); setEnabled(!!value.enabled); setChannelAvailability({ viberEnabled: !!channels.viberEnabled, whatsappEnabled: !!channels.whatsappEnabled, hlrEnabled: !!channels.hlrEnabled, callPasswordEnabled: !!channels.callPasswordEnabled, incomingCallEnabled: !!channels.incomingCallEnabled })
  }
  useEffect(() => { load().catch(e => setError(e.message || 'Не удалось загрузить GreenSMS.')) }, [token, days])
  async function savePlatformSmsProvider() {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('admin/sms/providers', token, { providerId: platformSmsProviderId })
      setPlatformSmsProviders((old: any) => ({ ...old, ...result }))
      setNotice('Основной SMS-провайдер SlotGo изменён на ' + result.providerId + '.')
      await load()
    } catch (e: any) { setError(e.message || 'Не удалось изменить основной SMS-провайдер.') }
    finally { setBusy(false) }
  }
  async function saveModuleEnabled(nextEnabled: boolean) {
    if (nextEnabled === moduleEnabled) return
    if (!nextEnabled && !window.confirm('Полностью отключить GreenSMS? Все ожидающие отправки будут отменены. Настройки и история сохранятся.')) return
    setModuleBusy(true); setError(''); setNotice('')
    try {
      const result = await request('admin/greensms/module', token, { enabled: nextEnabled })
      setModuleEnabled(!!result.enabled)
      setNotice(nextEnabled ? 'Модуль GreenSMS включён.' : 'GreenSMS полностью отключён. Ожидающие отправки отменены; настройки и история сохранены.')
    } catch (e: any) { setError(e.message || 'Не удалось изменить состояние модуля GreenSMS.') }
    finally { setModuleBusy(false) }
  }
  async function action(kind: 'save' | 'test' | 'testSend') {
    setBusy(true); setError(''); setNotice('')
    try {
      if (kind === 'test') {
        const result = await request('admin/greensms/test', token, apiToken ? { token: apiToken } : {})
        setBalance(result.balance ?? null); setBalanceCheckedAt(Date.now())
        setNotice(result.balance === null ? 'Подключение успешно. GreenSMS не вернул баланс.' : 'Подключение успешно. Баланс обновлён.')
        await load()
      } else if (kind === 'testSend') {
        const result = await request('admin/greensms/test-send', token, { ...(apiToken ? { token: apiToken } : {}), phone: testPhone, message: testMessage })
        setNotice('Тестовое SMS принято GreenSMS и добавлено в историю № ' + result.id + '. Получатель: ' + result.recipient + '. ID: ' + result.requestId); await load()
      } else {
        const result = await request('admin/greensms', token, { enabled, sender, ...(apiToken ? { token: apiToken } : {}) })
        setApiToken(''); setConfig(result); setNotice('Настройки общего аккаунта GreenSMS сохранены.')
        await load()
      }
    } catch (e: any) { setError(e.message || 'Не удалось выполнить запрос GreenSMS.') }
    finally { setBusy(false) }
  }
  async function testChannelSend() {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('admin/greensms/test-channel-send', token, {
        ...(apiToken ? { token: apiToken } : {}),
        phone: testPhone,
        channel: testChannel,
        sender: testChannelSender,
        message: testChannelMessage,
        cascade: testChannel === 'viber' ? testChannelCascade : '',
        consentConfirmed: testConsentConfirmed,
      })
      setNotice('Тестовое ' + testChannel.toUpperCase() + ' принято GreenSMS и добавлено в историю № ' + result.id + '. Получатель: ' + result.recipient + '. ID: ' + result.requestId)
      setTestConsentConfirmed(false)
      await load()
    } catch (e: any) { setError(e.message || 'Не удалось отправить тестовое сообщение.') }
    finally { setBusy(false) }
  }
  async function importProviderStatement(csv = statementCsv) {
    setBusy(true); setError(''); setNotice(''); setImportResult(null)
    try {
      const result = await request('admin/greensms/reconciliation/import', token, { csv })
      setImportResult(result)
      setStatementCsv('')
      setStatementFileName('')
      setNotice('Детализация обработана: новых операций ' + result.inserted + ', дубликатов ' + result.duplicates + '.')
      await load()
    } catch (e: any) {
      setError(e.message || 'Не удалось импортировать детализацию GreenSMS.')
    } finally { setBusy(false) }
  }
  async function readStatementFile(file?: File) {
    if (!file) return
    setError(''); setNotice(''); setImportResult(null)
    if (!/\.csv$/i.test(file.name)) { setError('Выберите файл с расширением .csv.'); return }
    if (file.size > 1_000_000) { setError('Файл детализации слишком большой (максимум 1 МБ).'); return }
    try {
      const csv = await file.text()
      if (!csv.trim()) throw new Error('CSV-файл пустой.')
      setStatementCsv(csv)
      setStatementFileName(file.name)
      setNotice('Файл «' + file.name + '» готов к проверке и импорту.')
    } catch (e: any) { setError(e.message || 'Не удалось прочитать CSV-файл.') }
  }
  async function importSelectedStatement() {
    if (statementCsv.trim()) await importProviderStatement(statementCsv)
  }
  async function resolveUnknownMessage(row: any) {
    const note = window.prompt('Укажите основание сверки с GreenSMS (например, подтверждение в кабинете провайдера):')
    if (!note || note.trim().length < 3) return
    const status = window.prompt('Введите подтверждённый итоговый статус: delivered, undelivered или failed', 'delivered')
    if (!status || !['delivered', 'undelivered', 'failed'].includes(status)) {
      setError('Допустимые статусы: delivered, undelivered или failed.')
      return
    }
    setBusy(true); setError(''); setNotice('')
    try {
      await request('admin/greensms/messages/' + row.id + '/resolve', token, { status, note })
      setNotice('Результат сообщения № ' + row.id + ' сохранён.')
      await load()
    } catch (e: any) {
      setError(e.message || 'Не удалось сохранить результат ручной сверки.')
    } finally { setBusy(false) }
  }
  async function saveChannelAvailability() {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('admin/greensms/channels', token, channelAvailability)
      setChannelAvailability({ viberEnabled: result.viberEnabled, whatsappEnabled: result.whatsappEnabled, hlrEnabled: result.hlrEnabled, callPasswordEnabled: result.callPasswordEnabled, incomingCallEnabled: result.incomingCallEnabled })
      setNotice('Доступность сервисов общего аккаунта обновлена.')
    } catch (e: any) { setError(e.message || 'Не удалось сохранить доступность каналов.') }
    finally { setBusy(false) }
  }
  if (!config) return <div className="mailSettings"><p>{error || 'Загрузка GreenSMS…'}</p></div>
  return <div className="mailSettings greenSmsAdminLayout">
    {!moduleEnabled && <div className="greenSmsSection" role="alert"><strong>GreenSMS полностью отключён.</strong><p>Новые платные операции и фоновые отправки заблокированы. История и аналитика доступны только для просмотра.</p></div>}
    <div className="greenSmsAdminMain">
      <header className="greenSmsAdminHeader"><div><h2><Plug/>GreenSMS</h2><p>Управление SMS, Viber, WhatsApp, звонками и проверкой номеров.</p></div><span className={enabled ? 'greenSmsStatus isOn' : 'greenSmsStatus'}>{enabled ? 'Интеграция включена' : 'Интеграция отключена'}</span></header>
      <section className="greenSmsBalance" id="greensms-overview" aria-label="Баланс GreenSMS" hidden={activeSection !== 'overview'}>
        <div><small>Баланс общего аккаунта</small><strong>{balance === null ? 'Не проверен' : String(balance)}</strong><span>{balanceCheckedAt ? 'Проверен ' + new Date(balanceCheckedAt).toLocaleString('ru-RU') : 'Проверьте подключение, чтобы получить актуальный баланс'}</span></div>
        <button type="button" className="border" disabled={busy || !moduleEnabled} onClick={() => action('test')}>Проверить баланс</button>
      </section>
      <nav className="greenSmsSectionNav" aria-label="Главная навигация GreenSMS" data-testid="greensms-main-navigation">
        <button type="button" data-section="overview" aria-pressed={activeSection === 'overview'} onClick={() => { setActiveSection('overview'); document.getElementById('greensms-overview')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}>Обзор</button>
        <button type="button" data-section="send" aria-pressed={['sms','viber','whatsapp','calls','incoming','hlr'].includes(activeSection)} onClick={() => setActiveSection('sms')}>Сервисы</button>
        <button type="button" data-section="analytics" aria-pressed={activeSection === 'analytics'} onClick={() => setActiveSection('analytics')}>Расходы</button>
        <button type="button" data-section="history" aria-pressed={activeSection === 'history'} onClick={() => setActiveSection('history')}>Журнал</button>
        <button type="button" data-section="settings" aria-pressed={activeSection === 'settings'} onClick={() => setActiveSection('settings')}>Настройки</button>
      </nav>
      <div className="greenSmsServiceNav" role="group" aria-label="Сервисы GreenSMS" data-testid="greensms-service-navigation">
        <span className="greenSmsServiceNavLabel">Сервисы</span>
        <button type="button" aria-pressed={activeSection === 'sms'} onClick={() => setActiveSection('sms')}>SMS</button>
        <button type="button" aria-pressed={activeSection === 'viber'} onClick={() => { setTestChannel('viber'); setActiveSection('viber') }}>Viber</button>
        <button type="button" aria-pressed={activeSection === 'whatsapp'} onClick={() => { setTestChannel('whatsapp'); setActiveSection('whatsapp') }}>WhatsApp</button>
        <button type="button" disabled aria-label="Voice: раздел будет доступен после реализации API">Voice · скоро</button>
        <button type="button" aria-pressed={activeSection === 'calls'} onClick={() => setActiveSection('calls')}>Call Password</button>
        <button type="button" aria-pressed={activeSection === 'incoming'} onClick={() => setActiveSection('incoming')}>Входящие звонки</button>
        <button type="button" aria-pressed={activeSection === 'hlr'} onClick={() => setActiveSection('hlr')}>HLR</button>
      </div>
      {activeSection !== 'overview' && <div className="greenSmsServicePageHeader"><h2>{activeSection === 'sms' ? 'SMS' : activeSection === 'viber' ? 'Viber' : activeSection === 'whatsapp' ? 'WhatsApp' : activeSection === 'calls' ? 'Call Password' : activeSection === 'incoming' ? 'Входящие звонки' : activeSection === 'hlr' ? 'HLR' : activeSection === 'analytics' ? 'Расходы' : activeSection === 'history' ? 'Журнал' : 'Настройки'}</h2><p>{activeSection === 'sms' ? 'Тестовая отправка SMS и история операций.' : activeSection === 'viber' ? 'Отправка Viber-сообщений и параметры канала.' : activeSection === 'whatsapp' ? 'Отправка сообщений по одобренным шаблонам WhatsApp.' : activeSection === 'calls' ? 'Проверка номера входящим звонком и получение кода.' : activeSection === 'incoming' ? 'Получение номера GreenSMS для входящего звонка абонента.' : activeSection === 'hlr' ? 'Проверка мобильных номеров и результаты HLR.' : activeSection === 'analytics' ? 'Подтверждённые расходы, доставка и надёжность.' : activeSection === 'history' ? 'Общая история сообщений и операций.' : 'Параметры общего аккаунта и доступность сервисов.'}</p></div>}
      {isServicePage && <nav className="greenSmsServiceTabs" aria-label="Разделы сервиса" data-testid="greensms-service-tabs">
        {(['overview', 'operations', 'history', 'settings'] as GreenSmsServiceTab[]).map(tab => <button key={tab} type="button" data-service-tab={tab} aria-pressed={currentServiceTab === tab} onClick={() => selectServiceTab(activeSection as GreenSmsServiceKey, tab)}>{tab === 'overview' ? 'Обзор' : tab === 'operations' ? 'Операции' : tab === 'history' ? 'История' : 'Настройки'}</button>)}
      </nav>}
      {isServicePage && <section className="greenSmsServiceOverview" hidden={currentServiceTab !== 'overview'} data-testid="greensms-service-overview">
        <div className="greenSmsMetricGrid">
          <p><strong>{activeSection === 'sms' ? messages.filter(row => (row.channel || 'sms') === 'sms').length : activeSection === 'viber' || activeSection === 'whatsapp' ? messages.filter(row => row.channel === activeSection).length : '—'}</strong><span>{(activeSection === 'sms' || activeSection === 'viber' || activeSection === 'whatsapp') ? 'Сообщений в истории' : 'История доступна во вкладке «История»'}</span></p>
          <p><strong>{activeSection === 'sms' ? (enabled ? 'Включён' : 'Отключён') : activeSection === 'viber' ? (channelAvailability.viberEnabled ? 'Разрешён' : 'Отключён') : activeSection === 'whatsapp' ? (channelAvailability.whatsappEnabled ? 'Разрешён' : 'Отключён') : activeSection === 'calls' ? (channelAvailability.callPasswordEnabled ? 'Разрешён' : 'Отключён') : activeSection === 'incoming' ? (channelAvailability.incomingCallEnabled ? 'Разрешён' : 'Отключён') : (channelAvailability.hlrEnabled ? 'Разрешён' : 'Отключён')}</strong><span>Доступность сервиса</span></p>
          <p><strong>{enabled ? 'SlotGo' : '—'}</strong><span>Общий аккаунт</span></p>
        </div>
        <p>Операции, история и настройки разделены по вкладкам. Переходы между ними не выполняют платных запросов.</p>
      </section>}
      {isServicePage && <section className="greenSmsServiceSettings" hidden={currentServiceTab !== 'settings'} data-testid="greensms-service-settings">
        <h3>Настройки {activeSection === 'sms' ? 'SMS' : activeSection === 'viber' ? 'Viber' : activeSection === 'whatsapp' ? 'WhatsApp' : activeSection === 'calls' ? 'Call Password' : activeSection === 'incoming' ? 'входящих звонков' : 'HLR'}</h3>
        {activeSection === 'sms' ? <>
          <label><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)}/> Разрешить использование общего аккаунта SMS</label>
          <label>Имя отправителя SMS<input value={sender} maxLength={11} onChange={event => setSender(event.target.value)} placeholder="SlotGo"/></label>
          <button type="button" className="primary" disabled={busy} onClick={() => action('save')}>Сохранить настройки SMS</button>
        </> : <>
          {activeSection === 'viber' && <label><input type="checkbox" checked={channelAvailability.viberEnabled} onChange={event => setChannelAvailability(old => ({ ...old, viberEnabled: event.target.checked }))}/> Разрешить Viber для общего аккаунта</label>}
          {activeSection === 'whatsapp' && <label><input type="checkbox" checked={channelAvailability.whatsappEnabled} onChange={event => setChannelAvailability(old => ({ ...old, whatsappEnabled: event.target.checked }))}/> Разрешить WhatsApp для общего аккаунта</label>}
          {activeSection === 'calls' && <label><input type="checkbox" checked={channelAvailability.callPasswordEnabled} onChange={event => setChannelAvailability(old => ({ ...old, callPasswordEnabled: event.target.checked }))}/> Разрешить платный Call Password</label>}
          {activeSection === 'incoming' && <label><input type="checkbox" checked={channelAvailability.incomingCallEnabled} onChange={event => setChannelAvailability(old => ({ ...old, incomingCallEnabled: event.target.checked }))}/> Разрешить приём входящих звонков</label>}
          {activeSection === 'hlr' && <label><input type="checkbox" checked={channelAvailability.hlrEnabled} onChange={event => setChannelAvailability(old => ({ ...old, hlrEnabled: event.target.checked }))}/> Разрешить платные HLR-проверки</label>}
          <p>Отключение блокирует новые запросы, но не удаляет историю и подтверждённые расходы.</p>
          <button type="button" className="primary" disabled={busy} onClick={saveChannelAvailability}>Сохранить настройки сервиса</button>
        </>}
        <p>Общие параметры API Token и webhook находятся в разделе «Настройки» GreenSMS.</p>
      </section>}
      <section className="greenSmsQuickStatus" aria-label="Доступность каналов" hidden={activeSection !== 'overview'}>
        <div><b>SMS</b><span className={enabled ? 'isAvailable' : 'isUnavailable'}>{enabled ? 'Общий аккаунт включён' : 'Общий аккаунт отключён'}</span></div>
        <div><b>Viber</b><span className={channelAvailability.viberEnabled ? 'isAvailable' : 'isUnavailable'}>{channelAvailability.viberEnabled ? 'Разрешён' : 'Не разрешён'}</span></div>
        <div><b>WhatsApp</b><span className={channelAvailability.whatsappEnabled ? 'isAvailable' : 'isUnavailable'}>{channelAvailability.whatsappEnabled ? 'Разрешён' : 'Не разрешён'}</span></div>
        <div><b>Call Password</b><span className={channelAvailability.callPasswordEnabled ? 'isAvailable' : 'isUnavailable'}>{channelAvailability.callPasswordEnabled ? 'Разрешён' : 'Не разрешён'}</span></div>
        <div><b>Входящие звонки</b><span className={channelAvailability.incomingCallEnabled ? 'isAvailable' : 'isUnavailable'}>{channelAvailability.incomingCallEnabled ? 'Разрешены' : 'Не разрешены'}</span></div>
        <div><b>HLR</b><span className={channelAvailability.hlrEnabled ? 'isAvailable' : 'isUnavailable'}>{channelAvailability.hlrEnabled ? 'Разрешён' : 'Не разрешён'}</span></div>
      </section>
      <div hidden={activeSection !== 'settings'}>
      <section className="greenSmsAnalytics">
        <h3>Основной SMS-провайдер SlotGo</h3>
        <p>CRM и транзакционные коды используют отдельный SMS-контракт. Выбранный провайдер не меняет маршрутизацию обычных уведомлений GreenSMS, Viber или WhatsApp.</p>
        <label>Провайдер<select value={platformSmsProviderId} onChange={event => setPlatformSmsProviderId(event.target.value)}>
          {(platformSmsProviders.providers || []).map((provider: any) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
        </select></label>
        <button type="button" className="primary" disabled={busy} onClick={savePlatformSmsProvider}>Сохранить основной SMS-провайдер</button>
        <small>В списке отображаются только зарегистрированные адаптеры с серверной реализацией.</small>
      </section>
      <h2 className="greenSmsAccountTitle">Общий аккаунт SlotGo</h2>
      <section className="greenSmsAnalytics" aria-labelledby="greensms-webhook-title">
        <h3 id="greensms-webhook-title">Webhook статусов доставки</h3>
        <p>Укажите этот адрес в личном кабинете GreenSMS в настройках callback/webhook. GreenSMS будет отправлять сюда изменения статусов SMS, Viber и WhatsApp. Адрес автоматически соответствует текущему домену SlotGo.</p>
        <label>URL для настройки в GreenSMS
          <input readOnly value={window.location.origin + '/api/greensms/webhook'} onFocus={e => e.currentTarget.select()} aria-label="URL webhook GreenSMS"/>
        </label>
        <button type="button" className="border wide" onClick={() => {
          const url = window.location.origin + '/api/greensms/webhook'
          navigator.clipboard.writeText(url).then(() => setNotice('URL webhook скопирован.')).catch(() => setError('Не удалось скопировать URL. Выделите адрес в поле и скопируйте его вручную.'))
        }}>Скопировать URL webhook</button>
        <h4>Какие события включить в GreenSMS</h4>
        <ul>
          <li><code>onSMSStatus</code> — статусы SMS;</li>
          <li><code>onViberStatus</code> — статусы Viber;</li>
          <li><code>onWhatsappStatus</code> или <code>onWhatsAppStatus</code> — статусы WhatsApp.</li>
        </ul>
        <p>Webhook передаёт статус в SlotGo по идентификатору запроса GreenSMS. Если callback временно недоступен, SlotGo продолжает резервную проверку статуса через API GreenSMS.</p>
        <p>После сохранения callback в GreenSMS отправьте тестовое сообщение и проверьте, что его статус обновился в таблице «Последние сообщения» ниже.</p>
      </section>
      <p>Этот аккаунт используется организациями, выбравшими оплату через SlotGo. API Token хранится только на сервере в зашифрованном виде. Доступ организациям выдаётся через SMS-опцию тарифа.</p>
      <label><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/> Разрешить использование общего аккаунта</label>
      <label>API Token GreenSMS<input type="password" autoComplete="new-password" value={apiToken} onChange={e => setApiToken(e.target.value)} placeholder={config.tokenSaved ? 'Токен сохранён — пустое поле оставит его без изменений' : 'Вставьте API Token'}/></label>
      <label>Имя отправителя SMS<input value={sender} maxLength={11} onChange={e => setSender(e.target.value)} placeholder="SlotGo"/></label>
      <button className="border wide" disabled={busy || !moduleEnabled} onClick={() => action('test')}>Проверить подключение и баланс</button>
      <button className="primary wide" disabled={busy} onClick={() => action('save')}>{busy ? 'Выполняется…' : 'Сохранить настройки'}</button>
      {config.tokenSaved && <p><ShieldCheck/> API Token сохранён. Его значение не отображается.</p>}
      </div>
      <section id="greensms-send" className="greenSmsSection"><div hidden={activeSection !== 'sms' || currentServiceTab !== 'operations'}><h3>SMS · Операции</h3><TestSmsForm phone={testPhone} setPhone={setTestPhone} message={testMessage} setMessage={setTestMessage} onSend={() => action('testSend')} busy={busy} disabled={!moduleEnabled}/></div>
      <div hidden={!(activeSection === 'viber' || activeSection === 'whatsapp') || currentServiceTab !== 'operations'}><section className="greenSmsTest" aria-labelledby="admin-greensms-channel-test" data-testid="greensms-admin-channel-test">
        <h3 id="admin-greensms-channel-test">{activeSection === 'viber' ? 'Отправка Viber' : 'Отправка WhatsApp'}</h3>
        <p>Сообщение отправляется реально и оплачивается с общего аккаунта GreenSMS SlotGo. Оно попадёт в общую историю и статистику расходов как платформенный тест. Перед отправкой убедитесь, что получатель заранее дал согласие.</p>
        <label>Номер получателя
          <input data-testid="greensms-admin-recipient" type="tel" inputMode="tel" autoComplete="tel" value={testPhone} onChange={e => setTestPhone(e.target.value)} placeholder="+7 999 000-00-00" maxLength={30}/>
        </label>
        <label>{testChannel === 'whatsapp' ? 'Номер WhatsApp Business API' : 'Имя отправителя Viber'}
          <input data-testid="greensms-admin-sender" value={testChannelSender} onChange={e => setTestChannelSender(e.target.value)} maxLength={80} placeholder={testChannel === 'whatsapp' ? '79990000000' : 'Согласованное имя отправителя Viber'}/>
        </label>
        {testChannel === 'viber' && <label>Резервный канал при недоставке
          <select data-testid="greensms-admin-cascade" value={testChannelCascade} onChange={e => setTestChannelCascade(e.target.value as '' | 'sms' | 'voice')}>
            <option value="">Не использовать</option><option value="sms">SMS</option><option value="voice">Голосовой вызов</option>
          </select>
        </label>}
        <label>{testChannel === 'whatsapp' ? 'Одобренный шаблон WhatsApp' : 'Текст сообщения Viber'}
          <textarea data-testid="greensms-admin-message" rows={4} maxLength={testChannel === 'viber' ? 1000 : 10000} value={testChannelMessage} onChange={e => setTestChannelMessage(e.target.value)} placeholder={testChannel === 'whatsapp' ? '@template: UUID { [[variable1]]; [[variable2]] }' : 'Тестовое сообщение SlotGo'}/>
        </label>
        {testChannel === 'whatsapp' && <p>Вставьте точный текст шаблона, предварительно одобренного в GreenSMS, включая префикс @template и UUID.</p>}
        <label><input data-testid="greensms-admin-consent" type="checkbox" checked={testConsentConfirmed} onChange={e => setTestConsentConfirmed(e.target.checked)}/> Подтверждаю, что получатель заранее согласился получать сообщения по выбранному каналу.</label>
        <button data-testid="greensms-admin-send" type="button" className="primary wide" disabled={busy || !moduleEnabled || !testPhone.trim() || !testChannelMessage.trim() || !testConsentConfirmed || (testChannel === 'whatsapp' && !/^\d{11,14}$/.test(testChannelSender.replace(/\D/g, ''))) || (testChannel === 'viber' && !channelAvailability.viberEnabled) || (testChannel === 'whatsapp' && !channelAvailability.whatsappEnabled)} onClick={testChannelSend}>
          {busy ? 'Отправка…' : 'Отправить тестовое ' + testChannel.toUpperCase()}
        </button>
      </section></div>
      </section>
      <section id="greensms-analytics" hidden={activeSection !== 'analytics'} className="greenSmsSection"><h3>Аналитика и расходы</h3><GreenSmsAnalytics data={analytics} days={days} onDaysChange={setDays}/>
      <GreenSmsAdvancedAnalytics token={token} admin/>
      <GreenSmsReliability token={token} admin/>
      <GreenSmsFinancialAnalytics token={token}/>
      <section className="greenSmsAnalytics">
        <h3>Контроль расходов GreenSMS</h3>
        <p>Показываются только суммы, явно возвращённые GreenSMS вместе с валютой. Неподтверждённая стоимость не оценивается по прайс-листам.</p>
        <div className="greenSmsMetricGrid">
          <p><strong>{costAnalytics?.pricedMessages ?? '—'}</strong><span>Операций с подтверждённой стоимостью</span></p>
          <p><strong>{costAnalytics?.unconfirmedMessages ?? '—'}</strong><span>Операций без подтверждённой стоимости</span></p>
          <p><strong>{costAnalytics?.calls?.total ?? 0}</strong><span>Звонков за период</span></p>
          <p><strong>{costAnalytics?.hlr?.total ?? 0}</strong><span>HLR-запросов за период</span></p>
        </div>
        <h4>Сверка с детализацией GreenSMS</h4>
        <p>Загрузите CSV из GreenSMS → SMS → Детализация (русские колонки «Дата отправки», «Статус», «SMS», «Цена») или нормализованную финансовую выгрузку. Все строки SMS-детализации считаются расходами, включая тестовые и недоставленные сообщения. Если валюта и request ID отсутствуют, они помечаются как неизвестные и не сопоставляются с outbox.</p>
        <div
          className={'greenSmsCsvDropzone' + (statementDragActive ? ' isActive' : '')}
          data-testid="greensms-statement-dropzone"
          onDragOver={event => { event.preventDefault(); setStatementDragActive(true) }}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setStatementDragActive(false) }}
          onDrop={event => { event.preventDefault(); setStatementDragActive(false); void readStatementFile(event.dataTransfer.files[0]) }}
        >
          <input data-testid="greensms-statement-file" type="file" accept=".csv,text/csv" hidden disabled={busy}
            onChange={event => { void readStatementFile(event.target.files?.[0]); event.currentTarget.value = '' }} />
          <strong>Перетащите CSV-файл сюда</strong>
          <span>или</span>
          <button type="button" className="border" disabled={busy} onClick={() => document.querySelector<HTMLInputElement>('[data-testid="greensms-statement-file"]')?.click()}>Выбрать CSV-файл</button>
          <small>Формат CSV, размер до 1 МБ. Файл проверяется перед импортом.</small>
          {statementFileName && <p role="status">Выбран файл: <strong>{statementFileName}</strong> · {(new TextEncoder().encode(statementCsv).length / 1024).toFixed(1)} КБ</p>}
        </div>
        <details>
          <summary>Или вставить CSV вручную</summary>
          <label>Содержимое CSV
            <textarea data-testid="greensms-statement-csv" rows={6} value={statementCsv} onChange={e => { setStatementCsv(e.target.value); setStatementFileName('') }} placeholder={'operation_id,date,direction,amount,currency,request_id\\nTX-1001,2026-12-26T10:30:00Z,debit,1.60,RUB,xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'} />
          </label>
        </details>
        <button type="button" className="border wide" data-testid="greensms-statement-import" disabled={busy || !statementCsv.trim()} onClick={importSelectedStatement}>{busy ? 'Импорт…' : 'Импортировать и сверить'}</button>
        {importResult && <p role="status">Обработано строк: {importResult.rows}; добавлено: {importResult.inserted}; пропущено повторов: {importResult.duplicates}.</p>}
        <div className="greenSmsMetricGrid">
          <p><strong>{reconciliation?.importedOperations ?? 0}</strong><span>Операций из детализации</span></p>
          <p><strong>{reconciliation?.unpricedOutboxMessages ?? '—'}</strong><span>Отправок без подтверждённой цены</span></p>
          <p><strong>{reconciliation?.unmatchedDebits?.length ?? 0}</strong><span>Списаний без совпадения по request ID (последние 100)</span></p>
        </div>
        {reconciliation?.currencies?.length ? <div className="tableWrap"><table><thead><tr><th>Валюта</th><th>Списания провайдера</th><th>Пополнения/возвраты</th><th>Сопоставлено</th><th>Расхождение по совпавшим ID</th></tr></thead><tbody>
          {reconciliation.currencies.map((row: any) => <tr key={row.currency}><td>{row.currency}</td><td>{(row.debitsMinor / 100).toFixed(2)}</td><td>{(row.creditsMinor / 100).toFixed(2)}</td><td>{row.matchedDebits} из {row.debitOperations}</td><td>{(row.differenceMinor / 100).toFixed(2)} {row.currency}</td></tr>)}
        </tbody></table></div> : <p>Детализация ещё не импортирована.</p>}
        {reconciliation?.unmatchedDebits?.length > 0 && <><h4>Списания без сопоставленного сообщения</h4>
          <div className="tableWrap"><table><thead><tr><th>Телефон</th><th>Дата отправки</th><th>Статус</th><th>Отправитель</th><th>Текст</th><th>Страна</th><th>Оператор</th><th>Регион</th><th>Тэг</th><th>SMS</th><th>Цена</th></tr></thead><tbody>
            {reconciliation.unmatchedDebits.map((row: any) => {
              let fields: Record<string, string> = {}
              try {
                const parsed = JSON.parse(row.description || '{}')
                if (parsed.source === 'greensms_sms_detail' && parsed.fields) fields = parsed.fields
              } catch {}
              return <tr key={row.operation_id}>
                <td>{fields['Телефон'] || '—'}</td><td>{fields['Дата отправки'] || new Date(row.occurred_at).toLocaleString('ru-RU')}</td>
                <td>{fields['Статус'] || '—'}</td><td>{fields['Отправитель'] || '—'}</td><td>{fields['Текст'] || '—'}</td>
                <td>{fields['Страна'] || '—'}</td><td>{fields['Оператор'] || '—'}</td><td>{fields['Регион'] || '—'}</td>
                <td>{fields['Тэг'] || '—'}</td><td>{fields['SMS'] || '—'}</td><td>{fields['Цена'] ? fields['Цена'] + ' RUB' : (row.amount_minor / 100).toFixed(2) + ' RUB'}</td>
              </tr>
            })}
          </tbody></table></div></>}
        <h4>Последние снимки баланса</h4>
        {reconciliation?.balanceSnapshots?.length ? <div className="tableWrap"><table><thead><tr><th>Проверен</th><th>Баланс</th><th>Валюта</th></tr></thead><tbody>
          {reconciliation.balanceSnapshots.map((row: any, i: number) => <tr key={i}><td>{new Date(row.checked_at).toLocaleString('ru-RU')}</td><td>{row.balance}</td><td>{row.currency || 'не указана GreenSMS'}</td></tr>)}
        </tbody></table></div> : <p>Снимков баланса пока нет. Нажмите «Проверить баланс».</p>}
        {reconciliation?.balanceComparisons?.length > 0 && <><h4>Изменение баланса между проверками</h4>
          <p>Сравнивается фактическое изменение баланса с импортированными списаниями и зачислениями за тот же интервал. Доступно, когда GreenSMS возвращает валюту баланса.</p>
          <div className="tableWrap"><table><thead><tr><th>Период</th><th>Изменение баланса</th><th>Операции из CSV</th><th>Разница</th></tr></thead><tbody>
            {reconciliation.balanceComparisons.map((row: any, i: number) => <tr key={i}><td>{new Date(row.from).toLocaleString('ru-RU')} — {new Date(row.to).toLocaleString('ru-RU')}</td><td>{(row.observedDeltaMinor / 100).toFixed(2)} {row.currency}</td><td>{(row.importedNetMinor / 100).toFixed(2)} {row.currency}</td><td>{(row.differenceMinor / 100).toFixed(2)} {row.currency}</td></tr>)}
          </tbody></table></div></>}

        <h4>Суммы по валютам</h4>
        {costAnalytics?.currencies?.length ? <div className="tableWrap"><table><thead><tr><th>Валюта</th><th>Операций</th><th>Сумма</th></tr></thead><tbody>
          {costAnalytics.currencies.map((row: any) => <tr key={row.currency}><td>{row.currency}</td><td>{row.messages}</td><td>{(row.amountMinor / 100).toFixed(2)}</td></tr>)}
        </tbody></table></div> : <p>Подтверждённых списаний в этом периоде пока нет.</p>}
        <h4>По каналам и организациям</h4>
        {costAnalytics?.byChannel?.length ? <div className="tableWrap"><table><thead><tr><th>Канал</th><th>Валюта</th><th>Операций</th><th>Сумма</th><th>Без стоимости</th></tr></thead><tbody>
          {costAnalytics.byChannel.map((row: any, i: number) => <tr key={row.channel + ':' + row.currency + ':' + i}><td>{row.channel === 'call_password' ? 'Call Password' : row.channel === 'call_receive' ? 'Входящий звонок' : row.channel}</td><td>{row.currency || '—'}</td><td>{row.messages}</td><td>{row.amountMinor === null ? '—' : (row.amountMinor / 100).toFixed(2)}</td><td>{row.unconfirmed}</td></tr>)}
        </tbody></table></div> : <p>Нет данных по каналам.</p>}
        {costAnalytics?.byAccount?.length ? <div className="tableWrap"><table><thead><tr><th>Организация</th><th>Плательщик</th><th>Валюта</th><th>Операций</th><th>Сумма</th></tr></thead><tbody>
          {costAnalytics.byAccount.map((row: any, i: number) => <tr key={row.account + ':' + row.currency + ':' + i}><td>{row.account === 0 ? 'Платформа SlotGo' : '№ ' + row.account}</td><td>{row.account_scope === 'platform' ? 'SlotGo' : 'Организация'}</td><td>{row.currency || '—'}</td><td>{row.messages}</td><td>{row.amountMinor === null ? '—' : (row.amountMinor / 100).toFixed(2)}</td></tr>)}
        </tbody></table></div> : null}
      </section>
      </section>
      <div hidden={activeSection !== 'calls' || !['operations','history'].includes(currentServiceTab)}><GreenSmsCallPanel token={token} callPasswordEnabled={channelAvailability.callPasswordEnabled} incomingCallEnabled={channelAvailability.incomingCallEnabled} mode="password" tab={currentServiceTab} moduleEnabled={moduleEnabled}/></div>
      <div hidden={activeSection !== 'incoming' || !['operations','history'].includes(currentServiceTab)}><GreenSmsCallPanel token={token} callPasswordEnabled={channelAvailability.callPasswordEnabled} incomingCallEnabled={channelAvailability.incomingCallEnabled} mode="incoming" tab={currentServiceTab} moduleEnabled={moduleEnabled}/></div>
      <div hidden={activeSection !== 'hlr' || !['operations','history'].includes(currentServiceTab)}><GreenSmsHlrPanel token={token} enabled={channelAvailability.hlrEnabled && moduleEnabled} tab={currentServiceTab}/></div>
      <section className="greenSmsSection" hidden={!isServicePage || !['sms','viber','whatsapp'].includes(activeSection) || currentServiceTab !== 'history'} data-testid="greensms-service-message-history"><h3>История {activeSection === 'sms' ? 'SMS' : activeSection === 'viber' ? 'Viber' : 'WhatsApp'}</h3>
      {messages.filter(row => (row.channel || 'sms') === activeSection).length ? <div className="tableWrap"><table><thead><tr><th>Время</th><th>Организация</th><th>Канал</th><th>Получатель</th><th>Событие</th><th>Статус</th><th>Действия</th></tr></thead><tbody>{messages.filter(row => (row.channel || 'sms') === activeSection).map(row => <tr key={row.id}><td>{new Date(row.created_at).toLocaleString('ru-RU')}</td><td>{row.account === 0 ? 'Платформенный тест' : row.company || 'Организация № ' + row.account} · {row.account_scope === 'platform' ? 'SlotGo' : 'Свой аккаунт'}</td><td>{row.channel || 'sms'}</td><td>{row.recipient}</td><td>{row.event_type === 'created' ? 'Новая запись' : row.event_type === 'changed' ? 'Изменение записи' : row.event_type === 'cancelled' ? 'Отмена записи' : row.event_type === 'reminder24h' ? 'Напоминание за 24 часа' : row.event_type === 'reminder2h' ? 'Напоминание за 2 часа' : row.event_type === 'test' ? 'Тестовое сообщение' : row.event_type}</td><td>{row.status === 'budget_blocked' ? 'Остановлено лимитом' : row.status === 'budget_blocked' ? 'Остановлено лимитом' : row.status === 'accepted' ? 'Принято GreenSMS' : row.status === 'delivered' ? 'Доставлено' : row.status === 'undelivered' ? 'Не доставлено' : row.status === 'failed' ? 'Ошибка' : row.status === 'queued' ? 'В очереди' : row.status === 'sending' ? 'Отправляется' : row.status === 'unknown' ? 'Требует проверки' : row.status === 'cancelled' ? 'Отменено' : row.status}</td><td>{row.status === 'unknown' ? <button type="button" className="border" disabled={busy} onClick={() => resolveUnknownMessage(row)}>Сверить результат</button> : '—'}</td></tr>)}</tbody></table></div> : <p>Отправок пока нет.</p>}
      </section>
      <section id="greensms-history" className="greenSmsSection" hidden={activeSection !== 'history'}><h3>Общий журнал сообщений</h3>
      {messages.length ? <div className="tableWrap"><table><thead><tr><th>Время</th><th>Организация</th><th>Канал</th><th>Получатель</th><th>Событие</th><th>Статус</th><th>Действия</th></tr></thead><tbody>{messages.map(row => <tr key={row.id}><td>{new Date(row.created_at).toLocaleString('ru-RU')}</td><td>{row.account === 0 ? 'Платформенный тест' : row.company || 'Организация № ' + row.account} · {row.account_scope === 'platform' ? 'SlotGo' : 'Свой аккаунт'}</td><td>{row.channel || 'sms'}</td><td>{row.recipient}</td><td>{row.event_type === 'created' ? 'Новая запись' : row.event_type === 'changed' ? 'Изменение записи' : row.event_type === 'cancelled' ? 'Отмена записи' : row.event_type === 'reminder24h' ? 'Напоминание за 24 часа' : row.event_type === 'reminder2h' ? 'Напоминание за 2 часа' : row.event_type === 'test' ? 'Тестовое сообщение' : row.event_type}</td><td>{row.status === 'budget_blocked' ? 'Остановлено лимитом' : row.status === 'accepted' ? 'Принято GreenSMS' : row.status === 'delivered' ? 'Доставлено' : row.status === 'undelivered' ? 'Не доставлено' : row.status === 'failed' ? 'Ошибка' : row.status === 'queued' ? 'В очереди' : row.status === 'sending' ? 'Отправляется' : row.status === 'unknown' ? 'Требует проверки' : row.status === 'cancelled' ? 'Отменено' : row.status}</td><td>{row.status === 'unknown' ? <button type="button" className="border" disabled={busy} onClick={() => resolveUnknownMessage(row)}>Сверить результат</button> : '—'}</td></tr>)}</tbody></table></div> : <p>Отправок пока нет.</p>}
      </section>
      <div hidden={activeSection !== 'overview'}><GreenSmsAccountOverview token={token} admin/></div>
      {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    </div>
    <div id="greensms-settings" className="greenSmsAdminSettings" hidden={activeSection !== 'settings'}>
      <h2>Настройки и доступность сервисов</h2>
      <section className="greenSmsSection" data-testid="greensms-global-toggle">
        <h3>Глобальное управление модулем</h3>
        <p>Полное отключение блокирует все платные запросы GreenSMS, автоматические отправки, проверки статусов через API, HLR и звонки для всех организаций, включая собственные аккаунты. Настройки, API-ключи, история и финансовая аналитика сохраняются.</p>
        <label><input type="checkbox" data-testid="greensms-module-enabled" checked={moduleEnabled} disabled={moduleBusy} onChange={event => void saveModuleEnabled(event.target.checked)}/> Модуль GreenSMS включён</label>
        {!moduleEnabled && <p role="alert">GreenSMS полностью отключён. Новые отправки не выполняются; ожидавшие отправки отменены. Входящие callback только обновляют статусы уже созданных операций.</p>}
      </section>
      <section className="greenSmsSection"><h3>Настройки сервисов</h3>
      <p>Доступность каждого канала теперь настраивается отдельно: откройте нужный сервис в горизонтальном меню и перейдите во вкладку «Настройки». Отключение сервиса блокирует новые запросы, но не удаляет историю и подтверждённые расходы.</p>
      </section><section className="greenSmsSection"><h3>Гибридная модель</h3>
      <p>Организации могут использовать общий аккаунт SlotGo или подключить собственный GreenSMS. Отключение общего аккаунта не переводит организации на чужой источник оплаты.</p>
      <p>Проверка подключения обращается к GreenSMS API и не отправляет SMS клиентам. Тестовая отправка, в отличие от проверки баланса, отправляет реальное платное SMS.</p></section>
    </div>
  </div>
}

export function GreenSmsSettings({ token }: { token: string }) {
  const [settings, setSettings] = useState<any>(null)
  const [smsProviderSettings, setSmsProviderSettings] = useState<any>({ providers: [], providerId: 'greensms', override: null })
  const [providerOverride, setProviderOverride] = useState('')
  const [messages, setMessages] = useState<any[]>([])
  const [analytics, setAnalytics] = useState<any>(null)
  const [costAnalytics, setCostAnalytics] = useState<any>(null)
  const [costSettings, setCostSettings] = useState<any>({ monthlyLimitMinor: null, currency: 'RUB', warningPercent: 80 })
  const [budgetInput, setBudgetInput] = useState('')
  const [budgetCurrency, setBudgetCurrency] = useState('RUB')
  const [warningPercent, setWarningPercent] = useState(80)
  const [days, setDays] = useState<7 | 30 | 90>(30)
  const [apiToken, setApiToken] = useState('')
  const [mode, setMode] = useState<'platform' | 'organization' | 'disabled'>('platform')
  const [sender, setSender] = useState('')
  const [events, setEvents] = useState<GreenSmsEvents>(DEFAULT_EVENTS)
  const [channels, setChannels] = useState<any>({ preferredChannel: 'sms', eventChannels: {}, viberSender: '', viberCascade: '', whatsappSender: '', whatsappTemplates: {} })
  const [consentPhone, setConsentPhone] = useState('')
  const [consentConfirmed, setConsentConfirmed] = useState(false)
  const [testPhone, setTestPhone] = useState('')
  const [testMessage, setTestMessage] = useState('Проверка связи SlotGo. Это тестовое SMS.')
  const [testChannel, setTestChannel] = useState<'viber' | 'whatsapp'>('viber')
  const [testEvent, setTestEvent] = useState<keyof GreenSmsEvents>('created')
  const [testChannelMessage, setTestChannelMessage] = useState('Проверка связи SlotGo. Это тестовое сообщение.')
  const [testConsentConfirmed, setTestConsentConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  async function load() {
    const [value, history, stats, costs, budget, providerSettings] = await Promise.all([request('private/greensms', token), request('private/greensms/messages', token), request('private/greensms/analytics?days=' + days, token), request('private/greensms/costs?days=' + days, token), request('private/greensms/cost-settings', token), request('private/sms/provider', token)])
    setMessages(history.rows || []); setAnalytics(stats); setCostAnalytics(costs); setCostSettings(budget); setBudgetInput(budget.monthlyLimitMinor === null ? '' : String(budget.monthlyLimitMinor / 100)); setBudgetCurrency(budget.currency || 'RUB'); setWarningPercent(budget.warningPercent || 80); setSettings(value); setMode(value.mode); setSender(value.sender || ''); setSmsProviderSettings(providerSettings); setProviderOverride(providerSettings.override || '')
    setEvents({ ...DEFAULT_EVENTS, ...(value.events || {}) })
    if (value.planAvailable) setChannels(await request('private/greensms/channels', token))
  }
  useEffect(() => { load().catch(e => setError(e.message || 'Не удалось загрузить настройки GreenSMS.')) }, [token, days])
  async function saveSmsProvider() {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('private/sms/provider', token, { providerId: providerOverride || null })
      setSmsProviderSettings((old: any) => ({ ...old, ...result }))
      setNotice(providerOverride ? 'Для CRM выбран SMS-провайдер ' + providerOverride + '.' : 'Для CRM используется платформенный SMS-провайдер.')
      await load()
    } catch (e: any) { setError(e.message || 'Не удалось сохранить SMS-провайдера.') }
    finally { setBusy(false) }
  }
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('private/greensms', token, { mode, sender, events, ...(apiToken ? { token: apiToken } : {}) })
      setApiToken(''); setSettings((old: any) => ({ ...old, ...result }))
      setNotice('Настройки GreenSMS сохранены.'); await load()
    } catch (e: any) { setError(e.message || 'Не удалось сохранить настройки GreenSMS.') }
    finally { setBusy(false) }
  }
  async function testBalance() {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('private/greensms/test', token, {})
      setNotice(result.balance === null ? 'Подключение успешно.' : 'Подключение успешно. Баланс: ' + result.balance)
    } catch (e: any) { setError(e.message || 'Не удалось проверить GreenSMS.') }
    finally { setBusy(false) }
  }
  async function testSend() {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('private/greensms/test-send', token, { phone: testPhone, message: testMessage })
      setNotice('Тестовое SMS принято GreenSMS и добавлено в историю № ' + result.id + '. Получатель: ' + result.recipient + '. ID: ' + result.requestId); await load()
    } catch (e: any) { setError(e.message || 'Не удалось отправить тестовое SMS.') }
    finally { setBusy(false) }
  }

  async function testChannelSend() {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('private/greensms/test-channel-send', token, {
        phone: testPhone, channel: testChannel, eventType: testEvent,
        consentConfirmed: testConsentConfirmed,
        ...(testChannel === 'viber' ? { message: testChannelMessage } : {}),
      })
      setNotice('Тестовое ' + testChannel.toUpperCase() + ' принято GreenSMS и добавлено в историю № ' + result.id + '. Получатель: ' + result.recipient + '. ID: ' + result.requestId)
      setTestConsentConfirmed(false)
      await load()
    } catch (e: any) { setError(e.message || 'Не удалось отправить тестовое сообщение.') }
    finally { setBusy(false) }
  }
  async function saveCostSettings() {
    setBusy(true); setError(''); setNotice('')
    try {
      const monthlyLimitMinor = budgetInput.trim() === '' ? null : Math.round(Number(budgetInput) * 100)
      if (monthlyLimitMinor !== null && (!Number.isSafeInteger(monthlyLimitMinor) || monthlyLimitMinor < 0)) throw new Error('Укажите корректный месячный лимит.')
      const result = await request('private/greensms/cost-settings', token, { monthlyLimitMinor, currency: budgetCurrency, warningPercent })
      setCostSettings(result); setNotice('Лимит расходов сохранён.'); await load()
    } catch (e: any) { setError(e.message || 'Не удалось сохранить лимит расходов.') }
    finally { setBusy(false) }
  }
  async function saveChannels() {
    setBusy(true); setError(''); setNotice('')
    try {
      const whatsappTemplates = Object.fromEntries(Object.entries(channels.whatsappTemplates || {}).filter(([, value]) => typeof value === 'string' && value.trim()))
      const result = await request('private/greensms/channels', token, { preferredChannel: channels.preferredChannel, eventChannels: channels.eventChannels || {}, viberSender: channels.viberSender, viberCascade: channels.viberCascade, whatsappSender: channels.whatsappSender, whatsappTemplates })
      setChannels(result); setNotice('Настройки каналов GreenSMS сохранены.'); await load()
    } catch (e: any) { setError(e.message || 'Не удалось сохранить каналы GreenSMS.') }
    finally { setBusy(false) }
  }
  async function saveChannelConsent(channel: 'viber' | 'whatsapp', consented: boolean) {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('private/greensms/consent', token, { phone: consentPhone, channel, consented })
      setNotice(consented ? 'Согласие ' + channel.toUpperCase() + ' зарегистрировано для ' + result.recipient + '.' : 'Согласие ' + channel.toUpperCase() + ' отозвано для ' + result.recipient + '.')
      setConsentPhone(''); setConsentConfirmed(false); await load()
    } catch (e: any) { setError(e.message || 'Не удалось обновить согласие канала.') }
    finally { setBusy(false) }
  }
  if (!settings) return <article className="settingsCard"><h2>GreenSMS</h2><p>{error || 'Загрузка настроек…'}</p></article>
  return <article className="settingsCard">
    <div className="settingsHeading"><Plug/><div><h2>SMS через GreenSMS</h2><p>Выберите аккаунт для будущих сообщений. SlotGo не переключает плательщика автоматически.</p></div></div>
    {settings.moduleEnabled === false && <div className="greenSmsSection" role="alert"><strong>Модуль GreenSMS отключён суперадминистратором.</strong><p>Все отправки и запросы к провайдеру временно заблокированы. Настройки организации и история сохраняются.</p></div>}
    {settings.moduleEnabled !== false && settings.planAvailable && mode !== 'disabled' && <GreenSmsAccountOverview token={token}/>}
    <section className="greenSmsChannels">
      <h3>SMS-провайдер для CRM и подтверждения телефона</h3>
      <p>Этот выбор используется транзакционными SMS-кодами CRM и не зависит от канала обычных уведомлений. Viber и WhatsApp для OTP не используются.</p>
      <label>Провайдер<select value={providerOverride} onChange={event => setProviderOverride(event.target.value)}>
        <option value="">Платформенный по умолчанию ({smsProviderSettings.providerId})</option>
        {(smsProviderSettings.providers || []).map((provider: any) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
      </select></label>
      <button type="button" className="border" disabled={busy} onClick={saveSmsProvider}>Сохранить SMS-провайдера</button>
      <small>Пока зарегистрирован GreenSMS. Другие сервисы появятся в списке после подключения и проверки их адаптеров.</small>
    </section>
    <form onSubmit={save}>
      <label>Источник отправки<select value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
        <option value="platform" disabled={!settings.planAvailable}>Общий аккаунт SlotGo {settings.platformAvailable ? '(доступен)' : '(пока недоступен)'}</option>
        <option value="organization" disabled={!settings.planAvailable}>Мой аккаунт GreenSMS</option>
        <option value="disabled">Отключить GreenSMS</option>
      </select></label>
      {mode === 'organization' && <label>API Token собственного аккаунта<input type="password" autoComplete="new-password" value={apiToken} onChange={e => setApiToken(e.target.value)} placeholder={settings.tokenSaved ? 'Токен сохранён — пустое поле оставит его без изменений' : 'Вставьте API Token GreenSMS'}/></label>}
      {mode === 'organization' && <label>Имя отправителя SMS<input value={sender} maxLength={11} onChange={e => setSender(e.target.value)} placeholder="Согласованное имя отправителя"/></label>}
      {!settings.planAvailable && <p role="alert">Опция SMS через GreenSMS не включена в ваш тариф. Настроить её может суперадминистратор SlotGo.</p>}
      {mode === 'organization' && <p>Расходы на сообщения оплачиваются непосредственно из вашего аккаунта GreenSMS.</p>}
      {mode === 'platform' && <p>{settings.platformAvailable ? 'Общий аккаунт оплачивает SlotGo. Доступность SMS определяется опцией вашего тарифа.' : 'Общий аккаунт пока не включён администратором SlotGo.'}</p>}
      <EventSelector value={events} onChange={setEvents}/>
      <button className="primary" disabled={busy || (mode !== 'disabled' && !settings.planAvailable) || (mode === 'platform' && !settings.platformAvailable)}>{busy ? 'Сохранение…' : 'Сохранить настройки'}</button>
      <button type="button" className="border" disabled={busy || settings.moduleEnabled === false || mode === 'disabled' || !settings.planAvailable || (mode === 'platform' && !settings.platformAvailable)} onClick={testBalance}>Проверить подключение и баланс</button>
    </form>
    {settings.planAvailable && <section className="greenSmsChannels">
      <h3>Каналы уведомлений</h3>
      <p>Выбранный канал используется для новых автоматических уведомлений. SlotGo не переключает плательщика или канал автоматически. При отсутствии обязательного согласия или шаблона сообщение не ставится в очередь.</p>
      <label>Основной канал<select value={channels.preferredChannel} onChange={e => setChannels((old: any) => ({ ...old, preferredChannel: e.target.value }))}>
        <option value="sms">SMS</option>
        <option value="viber" disabled={mode === 'platform' && !channels.platformViberEnabled}>Viber{mode === 'platform' && !channels.viberEnabled ? ' (недоступен для общего аккаунта)' : ''}</option>
        <option value="whatsapp" disabled={mode === 'platform' && !channels.platformWhatsappEnabled}>WhatsApp{mode === 'platform' && !channels.platformWhatsappEnabled ? ' (недоступен для общего аккаунта)' : ''}</option>
      </select></label>
      <fieldset className="settingsFieldset">
        <legend>Канал для каждого события</legend>
        <p>Можно оставить общий канал по умолчанию или назначить отдельный канал для конкретного типа уведомления.</p>
        {EVENT_LABELS.map(event => <label key={event.key}>{event.label}
          <select value={channels.eventChannels?.[event.key] || ''} onChange={e => setChannels((old: any) => {
            const eventChannels = { ...(old.eventChannels || {}) }
            if (e.target.value) eventChannels[event.key] = e.target.value
            else delete eventChannels[event.key]
            return { ...old, eventChannels }
          })}>
            <option value="">По умолчанию ({channels.preferredChannel.toUpperCase()})</option>
            <option value="sms">SMS</option>
            <option value="viber" disabled={mode === 'platform' && !channels.platformViberEnabled}>Viber</option>
            <option value="whatsapp" disabled={mode === 'platform' && !channels.platformWhatsappEnabled}>WhatsApp</option>
          </select>
        </label>)}
      </fieldset>
      <>
        <label>Согласованное имя отправителя Viber<input value={channels.viberSender || ''} maxLength={80} onChange={e => setChannels((old: any) => ({ ...old, viberSender: e.target.value }))} placeholder="Имя из настроек GreenSMS"/></label>
        <label>Резервный канал при недоставке Viber<select value={channels.viberCascade || ''} onChange={e => setChannels((old: any) => ({ ...old, viberCascade: e.target.value }))}>
          <option value="">Не использовать</option><option value="sms">SMS</option><option value="voice">Голосовой вызов</option>
        </select></label>
        <p>Viber требует предварительного согласия клиента. Отмечайте согласие ниже только после его фактического получения.</p>
        <label>Телефон клиента<input type="tel" value={consentPhone} onChange={e => setConsentPhone(e.target.value)} placeholder="+7 999 000-00-00"/></label>
        <label><input type="checkbox" checked={consentConfirmed} onChange={e => setConsentConfirmed(e.target.checked)}/> Клиент действительно дал согласие получать сообщения Viber.</label>
        <button type="button" className="border" disabled={busy || !consentPhone.trim() || !consentConfirmed} onClick={() => saveChannelConsent('viber', true)}>Подтвердить согласие Viber</button>
        <button type="button" className="border" disabled={busy || !consentPhone.trim()} onClick={() => saveChannelConsent('viber', false)}>Отозвать согласие</button>
        <p>Зарегистрировано согласий: {channels.viberConsentedRecipients || 0}</p>
      </>
      <>
        <label>Номер WhatsApp Business API<input value={channels.whatsappSender || ''} maxLength={14} onChange={e => setChannels((old: any) => ({ ...old, whatsappSender: e.target.value }))} placeholder="79990000000"/></label>
        <p>WhatsApp требует предварительного согласия клиента на сообщения. Отмечайте согласие только после его фактического получения.</p>
        <label>Телефон клиента<input type="tel" value={consentPhone} onChange={e => setConsentPhone(e.target.value)} placeholder="+7 999 000-00-00"/></label>
        <label><input type="checkbox" checked={consentConfirmed} onChange={e => setConsentConfirmed(e.target.checked)}/> Клиент действительно дал согласие получать сообщения WhatsApp.</label>
        <button type="button" className="border" disabled={busy || !consentPhone.trim() || !consentConfirmed} onClick={() => saveChannelConsent('whatsapp', true)}>Подтвердить согласие WhatsApp</button>
        <button type="button" className="border" disabled={busy || !consentPhone.trim()} onClick={() => saveChannelConsent('whatsapp', false)}>Отозвать согласие</button>
        <p>Зарегистрировано согласий: {channels.whatsappConsentedRecipients || 0}</p>
        <p>Для каждого события укажите точный текст одобренного в GreenSMS шаблона с префиксом @template. Не используйте произвольные или ещё не одобренные шаблоны.</p>
        {EVENT_LABELS.map(event => <label key={event.key}>{event.label}<textarea rows={3} value={channels.whatsappTemplates?.[event.key] || ''} onChange={e => setChannels((old: any) => ({ ...old, whatsappTemplates: { ...(old.whatsappTemplates || {}), [event.key]: e.target.value } }))} placeholder="@template: UUID { [[variable1]]; [[variable2]] }"/></label>)}
      </>
      <button type="button" className="primary" disabled={busy} onClick={saveChannels}>{busy ? 'Сохранение…' : 'Сохранить настройки каналов'}</button>
    </section>}
    <TestSmsForm phone={testPhone} setPhone={setTestPhone} message={testMessage} setMessage={setTestMessage} onSend={testSend} busy={busy} disabled={settings.moduleEnabled === false}/>

    {settings.planAvailable && <section className="greenSmsTest">
      <h3>Тестовая отправка Viber и WhatsApp</h3>
      <p>Отправка реальная и платная. Результат появится в общей истории и расходах GreenSMS. Получатель должен заранее дать согласие, зарегистрированное ниже для выбранного канала.</p>
      <label>Канал тестирования<select value={testChannel} onChange={e => setTestChannel(e.target.value as 'viber' | 'whatsapp')}>
        <option value="viber" disabled={mode === 'platform' && !channels.platformViberEnabled}>Viber</option>
        <option value="whatsapp" disabled={mode === 'platform' && !channels.platformWhatsappEnabled}>WhatsApp</option>
      </select></label>
      <label>Номер получателя<input type="tel" inputMode="tel" value={testPhone} onChange={e => setTestPhone(e.target.value)} placeholder="+7 999 000-00-00" maxLength={30}/></label>
      {testChannel === 'viber'
        ? <label>Текст сообщения Viber<textarea rows={3} maxLength={1000} value={testChannelMessage} onChange={e => setTestChannelMessage(e.target.value)}/></label>
        : <label>Одобренный шаблон WhatsApp<select value={testEvent} onChange={e => setTestEvent(e.target.value as keyof GreenSmsEvents)}>
            {EVENT_LABELS.filter(event => channels.whatsappTemplates?.[event.key]).map(event => <option key={event.key} value={event.key}>{event.label}</option>)}
          </select></label>}
      {testChannel === 'whatsapp' && <p>{channels.whatsappTemplates?.[testEvent] || 'Для выбранного события нет сохранённого одобренного шаблона. Сначала добавьте его в настройках WhatsApp ниже.'}</p>}
      <label><input type="checkbox" checked={testConsentConfirmed} onChange={e => setTestConsentConfirmed(e.target.checked)}/> Подтверждаю, что получатель заранее согласился получать сообщения по этому каналу.</label>
      <button type="button" className="primary wide" disabled={busy || settings.moduleEnabled === false || !testPhone.trim() || !testConsentConfirmed || (testChannel === 'viber' && !testChannelMessage.trim()) || (testChannel === 'whatsapp' && !channels.whatsappTemplates?.[testEvent])} onClick={testChannelSend}>{busy ? 'Отправка…' : 'Отправить тестовое ' + (testChannel === 'viber' ? 'Viber' : 'WhatsApp')}</button>
    </section>}

    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    <GreenSmsAnalytics data={analytics} days={days} onDaysChange={setDays}/>
    <GreenSmsAdvancedAnalytics token={token}/> 
    <GreenSmsReliability token={token}/>
    <section className="greenSmsAnalytics">
      <h3>Расходы GreenSMS</h3>
      <p>Учтены только суммы, явно возвращённые GreenSMS вместе с валютой. Если цена не пришла от провайдера, она отмечается как неподтверждённая.</p>
      <div className="greenSmsMetricGrid">
        <p><strong>{costAnalytics?.pricedMessages ?? '—'}</strong><span>Сообщений с подтверждённой стоимостью</span></p>
        <p><strong>{costAnalytics?.unconfirmedMessages ?? '—'}</strong><span>Стоимость не подтверждена</span></p>
      </div>
      {costAnalytics?.currencies?.length ? <div className="tableWrap"><table><thead><tr><th>Валюта</th><th>Сообщений</th><th>Сумма</th></tr></thead><tbody>
        {costAnalytics.currencies.map((row: any) => <tr key={row.currency}><td>{row.currency}</td><td>{row.messages}</td><td>{(row.amountMinor / 100).toFixed(2)}</td></tr>)}
      </tbody></table></div> : <p>Подтверждённых сумм пока нет.</p>}
      <h4>Месячный бюджет</h4>
      <p>Текущие подтверждённые расходы: {(costSettings.monthSpentMinor / 100).toFixed(2)} {costSettings.currency}. При достижении лимита новые автоматические отправки останавливаются.</p>
      {costSettings.usagePercent !== null && <p>{costSettings.usagePercent}% от лимита. {costSettings.warningReached ? 'Достигнут порог предупреждения.' : 'Порог предупреждения ещё не достигнут.'}</p>}
      {costSettings.warningReached && !costSettings.limitExceeded && <p role="status">Внимание: подтверждённые расходы достигли порога {costSettings.warningPercent}%. Проверьте расходы GreenSMS.</p>}
      {costSettings.limitExceeded && <p role="alert">Месячный лимит исчерпан. Новые автоматические сообщения будут остановлены до начала следующего месяца или изменения бюджета.</p>}
      {(costSettings.budgetBlockedMessages || 0) > 0 && <p role="alert">Остановлено сообщений из-за лимита: {costSettings.budgetBlockedMessages}. После изменения бюджета очередь будет возобновлена автоматически.</p>}
      <label>Месячный лимит ({budgetCurrency})<input type="number" min="0" step="0.01" value={budgetInput} onChange={e => setBudgetInput(e.target.value)} placeholder="Пусто — без лимита"/></label>
      <label>Валюта лимита<input value={budgetCurrency} maxLength={3} onChange={e => setBudgetCurrency(e.target.value.toUpperCase())} placeholder="RUB"/></label>
      <label>Порог предупреждения, %<input type="number" min="1" max="100" step="1" value={warningPercent} onChange={e => setWarningPercent(Number(e.target.value))}/></label>
      <button type="button" className="border wide" disabled={busy} onClick={saveCostSettings}>Сохранить бюджет</button>
    </section>
    <h3>Последние сообщения организации</h3>
    {messages.length ? <div className="tableWrap"><table><thead><tr><th>Время</th><th>Канал</th><th>Получатель</th><th>Событие</th><th>Статус</th></tr></thead><tbody>{messages.map(row => <tr key={row.id}><td>{new Date(row.created_at).toLocaleString('ru-RU')}</td><td>{row.channel || 'sms'}</td><td>{row.recipient}</td><td>{row.event_type === 'created' ? 'Новая запись' : row.event_type === 'changed' ? 'Изменение записи' : row.event_type === 'cancelled' ? 'Отмена записи' : row.event_type === 'reminder24h' ? 'Напоминание за 24 часа' : row.event_type === 'reminder2h' ? 'Напоминание за 2 часа' : row.event_type}</td><td>{row.status === 'budget_blocked' ? 'Остановлено лимитом' : row.status === 'accepted' ? 'Принято GreenSMS' : row.status === 'delivered' ? 'Доставлено' : row.status === 'undelivered' ? 'Не доставлено' : row.status === 'failed' ? 'Ошибка' : row.status === 'queued' ? 'В очереди' : row.status === 'sending' ? 'Отправляется' : row.status === 'unknown' ? 'Требует проверки' : row.status === 'cancelled' ? 'Отменено' : row.status}</td></tr>)}</tbody></table></div> : <p>Отправок пока нет.</p>}
  </article>
}
