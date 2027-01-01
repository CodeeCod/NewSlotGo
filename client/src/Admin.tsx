import {useState,useEffect} from 'react'
declare const __SLOTGO_BUILD_VERSION__: string
import {ArrowLeft,Building2,Users,Tags,Mail,History,LogOut,ShieldCheck,ChevronRight,RefreshCw,X,Send,Plug,Search,Bell,Activity,Smartphone,FileText,Bot,CreditCard,MessageSquare} from 'lucide-react'
import {request} from './Owner'
import {Services} from './Services'
import {profiles} from "@shared/model"
import type {Service} from '@shared/model'
import type {Branch,Employee} from '@shared/team'
type Org={legalDetails:Record<string,string>|null,billing:{balanceKop:number,debtKop:number,nextChargeAt:number,overdue:boolean,currency:'RUB'},branches:Branch[],id:number,owner:string,email:string,company:string,biz:number,yandex_login?:string|null,yandex_first_name?:string|null,yandex_last_name?:string|null,yandex_sex?:string|null,yandex_phone?:string|null,yandex_avatar?:string|null,yandex_email?:string|null,blocked:number,paused:number,enabled:number,team:Employee[],catalog:Service[],visits:number}
type Data={orgs:Org[],email:string,log:{stamp:number,id:number,event:string,detail:string}[]}
import {Layers,Crown} from 'lucide-react'
import {CeoPanel} from './Ceo'
import {Rates} from './Rates'
import type {Pricing} from '@shared/plans'
const tabs=['Организации','Пользователи','Услуги','Почта SMTP','Журнал','Тарифы и опции','CEO','Push-уведомления','Telegram','Haskimail API','GreenSMS','SMS Traffic','Шаблоны сообщений','MAX','Диагностика','Платежи · YooKassa']
const icons=[Building2,Users,Tags,Mail,History,Layers,Crown,Bell,Send,Plug,Smartphone,MessageSquare,FileText,Bot,Activity,CreditCard]
import {Brand} from './Site'
import {DiagnosticsPanel} from './Diagnostics'
import {GreenSmsAdminPanel} from './GreenSmsSettings'
import {SmsTrafficAdminPanel} from './SmsTrafficSettings'
import {MessageTemplatesAdmin} from './MessageTemplates'
import {MaxAdminSettings} from './MaxAdminSettings'
import {YooKassaAdminPanel} from './YooKassaAdmin'
const brand=<Brand/>
const msg=(e:any)=>e.status&&e.status<500?e.message:'Не удалось выполнить запрос. Повторите попытку.'
const count=(o:Org)=>o.catalog.filter(s=>s.active).length
function LegalDetailsView({details}:{details:Record<string,string>|null}){
 if(!details)return <div className="rateAssign"><b>Юридические реквизиты</b><p>Владелец ещё не указал реквизиты.</p></div>
 const types:any={ooo:'ООО',ip:'ИП',self_employed:'Самозанятый'}
 const fields=([['Полное наименование',details.legalName],['ФИО',details.fullName],['ИНН',details.inn],['КПП',details.kpp],['ОГРН',details.ogrn],['ОГРНИП',details.ogrnip],['Адрес',details.legalAddress],['Банк',details.bankName],['БИК',details.bik],['Расчётный счёт',details.bankAccount],['Корреспондентский счёт',details.correspondentAccount],['Телефон',details.contactPhone],['Почта',details.contactEmail]] as [string,string][]).filter(([,v])=>!!v)
 return <div className="rateAssign"><b>Юридические реквизиты · {types[details.legalType]||'Тип не указан'}</b>{fields.length?fields.map(([k,v])=><p key={k}><strong>{k}:</strong> {v}</p>):<p>Реквизиты не заполнены.</p>}</div>
}

