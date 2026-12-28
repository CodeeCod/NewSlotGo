import {useEffect,useState} from 'react'
import {CreditCard,RefreshCw,Save,ShieldCheck,Wallet} from 'lucide-react'
import {request} from './Owner'

type Config={enabled:boolean,shopId:string,secretSaved:boolean,mode:'test'|'live',webhookUrl:string,lastEvent:string|null,lastEventAt:number|null}
export function YooKassaAdminPanel({token}:{token:string}){
 const [cfg,setCfg]=useState<Config|null>(null),[shopId,S]=useState(''),[secret,K]=useState(''),[mode,M]=useState<'test'|'live'>('test'),[enabled,E]=useState(false),[payments,P]=useState<any[]>([]),[busy,B]=useState(false),[error,X]=useState(''),[notice,N]=useState('')
 async function load(){const [settings,history]=await Promise.all([request('admin/yookassa',token),request('admin/yookassa/payments?limit=50',token)]);setCfg(settings);S(settings.shopId||'');M(settings.mode||'test');E(!!settings.enabled);P(history.payments||[])}
 useEffect(()=>{let active=true;Promise.all([request('admin/yookassa',token),request('admin/yookassa/payments?limit=50',token)]).then(([settings,history])=>{if(!active)return;setCfg(settings);S(settings.shopId||'');M(settings.mode||'test');E(!!settings.enabled);P(history.payments||[])}).catch(e=>{if(active)X(e.message||'Не удалось загрузить настройки YooKassa.')});return()=>{active=false}},[token])
 async function run(fn:()=>Promise<void>){B(true);X('');N('');try{await fn()}catch(e:any){X(e.message||'Не удалось выполнить запрос.')}finally{B(false)}}
 async function save(){await request('admin/yookassa/save',token,{enabled,shopId,secretKey:secret,mode});K('');await load();N('Настройки YooKassa сохранены.')}
 async function verify(){const result=await request('admin/yookassa/verify',token,{});N(result.message||'Соединение подтверждено.')}
 if(!cfg)return <section className="mailSettings"><p>{error||'Загрузка настроек YooKassa…'}</p></section>
 return <section className="mailSettings">
  <div className="settingsHeading"><CreditCard/><div><h2>Единый магазин YooKassa SlotGo</h2><p>Оплата подписок платформы через пополнение внутреннего баланса организации. Клиентские предоплаты и рекуррентные списания не используются.</p></div></div>
  <label className="switch"><input type="checkbox" checked={enabled} onChange={e=>E(e.target.checked)}/> Включить приём платежей через YooKassa</label>
  <label>Shop ID<input value={shopId} onChange={e=>S(e.target.value)} maxLength={100} autoComplete="off" placeholder="Идентификатор магазина"/></label>
  <label>Secret Key<input type="password" value={secret} onChange={e=>K(e.target.value)} maxLength={500} autoComplete="new-password" placeholder={cfg.secretSaved?'Секрет сохранён — оставьте пустым, чтобы не менять':'Введите Secret Key'}/></label>
  <label>Режим<select value={mode} onChange={e=>M(e.target.value as 'test'|'live')}><option value="test">Тестовый</option><option value="live">Боевой</option></select></label><small>Это учётная метка в панели. Фактическая тестовая или боевая среда определяется типом Secret Key, выданного YooKassa.</small>
  <p>{cfg.secretSaved?'Secret Key сохранён в зашифрованном виде и не возвращается в браузер.':'Secret Key ещё не сохранён.'}</p>
  <div className="row" style={{gap:10,flexWrap:'wrap'}}><button className="primary" disabled={busy} onClick={()=>run(save)}><Save/>Сохранить настройки</button><button className="border" disabled={busy||!cfg.secretSaved||!shopId} onClick={()=>run(verify)}><ShieldCheck/>Проверить соединение</button></div>
  <div className="rateAssign"><b>Webhook URL</b><p>{cfg.webhookUrl||'Укажите SITE_URL для формирования публичного адреса.'}</p><small>В личном кабинете YooKassa откройте «Интеграция → HTTP-уведомления» и укажите этот HTTPS-адрес. Подпишитесь на payment.succeeded, payment.waiting_for_capture и payment.canceled. Проверка события выполняется повторным запросом платежа к API YooKassa.</small><p><b>Последнее событие:</b> {cfg.lastEvent||'Пока не поступало'}{cfg.lastEventAt?' · '+new Date(cfg.lastEventAt).toLocaleString('ru-RU'):''}</p></div>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  <div className="row"><h3><Wallet/>Журнал платежей</h3><button className="border" disabled={busy} onClick={()=>run(load)}><RefreshCw/>Обновить</button></div>
  {payments.length?<div className="tableWrap"><table><thead><tr><th>Создан</th><th>Организация</th><th>Сумма</th><th>Статус</th><th>Зачислен</th></tr></thead><tbody>{payments.map(p=><tr key={p.id}><td>{new Date(p.createdAt).toLocaleString('ru-RU')}</td><td>{p.company||'№ '+p.account} · № {p.account}</td><td>{(p.amountKop/100).toLocaleString('ru-RU',{minimumFractionDigits:2})} ₽</td><td>{p.status}{p.errorCode?' · '+p.errorCode:''}</td><td>{p.creditedAt?new Date(p.creditedAt).toLocaleString('ru-RU'):'—'}</td></tr>)}</tbody></table></div>:<p>Платежей пока нет.</p>}
 </section>
}
