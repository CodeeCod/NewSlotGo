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
  const [sender, setSender] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [moduleEnabled, setModuleEnabled] = useState(true)
  const [moduleBusy, setModuleBusy] = useState(false)
  const [balance, setBalance] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [summary, setSummary] = useState<any>(null)
  async function load() {
    const [value, module, stats] = await Promise.all([call('admin/smstraffic/settings', token), call('admin/smstraffic/module', token), call('admin/smstraffic/summary', token)])
    setSettings(value); setEnabled(!!value.enabled); setModuleEnabled(!!module.enabled); setSender(value.sender || ''); setSummary(stats)
  }
  useEffect(() => { load().catch(e => setError(e.message)) }, [token])
  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(''); setNotice('')
    try {
      const value = await call('admin/smstraffic/settings', token, 'PUT', { enabled, sender, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) })
      setSettings(value); setApiKey('')
      setNotice('Настройки общего аккаунта SlotGo сохранены. Глобальное состояние модуля управляется отдельным переключателем.')
    } catch (e: any) { setError(e.message || 'Не удалось сохранить настройки.') }
    finally { setBusy(false) }
  }
  async function saveModuleEnabled(next: boolean) {
    setModuleBusy(true); setError(''); setNotice('')
    try {
      const value = await call('admin/smstraffic/module', token, 'PUT', { enabled: next })
      setModuleEnabled(!!value.enabled)
      setNotice(next ? 'Модуль SMS Traffic включён для всех аккаунтов.' : 'Модуль SMS Traffic глобально отключён. Отправка через все аккаунты заблокирована; настройки и ключи сохранены.')
    } catch (e: any) { setError(e.message || 'Не удалось изменить состояние модуля.') }
    finally { setModuleBusy(false) }
  }
  async function refreshBalance() {
    setBusy(true); setError('')
    try { setBalance(await call('admin/smstraffic/account-info', token)) }
    catch (e: any) { setError(e.message || 'Не удалось получить баланс.') }
    finally { setBusy(false) }
  }
  return <section className="settingsCard" data-testid="smstraffic-admin-panel">
    <div className="settingsHeading"><div><h2>SMS Traffic · глобальное управление</h2><p>Глобальный выключатель блокирует отправку через все аккаунты, включая собственные аккаунты организаций. Настройки и ключи при этом сохраняются.</p></div></div>
    <section className="greenSmsAnalytics" data-testid="smstraffic-global-switch">
      <h3>Глобальный модуль SMS Traffic</h3>
      <p role="status">{moduleEnabled ? 'Интеграция включена' : 'Интеграция полностью отключена'}</p>
      <button type="button" className={moduleEnabled ? 'danger' : 'primary'} disabled={moduleBusy} onClick={() => saveModuleEnabled(!moduleEnabled)}>
        {moduleBusy ? 'Применение…' : moduleEnabled ? 'Полностью отключить SMS Traffic' : 'Включить SMS Traffic'}
      </button>
      <p className="muted">При отключении новые SMS не отправляются, очередь приостанавливается, платные тестовые отправки блокируются. Callback остаётся доступен для приёма уже отправленных статусов.</p>
    </section>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <form onSubmit={save}>
      <label><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/> Разрешить использование глобального SMS Traffic</label>
      <label>API Key<input type="password" autoComplete="new-password" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder={settings?.configured ? 'Ключ сохранён; оставьте пустым без изменений' : 'login/secret'} maxLength={200}/></label>
      <label>Имя отправителя<input value={sender} onChange={e => setSender(e.target.value)} maxLength={11} placeholder="SlotGo"/></label>
      <button className="primary" disabled={busy}>{busy ? 'Сохранение…' : 'Сохранить настройки'}</button>
    </form>
    <p>{settings?.configured ? 'API Key сохранён и зашифрован.' : 'API Key ещё не настроен.'}</p>
    <button type="button" className="border" disabled={busy || !settings?.configured} onClick={refreshBalance}>Проверить баланс</button>
    {balance && <p role="status">Баланс SMS Traffic: <strong>{balance.balance} {balance.currency}</strong> · проверено {new Date(balance.checkedAt || Date.now()).toLocaleString('ru-RU')}</p>}
    <p className="muted">Тарифная опция «SMS через SMS Traffic» управляется в разделе «Тарифы и опции».</p>
    <section className="greenSmsAnalytics"><h3>Операции за последние 30 дней</h3><p><strong>{summary?.total ?? '—'}</strong> сообщений</p>{summary?.rows?.length ? <div className="tableWrap"><table><thead><tr><th>Статус</th><th>Источник</th><th>Количество</th></tr></thead><tbody>{summary.rows.map((row:any,i:number)=><tr key={i}><td>{row.status}</td><td>{row.scope==='platform'?'Общий SlotGo':'Аккаунт организации'}</td><td>{row.count}</td></tr>)}</tbody></table></div> : <p>Операций пока нет.</p>}</section>
    <p className="muted">Автоматические статусы включаются поддержкой SMS Traffic. Сначала задайте в Amvera секрет <code>SLOTGO_SMSTRAFFIC_WEBHOOK_SECRET</code> (не менее 32 символов), затем передайте поддержке URL <code>/api/smstraffic/webhook?token=***</code> с вашим секретом вместо звёздочек. Без корректного секрета callback отклоняется; резервный polling статусов продолжит работать.</p>
  </section>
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