export function Admin({entry,initialReady,back}:{entry:string,initialReady:boolean,back:()=>void}){
 const [token,session]=useState(()=>{try{return sessionStorage.getItem('slotgo_admin_token')||''}catch{return ''}}),[ready,state]=useState(initialReady),[code,apply]=useState(''),[loading,wait]=useState(false),[error,fail]=useState('')
 const [tab,T]=useState(0),[data,set]=useState<Omit<Data,'orgs'>&{pricing:Pricing,orgs:(Org&{plan:string})[]}>(),[search,Q]=useState(''),[id,select]=useState(0),[modal,M]=useState(''),[employee,person]=useState<Employee>(),[filter,H]=useState('all'),[billingDetails,setBillingDetails]=useState<any>(null)
 function clear(){T(0);session('');try{sessionStorage.removeItem('slotgo_admin_token')}catch{};set(undefined);select(0);Q('');M('');person(undefined);H('all')}
 async function run(fn:()=>Promise<void>){
 wait(true);fail('')
 try{await fn()}catch(e:any){if(e.status===401&&token)clear();fail(msg(e))}finally{wait(false)}
 }
 const api=(path:string,body?:unknown,t=token)=>request('admin/'+path,t,body)
 async function reload(t=token){set(await api('data',undefined,t))}
 useEffect(()=>{if(!token)return;let active=true;reload(token).catch((e:any)=>{if(!active)return;if(e.status===401){try{sessionStorage.removeItem('slotgo_admin_token')}catch{};session('');state(true)}else fail(msg(e))});return()=>{active=false}},[])
 useEffect(()=>{if(modal!=='Организация'||!id){setBillingDetails(null);return}let active=true;request('admin/billing/'+id,token).then(value=>{if(active)setBillingDetails(value)}).catch(()=>{if(active)setBillingDetails({error:true,ledger:[]})});return()=>{active=false}},[modal,id,token])
 const alert=error&&<p role="alert">{error}</p>
 if(!data)return <div className="owner auth rootAuth"><header>{brand}<button onClick={back}><ArrowLeft/>Назад</button></header><article>
 <ShieldCheck className="adminMark"/><h1>Суперадминистратор</h1>
 {ready===undefined?<p>Проверка настроек…</p>:code?<><p>Заявка создана. Передайте этот идентификатор оператору сервера для активации в течение 24 часов. Пароль передавать не нужно.</p><code>{code}</code><button className="primary wide" onClick={()=>{apply('');state(true)}}>Перейти ко входу</button></>:<>
 <p>{ready?'Вход в панель управления платформой.':'Создайте заявку на первый административный аккаунт. Для доступа потребуется подтверждение на сервере.'}</p>
 <form onSubmit={e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));run(async()=>{
 const r=await request('platform/access','',{...f,create:!ready,entry})
 if(r.code)apply(r.code);else{await reload(r.token);try{sessionStorage.setItem('slotgo_admin_token',r.token)}catch{};session(r.token)}
 })}}>
 <label>{ready?'Логин или почта администратора':'Почта администратора'}<input type={ready?'text':'email'} name="email" autoComplete="username" required/></label>
 <label>Пароль<input type="password" name="password" minLength={12} maxLength={128} required placeholder="Не менее 12 символов" autoComplete={ready?'current-password':'new-password'}/></label>
 <button className="primary wide" disabled={loading}>{ready?'Войти в панель':'Создать заявку'}</button></form>
 {!ready&&<button className="link wide" onClick={()=>state(true)}>Заявка уже подтверждена</button>}</>}
 {alert}</article></div>
 const orgs=data.orgs,o=orgs.find(u=>u.id===id)||orgs[0]
 const matches=(s:string)=>s.toLowerCase().includes(search.trim().toLowerCase())
 const visible=orgs.filter(u=>matches([u.owner,u.email,u.company,u.id].join(' '))&&(filter==='all'||!!(tab===0?u.paused:u.blocked)===(filter==='blocked')))
 const staff=orgs.flatMap(u=>u.team.map(e=>({e,u}))).filter(({e,u})=>matches([e.name,e.role,u.company].join(' ')))
 function go(n:number){T(n);M('');Q('');H('all');fail('')}
 function open(u:Org,mode:string){select(u.id);M(mode);fail('')}
 function impersonate(){
  run(async()=>{
   const result=await api('impersonate',{account:o.id})
   try{
    sessionStorage.setItem('slotgo_admin_entry',entry)
    sessionStorage.setItem('slotgo_impersonation_token',result.token)
    sessionStorage.setItem('slotgo_pre_impersonation_token',localStorage.getItem('slotgo_token')||'')
    sessionStorage.setItem('slotgo_pre_impersonation_account',localStorage.getItem('slotgo_account')||'')
   }catch{throw new Error('Не удалось сохранить сессию суперадминистратора в текущей вкладке.')}
   const target=new URL('/',window.location.origin)
   target.searchParams.set('admin_impersonation','1')
   target.hash='yandex=owner&token='+encodeURIComponent(result.token)
   window.location.assign(target.toString())
  })
 }
 function manage(action:string,extra:object={}){run(async()=>{await api('manage',{id:o.id,action,...extra});await reload();M('')})}
 return <div className="platform"><header>{brand}<span><ShieldCheck/>Суперадминистратор</span><button onClick={()=>run(async()=>{await api('logout',{});clear();state(true)})}><LogOut/>Выйти</button></header>
 <div className="adminLayout"><aside><small>УПРАВЛЕНИЕ</small><nav>{tabs.map((name,i)=>{const Icon=icons[i];return <button key={name} className={tab===i?'marked':''} onClick={()=>{go(i);run(()=>reload())}}><Icon/>{name}</button>})}</nav>
 <div className="divider"><small>АДМИНИСТРАТОР</small><p>{data.email}</p></div><div className="adminBuildVersion">SlotGo · {__SLOTGO_BUILD_VERSION__}</div></aside>
 <main><div className="row"><h1>{tabs[tab]}</h1><button className="border" title="Обновить" disabled={loading} onClick={()=>run(()=>reload())}><RefreshCw/>Обновить</button></div>
 {!modal&&alert}
 {tab<2&&<>
 <div className="adminStats">{(tab===0?[['Всего организаций',orgs.length],['Запись открыта',orgs.filter(u=>u.enabled&&!u.paused).length],['Активных услуг',orgs.reduce((a,u)=>a+count(u),0)]]:[['Владельцев',orgs.length],['Сотрудников',orgs.reduce((a,u)=>a+u.team.filter(e=>e.active).length,0)],['Вход заблокирован',orgs.filter(u=>u.blocked).length]]).map(([text,n])=><div key={text}><small>{text}</small><b>{n}</b></div>)}</div>
 <div className="directory"><label className="search"><Search/><input placeholder={tab?'Имя, почта или организация':'Организация или владелец'} value={search} onChange={e=>Q(e.target.value)}/></label>
 <select aria-label="Фильтр" value={filter} onChange={e=>H(e.target.value)}><option value="all">{tab?'Все владельцы':'Все организации'}</option><option value="active">{tab?'Вход разрешён':'Без ограничений'}</option><option value="blocked">{tab?'Заблокированные':'Приостановленные'}</option>{tab===1&&<option value="staff">Сотрудники</option>}</select></div>
 <div className="registry">{filter==='staff'?staff.map(({u,e})=><button key={e.id} onClick={()=>{person(e);open(u,'Сотрудник')}}><span><b>{e.name}</b><small>{e.role}</small></span><span>{u.company}</span><span>{e.active?'В команде':'Архив'}</span><ChevronRight/></button>):visible.map(u=><button key={u.id} onClick={()=>open(u,tab?'Владелец':'Организация')}>
 <span><b>{tab?u.owner:u.company}</b><small>{tab?u.email:profiles[u.biz].label+' · № '+u.id}</small></span>
 <span>{tab?u.company:u.owner}<small>{tab?'Владелец':'Услуг: '+count(u)+' · Записей: '+u.visits}</small></span>
 <span className={tab?u.blocked?'stopped':'good':u.paused?'stopped':u.enabled?'good':''}>{tab?u.blocked?'Заблокирован':'Вход разрешён':u.paused?'Приостановлена':u.enabled?'Запись открыта':'Запись выключена'}</span><ChevronRight/></button>)}
 {!(filter==='staff'?staff:visible).length&&<p>Нет результатов</p>}</div></>}
 {tab===2&&(o?<><label className="orgSelect">Организация<select value={o.id} onChange={e=>select(+e.target.value)}>{orgs.map(u=><option key={u.id} value={u.id}>{u.company} · № {u.id}</option>)}</select></label>
 <Services token={token} branches={o.branches} key={o.id} items={o.catalog} team={o.team} save={async item=>{await api('org/'+o.id+'/services',item);await reload()}}/></>:<p>Организаций пока нет.</p>)}
 {tab===3&&<MailPanel token={token}/>}
 {tab===5&&<Rates key={data.pricing.revision} rates={data.pricing} orgs={orgs} save={async pricing=>{await api('pricing',pricing);await reload()}}/>}
 {tab===6&&<CeoPanel token={token}/>}
 {tab===7&&<PushAdminPanel token={token}/>}
 {tab===8&&<TelegramAdminPanel token={token}/>}
 {tab===9&&<HaskimailAdminPanel token={token}/>}
 {tab===10&&<GreenSmsAdminPanel token={token}/>}{tab===11&&<SmsTrafficAdminPanel token={token}/>}
  {tab===12&&<MessageTemplatesAdmin token={token}/>}
 {tab===13&&<MaxAdminSettings token={token}/>}{tab===14&&<DiagnosticsPanel token={token}/>}{tab===15&&<YooKassaAdminPanel token={token}/>}
 {tab===4&&<div className="registry log">{data.log.map(l=><div key={l.id}><small>{new Date(l.stamp).toLocaleString('ru',{timeZone:'Europe/Moscow'})} МСК</small><b>{l.event}</b><span>{l.detail}</span></div>)}</div>}
 </main></div>
 {modal&&o&&<div className="veil"><article role="dialog"><div className="row"><h2>{modal}</h2><button aria-label="Закрыть" onClick={()=>M('')}><X/></button></div><p>{o.company} · № {o.id}</p>
 {modal==='Организация'&&<LegalDetailsView details={o.legalDetails} />}
 {['Владелец','Организация'].includes(modal)?<>
 {modal==='Организация'&&<><div className="rateAssign"><b>Виртуальный баланс</b><h3>{(o.billing.balanceKop/100).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})} ₽</h3>{o.billing.debtKop>0&&<p role="alert">Задолженность: {(o.billing.debtKop/100).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})} ₽</p>}<form onSubmit={e=>{e.preventDefault();const amount=Number(new FormData(e.currentTarget).get('amount'));run(async()=>{await api('billing/topup',{account:o.id,amount});await reload();M('')})}}><label>Пополнить баланс, ₽<input name="amount" type="number" min="0.01" max="10000000" step="0.01" required placeholder="Например, 1500.00"/></label><button className="primary wide" disabled={loading}>Пополнить вручную</button></form><small>Сначала погашается задолженность, остаток зачисляется на баланс.</small></div><div className="rateAssign"><b>История начислений и платежей</b>{billingDetails?.ledger?.length?<div className="billingLedger">{billingDetails.ledger.slice(0,20).map((row:any)=><p key={row.id}><span>{new Date(row.createdAt).toLocaleString('ru-RU')} · {row.description}{row.actor?' · '+row.actor:''}</span><b className={row.amountKop<0?'billingDebit':'billingCredit'}>{row.amountKop>0?'+':''}{(row.amountKop/100).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})} ₽</b></p>)}</div>:<small>{billingDetails?.error?'Не удалось загрузить историю операций.':billingDetails?'Операций пока нет.':'Загрузка истории операций…'}</small>}</div><form className="rateAssign" onSubmit={e=>{
 e.preventDefault();const plan=new FormData(e.currentTarget).get('plan')
 run(async()=>{await api('subscription',{account:o.id,plan});await reload();M('')})
 }}><label>Тариф организации<select name="plan" defaultValue={o.plan}>{data.pricing.plans.filter(p=>p.status==='active'||p.id===o.plan).map(p=><option key={p.id} disabled={p.status!=='active'} value={p.id}>{p.name} · {p.price} ₽/мес.</option>)}</select></label>
 <small>Лимит команды и доступ к онлайн-записи изменятся сразу.</small><button disabled={loading} className="border wide">Назначить тариф</button></form></>}
 <form onSubmit={e=>{e.preventDefault();manage('profile',Object.fromEntries(new FormData(e.currentTarget)))}}>
 <label>Организация<input required name="company" maxLength={60} defaultValue={o.company}/></label>
 <label>Владелец<input required name="owner" maxLength={60} defaultValue={o.owner}/></label>
 <p>{o.email}</p>{o.yandex_email&&<div className="yandexAdminProfile">{o.yandex_avatar&&<img src={o.yandex_avatar} alt="Аватар Yandex ID"/>}<div><b>Профиль Yandex ID</b><small>{[o.yandex_first_name,o.yandex_last_name].filter(Boolean).join(' ')||o.owner} · {o.yandex_login?'@'+o.yandex_login:'без логина'}</small><small>{o.yandex_email} · {o.yandex_phone||'телефон не предоставлен'} · {o.yandex_sex||'пол не указан'}</small></div></div>}<button className="primary wide" disabled={loading}>Сохранить профиль</button></form>
 {modal==='Владелец'&&<button className="primary wide" disabled={loading} onClick={()=>impersonate()}>Войти от имени владельца</button>}
 {modal==='Организация'?<><button className="border wide" onClick={()=>go(2)}>Управлять услугами</button><button className="wide danger" onClick={()=>M('Доступ к записи')}>{o.paused?'Снять ограничение':'Приостановить онлайн-запись'}</button></>:<><button className="border wide" onClick={()=>M('Завершить сеансы')}>Завершить все сеансы</button><button className="wide danger" onClick={()=>M('Доступ владельца')}>{o.blocked?'Разблокировать':'Заблокировать вход'}</button></>}
 </>:modal==='Сотрудник'&&employee?<><h3>{employee.name} · {employee.role}</h3><p>Сотрудник не имеет отдельного пароля. Архивирование убирает его из новых записей.</p><button className="wide border" disabled={loading} onClick={()=>run(async()=>{await api('org/'+o.id+'/team',{...employee,active:!employee.active});await reload();M('')})}>{employee.active?'Переместить в архив':'Вернуть в команду'}</button></>:<>
 <p>{modal==='Доступ владельца'?o.blocked?'Владелец снова сможет войти.':'Все сеансы владельца завершатся. Онлайн-запись останется без изменений.':modal==='Доступ к записи'?o.paused?'Вернутся настройки записи, выбранные владельцем.':'Клиенты не смогут записаться по ссылке. Владелец сохранит доступ.':'Владельцу потребуется заново войти на всех устройствах.'}</p>
 <button className="primary wide" disabled={loading} onClick={()=>modal==='Доступ к записи'?manage('paused',{value:!o.paused}):modal==='Доступ владельца'?manage('blocked',{value:!o.blocked}):manage('revoke')}>Подтвердить</button></>}
 {alert}</article></div>}</div>
}
function MailPanel({token}:{token:string}){
 const [config,set]=useState<any>(),[provider,setProvider]=useState<'smtp'|'haskimail'>('smtp'),[message,tell]=useState(''),[busy,wait]=useState(false),[error,fail]=useState(''),[ask,confirm]=useState('')
 const defaults={host:'',port:465,from:'',user:'',recipient:'',password:'',enabled:false,created:true,changed:true,cancelled:true,register:false}
 async function load(){const [mail,p]=await Promise.all([request('admin/mail',token),request('admin/mail-provider',token)]);set({...defaults,...mail});setProvider(p.provider)}
 useEffect(()=>{load().catch(e=>fail(msg(e)))},[])
 function edit(k:string,v:any){set({...config,[k]:v});tell('');fail('')}
 async function action(op:string){
 wait(true);fail('');tell('');confirm('')
 try{
 await request('admin/mail/'+op,token,config)
 if(['save','disable','disconnect'].includes(op))await load()
 tell(({save:'Подключение проверено, параметры сохранены.',verify:'Подключение и авторизация проверены. Письмо не отправлялось.',test:'SMTP-сервер принял тестовое письмо.',disable:'Уведомления выключены.',disconnect:'Настройки удалены.'} as any)[op])
 }catch(e){fail(msg(e))}finally{wait(false)}
 }
 if(!config)return <p>{error||'Загрузка…'}</p>
 const chooseProvider=async(value:'smtp'|'haskimail')=>{wait(true);fail('');tell('');try{await request('admin/mail-provider',token,{provider:value});setProvider(value);tell('Активный почтовый провайдер изменён.')}catch(e){fail(msg(e))}finally{wait(false)}}
 const input=(k:string,label:string,type='text',placeholder='')=><label>{label}<input type={type} autoComplete={type==='password'?'new-password':'off'} placeholder={placeholder} value={config[k]} onChange={e=>edit(k,e.target.value)}/></label>
 const toggle=(k:string,title:string)=><label key={k} className="switch"><input type="checkbox" checked={config[k]} onChange={e=>edit(k,e.target.checked)}/>{title}</label>
 return <div className="mailSettings">
 <div className="rateAssign"><h2>Активный почтовый провайдер</h2><p>Все системные письма SlotGo — уведомления, восстановление пароля и приглашения сотрудников — отправляются через выбранный канал. Автоматического переключения на другой канал при ошибке нет.</p><label>Использовать для отправки<select value={provider} disabled={busy} onChange={e=>chooseProvider(e.target.value as "smtp"|"haskimail")}><option value="smtp">SMTP</option><option value="haskimail">Haskimail API</option></select></label><p>Настройки SMTP и Haskimail хранятся независимо. Смена активного канала не удаляет параметры другого.</p></div>
 <div><h2><Plug/>Почтовый сервер SMTP</h2><p>{config.saved?'Подключение сохранено. Оставьте пароль пустым, чтобы не менять его.':'Укажите параметры почтового провайдера. Сохранение проверит доступ без отправки письма.'}</p>
 {input('host','SMTP-сервер','text','smtp.example.com')}
 <label>Порт и шифрование<select value={config.port} onChange={e=>edit('port',+e.target.value)}><option value={465}>465 · TLS</option><option value={587}>587 · STARTTLS</option><option value={2525}>2525 · STARTTLS</option></select></label>
 {input('user','Логин')}{input('password','Пароль приложения','password',config.saved?'Сохранён':'')}{input('from','Адрес отправителя','email')}
 <button className="border wide" disabled={busy} onClick={()=>action('verify')}>Проверить подключение</button></div>
 <div><h2><Mail/>Уведомления</h2><p>Один служебный ящик для событий всей платформы. В письмах нет имён и телефонов клиентов.</p>
 {input('recipient','Получатель уведомлений','email')}
 {toggle('enabled','Включить автоотправку')}
 <div className="divider">{[['register','Регистрация организации'],['created','Новая запись'],['changed','Изменение записи'],['cancelled','Отмена записи']].map(([k,t])=>toggle(k,t))}</div>
 <button className="border wide" disabled={busy||!config.recipient} onClick={()=>confirm('test')}><Send/>Тестовое письмо</button>
 <button className="primary wide" disabled={busy} onClick={()=>action('save')}>Сохранить настройки</button>
 {config.saved&&<><button className="link wide" disabled={busy} onClick={()=>action('disable')}>Остановить отправку</button><button className="danger wide" disabled={busy} onClick={()=>confirm('disconnect')}>Отключить сервер</button></>}
 <p role="status">{busy?'Выполняется проверка…':message}</p>{error&&<p role="alert">{error}</p>}</div>
 {ask&&<div className="veil"><article role="dialog"><h2>{ask==='test'?'Отправить тестовое письмо?':'Отключить SMTP?'}</h2><p>{ask==='test'?'Получатель: '+config.recipient:'Настройки и сохранённый пароль будут удалены.'}</p><button className="primary wide" onClick={()=>action(ask)}>Подтвердить</button><button className="wide" onClick={()=>confirm('')}>Отмена</button></article></div>}
 </div>
}



