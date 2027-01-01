import {useEffect,useRef,useState} from 'react'
import {ArrowLeft,ChevronLeft,ChevronRight,MapPin,Plus,RefreshCw,X} from 'lucide-react'
import {weeklyShifts,type Account,type Branch,type Employee} from '@shared/team'
import {today,shift,time} from '@shared/model'
import {request} from './Owner'
import {Brand} from './Site'
import './workspace.css'
import {PushSettings} from './PushSettings'

const message=(e:any)=>e.status&&e.status<500?e.message:'Нет связи с сервером. Повторите попытку.'
const hours=(m:number)=>Math.floor(m/60)+' ч'+(m%60?' '+m%60+' мин':'')
const week=['Пн','Вт','Ср','Чт','Пт','Сб','Вс']
export function Branches({a,update}:{a:Account,update:(b:Branch[])=>void}){
 const [draft,edit]=useState<Branch>(),[error,fail]=useState(''),[busy,wait]=useState(false)
 const tokenRef=useRef(a.token);tokenRef.current=a.token
 useEffect(()=>{edit(undefined);fail('');wait(false)},[a.token])
 const branchLimit=a.plan.optionLimits?.branches??0,activeBranches=a.branches.filter(b=>b.active).length,atBranchLimit=branchLimit>0&&activeBranches>=branchLimit
 async function save(b:Branch){
  const token=a.token
  wait(true);fail('')
  try{
   const result=await request('private/branches',token,b)
   if(tokenRef.current!==token)return
   update(result);edit(undefined)
  }catch(e){if(tokenRef.current===token)fail(message(e))}
  finally{if(tokenRef.current===token)wait(false)}
 }
 return <section className="workPanel">
 <div className="row"><h1>Филиалы</h1><button className="primary" disabled={atBranchLimit} title={atBranchLimit?'Достигнут лимит филиалов по тарифу':''} onClick={()=>{fail('');edit({id:-1,name:'',address:'',active:true})}}><Plus/>Добавить филиал</button></div>
 <p>Активных филиалов: {activeBranches}{branchLimit?` из ${branchLimit}`:' · без лимита'}</p>
 <p>Назначьте сотрудников или посты в разделе «Сотрудники», а в разделе «Услуги» выберите филиалы для каждой услуги. Клиент увидит адрес, когда в нём есть доступные услуги с исполнителями.</p>
 {!draft&&error&&<p role="alert">{error}</p>}
 <div className="locationGrid">{a.branches.map(b=><div key={b.id} className="workCard">
 <h2><MapPin/>{b.name}</h2><p>{b.address||'Адрес не указан'}</p>
 <small>{b.active?'В команде: '+a.team.filter(e=>e.active&&(e.branch??0)===b.id).length:'В архиве'}</small>
 <div className="row"><button className="border" onClick={()=>{fail('');edit(b)}}>Изменить</button>
 {b.id!==0&&<button disabled={busy||(!b.active&&atBranchLimit)} title={!b.active&&atBranchLimit?'Достигнут лимит филиалов по тарифу':''} onClick={()=>save({...b,active:!b.active})}>{b.active?'В архив':'Восстановить'}</button>}</div>
 </div>)}</div>
 {draft&&<div className="veil"><article role="dialog"><div className="row"><h2>{draft.id===-1?'Новый филиал':'Изменить филиал'}</h2><button aria-label="Закрыть" disabled={busy} onClick={()=>{edit(undefined);fail('')}}><X/></button></div>
 <form onSubmit={e=>{e.preventDefault();save(draft)}}>
 <label>Название филиала<input autoFocus required maxLength={60} value={draft.name} onChange={e=>edit({...draft,name:e.target.value})}/></label>
 <label>Адрес<input required maxLength={150} value={draft.address} onChange={e=>edit({...draft,address:e.target.value})}/></label>
 {error&&<p role="alert">{error}</p>}<button className="primary wide" disabled={busy}>Сохранить филиал</button></form></article></div>}
 </section>
}
type ReportData={
 period:{from:string,to:string}
 totals:{count:number,minutes:number,amount:number,average:number}
 daily:{day:string,count:number,minutes:number,amount:number}[]
 services:{service:number,name:string,count:number,minutes:number,amount:number}[]
 staff:{staff:number,name:string,count:number,minutes:number,amount:number}[]
 branches:{branch:number,name:string,count:number,minutes:number,amount:number}[]
 records:{id:number,day:string,start:number,service:string,staff:string,branch:string,minutes:number,amount:number}[]
}
const rub=(value:number)=>value.toLocaleString('ru-RU')+' ₽'
const csvCell=(value:unknown)=>{const text=String(value??'');const safe=/^[=+@-]/.test(text.trimStart())?"'"+text:text;return '"'+safe.replace(/"/g,'""')+'"'}
type QrAnalyticsData={
 period:{from:string,to:string}
 totals:{scans:number,visits:number,starts:number,bookings:number,visitToStartRate:number,visitToBookingRate:number,startToBookingRate:number}
 daily:{day:string,scans:number,visits:number,starts:number,bookings:number}[]
 sources:{sourceType:string,sourceId:number,label:string,scans:number,visits:number,starts:number,bookings:number,conversion:number}[]
}
function QrAnalytics({a,from,to,branch,staff,refresh}:{a:Account,from:string,to:string,branch:number,staff:string,refresh:number}){
 const [data,setData]=useState<QrAnalyticsData>(),[error,fail]=useState('')
 useEffect(()=>{
  let live=true;setData(undefined);fail('')
  if(!from||!to){fail('Выберите обе даты.');return}
  const query=new URLSearchParams({from,to,branch:String(branch)})
  if(staff)query.set('staff',staff)
  request('private/qr-analytics?'+query.toString(),a.token).then(value=>{if(live)setData(value)}).catch(e=>{if(live)fail(message(e))})
  return ()=>{live=false}
 },[a.token,from,to,branch,staff,refresh])
 function exportCsv(){
  if(!data)return
  const lines=[
   ['Источник','Сканирования QR','Переходы','Начали запись','Создали запись','Конверсия в запись, %'],
   ...data.sources.map(row=>[row.label,row.scans,row.visits,row.starts,row.bookings,row.conversion]),
   ['Итого',data.totals.scans,data.totals.visits,data.totals.starts,data.totals.bookings,data.totals.visitToBookingRate],
   ['По дням','Дата','Сканирования QR','Переходы','Начали запись','Создали запись'],
   ...data.daily.map(row=>['День',row.day,row.scans,row.visits,row.starts,row.bookings])
  ]
  const csv='\uFEFF'+lines.map(row=>row.map(csvCell).join(';')).join('\r\n')
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}))
  const link=document.createElement('a');link.href=url;link.download='slotgo-qr-analytics-'+from+'-'+to+'.csv';link.click();URL.revokeObjectURL(url)
 }
 return <div className="qrAnalytics">
  <div className="row"><h2>QR-коды и источники</h2><button className="primary" disabled={!data} onClick={exportCsv}>Скачать CSV</button></div>
  {error?<p role="alert">{error}</p>:!data?<p>Загрузка QR-аналитики…</p>:<>
   <div className="reportTotals">
    {[
     ['Сканирования QR',String(data.totals.scans)],
     ['Переходы на запись',String(data.totals.visits)],
     ['Начали оформление',String(data.totals.starts)],
     ['Создали записи',String(data.totals.bookings)]
    ].map(([label,value])=><div className="workCard" key={label}><small>{label}</small><b>{value}</b></div>)}
   </div>
   <div className="workCard"><h2>Конверсия</h2>
    <div className="loadLine"><b>Переход → начало оформления</b><span>{data.totals.visitToStartRate}%</span></div>
    <div className="loadLine"><b>Переход → созданная запись</b><span>{data.totals.visitToBookingRate}%</span></div>
    <div className="loadLine"><b>Начало оформления → запись</b><span>{data.totals.startToBookingRate}%</span></div>
   </div>
   <div className="workCard"><h2>Источники переходов</h2>
    {data.sources.length?data.sources.map(row=><div className="loadLine" key={row.sourceType+':'+row.sourceId}>
     <div><b>{row.label}</b><small>{row.sourceType==='direct'?'Без QR-кода':row.sourceType==='organization'?'Основной QR-код':row.sourceType==='branch'?'QR филиала':'QR сотрудника'}</small></div>
     <span>{row.scans} скан. · {row.visits} переходов</span><span>{row.starts} начали</span><b>{row.bookings} записей · {row.conversion}%</b>
    </div>):<p>Пока нет переходов за выбранный период.</p>}
   </div>
   <div className="workCard"><h2>Динамика по дням</h2>
    {data.daily.some(row=>row.visits)?data.daily.filter(row=>row.visits||row.bookings).map(row=><div className="loadLine" key={row.day}>
     <b>{new Date(row.day+'T00:00:00Z').toLocaleDateString('ru-RU',{day:'numeric',month:'short',timeZone:'UTC'})}</b>
     <span>{row.scans} QR · {row.visits} переходов</span><span>{row.starts} начали</span><b>{row.bookings} записей</b>
    </div>):<p>За выбранный период переходов нет.</p>}
   </div>
  </>}
  <p>Сканирование QR учитывается как открытие специальной QR-ссылки, а переходы и действия — как уникальные сессии браузера для каждого источника. SlotGo не использует IP-адрес для идентификации клиента и не записывает имя или телефон в аналитические события. Повторная отправка одной записи не увеличивает счётчик созданных записей.</p>
 </div>
}
export function Report({a,crmEnabled=false}:{a:Account,crmEnabled?:boolean}){
 const [from,F]=useState(today),[to,T]=useState(shift(today(),6)),[branch,B]=useState(-1),[staff,S]=useState(''),[service,V]=useState(''),[data,set]=useState<ReportData>(),[error,fail]=useState(''),[busy,wait]=useState(false),[rev,R]=useState(0),[tab,setTab]=useState<'bookings'|'qr'|'clients'>('bookings')
 useEffect(()=>{
  let live=true;set(undefined);fail('')
  if(!from||!to){fail('Выберите обе даты.');return}
  const query=new URLSearchParams({from,to,branch:String(branch)})
  if(staff)query.set('staff',staff)
  if(service)query.set('service',service)
  request('private/report?'+query.toString(),a.token).then(value=>{if(live)set(value)}).catch(e=>{if(live)fail(message(e))})
  return ()=>{live=false}
 },[from,to,branch,staff,service,rev,a.token])
 function exportCsv(){
  if(!data)return
  const lines=[
   ['Раздел','Дата/название','Записей','Минут','Сумма услуг, RUB'],
   ['Итого',data.period.from+' — '+data.period.to,data.totals.count,data.totals.minutes,data.totals.amount],
   ...data.daily.map(r=>['По дням',r.day,r.count,r.minutes,r.amount]),
   ...data.services.map(r=>['По услугам',r.name,r.count,r.minutes,r.amount]),
   ...data.staff.map(r=>['По сотрудникам',r.name,r.count,r.minutes,r.amount]),
   ...data.branches.map(r=>['По филиалам',r.name,r.count,r.minutes,r.amount]),
   ['Записи','Дата / время','Услуга','Сотрудник','Филиал','Минуты','Сумма, RUB'],
   ...data.records.map(r=>['Запись',r.day+' '+time(r.start),r.service,r.staff,r.branch,r.minutes,r.amount])
  ]
  const csv='\uFEFF'+lines.map(row=>row.map(csvCell).join(';')).join('\r\n')
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}))
  const link=document.createElement('a');link.href=url;link.download='slotgo-report-'+from+'-'+to+'.csv';link.click();URL.revokeObjectURL(url)
 }
 const totals=data?.totals
 return <section className="workPanel"><div className="row"><h1>Статистика и отчёты</h1><div className="row"><button className="border" disabled={busy} onClick={()=>R(rev+1)}><RefreshCw/>Обновить</button>{tab==='bookings'&&<button className="primary" disabled={!data} onClick={exportCsv}>Скачать CSV для Excel</button>}</div></div>
 <div className="toggle"><button className={tab==='bookings'?'on':''} onClick={()=>setTab('bookings')}>Записи</button><button className={tab==='qr'?'on':''} onClick={()=>setTab('qr')}>QR-коды и источники</button>{crmEnabled&&<button className={tab==='clients'?'on':''} onClick={()=>setTab('clients')}>Клиенты и маркетинг</button>}</div>
 <div className="reportFilter"><label>С<input type="date" value={from} onChange={e=>F(e.target.value)}/></label><label>По<input type="date" value={to} onChange={e=>T(e.target.value)}/></label>
 <label>Филиал<select value={branch} onChange={e=>B(+e.target.value)}><option value={-1}>Все филиалы</option>{a.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
 <label>Сотрудник<select value={staff} onChange={e=>S(e.target.value)}><option value="">Все сотрудники</option>{a.team.map(e=><option key={e.id} value={e.id}>{e.name}</option>)}</select></label>
 {tab==='bookings'&&<label>Услуга<select value={service} onChange={e=>V(e.target.value)}><option value="">Все услуги</option>{a.catalog.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}</div>
 <div className="quickRange">{[1,7,30,90].map(n=><button key={n} className="border" onClick={()=>{F(today());T(shift(today(),n-1))}}>{n===1?'Сегодня':n+' дней'}</button>)}</div>
 {tab==='clients'?<ClientAnalytics a={a} from={from} to={to} branch={branch} staff={staff} refresh={rev}/>:tab==='qr'?<QrAnalytics a={a} from={from} to={to} branch={branch} staff={staff} refresh={rev}/>:<>
 {error?<p role="alert">{error}</p>:!data?<p>Загрузка отчёта…</p>:<>
 <div className="reportTotals">{[['Записи',String(totals!.count)],['Занято',hours(totals!.minutes)],['Сумма услуг',rub(totals!.amount)],['Средняя сумма записи',rub(totals!.average)]].map(([k,v])=><div className="workCard" key={k}><small>{k}</small><b>{v}</b></div>)}</div>
 <div className="workCard"><h2>Динамика по дням</h2>{data.daily.some(r=>r.count)?data.daily.filter(r=>r.count).map(r=><div className="loadLine" key={r.day}><b>{new Date(r.day+'T00:00:00Z').toLocaleDateString('ru-RU',{day:'numeric',month:'short',timeZone:'UTC'})}</b><span>{r.count} записей</span><span>{hours(r.minutes)}</span><b>{rub(r.amount)}</b></div>):<p>За выбранный период записей нет.</p>}</div>
 <div className="workCard"><h2>Популярные услуги</h2>{data.services.length?data.services.map(r=><div className="loadLine" key={r.service}><b>{r.name}</b><span>{r.count} записей</span><span>{hours(r.minutes)}</span><b>{rub(r.amount)}</b></div>):<p>Нет данных по услугам.</p>}</div>
 <div className="workCard"><h2>Сотрудники</h2>{data.staff.length?data.staff.map(r=><div className="loadLine" key={r.staff}><b>{r.name}</b><span>{r.count} записей · {hours(r.minutes)}</span><b>{rub(r.amount)}</b></div>):<p>Нет данных по сотрудникам.</p>}</div>
 <div className="workCard"><h2>Филиалы</h2>{data.branches.length?data.branches.map(r=><div className="loadLine" key={r.branch}><b>{r.name}</b><span>{r.count} записей</span><span>{hours(r.minutes)}</span><b>{rub(r.amount)}</b></div>):<p>Нет данных по филиалам.</p>}</div>
 <div className="workCard"><h2>Список записей</h2>{data.records.length?data.records.slice(0,100).map(r=><div className="loadLine" key={r.id}><div><b>{r.day} · {time(r.start)}</b><small>{r.service} · {r.staff} · {r.branch}</small></div><span>{hours(r.minutes)}</span><b>{rub(r.amount)}</b></div>):<p>Нет записей за выбранный период.</p>}{data.records.length>100&&<p>Показаны первые 100 записей. Полный список доступен в CSV.</p>}</div>
 </>}
 <p>Отчёт учитывает сохранённые записи за период, выбранные фильтры и сохранённые версии услуг. «Сумма услуг» — расчётная стоимость записей, а не подтверждённая оплата или бухгалтерская выручка. Удалённые/отменённые записи не входят в выборку. Даты и время — московские; период не более 366 дней.</p>
 </>}
 </section>
}
type Entry={staff:number,email:string,ready:number,until:number}
export function Access({a,close}:{a:Account,close:()=>void}){
 const [list,set]=useState<Entry[]>(),[id,pick]=useState(a.team.find(e=>e.active)?.id),[code,C]=useState(''),[error,fail]=useState(''),[busy,wait]=useState(false)
 const tokenRef=useRef(a.token);tokenRef.current=a.token
 useEffect(()=>{let active=true;set(undefined);C('');fail('');wait(false);request('private/directory',a.token).then(value=>{if(active)set(value)}).catch(e=>{if(active)fail(message(e))});return()=>{active=false}},[a.token])
 const current=list?.find(e=>e.staff===id)
 async function apply(action:string,email?:string){
  if(current&&!window.confirm('Текущий доступ сотрудника будет закрыт. Продолжить?'))return
  const requestToken=a.token;wait(true);fail('')
  try{const r=await request('private/access',requestToken,{action,staff:id,email});if(tokenRef.current!==requestToken)return;set(r.list);C(r.code||'')}catch(e){if(tokenRef.current===requestToken)fail(message(e))}finally{if(tokenRef.current===requestToken)wait(false)}
 }
 return <div className="veil"><article role="dialog"><div className="row"><h2>Личный кабинет сотрудника</h2><button disabled={busy} aria-label="Закрыть" onClick={close}><X/></button></div>
 <p>Сотрудник увидит только свои смены и записи, включая телефон клиента и стоимость услуги в каждой записи. Настройки организации и отчёты ему недоступны.</p>
 <label>Сотрудник<select disabled={busy} value={id} onChange={e=>{pick(+e.target.value);C('');fail('')}}>{a.team.filter(e=>e.active).map(e=><option key={e.id} value={e.id}>{e.name} · {a.branches.find(b=>b.id===e.branch)?.name}</option>)}</select></label>
 {list&&<form key={id} onSubmit={e=>{e.preventDefault();apply('invite',String(new FormData(e.currentTarget).get('email')))}}><label>Почта сотрудника<input name="email" type="email" required defaultValue={current?.email}/></label>
 {current&&<p>{current.ready?'Доступ открыт':current.until>Date.now()?'Ожидается первый вход':'Код истёк'}</p>}
 {code&&<div className="inviteBox">Передайте код лично. Он действует 24 часа и показывается один раз.<input aria-label="Код приглашения" readOnly value={code} onFocus={e=>e.target.select()}/><small>Войти → Я сотрудник → Первый вход. Письмо не отправляется.</small></div>}
 <button className="primary wide" disabled={busy}>{current?'Выдать новый код':'Создать приглашение'}</button>
 {current&&<button className="danger wide" type="button" disabled={busy} onClick={()=>apply('revoke')}>Отозвать доступ</button>}</form>}
 {error&&<p role="alert">{error}</p>}</article></div>
}
function StaffTelegramSettings({token}:{token:string}){
 const [settings,setSettings]=useState<{enabled:boolean,linked:boolean,configured:boolean}|null>(null)
 const [link,setLink]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('')
 const tokenRef=useRef(token);tokenRef.current=token
 useEffect(()=>{let active=true;setSettings(null);setLink('');setNotice('');setBusy(false);request('staff/telegram',token).then(value=>{if(active)setSettings(value)}).catch(()=>{if(active)setNotice('Не удалось загрузить настройки Telegram.')});return()=>{active=false}},[token])
 async function toggle(enabled:boolean){const requestToken=token;setBusy(true);setNotice('');try{const value=await request('staff/telegram',requestToken,{enabled});if(tokenRef.current!==requestToken)return;setSettings(value);setNotice('Настройки сохранены.')}catch(e){if(tokenRef.current===requestToken)setNotice(message(e))}finally{if(tokenRef.current===requestToken)setBusy(false)}}
 async function connect(){const requestToken=token;setBusy(true);setNotice('');setLink('');try{const value=await request('staff/telegram/link',requestToken,{});if(tokenRef.current!==requestToken)return;setLink(value.url);setNotice('Ссылка действует 15 минут. Откройте её и нажмите Start в Telegram.')}catch(e){if(tokenRef.current===requestToken)setNotice(message(e))}finally{if(tokenRef.current===requestToken)setBusy(false)}}
 return <div className="staffTelegramSettings"><h3>Уведомления в Telegram</h3>
 {!settings?<p>{notice||'Загрузка настроек…'}</p>:<>
 {!settings.configured&&<p>Telegram-бот ещё не настроен суперадминистратором.</p>}
 <label><input type="checkbox" checked={settings.enabled} disabled={busy} onChange={e=>toggle(e.target.checked)}/> Получать уведомления о моих записях</label>
 <p>{settings.linked?'Telegram подключён.':'Telegram ещё не подключён.'}</p>
 <button type="button" className="border" disabled={busy||!settings.configured} onClick={connect}>{busy?'Подождите…':settings.linked?'Создать новую ссылку':'Подключить Telegram'}</button>
 {link&&<p><a href={link} target="_blank" rel="noreferrer">Открыть ссылку подключения в Telegram</a></p>}
 {notice&&<p role="status">{notice}</p>}
 </>}
 </div>
}
type Agenda={features?:{push:boolean,telegram:boolean},company:string,person:Employee,location:Branch,rows:{id:number,name:string,price:number,service:string,detail?:string,start:number,minutes:number,branch:string}[]}
export function StaffPortal({back}:{back:()=>void}){
 const recoveryToken=new URLSearchParams(window.location.search).get('token')||''
 const yandexParams=new URLSearchParams(window.location.hash.slice(1)),yandexToken=yandexParams.get('yandex')==='staff'?yandexParams.get('token')||'':''
 const [token,session]=useState(()=>yandexToken||localStorage.getItem('slotgo_staff_token')||''),[first,toggle]=useState(false),[day,D]=useState(today),[data,set]=useState<Agenda>(),[error,fail]=useState(''),[busy,wait]=useState(false),[rev,R]=useState(0)
 const staffTokenRef=useRef(token);staffTokenRef.current=token
 useEffect(()=>{if(yandexToken){localStorage.setItem('slotgo_staff_token',yandexToken);window.history.replaceState({},'',window.location.pathname+window.location.search)}},[yandexToken])
 useEffect(()=>{set(undefined);fail('');wait(false)},[token])
 useEffect(()=>{
  if(!token||!day)return
  let live=true
  const load=()=>request('staff/agenda?day='+day,token).then(d=>{if(live){set(d);fail('')}}).catch(e=>{if(live){set(undefined);fail(message(e));if(e.status===401){localStorage.removeItem('slotgo_staff_token');session('')}}})
  load();const interval=setInterval(load,30000)
  return ()=>{live=false;clearInterval(interval)}
 },[token,day,rev])
 async function uploadMyAvatar(file:File){
 const requestToken=token
 if(file.size>3*1024*1024||!['image/png','image/jpeg','image/webp'].includes(file.type)){fail('Выберите PNG, JPEG или WebP размером до 3 МБ.');return}
 const image=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('Не удалось прочитать файл.'));reader.readAsDataURL(file)})
 if(staffTokenRef.current!==requestToken)return
 wait(true);fail('');try{const result=await request('staff/avatar',requestToken,{image});if(staffTokenRef.current!==requestToken)return;set(current=>current?{...current,person:{...current.person,avatar:result.avatar}}:current)}catch(e){if(staffTokenRef.current===requestToken)fail(message(e))}finally{if(staffTokenRef.current===requestToken)wait(false)}
}
 function go(d:string){set(undefined);D(d)}
 if(!token)return <div className="owner auth"><header><Brand/><button onClick={back}><ArrowLeft/>Назад</button></header><article>
 <h1>{recoveryToken?'Новый пароль':'Кабинет сотрудника'}</h1>{!recoveryToken&&<div className="toggle">{['Вход','Первый вход'].map((s,i)=><button key={s} className={first===!!i?'on':''} onClick={()=>{toggle(!!i);fail('')}}>{s}</button>)}</div>}
 <form key={String(first)+recoveryToken} onSubmit={async e=>{
  e.preventDefault();wait(true);fail('')
  try{const data=Object.fromEntries(new FormData(e.currentTarget));if(recoveryToken){await request('staff/password/reset','',{...data,token:recoveryToken});fail('Пароль изменён. Войдите с новым паролем.');window.history.replaceState({},'',window.location.pathname);return}const r=await request('staff/login','',data);localStorage.setItem('slotgo_staff_token',r.token);session(r.token);D(today())}catch(e){fail(message(e))}finally{wait(false)}
 }}>
 <label>Почта сотрудника<input type="email" name="email" autoComplete="email" required/></label>
 {!recoveryToken&&first&&<label>Код от владельца<input required name="code" autoComplete="off"/></label>}
 <label>{recoveryToken?'Новый пароль':first?'Придумайте пароль':'Пароль'}<input type="password" required minLength={8} maxLength={128} name="password" autoComplete={first?'new-password':'current-password'} placeholder="Не менее 8 символов"/></label>
 {error&&<p role="alert">{error}</p>}<button disabled={busy} className="primary wide">{recoveryToken?'Сохранить пароль':first?'Активировать кабинет':'Войти'}</button>
 <small>Для первого входа получите одноразовый код у владельца.</small></form>{!recoveryToken&&<button type="button" className="border wide" onClick={()=>window.location.assign('/api/auth/yandex/start?role=staff')}>Войти через Yandex ID</button>}{!first&&!recoveryToken&&<button className="link wide" onClick={()=>{const email=(document.querySelector('.owner.auth input[name=email]') as HTMLInputElement)?.value||'';wait(true);fail('');request('staff/password/request','',{email}).then(()=>fail('Если адрес привязан к активному кабинету, письмо со ссылкой отправлено.')).catch(e=>fail(message(e))).finally(()=>wait(false))}}>Забыли пароль?</button>}</article></div>
 return <div className="owner"><header><Brand/><a className="staffHelpLink" href="/help">Справка</a><button className="logout" onClick={async()=>{const requestToken=token;try{await request('staff/logout',requestToken,{})}finally{if(staffTokenRef.current===requestToken){localStorage.removeItem('slotgo_staff_token');session('');set(undefined);back()}}}}>Выйти</button></header>
 <div className="myAgenda"><div className="row"><h1>Мои записи</h1><button onClick={()=>R(rev+1)}><RefreshCw/>Обновить</button></div>
 <div className="daySelect"><button aria-label="Вчера" disabled={!day} onClick={()=>go(shift(day,-1))}><ChevronLeft/></button><input type="date" aria-label="День" value={day} onChange={e=>go(e.target.value)}/><button aria-label="Завтра" disabled={!day} onClick={()=>go(shift(day,1))}><ChevronRight/></button><button className="border" onClick={()=>{D(today());R(rev+1)}}>Сегодня</button></div>
 {error?<p role="alert">{error}</p>:!data?<p>{day?'Загрузка…':'Выберите дату'}</p>:<>
 <div className="workCard staffProfile">{data.features?.push&&<PushSettings token={token}/>} {data.features?.telegram&&<StaffTelegramSettings token={token}/>} {!data.features?.push&&!data.features?.telegram&&<p>Интеграции Push и Telegram недоступны на текущем тарифе.</p>}<div className="staffProfileHeading">{data.person.avatar?<img className="staffPortalAvatar" src={data.person.avatar} alt="Аватар"/>:<span className="staffPortalAvatar staffPortalPlaceholder">{data.person.name.trim().split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase()}</span>}<div><h2>{data.person.name}</h2><label className="avatarUpload">Изменить фото<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={event=>{const file=event.target.files?.[0];if(file)uploadMyAvatar(file);event.target.value=''}}/></label></div></div><p>{data.company} · {data.location.name} · {data.location.address}</p><b>{weeklyShifts(data.person).map(s=>week[s.day]+' '+time(s.from)+'–'+time(s.to)).join(' · ')} · МСК</b></div>
 <h3>Визитов: {data.rows.length} · {hours(data.rows.reduce((s,r)=>s+r.minutes,0))}</h3>
 {data.rows.map(v=><div key={v.id} className="workCard personalVisit"><b>{time(v.start)} – {time(v.start+v.minutes)}</b><h3>{v.service}</h3><p>{v.name} · {v.branch}</p><p className="visitContact"><span>Контакты клиента доступны владельцу</span><b>{v.price.toLocaleString('ru-RU')} ₽</b></p>{v.detail&&<p>{v.detail}</p>}</div>)}
 {!data.rows.length&&<p>На этот день записей нет.</p>}</>}</div></div>
}


