import {useEffect,useState} from 'react'
import {Activity,Globe,ShieldCheck,Unplug,RefreshCw,Save,CheckCircle2,ExternalLink} from 'lucide-react'
import {request} from './Owner'

type Settings={siteUrl:string,siteTitle:string,siteDescription:string,indexingEnabled:boolean,indexBookingPages:boolean,sitemapEnabled:boolean,metrikaEnabled:boolean,metrikaCounterId:string,metrikaWebvisor:boolean,metrikaClickmap:boolean,metrikaTrackLinks:boolean,metrikaAccurateTrackBounce:boolean}
type Host={hostId:string,asciiHostUrl:string}
type Snapshot={settings:Settings,stats:{organizations:number,publicBookingPages:number,employees:number,appointments:number},webmaster:{connected:boolean,userId:string|null,hostId:string|null,clientId:string,redirectUri:string,secretConfigured:boolean}}
type Report={summary:any,queries:any,excludedSamples:any,excludedSamplesUnavailable:boolean,dateFrom:string,dateTo:string,fetchedAt:string}
const errorText=(e:any)=>e.status&&e.status<500?e.message:'Не удалось выполнить запрос. Повторите попытку.'
const isoDate=(date:Date)=>date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0')
const shiftDate=(days:number)=>{const date=new Date();date.setDate(date.getDate()+days);return isoDate(date)}
const number=(value:any)=>typeof value==='number'&&Number.isFinite(value)?new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1}).format(value):'—'
const problemLabels:[string,string,string][]=[['FATAL','Фатальные','Проблемы могут привести к исключению страниц или всего сайта из поиска.'],['CRITICAL','Критические','Проверьте SSL-сертификат, внутренние ссылки и скорость ответа сервера.'],['POSSIBLE_PROBLEM','Возможные','Проверьте sitemap.xml, robots.txt, дубли и перенаправления.'],['RECOMMENDATION','Рекомендации','Предложения Яндекса по улучшению представления сайта в поиске.']]
const exclusionLabels:Record<string,string>={NOTHING_FOUND:'Страница неизвестна роботу или давно недоступна',HOST_ERROR:'Не удалось подключиться к серверу',REDIRECT_NOTSEARCHABLE:'Страница перенаправляет на другой адрес',HTTP_ERROR:'HTTP-ошибка страницы',NOT_CANONICAL:'Выбрана другая каноническая страница',NOT_MAIN_MIRROR:'Это не главное зеркало сайта',PARSER_ERROR:'Робот не смог получить содержимое страницы',ROBOTS_HOST_ERROR:'Индексирование сайта запрещено в robots.txt',ROBOTS_URL_ERROR:'Индексирование URL запрещено в robots.txt',DUPLICATE:'Дубликат другой страницы',LOW_QUALITY:'Страница не прошла оценку качества',CLEAN_PARAMS:'Страница исключена правилом Clean-param',NO_INDEX:'На странице указан noindex',OTHER:'Другая или пока неизвестная причина'}
export function CeoPanel({token}:{token:string}){
 const [data,setData]=useState<Snapshot>(),[hosts,setHosts]=useState<Host[]>([]),[hostId,setHostId]=useState(''),[oauthCode,setOauthCode]=useState(''),[webmasterClientId,setWebmasterClientId]=useState(''),[webmasterClientSecret,setWebmasterClientSecret]=useState(''),[webmasterRedirectUri,setWebmasterRedirectUri]=useState('https://oauth.yandex.ru/verification_code'),[report,setReport]=useState<Report>(),[dateFrom,setDateFrom]=useState(shiftDate(-7)),[dateTo,setDateTo]=useState(shiftDate(-1)),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('')
 async function load(){const value=await request('admin/ceo',token);setData(value);setHostId(value.webmaster.hostId||'');setWebmasterClientId(value.webmaster.clientId||'');setWebmasterRedirectUri(value.webmaster.redirectUri||'https://oauth.yandex.ru/verification_code');if(value.webmaster.connected){const available=await request('admin/ceo/webmaster/hosts',token);setHosts(available.hosts||[])}}
 useEffect(()=>{load().catch(e=>setError(errorText(e)))},[])
 async function action(fn:()=>Promise<void>){setBusy(true);setError('');setMessage('');try{await fn()}catch(e:any){setError(errorText(e))}finally{setBusy(false)}}
 function edit(k:keyof Settings,v:any){if(data)setData({...data,settings:{...data.settings,[k]:v}})}
 async function save(){if(!data)return;await request('admin/ceo/settings',token,data.settings);await load();setMessage('Настройки SEO сохранены.')}
 async function saveWebmasterSettings(){await request('admin/ceo/webmaster/settings',token,{clientId:webmasterClientId,clientSecret:webmasterClientSecret,redirectUri:webmasterRedirectUri});setWebmasterClientSecret('');await load();setMessage('OAuth-настройки Яндекс Вебмастера сохранены.')}
 async function authorize(){const result=await request('admin/ceo/webmaster/authorize',token);window.location.assign(result.authorizeUrl)}
 async function connect(){const result=await request('admin/ceo/webmaster/connect-code',token,{code:oauthCode});setHosts(result.hosts||[]);setHostId(result.hostId||'');setOauthCode('');await load();setMessage('Яндекс Вебмастер подключён. Выберите сайт для получения статистики.')}
 async function selectHost(){await request('admin/ceo/webmaster/select',token,{hostId});setReport(undefined);await load();setMessage('Сайт Яндекс Вебмастера выбран.')}
 async function fetchReport(){const params=new URLSearchParams({dateFrom,dateTo});setReport(await request('admin/ceo/webmaster/data?'+params.toString(),token))}
 async function disconnect(){await request('admin/ceo/webmaster/disconnect',token,{});setReport(undefined);setHosts([]);await load();setMessage('Яндекс Вебмастер отключён.')}
 if(!data)return <p>{error||'Загрузка настроек CEO…'}</p>
 const field=(k:keyof Settings,label:string,type='text')=><label>{label}<input type={type} value={String(data.settings[k])} onChange={e=>edit(k,e.target.value)}/></label>
 const toggle=(k:keyof Settings,label:string)=><label className="switch"><input type="checkbox" checked={Boolean(data.settings[k])} onChange={e=>edit(k,e.target.checked)}/>{label}</label>
 const summary=report?.summary||{},problems=summary.site_problems&&typeof summary.site_problems==='object'?summary.site_problems:null
 const queries=Array.isArray(report?.queries?.queries)?report!.queries.queries:[]
 const excluded=Array.isArray(report?.excludedSamples?.samples)?report!.excludedSamples.samples.filter((item:any)=>item.event==='REMOVED_FROM_SEARCH'):[]
 const queryCount=Number(report?.queries?.count??queries.length)
 return <div className="ceoPanel">
  <div className="adminStats">{[['Организации',data.stats.organizations],['Публичные страницы записи',data.stats.publicBookingPages],['Сотрудники',data.stats.employees],['Записи',data.stats.appointments]].map(([label,value])=><div key={String(label)}><small>{label}</small><b>{value}</b></div>)}</div>
  <div className="ceoCard"><h2><Activity/>SEO и индексация</h2><p>Централизованные параметры поисковой индексации SlotGo и публичных страниц онлайн-записи.</p>
   {field('siteUrl','Основной адрес сайта','url')}{field('siteTitle','Название сайта')}{field('siteDescription','Описание сайта')}
   <div className="divider">{toggle('indexingEnabled','Разрешить индексацию сайта')}{toggle('indexBookingPages','Добавлять публичные страницы записи в sitemap')}{toggle('sitemapEnabled','Публиковать sitemap.xml')}</div>
   <button className="primary wide" disabled={busy} onClick={()=>action(save)}><Save/>Сохранить SEO-настройки</button>
   <p><a href="/robots.txt" target="_blank" rel="noreferrer">robots.txt</a> · <a href="/sitemap.xml" target="_blank" rel="noreferrer">sitemap.xml</a></p>
  </div>
  <div className="ceoCard"><h2><Globe/>Яндекс Вебмастер</h2><p>Реквизиты отдельного приложения Яндекс OAuth задаются здесь. Они не связаны с Yandex ID. Права приложения: webmaster:hostinfo и webmaster:verify. Client Secret и OAuth-токен хранятся на сервере в зашифрованном виде и не передаются браузеру.</p>
   <label>Client ID приложения<input type="text" autoComplete="off" value={webmasterClientId} onChange={e=>setWebmasterClientId(e.target.value)} placeholder="Client ID из Яндекс OAuth" /></label>
   <label>Client Secret приложения<input type="password" autoComplete="new-password" value={webmasterClientSecret} onChange={e=>setWebmasterClientSecret(e.target.value)} placeholder={data.webmaster.secretConfigured?'Секрет уже сохранён — оставьте пустым':'Client Secret из Яндекс OAuth'} /></label>
   <label>Redirect URI<input type="url" value={webmasterRedirectUri} onChange={e=>setWebmasterRedirectUri(e.target.value)} /></label>
   <button className="primary wide" disabled={busy||!webmasterClientId.trim()||!webmasterRedirectUri.trim()} onClick={()=>action(saveWebmasterSettings)}><Save/>Сохранить OAuth-настройки</button>
   {!data.webmaster.connected?<><button className="primary wide" disabled={busy} onClick={()=>action(authorize)}><Globe/>Авторизоваться в Яндексе</button><p>После подтверждения доступа на странице Яндекс OAuth скопируйте код подтверждения.</p><label>Код подтверждения<input type="text" autoComplete="one-time-code" value={oauthCode} onChange={e=>setOauthCode(e.target.value)} placeholder="Код из Яндекс OAuth" /></label><button className="border wide" disabled={busy||!oauthCode.trim()} onClick={()=>action(connect)}>Завершить подключение</button></>:<>
    <p><ShieldCheck/> Подключено · ID пользователя: {data.webmaster.userId}</p>
    {(hosts.length>0||!data.webmaster.hostId)&&<><label>Сайт в Яндекс Вебмастере<select value={hostId} onChange={e=>setHostId(e.target.value)}><option value="">Выберите сайт…</option>{hosts.map(h=><option key={h.hostId} value={h.hostId}>{h.asciiHostUrl}</option>)}</select></label><button className="border wide" disabled={busy||!hostId} onClick={()=>action(selectHost)}>Сохранить выбранный сайт</button></>}
    <div className="ceoReportControls"><label>Период с<input type="date" value={dateFrom} max={dateTo} onChange={e=>setDateFrom(e.target.value)}/></label><label>по<input type="date" value={dateTo} min={dateFrom} max={isoDate(new Date())} onChange={e=>setDateTo(e.target.value)}/></label></div>
    <button className="primary wide" disabled={busy||!data.webmaster.hostId||!dateFrom||!dateTo||dateFrom>dateTo} onClick={()=>action(fetchReport)}><RefreshCw/>Загрузить SEO-отчёт</button>
    <button className="danger wide" disabled={busy} onClick={()=>action(disconnect)}><Unplug/>Отключить интеграцию</button>
   </>}
   {report&&<div className="ceoReport">
    <div className="ceoReportHeading"><div><h3>SEO-отчёт сайта</h3><p>Период статистики: {report.dateFrom} — {report.dateTo}</p></div><small>Обновлено: {new Date(report.fetchedAt).toLocaleString('ru-RU')}</small></div>
    <h4>Индексация сайта</h4>
    <div className="ceoMetricGrid">
     <div className="ceoMetric"><small>Индекс качества сайта (ИКС)</small><b>{number(summary.sqi)}</b><span>Оценка качества сайта Яндексом, не позиция в поиске</span></div>
     <div className="ceoMetric"><small>Страниц в поиске</small><b>{number(summary.searchable_pages_count)}</b><span>Доступны пользователям в поисковой выдаче</span></div>
     <div className="ceoMetric"><small>Исключено из поиска</small><b>{number(summary.excluded_pages_count)}</b><span>Не участвуют в поисковой выдаче</span></div>
    </div>
    <div className="ceoReportSection">
     <h4>Проблемы сайта</h4>
     {problems?<>{problemLabels.map(([key,label,description])=>{const count=Number(problems[key]||0);return <div className="ceoProblem" key={key}><div><b>{label}</b><small>{description}</small></div><strong className={count>0?(key==='FATAL'?'isCritical':'hasWarning'):'isOk'}>{number(count)}</strong></div>})}{Object.values(problems).every((value:any)=>Number(value)===0)&&<p className="ceoInfo"><CheckCircle2/> В сводке Яндекса не зарегистрировано проблем.</p>}</>:<p className="ceoInfo">Яндекс не передал данные о проблемах сайта.</p>}
    </div>
    <div className="ceoReportSection">
     <h4>Поисковые запросы</h4>
     <p>Показывают, по каким фразам пользователи видели сайт в Яндексе. Позиция — среднее место показа.</p>
     {queries.length===0?<p className="ceoEmpty">{queryCount===0?'За выбранный период Яндекс не предоставил поисковых запросов. Это не означает, что запросы равны нулю за всё время.':'Яндекс не вернул строки поисковых запросов для выбранного периода.'}</p>:<div className="ceoTableWrap"><table className="ceoSeoTable"><thead><tr><th>Поисковый запрос</th><th>Показы</th><th>Клики</th><th>Средняя позиция</th></tr></thead><tbody>{queries.map((item:any)=><tr key={item.query_id||item.query_text}><td>{item.query_text||'Без названия'}</td><td>{number(item.indicators?.TOTAL_SHOWS)}</td><td>{number(item.indicators?.TOTAL_CLICKS)}</td><td>{number(item.indicators?.AVG_SHOW_POSITION)}</td></tr>)}</tbody></table></div>}
     <small className="ceoMuted">Получено запросов: {number(queryCount)}. Яндекс может возвращать меньше данных, чем запрошено, если статистика ещё не накоплена.</small>
    </div>
    <div className="ceoReportSection">
     <h4>Страницы, исключённые из поиска</h4>
     <p>Это примеры URL из журнала событий индексирования, а не гарантированно полный список всех исключённых страниц.</p>
     {report.excludedSamplesUnavailable?<p className="ceoEmpty">Яндекс не предоставил список примеров страниц. Сводные показатели индексации доступны выше.</p>:excluded.length===0?<p className="ceoEmpty">В полученной выборке нет событий исключения страниц. Это не отменяет общее число исключённых страниц в сводке.</p>:<div className="ceoTableWrap"><table className="ceoSeoTable"><thead><tr><th>Страница</th><th>Причина по данным Яндекса</th><th>Дата события</th></tr></thead><tbody>{excluded.map((item:any,index:number)=><tr key={item.url||index}><td><a href={item.url} target="_blank" rel="noreferrer">{item.url}<ExternalLink size={12}/></a>{item.bad_http_status&&<small>HTTP {item.bad_http_status}</small>}</td><td>{exclusionLabels[item.excluded_url_status]||item.excluded_url_status||'Причина не указана'}{item.target_url&&<small>Целевой URL: {item.target_url}</small>}</td><td>{item.event_date?new Date(item.event_date).toLocaleDateString('ru-RU'):'—'}</td></tr>)}</tbody></table></div>}
    </div>
   </div>}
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