function HaskimailAdminPanel({token}:{token:string}){
 const [cfg,set]=useState<any>(),[from,F]=useState(''),[senderName,N]=useState(''),[recipient,R]=useState(''),[stream,S]=useState(''),[apiToken,T]=useState(''),[webhookKey,WK]=useState(''),[enabled,E]=useState(false),[flags,G]=useState({register:false,created:true,changed:true,cancelled:true}),[busy,B]=useState(false),[error,X]=useState(''),[notice,Q]=useState(''),[confirm,C]=useState(false),[messages,SM]=useState<any[]>([]),[requestDump,RD]=useState<any>(null)
 async function load(){
  const [r,activity]=await Promise.all([request('admin/haskimail',token),request('admin/haskimail/events?limit=30',token)])
  set(r);F(r.from||'');N(r.senderName||'');R(r.recipient||'');S(r.messageStream||'');E(!!r.enabled);WK('')
  G({register:!!r.register,created:r.created!==false,changed:r.changed!==false,cancelled:r.cancelled!==false});SM(activity.rows||[])
 }
 useEffect(()=>{load().catch(e=>X(msg(e)))},[])
 async function action(path:string){
  B(true);X('');Q('');C(false)
  if(path==='test')RD(null)
  try{
   if(path==='disconnect'){await request('admin/haskimail/disconnect',token,{});T('');WK('');RD(null);await load();Q('Настройки Haskimail удалены.')}
   else if(path==='disable'){await request('admin/haskimail/disable',token,{});await load();Q('Уведомления Haskimail отключены.')}
   else{const result=await request('admin/haskimail/'+path,token,{from,senderName,recipient,messageStream:stream,enabled,...flags,token:apiToken,webhookKey});if(path==='save'){T('');WK('');await load();Q('Настройки сохранены.')}else{RD(result.request||null);Q('Тестовое письмо обработано. Ниже показан фактический запрос к Haskimail с замаскированным токеном.')}} 
  }catch(e:any){if(path==='test'&&e.details?.request)RD(e.details.request);X(path==='test'&&e.details?.error?e.details.error:msg(e))}finally{B(false)}
 }
 if(!cfg)return <div className="mailSettings"><p>{error||'Загрузка настроек Haskimail…'}</p></div>
 const flag=(key:keyof typeof flags,label:string)=><label className="switch" key={key}><input type="checkbox" checked={flags[key]} onChange={e=>G({...flags,[key]:e.target.checked})}/>{label}</label>
 const statusLabel=(status:string)=>({accepted:'Принято API',delivered:'Доставлено серверу получателя',bounced:'Возврат',complaint:'Жалоба на спам',subscription_changed:'Изменение подписки'} as Record<string,string>)[status]||status
 return <div className="mailSettings">
  <div><h2><Plug/>Haskimail API</h2>
   <p>Отправка через серверный API Token Haskimail. Токен шифруется на сервере и никогда не возвращается в браузер. Укажите подтверждённый адрес отправителя.</p>
   <label>Server API Token<input type="password" autoComplete="new-password" value={apiToken} onChange={e=>T(e.target.value)} placeholder={cfg.tokenSaved?'Сохранён — оставьте пустым без изменений':'Вставьте серверный API Token'}/></label>
   <label>Адрес отправителя<input type="email" value={from} onChange={e=>F(e.target.value)} placeholder="noreply@example.com"/></label>
   <label>Имя отправителя<input value={senderName} maxLength={120} onChange={e=>N(e.target.value)} placeholder="SlotGo"/></label>
   <label>MessageStream (необязательно)<input value={stream} maxLength={120} onChange={e=>S(e.target.value)} placeholder="По умолчанию — транзакционный"/></label>
   <label>Получатель служебных уведомлений<input type="email" value={recipient} onChange={e=>R(e.target.value)} placeholder="admin@example.com"/></label>
   <button className="primary wide" disabled={busy} onClick={()=>action('save')}>Сохранить настройки API</button>
   <button className="border wide" disabled={busy||(!cfg.saved&&!apiToken)||!from||!recipient} onClick={()=>action('test')}><Send/>Отправить тестовое письмо</button>
   {cfg.saved&&<><button className="link wide" disabled={busy} onClick={()=>action('disable')}>Остановить отправку</button><button className="danger wide" disabled={busy} onClick={()=>C(true)}>Отключить и удалить настройки</button></>}
   <p role="status">{notice}</p>{error&&<p role="alert">{error}</p>}
   {requestDump&&<section className="rateAssign haskimailRequest" aria-live="polite">
    <div className="row"><h3>Фактический HTTP-запрос к Haskimail</h3><button type="button" className="border" onClick={()=>navigator.clipboard.writeText(JSON.stringify(requestDump,null,2)).then(()=>Q('Диагностика запроса скопирована.')).catch(()=>X('Не удалось скопировать. Выделите текст вручную.'))}>Скопировать запрос</button></div>
    <p>Показаны все параметры запроса, кроме секретного Server API Token — он заменён на [СКРЫТ].</p>
    <pre>{JSON.stringify(requestDump,null,2)}</pre>
   </section>}
  </div>
  <div><h2><Mail/>Уведомления</h2><p>Выберите события, которые должны отправляться на служебный адрес.</p>
   <label className="switch"><input type="checkbox" checked={enabled} onChange={e=>E(e.target.checked)}/>Включить автоматические уведомления Haskimail</label>
   <div className="divider">{flag('register','Регистрация организации')}{flag('created','Новая запись')}{flag('changed','Изменение записи')}{flag('cancelled','Отмена записи')}</div>
   <div className="rateAssign"><b>Состояние</b><p>{cfg.saved?'Настройки API сохранены.':'Haskimail ещё не настроен.'}</p><p>Активный провайдер выбирается во вкладке «Почта SMTP». Пока выбран SMTP, письма продолжают отправляться через SMTP.</p></div>
  </div>
  <div className="rateAssign">
   <h2>Webhook Haskimail · статусы доставки</h2>
   <p>Укажите ключ подписи из раздела «Вебхуки» вашего канала Haskimail. Это отдельный ключ — не Server API Token. Ключ сохраняется зашифрованным.</p>
   <label>Ключ подписи webhook<input type="password" autoComplete="new-password" value={webhookKey} onChange={e=>WK(e.target.value)} placeholder={cfg.webhookKeySaved?'Сохранён — оставьте пустым без изменений':'Вставьте ключ подписи Haskimail'}/></label>
   <label>URL для настройки в Haskimail<input readOnly value={cfg.webhookUrl||''}/></label>
   <small>{cfg.webhookKeySaved?'Ключ подписи сохранён.':'Ключ подписи ещё не задан — webhook будет отвечать 503 до сохранения ключа.'}</small>
   <button className="primary wide" disabled={busy||!cfg.saved} onClick={()=>action('save')}>Сохранить ключ и настройки webhook</button>
   <p>В Haskimail откройте настройки нужного канала → «Вебхуки», добавьте этот URL и включите события доставки, возврата, открытия, клика, изменения подписки и жалобы на спам. После сохранения отправьте тестовый webhook.</p>
  </div>
  <div className="rateAssign">
   <div className="row"><h2>Последние письма</h2><button type="button" className="border" disabled={busy} onClick={()=>load().catch(e=>X(msg(e)))}>Обновить</button></div>
   {messages.length===0?<p>Отправленные через Haskimail письма пока не зарегистрированы.</p>:<div className="tableWrap"><table><thead><tr><th>Принято</th><th>Получатель</th><th>Тема</th><th>Статус</th><th>Последнее событие</th></tr></thead><tbody>{messages.map((m:any)=><tr key={m.messageId}><td>{new Date(m.acceptedAt).toLocaleString('ru-RU')}</td><td>{m.recipient}</td><td>{m.subject}</td><td>{statusLabel(m.status)}</td><td>{m.lastEventAt||'—'}</td></tr>)}</tbody></table></div>}
   <small>«Доставлено» означает, что письмо принял почтовый сервер получателя, а не гарантированно попало во «Входящие».</small>
  </div>
  {confirm&&<div className="veil"><article role="dialog"><h2>Удалить настройки Haskimail?</h2><p>API Token, ключ webhook и параметры отправителя будут удалены. Настройки SMTP останутся без изменений.</p><button className="danger wide" disabled={busy} onClick={()=>action('disconnect')}>Подтвердить</button><button className="wide" onClick={()=>C(false)}>Отмена</button></article></div>}
 </div>
}

