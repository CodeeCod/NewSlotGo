import { useEffect, useState, type FormEvent } from 'react'
import { API_BASE } from './lib/queryClient'

const smsTrafficStatusLabels: Record<string, string> = {
  queued: 'В очереди', sending: 'Отправляется', accepted: 'Принято провайдером',
  delivered: 'Доставлено', undelivered: 'Не доставлено', failed: 'Ошибка отправки', unknown: 'Проверяем статус',
}

async function call(path: string, token: string, method = 'GET', body?: unknown) {
  const response = await fetch(API_BASE + '/api/' + path, {
    method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), 'X-Slot': token },
    body: body ? JSON.stringify(body) : undefined,
  })
  const raw = await response.text()
  let value: any = {}
  try { value = raw ? JSON.parse(raw) : {} } catch {}
  if (!response.ok) throw new Error(typeof value.error === 'string' ? value.error : value.error?.message || value.message || raw || 'Не удалось выполнить запрос.')
  return value
}

export function SmsTrafficAdminPanel({ token }: { token: string }) {
  const [settings, setSettings] = useState<any>(null)
  const [apiKey, setApiKey] = useState('')
  const [callbackSecret, setCallbackSecret] = useState('')
  const [sender, setSender] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [moduleEnabled, setModuleEnabled] = useState(true)
  const [moduleBusy, setModuleBusy] = useState(false)
  const [balance, setBalance] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [summary, setSummary] = useState<any>(null)
  const [analytics, setAnalytics] = useState<any>(null)
  const [reliability, setReliability] = useState<any>(null)
  const [messages, setMessages] = useState<any[]>([])
  const [days, setDays] = useState<7 | 30 | 90>(30)
  const [activeSection, setActiveSection] = useState<'overview'|'sms'|'analytics'|'history'|'reliability'|'settings'>('overview')
  const [serviceTab, setServiceTab] = useState<'overview'|'operations'|'history'|'settings'>('overview')
  const [filterStatus, setFilterStatus] = useState('')
  const [filterScope, setFilterScope] = useState('')
  const [search, setSearch] = useState('')
  const [testPhone, setTestPhone] = useState('')
  const [testMessage, setTestMessage] = useState('Проверка связи SlotGo. Это тестовое SMS.')

  async function load() {
    const [value, module, stats, analyticsValue, health, history] = await Promise.all([
      call('admin/smstraffic/settings', token),
      call('admin/smstraffic/module', token),
      call('admin/smstraffic/summary?days=' + days, token),
      call('admin/smstraffic/analytics?days=' + days, token),
      call('admin/smstraffic/reliability', token),
      call('admin/smstraffic/messages?limit=500', token),
    ])
    setSettings(value); setEnabled(!!value.enabled); setModuleEnabled(!!module.enabled)
    setSender(value.sender || ''); setSummary(stats); setAnalytics(analyticsValue)
    setReliability(health); setMessages(history.rows || [])
  }
  useEffect(() => { load().catch(e => setError(e.message || 'Не удалось загрузить SMS Traffic.')) }, [token, days])

  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(''); setNotice('')
    try {
      const value = await call('admin/smstraffic/settings', token, 'PUT', { enabled, sender, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}), ...(callbackSecret.trim() ? { callbackSecret: callbackSecret.trim() } : {}) })
      setSettings(value); setApiKey(''); setCallbackSecret('')
      setNotice('Настройки общего аккаунта SlotGo сохранены. Глобальное состояние модуля управляется отдельно.')
      await load()
    } catch (e: any) { setError(e.message || 'Не удалось сохранить настройки.') }
    finally { setBusy(false) }
  }
  async function saveCallbackSecret() {
    if (callbackSecret.trim().length < 32) { setError('Секрет callback должен содержать не менее 32 символов.'); return }
    setBusy(true); setError(''); setNotice('')
    try {
      const value = await call('admin/smstraffic/settings', token, 'PUT', {
        enabled, sender, callbackSecret: callbackSecret.trim(),
      })
      setSettings((current: any) => ({ ...current, ...value }))
      setCallbackSecret('')
      setNotice('Секрет callback сохранён в зашифрованном виде. Передайте защищённый URL поддержке SMS Traffic.')
      await load()
    } catch (e: any) { setError(e.message || 'Не удалось сохранить секрет callback.') }
    finally { setBusy(false) }
  }
  async function saveModuleEnabled(next: boolean) {
    if (!next && !window.confirm('Полностью отключить SMS Traffic для всех аккаунтов? Очередь и настройки сохранятся, callback продолжит принимать статусы.')) return
    setModuleBusy(true); setError(''); setNotice('')
    try {
      const value = await call('admin/smstraffic/module', token, 'PUT', { enabled: next })
      setModuleEnabled(!!value.enabled)
      setNotice(next ? 'Модуль SMS Traffic включён для всех аккаунтов.' : 'Модуль SMS Traffic отключён. Настройки, ключи, очередь и callback сохранены. GreenSMS продолжает работать независимо.')
      await load()
    } catch (e: any) { setError(e.message || 'Не удалось изменить состояние модуля.') }
    finally { setModuleBusy(false) }
  }
  async function refreshBalance() {
    setBusy(true); setError('')
    try {
      setBalance(await call('admin/smstraffic/account-info', token))
      setNotice('Баланс общего аккаунта обновлён.')
    } catch (e: any) { setError(e.message || 'Не удалось получить баланс.') }
    finally { setBusy(false) }
  }
  async function sendTest() {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await call('admin/smstraffic/test-send', token, 'POST', { phone: testPhone, message: testMessage })
      setNotice('Тестовое SMS принято провайдером. Запись № ' + result.id + ', ID SMS Traffic: ' + result.providerMessageId + '. Доставка будет подтверждена отдельно.')
      await load()
      setActiveSection('history')
    } catch (e: any) { setError(e.message || 'Не удалось отправить тестовое SMS.') }
    finally { setBusy(false) }
  }
  const filteredMessages = messages.filter(row =>
    (!filterStatus || row.status === filterStatus) &&
    (!filterScope || row.scope === filterScope) &&
    (!search.trim() || [row.recipient,row.providerMessageId,row.message,row.error,String(row.account)].some(value => String(value || '').toLowerCase().includes(search.trim().toLowerCase())))
  )
  const statusCount = (status: string) => Number(reliability?.counts?.find((row: any) => row.status === status)?.count || 0)
  const servicePage = activeSection === 'sms'
  const isConfigured = !!settings?.configured
  const callbackBaseUrl = typeof window !== 'undefined' ? window.location.origin + '/api/smstraffic/webhook' : '/api/smstraffic/webhook'
  const callbackUrl = settings?.callbackToken ? callbackBaseUrl + '?token=' + encodeURIComponent(settings.callbackToken) : callbackBaseUrl

  if (!settings) return <div className="mailSettings"><p>{error || 'Загрузка SMS Traffic…'}</p></div>
  return <div className="mailSettings greenSmsAdminLayout" data-testid="smstraffic-admin-panel">
    {!moduleEnabled && <div className="greenSmsSection" role="alert"><strong>SMS Traffic полностью отключён.</strong><p>Новые отправки и polling приостановлены. Очередь, настройки и ключи сохранены; callback остаётся доступен для статусов уже отправленных SMS.</p></div>}
    <div className="greenSmsAdminMain">
      <header className="greenSmsAdminHeader">
        <div><h2>SMS Traffic</h2><p>Управление SMS, балансом, расходами, доставкой и настройками интеграции.</p></div>
        <span className={enabled && moduleEnabled ? 'greenSmsStatus isOn' : 'greenSmsStatus'}>{!moduleEnabled ? 'Модуль отключён' : enabled ? 'Общий аккаунт включён' : 'Общий аккаунт отключён'}</span>
      </header>

      <section className="greenSmsBalance" id="smstraffic-overview" aria-label="Баланс SMS Traffic" hidden={activeSection !== 'overview'}>
        <div><small>Баланс общего аккаунта SlotGo</small><strong>{balance?.balance == null ? 'Не проверен' : String(balance.balance) + (balance.currency ? ' ' + balance.currency : '')}</strong><span>{balance?.checkedAt ? 'Проверен ' + new Date(balance.checkedAt).toLocaleString('ru-RU') : 'Проверьте подключение для получения актуального баланса'}</span></div>
        <button type="button" className="border" disabled={busy || !moduleEnabled || !isConfigured} onClick={refreshBalance}>Проверить баланс</button>
      </section>

      <nav className="greenSmsSectionNav" aria-label="Главная навигация SMS Traffic" data-testid="smstraffic-main-navigation">
        <button type="button" aria-pressed={activeSection === 'overview'} onClick={() => setActiveSection('overview')}>Обзор</button>
        <button type="button" aria-pressed={servicePage} onClick={() => { setActiveSection('sms'); setServiceTab('overview') }}>Сервисы</button>
        <button type="button" aria-pressed={activeSection === 'analytics'} onClick={() => setActiveSection('analytics')}>Расходы</button>
        <button type="button" aria-pressed={activeSection === 'history'} onClick={() => setActiveSection('history')}>Журнал</button>
        <button type="button" aria-pressed={activeSection === 'reliability'} onClick={() => setActiveSection('reliability')}>Надёжность доставки</button>
        <button type="button" aria-pressed={activeSection === 'settings'} onClick={() => setActiveSection('settings')}>Настройки</button>
      </nav>

      <div className="greenSmsServiceNav" role="group" aria-label="Сервисы SMS Traffic" data-testid="smstraffic-service-navigation">
        <span className="greenSmsServiceNavLabel">Сервисы</span>
        <button type="button" aria-pressed={servicePage} onClick={() => { setActiveSection('sms'); setServiceTab('overview') }}>SMS</button>
      </div>

      {activeSection !== 'overview' && <div className="greenSmsServicePageHeader">
        <h2>{activeSection === 'sms' ? 'SMS' : activeSection === 'analytics' ? 'Расходы и статистика' : activeSection === 'history' ? 'Журнал SMS' : activeSection === 'reliability' ? 'Надёжность доставки' : 'Настройки интеграции'}</h2>
        <p>{activeSection === 'sms' ? 'Тестовая отправка SMS, операции, история и настройки сервиса.' : activeSection === 'analytics' ? 'Количество операций, статусы доставки и распределение по источникам.' : activeSection === 'history' ? 'Общая история операций общего аккаунта и аккаунтов организаций.' : activeSection === 'reliability' ? 'Контроль очереди, неопределённых результатов и сообщений, ожидающих подтверждения.' : 'Глобальный модуль, общий аккаунт, API Key и callback статусов.'}</p>
      </div>}

      {servicePage && <nav className="greenSmsServiceTabs" aria-label="Разделы SMS Traffic" data-testid="smstraffic-service-tabs">
        {(['overview','operations','history','settings'] as const).map(tab => <button key={tab} type="button" aria-pressed={serviceTab === tab} onClick={() => setServiceTab(tab)}>{tab === 'overview' ? 'Обзор' : tab === 'operations' ? 'Операции' : tab === 'history' ? 'История' : 'Настройки'}</button>)}
      </nav>}

      {servicePage && serviceTab === 'overview' && <section className="greenSmsServiceOverview" data-testid="smstraffic-service-overview">
        <div className="greenSmsMetricGrid">
          <p><strong>{summary?.total ?? '—'}</strong><span>Сообщений за {days} дней</span></p>
          <p><strong>{statusCount('delivered')}</strong><span>Доставлено всего</span></p>
          <p><strong>{statusCount('unknown')}</strong><span>Требуют проверки</span></p>
        </div>
        <p>SMS Traffic поддерживает только SMS-канал. Состояния Viber, WhatsApp, звонков и HLR не отображаются как доступные функции провайдера.</p>
      </section>}

      {servicePage && serviceTab === 'operations' && <section className="greenSmsSection" data-testid="smstraffic-admin-operations">
        <h3>Платная тестовая отправка SMS</h3>
        <p>Сообщение будет отправлено с общего аккаунта SlotGo и оплачено с его баланса. Перед отправкой проверьте номер получателя.</p>
        <label>Номер получателя<input type="tel" inputMode="tel" autoComplete="tel" value={testPhone} onChange={e => setTestPhone(e.target.value)} placeholder="+7 999 000-00-00" maxLength={22}/></label>
        <label>Текст сообщения<textarea rows={4} maxLength={400} value={testMessage} onChange={e => setTestMessage(e.target.value)}/></label>
        <button type="button" className="primary wide" disabled={busy || !moduleEnabled || !enabled || !isConfigured || !testPhone.trim() || !testMessage.trim()} onClick={sendTest}>{busy ? 'Отправка…' : 'Отправить тестовое SMS'}</button>
      </section>}

      {servicePage && serviceTab === 'history' && <section className="greenSmsSection" data-testid="smstraffic-service-history">
        <h3>История SMS</h3>
        <p>Последние операции общего аккаунта и организаций. Полный список доступен во вкладке «Журнал».</p>
        <div className="tableWrap"><table><thead><tr><th>Дата</th><th>Организация</th><th>Получатель</th><th>Статус</th><th>Доставка</th></tr></thead><tbody>
          {messages.slice(0,100).map(row => <tr key={row.id}><td>{new Date(row.createdAt).toLocaleString('ru-RU')}</td><td>{row.account === 0 ? 'SlotGo' : 'Организация № ' + row.account} · {row.scope === 'platform' ? 'Общий аккаунт' : 'Свой аккаунт'}</td><td>{row.recipient}</td><td>{smsTrafficStatusLabels[row.status] || row.status}</td><td>{row.deliveredAt ? new Date(row.deliveredAt).toLocaleString('ru-RU') : '—'}</td></tr>)}
        </tbody></table></div>
        {!messages.length && <p>Отправок пока нет.</p>}
      </section>}

      {servicePage && serviceTab === 'settings' && <section className="greenSmsServiceSettings" data-testid="smstraffic-service-settings">
        <h3>Настройки SMS</h3>
        <p>Параметры общего аккаунта и глобальное состояние модуля находятся во вкладке «Настройки».</p>
        <p>Имя отправителя: <strong>{sender || 'Не задано'}</strong></p>
        <p>Общий аккаунт: <strong>{enabled ? 'Включён' : 'Отключён'}</strong></p>
        <button type="button" className="border" onClick={() => setActiveSection('settings')}>Перейти к настройкам интеграции</button>
      </section>}

      <section className="greenSmsQuickStatus" aria-label="Состояние SMS Traffic" hidden={activeSection !== 'overview'}>
        <div><b>Модуль</b><span className={moduleEnabled ? 'isAvailable' : 'isUnavailable'}>{moduleEnabled ? 'Включён' : 'Отключён'}</span></div>
        <div><b>Общий аккаунт</b><span className={enabled ? 'isAvailable' : 'isUnavailable'}>{enabled ? 'Включён' : 'Отключён'}</span></div>
        <div><b>API Key</b><span className={isConfigured ? 'isAvailable' : 'isUnavailable'}>{isConfigured ? 'Сохранён' : 'Не настроен'}</span></div>
        <div><b>В очереди</b><span>{statusCount('queued')}</span></div>
        <div><b>Ожидают статуса</b><span>{statusCount('accepted')}</span></div>
        <div><b>Ошибки</b><span className="isUnavailable">{statusCount('failed') + statusCount('undelivered')}</span></div>
      </section>

      <section id="smstraffic-analytics" className="greenSmsSection" hidden={activeSection !== 'analytics'} data-testid="smstraffic-analytics">
        <h3>Операционная статистика</h3>
        <p>SMS Traffic не возвращает в используемом API достоверную стоимость каждой операции. Поэтому SlotGo показывает количество операций и статусы, но не рассчитывает денежные расходы по тарифам или предположительным ценам.</p>
        <div className="greenSmsAnalytics">
          <label>Период<select value={days} onChange={e => setDays(Number(e.target.value) as 7|30|90)}><option value={7}>7 дней</option><option value={30}>30 дней</option><option value={90}>90 дней</option></select></label>
          <div className="greenSmsMetricGrid">
            <p><strong>{summary?.total ?? '—'}</strong><span>Всего операций</span></p>
            <p><strong>{analytics?.statusRows?.find((r:any)=>r.status==='delivered')?.count ?? 0}</strong><span>Доставлено</span></p>
            <p><strong>{analytics?.statusRows?.filter((r:any)=>['failed','undelivered'].includes(r.status)).reduce((n:number,r:any)=>n+Number(r.count),0) ?? 0}</strong><span>Не доставлено / ошибки</span></p>
            <p><strong>{analytics?.statusRows?.find((r:any)=>r.status==='unknown')?.count ?? 0}</strong><span>Неопределённый результат</span></p>
          </div>
          <h4>Операции по дням</h4>
          {analytics?.daily?.length ? <div className="tableWrap"><table><thead><tr><th>Дата</th><th>Всего</th><th>Доставлено</th><th>Не доставлено</th><th>Ошибки</th><th>Ожидают</th></tr></thead><tbody>{analytics.daily.map((row:any)=><tr key={row.day}><td>{row.day}</td><td>{row.total}</td><td>{row.delivered}</td><td>{row.undelivered}</td><td>{row.failed}</td><td>{row.pending}</td></tr>)}</tbody></table></div> : <p>За выбранный период операций нет.</p>}
          <h4>По источнику оплаты</h4>
          {analytics?.byScope?.length ? <div className="tableWrap"><table><thead><tr><th>Источник</th><th>Всего</th><th>Доставлено</th><th>Ошибки</th><th>Неопределённо</th></tr></thead><tbody>{analytics.byScope.map((row:any)=><tr key={row.scope}><td>{row.scope==='platform'?'Общий аккаунт SlotGo':'Аккаунт организации'}</td><td>{row.total}</td><td>{row.delivered}</td><td>{row.failed}</td><td>{row.unknown}</td></tr>)}</tbody></table></div> : <p>Нет данных по источникам.</p>}
        </div>
      </section>

      <section id="smstraffic-history" className="greenSmsSection" hidden={activeSection !== 'history'} data-testid="smstraffic-history">
        <h3>Общий журнал SMS Traffic</h3>
        <div className="greenSmsAnalytics">
          <div className="greenSmsFilterRow">
            <label>Поиск<input value={search} onChange={e => setSearch(e.target.value)} placeholder="Телефон, ID, организация, текст ошибки"/></label>
            <label>Статус<select value={filterStatus} onChange={e => setFilterStatus(e.target.value)}><option value="">Все статусы</option>{Object.entries(smsTrafficStatusLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
            <label>Источник<select value={filterScope} onChange={e => setFilterScope(e.target.value)}><option value="">Все аккаунты</option><option value="platform">Общий SlotGo</option><option value="organization">Аккаунты организаций</option></select></label>
          </div>
          <p>Показано операций: {filteredMessages.length} из {messages.length} (последние 500).</p>
          {filteredMessages.length ? <div className="tableWrap"><table><thead><tr><th>Время</th><th>Организация</th><th>Получатель</th><th>Событие</th><th>Статус</th><th>ID провайдера</th><th>Доставка</th><th>Ошибка</th></tr></thead><tbody>
            {filteredMessages.map(row=><tr key={row.id}><td>{new Date(row.createdAt).toLocaleString('ru-RU')}</td><td>{row.account===0?'Платформенный тест':'№ '+row.account} · {row.scope==='platform'?'SlotGo':'Свой аккаунт'}</td><td>{row.recipient}</td><td>{row.eventType}</td><td>{smsTrafficStatusLabels[row.status]||row.status}</td><td>{row.providerMessageId||'—'}</td><td>{row.deliveredAt?new Date(row.deliveredAt).toLocaleString('ru-RU'):'—'}</td><td>{row.error||'—'}</td></tr>)}
          </tbody></table></div> : <p>По выбранным условиям операций нет.</p>}
        </div>
      </section>

      <section id="smstraffic-reliability" className="greenSmsSection" hidden={activeSection !== 'reliability'} data-testid="smstraffic-reliability">
        <h3>Контроль надёжности доставки</h3>
        <p>Показатели очереди и обработки статусов. Раздел только диагностирует состояние и не запускает повторную отправку SMS с неопределённым результатом.</p>
        <div className="greenSmsMetricGrid">
          <p><strong>{statusCount('queued')}</strong><span>Ожидают отправки</span></p>
          <p><strong>{statusCount('sending')}</strong><span>Отправляются</span></p>
          <p><strong>{statusCount('accepted')}</strong><span>Приняты, ожидают доставки</span></p>
          <p><strong>{statusCount('unknown')}</strong><span>Неизвестный результат</span></p>
          <p><strong>{reliability?.staleSending ?? '—'}</strong><span>Зависшие отправки (старше 2 минут)</span></p>
          <p><strong>{reliability?.staleAccepted ?? '—'}</strong><span>Долго без статуса (старше 10 минут)</span></p>
          <p><strong>{reliability?.retrying ?? '—'}</strong><span>Ожидают Retry-After</span></p>
          <p><strong>{reliability?.oldestQueuedAt ? new Date(reliability.oldestQueuedAt).toLocaleString('ru-RU') : '—'}</strong><span>Самая старая задача в очереди</span></p>
        </div>
        <h4>Состояния операций</h4>
        {reliability?.counts?.length ? <div className="tableWrap"><table><thead><tr><th>Статус</th><th>Количество</th></tr></thead><tbody>{reliability.counts.map((row:any)=><tr key={row.status}><td>{smsTrafficStatusLabels[row.status]||row.status}</td><td>{row.count}</td></tr>)}</tbody></table></div> : <p>Операций пока нет.</p>}
        <p className="muted">Последняя проверка: {reliability?.checkedAt ? new Date(reliability.checkedAt).toLocaleString('ru-RU') : '—'}. Статусы обновляются callback и фоновым polling.</p>
        <button type="button" className="border" disabled={busy} onClick={() => load().catch(e=>setError(e.message))}>Обновить диагностику</button>
      </section>

      <div hidden={activeSection !== 'settings'} id="smstraffic-settings">
        <section className="greenSmsSection" data-testid="smstraffic-global-toggle">
          <h3>Глобальное управление модулем</h3>
          <p>Полное отключение интеграции SMS Traffic блокирует отправку и polling через все аккаунты SMS Traffic, включая собственные аккаунты организаций. Ключи, настройки, очередь и история сохраняются. Callback продолжает принимать статусы уже отправленных SMS. Интеграция GreenSMS управляется отдельно и этой настройкой не затрагивается.</p>
          <label><input type="checkbox" checked={moduleEnabled} disabled={moduleBusy} onChange={e => void saveModuleEnabled(e.target.checked)}/> Модуль SMS Traffic включён</label>
          {!moduleEnabled && <p role="alert">SMS Traffic глобально отключён. Очередь сохранена и возобновится после включения; входящие callback продолжают обновлять статусы.</p>}
        </section>
        <section className="greenSmsSection">
          <h3>Общий аккаунт SlotGo</h3>
          <p>Этот переключатель управляет доступностью общего аккаунта SMS Traffic для всех организаций. При отключении системная опция «SMS через SMS Traffic» автоматически исчезает из тарифов; сохранённые назначения тарифов, настройки, токены и история отправок не удаляются. Владельцы могут продолжать использовать собственные аккаунты GreenSMS независимо от этой настройки.</p>
          <form onSubmit={save}>
            <label><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/> Глобально включить общий аккаунт SMS Traffic</label>
            <label>API Key<input type="password" autoComplete="new-password" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder={settings?.configured ? 'Ключ сохранён; оставьте пустым без изменений' : 'login/secret'} maxLength={200}/></label>
            <label>Имя отправителя<input value={sender} onChange={e => setSender(e.target.value)} maxLength={11} placeholder="SlotGo"/></label>
            <button className="primary" disabled={busy}>{busy ? 'Сохранение…' : 'Сохранить настройки общего аккаунта'}</button>
          </form>
          <p>{settings?.configured ? 'API Key сохранён и зашифрован. Значение ключа не отображается.' : 'API Key ещё не настроен.'}</p>
          <button type="button" className="border" disabled={busy || !settings?.configured || !moduleEnabled} onClick={refreshBalance}>Проверить подключение и баланс</button>
          {balance && <p role="status">Баланс SMS Traffic: <strong>{balance.balance} {balance.currency}</strong> · проверено {new Date(balance.checkedAt || Date.now()).toLocaleString('ru-RU')}</p>}
        </section>
        <section className="greenSmsSection" data-testid="smstraffic-webhook-settings">
          <h3>Webhook статусов доставки</h3>
          <p>Задайте секрет непосредственно здесь. SlotGo сохранит его в базе в зашифрованном виде. Секрет должен содержать не менее 32 символов.</p>
          <label>Секрет callback<input type="password" autoComplete="new-password" value={callbackSecret} onChange={e=>setCallbackSecret(e.target.value)} placeholder={settings?.callbackConfigured ? 'Секрет сохранён; оставьте пустым без изменений' : 'Не менее 32 символов'} minLength={32} maxLength={256}/></label>
          <button type="button" className="primary" disabled={busy || callbackSecret.trim().length < 32} onClick={saveCallbackSecret}>{busy ? 'Сохранение…' : 'Сохранить секрет callback'}</button>
          <button type="button" className="border" disabled={busy || (!settings?.callbackConfigured && callbackSecret.trim().length < 32)} onClick={() => navigator.clipboard.writeText(callbackUrl).then(()=>setNotice('Защищённый URL callback скопирован. Передавайте его только поддержке SMS Traffic по приватному каналу.')).catch(()=>setError('Не удалось скопировать URL.'))}>Скопировать защищённый URL callback</button>
          {settings?.callbackConfigured && <label>URL callback для SMS Traffic<input readOnly value={callbackUrl} onFocus={e=>e.currentTarget.select()}/></label>}
          <p>Передайте защищённый URL поддержке SMS Traffic по согласованному приватному каналу. Не публикуйте URL с токеном в задачах, логах или публичных сообщениях. При смене секрета старый URL перестанет работать.</p>
          <p>Callback обрабатывает подтверждённые статусы уже отправленных SMS. Если callback недоступен, SlotGo использует резервный polling. После включения callback провайдером отправьте тестовое SMS и проверьте изменение статуса в журнале.</p>
        </section>
        <section className="greenSmsSection" data-testid="smstraffic-tariff-option-info">
          <h3>Системная опция тарифов</h3>
          <p>«SMS через SMS Traffic» — защищённая системная опция: её нельзя удалить вручную. Её отображение в тарифах автоматически зависит от переключателя общего аккаунта выше. После повторного включения общий аккаунт снова станет доступен согласно сохранённым назначениям тарифов.</p>
        </section>
      </div>

      {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    </div>
  </div>
}

export function SmsTrafficOwnerSettings({ token }: { token: string }) {
  const [settings, setSettings] = useState<any>(null)
  const [mode, setMode] = useState<'platform' | 'organization' | 'disabled'>('platform')
  const [providerId, setProviderId] = useState('greensms')
  const [apiKey, setApiKey] = useState('')
  const [sender, setSender] = useState('')
  const [phone, setPhone] = useState('')
  const [message, setMessage] = useState('Тестовое SMS от SlotGo')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [history, setHistory] = useState<any[]>([])
  async function load() {
    const [value, provider, rows] = await Promise.all([call('private/smstraffic/settings', token), call('private/sms/provider', token).catch(() => ({ override: null })), call('private/smstraffic/history', token)])
    setSettings(value); setMode(value.mode); setSender(value.sender || ''); setProviderId(provider.override || 'platform'); setHistory(rows.rows || [])
  }
  useEffect(() => { load().catch(e => setError(e.message)) }, [token])
  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(''); setNotice('')
    try {
      const value = await call('private/smstraffic/settings', token, 'PUT', { mode, sender, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) })
      await call('private/sms/provider', token, 'PUT', { providerId: providerId === 'platform' ? null : providerId })
      setSettings((old: any) => ({ ...old, ...value, mode, sender, configured: value.configured || old?.configured }))
      setApiKey('')
      setNotice('Настройки SMS Traffic сохранены.')
    } catch (e: any) { setError(e.message || 'Не удалось сохранить настройки.') }
    finally { setBusy(false) }
  }
  async function test() {
    setBusy(true); setError(''); setNotice('')
    try {
      const value = await call('private/smstraffic/test', token, 'POST', { phone, message })
      setNotice('Тестовое SMS принято провайдером. ID: ' + value.providerMessageId + '. Фактическая доставка будет подтверждена отдельно.')
      const rows = await call('private/smstraffic/history', token)
      setHistory(rows.rows || [])
    } catch (e: any) { setError(e.message || 'Не удалось отправить тестовое SMS.') }
    finally { setBusy(false) }
  }
  return <article className="settingsCard" data-testid="smstraffic-owner-settings">
    <div className="settingsHeading"><div><h2>SMS через SMS Traffic</h2><p>Можно использовать общий аккаунт SlotGo или подключить собственный аккаунт SMS Traffic.</p></div></div>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {settings && <form onSubmit={save}>
      <label>Основной SMS-провайдер
        <select value={providerId} onChange={e => setProviderId(e.target.value)}>
          <option value="platform">Системный выбор SlotGo</option>
          <option value="greensms">GreenSMS</option>
          <option value="smstraffic">SMS Traffic</option>
        </select>
      </label>
      <label>Источник SMS
        <select value={mode} onChange={e => setMode(e.target.value as any)}>
          <option value="platform" disabled={!settings.platformEntitled}>Общий аккаунт SlotGo{settings.platformEntitled ? '' : ' — не входит в тариф'}</option>
          <option value="organization">Мой аккаунт SMS Traffic</option>
          <option value="disabled">Не использовать SMS Traffic</option>
        </select>
      </label>
      {mode === 'organization' && <>
        <label>API Key<input type="password" autoComplete="new-password" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder={settings.configured ? 'Ключ сохранён; оставьте пустым без изменений' : 'login/secret'} maxLength={200}/></label>
        <label>Имя отправителя<input value={sender} onChange={e => setSender(e.target.value)} maxLength={11} placeholder="SlotGo"/></label>
        <p>{settings.configured ? 'Собственный API Key сохранён в зашифрованном виде.' : 'Для собственного аккаунта требуется API Key.'}</p>
      </>}
      <button className="primary" disabled={busy}>{busy ? 'Сохранение…' : 'Сохранить настройки SMS Traffic'}</button>
    </form>}
    {settings?.mode === 'platform' && !settings.platformAvailable && <p role="status">Общий аккаунт SMS Traffic недоступен или опция не включена в тариф. Собственный аккаунт можно подключить независимо.</p>}
    {settings?.effectiveAvailable && <div className="greenSmsTest">
      <h3>Тестовое SMS</h3>
      <p>Отправка платная. Используется выбранный источник SMS Traffic.</p>
      <label>Номер получателя<input type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+7 999 000-00-00" maxLength={22}/></label>
      <label>Текст сообщения<input value={message} onChange={e => setMessage(e.target.value)} maxLength={400}/></label>
      <button type="button" className="border" disabled={busy || !phone.trim() || !message.trim()} onClick={test}>{busy ? 'Отправка…' : 'Отправить тестовое SMS'}</button>
    </div>}
    <section className="greenSmsAnalytics" data-testid="smstraffic-history">
      <h3>История SMS Traffic</h3>
      {!history.length ? <p>Сообщений пока нет.</p> : <div className="tableWrap"><table><thead><tr><th>Дата</th><th>Получатель</th><th>ID провайдера</th><th>Статус</th><th>Время доставки</th><th>Причина</th></tr></thead><tbody>{history.map(row => <tr key={row.id}><td>{new Date(row.createdAt).toLocaleString('ru-RU')}</td><td>{row.recipient}</td><td>{row.providerMessageId || '—'}</td><td>{smsTrafficStatusLabels[row.status] || row.status}</td><td>{row.deliveredAt ? new Date(row.deliveredAt).toLocaleString('ru-RU') : '—'}</td><td>{row.error || '—'}</td></tr>)}</tbody></table></div>}
    </section>
  </article>
}
