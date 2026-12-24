import {useEffect,useState} from 'react'
import {Activity,Globe,ShieldCheck,Unplug,RefreshCw,Save} from 'lucide-react'
import {request} from './Owner'

type Settings={siteUrl:string,siteTitle:string,siteDescription:string,indexingEnabled:boolean,indexBookingPages:boolean,sitemapEnabled:boolean,metrikaEnabled:boolean,metrikaCounterId:string,metrikaWebvisor:boolean,metrikaClickmap:boolean,metrikaTrackLinks:boolean,metrikaAccurateTrackBounce:boolean}
type Host={hostId:string,asciiHostUrl:string}
type Snapshot={settings:Settings,stats:{organizations:number,publicBookingPages:number,employees:number,appointments:number},webmaster:{connected:boolean,userId:string|null,hostId:string|null,clientId:string,redirectUri:string,clientSecretConfigured:boolean}}
const errorText=(e:any)=>e.status&&e.status<500?e.message:'Не удалось выполнить запрос. Повторите попытку.'
export function CeoPanel({token}:{token:string}){
 const [data,setData]=useState<Snapshot>(),[hosts,setHosts]=useState<Host[]>([]),[hostId,setHostId]=useState(''),[oauthCode,setOauthCode]=useState(''),[oauthClientId,setOauthClientId]=useState(''),[oauthClientSecret,setOauthClientSecret]=useState(''),[oauthRedirectUri,setOauthRedirectUri]=useState('https://oauth.yandex.ru/verification_code'),[report,setReport]=useState<any>(),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('')
 async function load(){const value=await request('admin/ceo',token);setData(value);setHostId(value.webmaster.hostId||'');setOauthClientId(value.webmaster.clientId||'');setOauthRedirectUri(value.webmaster.redirectUri||'https://oauth.yandex.ru/verification_code');if(value.webmaster.connected){const available=await request('admin/ceo/webmaster/hosts',token);setHosts(available.hosts||[])}}
 useEffect(()=>{load().catch(e=>setError(errorText(e)))},[])
 async function action(fn:()=>Promise<void>){setBusy(true);setError('');setMessage('');try{await fn()}catch(e:any){setError(errorText(e))}finally{setBusy(false)}}
 function edit(k:keyof Settings,v:any){if(data)setData({...data,settings:{...data.settings,[k]:v}})}
 async function save(){if(!data)return;await request('admin/ceo/settings',token,data.settings);await load();setMessage('Настройки SEO сохранены.')}
 async function saveOauth(){const result=await request('admin/ceo/webmaster/config',token,{clientId:oauthClientId,clientSecret:oauthClientSecret,redirectUri:oauthRedirectUri});setOauthClientSecret('');await load();setMessage('Реквизиты приложения Яндекс OAuth сохранены.');}
 async function authorize(){await saveOauth();const result=await request('admin/ceo/webmaster/authorize',token);window.location.assign(result.authorizeUrl)}
 async function connect(){const result=await request('admin/ceo/webmaster/connect-code',token,{code:oauthCode});setHosts(result.hosts||[]);setHostId(result.hostId||'');setOauthCode('');await load();setMessage('Яндекс Вебмастер подключён. Выберите сайт для получения статистики.')}
 async function selectHost(){await request('admin/ceo/webmaster/select',token,{hostId});await load();setMessage('Сайт Яндекс Вебмастера выбран.')}
 async function fetchReport(){setReport(await request('admin/ceo/webmaster/data',token));}
 async function disconnect(){await request('admin/ceo/webmaster/disconnect',token,{});setReport(undefined);setHosts([]);await load();setMessage('Яндекс Вебмастер отключён.')}
 if(!data)return <p>{error||'Загрузка настроек CEO…'}</p>
 const field=(k:keyof Settings,label:string,type='text')=><label>{label}<input type={type} value={String(data.settings[k])} onChange={e=>edit(k,e.target.value)}/></label>
 const toggle=(k:keyof Settings,label:string)=><label className="switch"><input type="checkbox" checked={Boolean(data.settings[k])} onChange={e=>edit(k,e.target.checked)}/>{label}</label>
 return <div className="ceoPanel">
  <div className="adminStats">{[['Организации',data.stats.organizations],['Публичные страницы записи',data.stats.publicBookingPages],['Сотрудники',data.stats.employees],['Записи',data.stats.appointments]].map(([label,value])=><div key={String(label)}><small>{label}</small><b>{value}</b></div>)}</div>
  <div className="ceoCard"><h2><Activity/>SEO и индексация</h2><p>Централизованные параметры поисковой индексации SlotGo и публичных страниц онлайн-записи.</p>
   {field('siteUrl','Основной адрес сайта','url')}{field('siteTitle','Название сайта')}{field('siteDescription','Описание сайта')}
   <div className="divider">{toggle('indexingEnabled','Разрешить индексацию сайта')}{toggle('indexBookingPages','Добавлять публичные страницы записи в sitemap')}{toggle('sitemapEnabled','Публиковать sitemap.xml')}</div>
   <button className="primary wide" disabled={busy} onClick={()=>action(save)}><Save/>Сохранить SEO-настройки</button>
   <p><a href="/robots.txt" target="_blank" rel="noreferrer">robots.txt</a> · <a href="/sitemap.xml" target="_blank" rel="noreferrer">sitemap.xml</a></p>
  </div>
  <div className="ceoCard"><h2><Globe/>Яндекс Вебмастер</h2><p>Укажите реквизиты отдельного приложения Яндекс OAuth. Client Secret хранится на сервере в зашифрованном виде и никогда не возвращается в браузер. Настройки Yandex ID для входа пользователей не затрагиваются.</p>
   <label>Client ID<input type="text" autoComplete="off" value={oauthClientId} onChange={e=>setOauthClientId(e.target.value)} placeholder="Идентификатор приложения Яндекс OAuth"/></label>
   <label>Client Secret<input type="password" autoComplete="new-password" value={oauthClientSecret} onChange={e=>setOauthClientSecret(e.target.value)} placeholder={data.webmaster.clientSecretConfigured?'Секрет сохранён — оставьте пустым, чтобы не менять':'Секрет приложения Яндекс OAuth'}/></label>
   <label>Redirect URI<input type="url" value={oauthRedirectUri} onChange={e=>setOauthRedirectUri(e.target.value)} placeholder="https://oauth.yandex.ru/verification_code"/></label>
   <p>В кабинете Яндекс OAuth укажите точно такой же Redirect URI. Не используйте реквизиты приложения Yandex ID.</p>
   <button className="border wide" disabled={busy||!oauthClientId.trim()||!oauthRedirectUri.trim()} onClick={()=>action(saveOauth)}><Save/>Сохранить OAuth-реквизиты</button>
   {!data.webmaster.connected?<><button className="primary wide" disabled={busy||!oauthClientId.trim()||(!data.webmaster.clientSecretConfigured&&!oauthClientSecret.trim())} onClick={()=>action(authorize)}><Globe/>Авторизоваться в Яндексе</button><p>После подтверждения доступа на странице Яндекс OAuth скопируйте код подтверждения.</p><label>Код подтверждения<input type="text" autoComplete="one-time-code" value={oauthCode} onChange={e=>setOauthCode(e.target.value)} placeholder="Код из Яндекс OAuth"/></label><button className="border wide" disabled={busy||!oauthCode.trim()} onClick={()=>action(connect)}>Завершить подключение</button></>:<>
    <p><ShieldCheck/> Подключено · ID пользователя: {data.webmaster.userId}</p>
    {(hosts.length>0||!data.webmaster.hostId)&&<><label>Сайт в Яндекс Вебмастере<select value={hostId} onChange={e=>setHostId(e.target.value)}><option value="">Выберите сайт…</option>{hosts.map(h=><option key={h.hostId} value={h.hostId}>{h.asciiHostUrl}</option>)}</select></label><button className="border wide" disabled={busy||!hostId} onClick={()=>action(selectHost)}>Сохранить выбранный сайт</button></>}
    <button className="border wide" disabled={busy||!data.webmaster.hostId} onClick={()=>action(fetchReport)}><RefreshCw/>Обновить статистику</button>
    <button className="danger wide" disabled={busy} onClick={()=>action(disconnect)}><Unplug/>Отключить интеграцию</button>
   </>}
   {report&&<div className="ceoReport"><h3>Сводка Яндекс Вебмастера</h3><pre>{JSON.stringify(report.summary,null,2)}</pre><h3>Популярные поисковые запросы</h3><pre>{JSON.stringify(report.queries,null,2)}</pre></div>}
  </div>
  <div className="ceoCard"><h2><Activity/>Яндекс Метрика</h2><p>Подключите счётчик, чтобы собирать статистику посещений публичного сайта и страниц онлайн-записи. Код устанавливается автоматически; кабинет суперадминистратора не отслеживается.</p>
   {toggle('metrikaEnabled','Включить счётчик Яндекс Метрики')}
   {field('metrikaCounterId','ID счётчика (только цифры)')}
   <div className="divider">{toggle('metrikaWebvisor','Вебвизор')}{toggle('metrikaClickmap','Карта кликов')}{toggle('metrikaTrackLinks','Отслеживание внешних ссылок')}{toggle('metrikaAccurateTrackBounce','Точный показатель отказов')}</div>
   <button className="primary wide" disabled={busy} onClick={()=>action(save)}><Save/>Сохранить настройки Метрики</button>
   <p>Создайте счётчик в <a href="https://metrika.yandex.ru/" target="_blank" rel="noreferrer">Яндекс Метрике</a>, скопируйте его числовой ID и укажите здесь. Параметры Вебвизора и карты кликов должны быть включены и в настройках самого счётчика.</p>
  </div>
  <p role="status">{busy?'Выполняется запрос…':message}</p>{error&&<p role="alert">{error}</p>}
 </div>
}