function TelegramAdminPanel({token}:{token:string}){
 const [cfg,set]=useState<any>(),[username,U]=useState(''),[botToken,T]=useState(''),[secret,S]=useState(''),[enabled,E]=useState(false),[busy,B]=useState(false),[error,F]=useState(''),[notice,N]=useState(''),[confirm,C]=useState(false),[diagnostics,D]=useState<any>(null),[queue,Q]=useState<any>(null),[logs,L]=useState<any[]>([]),[logCategory,LC]=useState(''),[logStatus,LS]=useState(''),[logSearch,LQ]=useState(''),[logFrom,LF]=useState(''),[logTo,LTo]=useState(''),[logTotal,LT]=useState(0)
 async function load(){const r=await request('admin/telegram',token);set(r);U(r.username||'');E(!!r.enabled)}
 async function loadQueue(){Q(await request('admin/telegram/queue-status',token))}
 async function loadLogs(){const q=new URLSearchParams();if(logCategory)q.set('category',logCategory);if(logStatus)q.set('status',logStatus);if(logSearch.trim())q.set('search',logSearch.trim());if(logFrom)q.set('from',logFrom);if(logTo)q.set('to',logTo);q.set('limit','50');const r=await request('admin/telegram/logs?'+q.toString(),token);L(r.rows||[]);LT(r.total||0)}
 useEffect(()=>{load().catch(e=>F(msg(e)));loadLogs().catch(e=>F(msg(e)));loadQueue().catch(()=>{})},[])
 useEffect(()=>{const timer=setInterval(()=>{loadLogs().catch(()=>{});loadQueue().catch(()=>{})},15000);return()=>clearInterval(timer)},[logCategory,logStatus,logSearch,logFrom,logTo])
 async function action(path:string){
  B(true);F('');N('')
  try{
   if(path==='webhook-info'){D(await request('admin/telegram/webhook-info',token));N('Диагностика получена непосредственно от Telegram.')}
   else if(path==='disconnect'){await request('admin/telegram/disconnect',token,{});T('');S('');D(null);await load();N('Интеграция отключена, сохранённые секреты удалены.');C(false)}
   else if(path==='verify'){const r=await request('admin/telegram/verify',token,{username,token:botToken,webhookSecret:secret});N('Бот подтверждён Telegram: @'+r.username)}
   else{await request('admin/telegram/save',token,{enabled,username,token:botToken,webhookSecret:secret});T('');S('');await load();N(enabled?'Бот проверен и подключён. Webhook зарегистрирован.':'Настройки сохранены, интеграция отключена.')}
  }catch(e){F(msg(e))}finally{B(false)}
 }
 if(!cfg)return <div className="mailSettings"><p>{error||'Загрузка настроек Telegram…'}</p></div>
 const input=(label:string,value:string,onChange:(v:string)=>void,placeholder:string,type='text')=><label>{label}<input type={type} value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder} autoComplete="off"/></label>
 return <div className="mailSettings">
  <div><h2><Send/>Единый Telegram-бот SlotGo</h2>
   <p>Секреты хранятся в зашифрованном виде в базе данных SlotGo. Они не передаются в браузер после сохранения и не требуют добавления в .env.</p>
   {input('Имя бота (без @)',username,U,'SlotGoNotifyBot')}
   {input('Токен бота',botToken,T,cfg.tokenSaved?'Сохранён — оставьте пустым без изменений':'Вставьте токен от BotFather','password')}
   {input('Секрет webhook',secret,S,cfg.secretSaved?'Сохранён — оставьте пустым без изменений':'Случайная строка: латиница, цифры, _ и -','password')}
   <label className="switch"><input type="checkbox" checked={enabled} onChange={e=>E(e.target.checked)}/> Включить Telegram-интеграцию на платформе</label>
   <button className="border wide" disabled={busy||!username||(!botToken&&!cfg.tokenSaved)||(!secret&&!cfg.secretSaved)} onClick={()=>action('verify')}>Проверить токен и имя бота</button>
   <button type="button" className="primary wide" disabled={busy||!username} onClick={()=>action('save')}>{busy?'Сохранение…':'Сохранить настройки'}</button>
   {cfg.configured&&<button className="danger wide" disabled={busy} onClick={()=>C(true)}>Отключить и удалить настройки</button>}
   <p role="status">{notice}</p>{error&&<p role="alert">{error}</p>}
  </div>
  <div><h2>Состояние интеграции</h2>
   <p>{cfg.enabled?'Бот включён. Клиенты могут добровольно подключить уведомления после записи.':cfg.configured?'Настройки сохранены, но интеграция выключена.':'Бот ещё не настроен.'}</p>
   <p>{cfg.publicUrlConfigured?'Публичный URL сайта задан. Webhook может быть зарегистрирован.':'Не задан публичный URL сайта. Для webhook настройте URL сайта в системных настройках.'}</p>
   {cfg.updatedAt&&<small>Последнее изменение: {new Date(cfg.updatedAt).toLocaleString('ru-RU')}</small>}
   <button className="border wide" disabled={busy||!cfg.tokenSaved} onClick={()=>action('webhook-info')}>Проверить webhook в Telegram</button>
   {diagnostics&&<section className="rateAssign" aria-live="polite">
    <h3>Ответ Telegram getWebhookInfo</h3>
    <p><b>Адрес:</b> {diagnostics.url||'Webhook не зарегистрирован в Telegram'}</p>
    <p><b>Ожидают доставки:</b> {diagnostics.pendingUpdateCount}</p>
    {diagnostics.lastErrorDate&&<p><b>Последняя ошибка:</b> {new Date(diagnostics.lastErrorDate*1000).toLocaleString('ru-RU')}</p>}
    {diagnostics.lastErrorMessage&&<p role="alert"><b>Сообщение Telegram:</b> {diagnostics.lastErrorMessage}</p>}
    {diagnostics.maxConnections&&<p><b>Максимум соединений:</b> {diagnostics.maxConnections}</p>}
    <p><b>Типы обновлений:</b> {diagnostics.allowedUpdates.length?diagnostics.allowedUpdates.join(', '):'по умолчанию Telegram'}</p>
    {diagnostics.url&&<p>Telegram зарегистрировал адрес. Если бот не отвечает, проверьте сообщение последней ошибки и доступность адреса webhook снаружи.</p>}
   </section>}
  </div>
  <div className="rateAssign" aria-live="polite">
   <div className="row"><h2>Очереди и обработчики</h2><button type="button" className="border" onClick={()=>loadQueue().catch(e=>F(msg(e)))}>Обновить состояние</button></div>
   {queue?<><div className="formGrid">
    <div><b>Входящие обновления</b><p>В очереди: {queue.incoming?.pending??0} · готовы: {queue.incoming?.due??0}</p><small>Возраст старейшего: {Math.round((queue.incoming?.oldestAgeMs??0)/1000)} сек.</small></div>
    <div><b>Уведомления</b><p>В очереди: {queue.notifications?.pending??0} · готовы: {queue.notifications?.due??0}</p><small>Клиентские: {queue.notifications?.clientPending??0} · команде: {queue.notifications?.teamPending??0}</small></div>
    <div><b>Worker входящих</b><p>{queue.workers?.incomingBusy?'Обрабатывает обновление':'Свободен'}</p></div>
    <div><b>Worker уведомлений</b><p>Клиенты: {queue.workers?.clientBusy?'Работает':'Свободен'} · команда: {queue.workers?.teamBusy?'Работает':'Свободен'}</p></div>
   </div>{(queue.incoming?.pending>0||queue.notifications?.pending>0)&&<p role="status">Есть задачи в очереди. Если число не уменьшается, проверьте ошибки ниже и состояние Telegram webhook.</p>}</>:<p>Состояние очередей пока недоступно.</p>}
  </div>
  <div className="rateAssign" aria-live="polite">
   <h2>Журнал событий Telegram</h2>
   <p>Всего записей: {logTotal}. Хранение — 30 дней, не более 5000 событий. Автообновление каждые 15 секунд. В деталях не сохраняются токены, телефоны, имена и тексты переписки.</p>
   <div className="formGrid">
    <label>Тип события<select value={logCategory} onChange={e=>LC(e.target.value)}><option value="">Все</option><option value="incoming">Входящие</option><option value="outgoing">Исходящие</option><option value="webhook">Webhook</option><option value="link">Подключение</option></select></label>
    <label>Результат<select value={logStatus} onChange={e=>LS(e.target.value)}><option value="">Все</option><option value="received">Получено</option><option value="attempt">Попытка</option><option value="success">Успешно</option><option value="error">Ошибка</option><option value="expired">Истекло</option><option value="reused">Повтор</option></select></label>
    <label>Поиск по событию или ошибке<input value={logSearch} onChange={e=>LQ(e.target.value)} placeholder="Например, update_processing"/></label>
    <label>С даты<input type="date" value={logFrom} onChange={e=>LF(e.target.value)}/></label>
    <label>По дату<input type="date" value={logTo} onChange={e=>LTo(e.target.value)}/></label>
   </div>
   <button type="button" className="border" disabled={busy} onClick={()=>loadLogs().catch(e=>F(msg(e)))}>Обновить журнал</button>
   {logs.length===0?<p>Событий по выбранным фильтрам пока нет.</p>:<div className="tableWrap"><table><thead><tr><th>Время</th><th>Категория</th><th>Событие</th><th>Результат</th><th>Детали</th></tr></thead><tbody>{logs.map((item:any)=><tr key={item.id}><td>{new Date(item.createdAt).toLocaleString("ru-RU")}</td><td>{item.category}</td><td>{item.event}</td><td>{item.status}</td><td>{item.message||"—"}</td></tr>)}</tbody></table></div>}
  </div>
  {confirm&&<div className="veil"><article role="dialog"><h2>Удалить настройки Telegram?</h2><p>Webhook будет отключён, токен и секрет будут удалены из базы, ожидающие сообщения очищены. Привязки клиентов останутся в базе, но отправка остановится.</p><button className="danger wide" disabled={busy} onClick={()=>action('disconnect')}>Отключить и удалить</button><button className="wide" onClick={()=>C(false)}>Отмена</button></article></div>}
 </div>
}

