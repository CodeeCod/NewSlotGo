import { useEffect, useState, type FormEvent } from 'react'
import { Plug, ShieldCheck } from 'lucide-react'
import { API_BASE } from './lib/queryClient'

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

export function GreenSmsAdminPanel({ token }: { token: string }) {
  const [config, setConfig] = useState<any>(null)
  const [messages, setMessages] = useState<any[]>([])
  const [apiToken, setApiToken] = useState('')
  const [sender, setSender] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  async function load() {
    const [value, history] = await Promise.all([request('admin/greensms', token), request('admin/greensms/messages', token)])
    setMessages(history.rows || []); setConfig(value); setSender(value.sender || ''); setEnabled(!!value.enabled)
  }
  useEffect(() => { load().catch(e => setError(e.message || 'Не удалось загрузить GreenSMS.')) }, [token])
  async function action(kind: 'save' | 'test') {
    setBusy(true); setError(''); setNotice('')
    try {
      if (kind === 'test') {
        const result = await request('admin/greensms/test', token, apiToken ? { token: apiToken } : {})
        setNotice(result.balance === null ? 'Подключение успешно. Баланс не предоставлен API.' : 'Подключение успешно. Баланс: ' + result.balance)
      } else {
        const result = await request('admin/greensms', token, { enabled, sender, ...(apiToken ? { token: apiToken } : {}) })
        setApiToken(''); setConfig(result); setNotice('Настройки общего аккаунта GreenSMS сохранены.')
        await load()
      }
    } catch (e: any) { setError(e.message || 'Не удалось выполнить запрос GreenSMS.') }
    finally { setBusy(false) }
  }
  if (!config) return <div className="mailSettings"><p>{error || 'Загрузка GreenSMS…'}</p></div>
  return <div className="mailSettings">
    <div>
      <h2><Plug/>Общий аккаунт GreenSMS SlotGo</h2>
      <p>Этот аккаунт используется организациями, выбравшими оплату через SlotGo. API Token хранится только на сервере в зашифрованном виде. Доступ организациям выдаётся через SMS-опцию тарифа.</p>
      <label><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/> Разрешить использование общего аккаунта</label>
      <label>API Token GreenSMS<input type="password" autoComplete="new-password" value={apiToken} onChange={e => setApiToken(e.target.value)} placeholder={config.tokenSaved ? 'Токен сохранён — пустое поле оставит его без изменений' : 'Вставьте API Token'}/></label>
      <label>Имя отправителя SMS<input value={sender} maxLength={11} onChange={e => setSender(e.target.value)} placeholder="SlotGo"/></label>
      <button className="border wide" disabled={busy} onClick={() => action('test')}>Проверить подключение и баланс</button>
      <button className="primary wide" disabled={busy} onClick={() => action('save')}>{busy ? 'Выполняется…' : 'Сохранить настройки'}</button>
      {config.tokenSaved && <p><ShieldCheck/> API Token сохранён. Его значение не отображается.</p>}
      <h3>Последние SMS</h3>
      {messages.length ? <div className="tableWrap"><table><thead><tr><th>Время</th><th>Организация</th><th>Получатель</th><th>Событие</th><th>Статус</th></tr></thead><tbody>{messages.map(row => <tr key={row.id}><td>{new Date(row.created_at).toLocaleString('ru-RU')}</td><td>{row.company || 'Организация № ' + row.account} · {row.account_scope === 'platform' ? 'SlotGo' : 'Свой аккаунт'}</td><td>{row.recipient}</td><td>{row.event_type === 'created' ? 'Новая запись' : row.event_type === 'changed' ? 'Изменение записи' : row.event_type === 'cancelled' ? 'Отмена записи' : row.event_type === 'reminder24h' ? 'Напоминание за 24 часа' : row.event_type === 'reminder2h' ? 'Напоминание за 2 часа' : row.event_type}</td><td>{row.status === 'accepted' ? 'Принято GreenSMS' : row.status === 'delivered' ? 'Доставлено' : row.status === 'undelivered' ? 'Не доставлено' : row.status === 'failed' ? 'Ошибка' : row.status === 'queued' ? 'В очереди' : row.status === 'sending' ? 'Отправляется' : row.status === 'unknown' ? 'Требует проверки' : row.status === 'cancelled' ? 'Отменено' : row.status === 'cancelled' ? 'Отменено' : row.status}</td></tr>)}</tbody></table></div> : <p>Отправок пока нет.</p>}
      {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    </div>
    <div>
      <h2>Гибридная модель</h2>
      <p>Организации могут использовать общий аккаунт SlotGo или подключить собственный GreenSMS. Отключение общего аккаунта не переводит организации на чужой источник оплаты.</p>
      <p>Проверка подключения обращается к GreenSMS API и не отправляет SMS клиентам.</p>
    </div>
  </div>
}

export function GreenSmsSettings({ token }: { token: string }) {
  const [settings, setSettings] = useState<any>(null)
  const [messages, setMessages] = useState<any[]>([])
  const [apiToken, setApiToken] = useState('')
  const [mode, setMode] = useState<'platform' | 'organization' | 'disabled'>('platform')
  const [sender, setSender] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  async function load() {
    const [value, history] = await Promise.all([request('private/greensms', token), request('private/greensms/messages', token)])
    setMessages(history.rows || []); setSettings(value); setMode(value.mode); setSender(value.sender || '')
  }
  useEffect(() => { load().catch(e => setError(e.message || 'Не удалось загрузить настройки GreenSMS.')) }, [token])
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('private/greensms', token, { mode, sender, ...(apiToken ? { token: apiToken } : {}) })
      setApiToken(''); setSettings((old: any) => ({ ...old, ...result }))
      setNotice('Настройки GreenSMS сохранены.'); await load()
    } catch (e: any) { setError(e.message || 'Не удалось сохранить настройки GreenSMS.') }
    finally { setBusy(false) }
  }
  async function test() {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('private/greensms/test', token, {})
      setNotice(result.balance === null ? 'Подключение успешно.' : 'Подключение успешно. Баланс: ' + result.balance)
    } catch (e: any) { setError(e.message || 'Не удалось проверить GreenSMS.') }
    finally { setBusy(false) }
  }
  if (!settings) return <article className="settingsCard"><h2>GreenSMS</h2><p>{error || 'Загрузка настроек…'}</p></article>
  return <article className="settingsCard">
    <div className="settingsHeading"><Plug/><div><h2>SMS через GreenSMS</h2><p>Выберите, чей аккаунт будет использоваться для будущих сообщений. SlotGo не переключает плательщика автоматически.</p></div></div>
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
      <button className="primary" disabled={busy || (mode !== 'disabled' && !settings.planAvailable) || (mode === 'platform' && !settings.platformAvailable)}>{busy ? 'Сохранение…' : 'Сохранить настройки'}</button>
      <button type="button" className="border" disabled={busy || mode === 'disabled' || !settings.planAvailable} onClick={test}>Проверить подключение</button>
    </form>
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    <h3>Последние SMS организации</h3>
    {messages.length ? <div className="tableWrap"><table><thead><tr><th>Время</th><th>Получатель</th><th>Событие</th><th>Статус</th></tr></thead><tbody>{messages.map(row => <tr key={row.id}><td>{new Date(row.created_at).toLocaleString('ru-RU')}</td><td>{row.recipient}</td><td>{row.event_type === 'created' ? 'Новая запись' : row.event_type === 'changed' ? 'Изменение записи' : row.event_type === 'cancelled' ? 'Отмена записи' : row.event_type === 'reminder24h' ? 'Напоминание за 24 часа' : row.event_type === 'reminder2h' ? 'Напоминание за 2 часа' : row.event_type}</td><td>{row.status === 'accepted' ? 'Принято GreenSMS' : row.status === 'delivered' ? 'Доставлено' : row.status === 'undelivered' ? 'Не доставлено' : row.status === 'failed' ? 'Ошибка' : row.status === 'queued' ? 'В очереди' : row.status === 'sending' ? 'Отправляется' : row.status === 'unknown' ? 'Требует проверки' : row.status === 'cancelled' ? 'Отменено' : row.status}</td></tr>)}</tbody></table></div> : <p>Отправок пока нет.</p>}
  </article>
}