type ClientAnalyticsData={
 period:{from:string,to:string,previousFrom:string,previousTo:string,lostAfterDays:number}
 totals:{completedVisits:number,activeClients:number,repeatClients:number,repeatVisits:number,repeatRate:number,returningClients:number,previousClients:number,retentionRate:number,newClients:number,amount:number,averageCheck:number,lifetimeValueTotal:number,lifetimeValueAverage:number,lostClients:number}
 employees:{staff:number,name:string,completed:number,noShows:number,noShowRate:number,uniqueClients:number,repeatClients:number,amount:number,average:number}[]
 lost:{clientId:number,name:string,phone:string,lastVisit:string,daysSince:number,visits:number,lifetimeValue:number}[]
 marketing:{sourceType:string,sourceId:number,name:string,views:number,starts:number,bookings:number,completed:number,amount:number,bookingConversion:number,completionRate:number}[]
}
export function ClientAnalytics({a,from,to,branch,staff,refresh}:{a:Account,from:string,to:string,branch:number,staff:string,refresh:number}){
 const [data,setData]=useState<ClientAnalyticsData>(),[error,fail]=useState(''),[lostAfter,setLostAfter]=useState(90)
 const [campaigns,setCampaigns]=useState<Array<{id:number,name:string,active:number}>>([]),[bookingSlug,setBookingSlug]=useState<string|null>(null),[campaignName,setCampaignName]=useState(''),[campaignError,setCampaignError]=useState(''),[campaignBusy,setCampaignBusy]=useState(false)
 const tokenRef=useRef(a.token);tokenRef.current=a.token
 useEffect(()=>{
  let live=true;setData(undefined);fail('')
  if(!from||!to){fail('Выберите обе даты.');return}
  const query=new URLSearchParams({from,to,branch:String(branch),lostAfterDays:String(lostAfter)})
  if(staff)query.set('staff',staff)
  request('private/client-analytics?'+query.toString(),a.token).then(value=>{if(live)setData(value)}).catch(e=>{if(live)fail(message(e))})
  return ()=>{live=false}
 },[a.token,from,to,branch,staff,refresh,lostAfter])
 useEffect(()=>{let live=true;setCampaigns([]);setBookingSlug(null);setCampaignName('');setCampaignError('');setCampaignBusy(false);request('private/marketing-campaigns',a.token).then(value=>{if(live){setCampaigns(value.items||[]);setBookingSlug(value.bookingSlug||null)}}).catch(e=>{if(live)setCampaignError(message(e))});return()=>{live=false}},[a.token])
 async function addCampaign(){const name=campaignName.trim(),token=a.token;if(!name||campaignBusy)return;setCampaignBusy(true);setCampaignError('');try{const created=await request('private/marketing-campaigns',token,{name});if(tokenRef.current!==token)return;setCampaigns(items=>[created,...items]);setCampaignName('')}catch(e){if(tokenRef.current===token)setCampaignError(message(e))}finally{if(tokenRef.current===token)setCampaignBusy(false)}}
 async function toggleCampaign(item:{id:number,name:string,active:number}){const token=a.token;try{await request('private/marketing-campaigns/'+item.id+'/active',token,{active:!item.active});if(tokenRef.current!==token)return;setCampaigns(items=>items.map(row=>row.id===item.id?{...row,active:item.active?0:1}:row))}catch(e){if(tokenRef.current===token)setCampaignError(message(e))}}
 const money=(value:number)=>rub(value)
 return <div className="qrAnalytics">
  <div className="row"><h2>Аналитика клиентов</h2><label>Считать потерянным после<select value={lostAfter} onChange={e=>setLostAfter(Number(e.target.value))}><option value={60}>60 дней</option><option value={90}>90 дней</option><option value={120}>120 дней</option><option value={180}>180 дней</option><option value={365}>365 дней</option></select></label></div>
  {error?<p role="alert">{error}</p>:!data?<p>Загрузка аналитики клиентов…</p>:<>
   <div className="reportTotals">
    {[
     ['Завершённые посещения',String(data.totals.completedVisits)],
     ['Активные клиенты',String(data.totals.activeClients)],
     ['Повторные посещения',String(data.totals.repeatVisits)],
     ['Повторные клиенты',data.totals.repeatClients+' · '+data.totals.repeatRate+'%'],
     ['Удержание',data.totals.retentionRate+'%'],
     ['Средний чек',money(data.totals.averageCheck)],
     ['Средний LTV',money(data.totals.lifetimeValueAverage)],
     ['Новые клиенты',String(data.totals.newClients)],
     ['Потерянные клиенты',String(data.totals.lostClients)]
    ].map(([label,value])=><div className="workCard" key={label}><small>{label}</small><b>{value}</b></div>)}
   </div>
   <div className="workCard"><h2>Повторные посещения и удержание</h2>
    <div className="loadLine"><b>Повторно посетили в периоде</b><span>{data.totals.repeatClients} из {data.totals.activeClients}</span><b>{data.totals.repeatRate}%</b></div>
    <div className="loadLine"><b>Вернулись из предыдущего периода</b><span>{data.totals.returningClients} из {data.totals.previousClients}</span><b>{data.totals.retentionRate}%</b></div>
    <small>Для удержания сравниваются два последовательных периода одинаковой продолжительности: {data.period.previousFrom} — {data.period.previousTo} и {data.period.from} — {data.period.to}.</small>
   </div>
   <div className="workCard"><h2>Ценность клиентской базы</h2>
    <div className="loadLine"><b>Расчётная стоимость завершённых услуг за период</b><b>{money(data.totals.amount)}</b></div>
    <div className="loadLine"><b>Суммарный LTV клиентской базы</b><b>{money(data.totals.lifetimeValueTotal)}</b></div>
    <small>LTV рассчитывается по истории завершённых посещений клиента за всё доступное время.</small>
   </div>
   <div className="workCard"><h2>Эффективность сотрудников</h2>
    {data.employees.length?data.employees.map(row=><div className="loadLine" key={row.staff}><div><b>{row.name}</b><small>{row.uniqueClients} клиентов · {row.repeatClients} повторных</small></div><span>{row.completed} завершено · {row.noShows} неявок ({row.noShowRate}%)</span><b>{money(row.amount)}</b></div>):<p>Нет посещений за выбранный период.</p>}
   </div>
   <div className="workCard"><h2>Потерянные клиенты</h2>
    {data.lost.length?data.lost.map(row=><div className="loadLine" key={row.clientId}><div><b>{row.name}</b><small>{row.phone} · последнее посещение {row.lastVisit} · {row.daysSince} дн. назад</small></div><span>{row.visits} посещений</span><b>{money(row.lifetimeValue)}</b></div>):<p>Потерянных клиентов по выбранному порогу нет.</p>}
    {data.lost.length===100&&<small>Показаны первые 100 клиентов с самым давним посещением.</small>}
   </div>
   <div className="workCard"><h2>Маркетинговые кампании</h2><p>Создайте отдельную ссылку для каждой рекламной кампании. Созданные по ней записи будут связаны с кампанией.</p><div className="row"><input aria-label="Название кампании" placeholder="Например, Реклама ВКонтакте — декабрь" maxLength={80} value={campaignName} onChange={e=>setCampaignName(e.target.value)}/><button className="primary" type="button" disabled={!campaignName.trim()||campaignBusy} onClick={addCampaign}>{campaignBusy?'Создание…':'Создать кампанию'}</button></div>{campaignError&&<p role="alert">{campaignError}</p>}{campaigns.length?campaigns.map(item=>{const url=bookingSlug?window.location.origin+'/book/'+bookingSlug+'?sg_campaign='+item.id:'';return <div className="loadLine" key={item.id}><div><b>{item.name}</b><small>{item.active?'Активна':'Отключена'}</small>{url?<input aria-label={'Ссылка кампании '+item.name} readOnly value={url}/>:<small>Включите публичную онлайн-запись, чтобы получить ссылку.</small>}</div><div className="row">{url&&<button className="border" type="button" onClick={()=>void navigator.clipboard?.writeText(url)}>Копировать ссылку</button>}<button className="border" type="button" onClick={()=>toggleCampaign(item)}>{item.active?'Отключить':'Включить'}</button></div></div>}):<p>Кампании ещё не созданы.</p>}</div>
   <div className="workCard"><h2>Эффективность маркетинговых источников</h2>
    {data.marketing.length?data.marketing.map(row=><div className="loadLine" key={row.sourceType+':'+row.sourceId}><div><b>{row.name}</b><small>{row.views} переходов · {row.starts} начали запись · конверсия {row.bookingConversion}%</small></div><span>{row.bookings} записей · {row.completed} завершено ({row.completionRate}%)</span><b>{money(row.amount)}</b></div>):<p>Нет данных об источниках привлечения за выбранный период.</p>}
    <small>Эффективность оценивается по атрибуции публичной записи: переходы, начало оформления, созданные записи и завершённые посещения. Доступны прямая ссылка, QR организации, филиалы, сотрудники и именованные кампании.</small>
   </div>
   <p>Суммы основаны на сохранённой цене услуги (или фактической сумме, если она зафиксирована в записи). Это оценка стоимости оказанных услуг, а не сведения об оплатах или кассовой выручке. SlotGo не принимает платежи клиентов организаций. Для аналитики используется карточка клиента; email не требуется.</p>
  </>}
 </div>
}