function PushAdminPanel({token}:{token:string}){
 const [cfg,set]=useState<any>(),[subject,S]=useState('mailto:admin@slotgo.ru'),[busy,B]=useState(false),[error,E]=useState(''),[notice,N]=useState('')
 async function load(){const r=await request('admin/push',token);set(r);if(r.subject)S(r.subject)}
 useEffect(()=>{load().catch(e=>E(msg(e)))},[])
 async function action(path:string,body:unknown){B(true);E('');N('');try{const r=await request('admin/push/'+path,token,body);if(path==='generate'){set(r);S(r.subject);N('Ключи сгенерированы и сохранены.')}else{await load();N('Контактный адрес сохранён.')}}catch(e){E(msg(e))}finally{B(false)}}
 if(!cfg)return <div className="mailSettings"><p>{error||'Загрузка настроек Push…'}</p></div>
 return <div className="mailSettings"><div>
  <h2><Bell/>Web Push для браузера и PWA</h2>
  <p>Ключи создаются и хранятся на сервере. Приватный ключ зашифрован ключом приложения и никогда не передаётся в браузер.</p>
  <label>Контакт владельца сервиса (VAPID subject)<input value={subject} maxLength={254} onChange={e=>S(e.target.value)} placeholder="mailto:admin@slotgo.ru"/></label>
  <button className="primary wide" disabled={busy||cfg.configured} onClick={()=>action('generate',{subject})}>{busy?'Сохранение…':cfg.configured?'Ключи уже созданы':'Сгенерировать и сохранить ключи'}</button>
  {cfg.configured&&<><label>Публичный ключ VAPID<input readOnly value={cfg.publicKey}/></label><button className="border wide" disabled={busy||subject===cfg.subject} onClick={()=>action('subject',{subject})}>Сохранить контактный адрес</button><small>Ключ создан: {new Date(cfg.updated).toLocaleString('ru-RU')}</small></>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </div><div><h2>Состояние</h2><p>{cfg.configured?'Push-уведомления настроены. Владельцы и сотрудники могут включить их в своих кабинетах.':'Ключи ещё не созданы. Нажмите кнопку генерации — переменные окружения не требуются.'}</p><p>Приватный ключ хранится в зашифрованном виде в базе данных приложения. Для шифрования используется постоянный ключ приложения из SLOTGO_KEY_FILE.</p></div></div>
}
