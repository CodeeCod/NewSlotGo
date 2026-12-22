import {useEffect,useState} from 'react'
import {ArrowLeft,CalendarDays,ChevronDown,ChevronLeft,ChevronRight,CircleHelp,Clock3,LogOut,MapPin,Phone,Plus,RefreshCw,Scissors,UserRound,X} from 'lucide-react'
import type {Account,Branch,Employee,LoadRow} from '@shared/team'
import {today,shift,time} from '@shared/model'
import {request} from './Owner'
import {Brand} from './Site'
import './workspace.css'

const message=(e:any)=>e.status&&e.status<500?e.message:'Нет связи с сервером. Повторите попытку.'
const hours=(m:number)=>Math.floor(m/60)+' ч'+(m%60?' '+m%60+' мин':'')
const pct=(n:number,d:number)=>d?Math.round(100*n/d)+'%':'Нет смен'
const week=['Пн','Вт','Ср','Чт','Пт','Сб','Вс']
export function Branches({a,update}:{a:Account,update:(b:Branch[])=>void}){
 const [draft,edit]=useState<Branch>(),[error,fail]=useState(''),[busy,wait]=useState(false)
 async function save(b:Branch){
  wait(true);fail('')
  try{update(await request('private/branches',a.token,b));edit(undefined)}catch(e){fail(message(e))}finally{wait(false)}
 }
 return <section className="workPanel">
 <div className="row"><h1>Филиалы</h1><button className="primary" onClick={()=>{fail('');edit({id:-1,name:'',address:'',active:true})}}><Plus/>Добавить филиал</button></div>
 <p>Назначьте сотрудников или посты в разделе «Сотрудники», а в разделе «Услуги» выберите филиалы для каждой услуги. Клиент увидит адрес, когда в нём есть доступные услуги с исполнителями.</p>
 {!draft&&error&&<p role="alert">{error}</p>}
 <div className="locationGrid">{a.branches.map(b=><div key={b.id} className="workCard">
 <h2><MapPin/>{b.name}</h2><p>{b.address||'Адрес не указан'}</p>
 <small>{b.active?'В команде: '+a.team.filter(e=>e.active&&(e.branch??0)===b.id).length:'В архиве'}</small>
 <div className="row"><button className="border" onClick={()=>{fail('');edit(b)}}>Изменить</button>
 {b.id!==0&&<button disabled={busy} onClick={()=>save({...b,active:!b.active})}>{b.active?'В архив':'Восстановить'}</button>}</div>
 </div>)}</div>
 {draft&&<div className="veil"><article role="dialog"><div className="row"><h2>{draft.id===-1?'Новый филиал':'Изменить филиал'}</h2><button aria-label="Закрыть" disabled={busy} onClick={()=>{edit(undefined);fail('')}}><X/></button></div>
 <form onSubmit={e=>{e.preventDefault();save(draft)}}>
 <label>Название филиала<input autoFocus required maxLength={60} value={draft.name} onChange={e=>edit({...draft,name:e.target.value})}/></label>
 <label>Адрес<input required maxLength={150} value={draft.address} onChange={e=>edit({...draft,address:e.target.value})}/></label>
 {error&&<p role="alert">{error}</p>}<button className="primary wide" disabled={busy}>Сохранить филиал</button></form></article></div>}
 </section>
}
export function Report({a}:{a:Account}){
 const [from,F]=useState(today),[to,T]=useState(shift(today(),6)),[location,B]=useState(-1),[rows,set]=useState<LoadRow[]>(),[error,fail]=useState(''),[rev,R]=useState(0)
 useEffect(()=>{
  let live=true;set(undefined);fail('')
  if(!from||!to){fail('Выберите обе даты.');return}
  request('private/load?from='+from+'&to='+to,a.token).then(r=>{if(live)set(r)}).catch(e=>{if(live)fail(message(e))})
  return ()=>{live=false}
 },[from,to,rev,a.token])
 const data=(rows||[]).filter(x=>location<0||x.branch===location)
 const total=(key:'count'|'minutes'|'capacity'|'amount')=>data.reduce((n,r)=>n+r[key],0)
 return <section className="workPanel"><div className="row"><h1>Загрузка команды</h1><button className="border" onClick={()=>R(rev+1)}><RefreshCw/>Обновить</button></div>
 <div className="reportFilter"><label>С<input type="date" value={from} onChange={e=>F(e.target.value)}/></label><label>По<input type="date" value={to} onChange={e=>T(e.target.value)}/></label>
 <label>Филиал<select value={location} onChange={e=>B(+e.target.value)}><option value={-1}>Все филиалы</option>{a.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label></div>
 <div className="quickRange">{[1,7,30].map(n=><button key={n} className="border" onClick={()=>{F(today());T(shift(today(),n-1))}}>{n===1?'Сегодня':n+' дней'}</button>)}</div>
 {error?<p role="alert">{error}</p>:!rows?<p>Загрузка…</p>:!data.length?<p>В этом филиале пока нет сотрудников или записей.</p>:<>
 <div className="reportTotals">{[['Загрузка',pct(total('minutes'),total('capacity'))],['Визиты',total('count')],['Занято',hours(total('minutes'))],['Сумма записей',total('amount').toLocaleString('ru')+' ₽']].map(([k,v])=><div className="workCard" key={k}><small>{k}</small><b>{v}</b></div>)}</div>
 <div className="workCard">{data.map(r=><div className="loadLine" key={r.staff+':'+r.branch}>
 <div><b>{r.name}</b><small>{a.branches.find(b=>b.id===r.branch)?.name}</small></div>
 <div><b>{pct(r.minutes,r.capacity)}</b><progress max={r.capacity||1} value={r.capacity?r.minutes:0}/><small>{hours(r.minutes)} из {hours(r.capacity)}</small></div>
 <div><b>{r.amount.toLocaleString('ru')} ₽</b><small>Записей: {r.count}</small></div></div>)}</div></>}
 <p>Загрузка = минуты записей / минуты смен по текущему графику. Обе даты включены, время московское. Если график менялся, оценка прошлых периодов приблизительная. Сумма записей не означает фактическую оплату.</p>
 </section>
}
type Entry={staff:number,email:string,ready:number,until:number}
export function Access({a,close}:{a:Account,close:()=>void}){
 const [list,set]=useState<Entry[]>(),[id,pick]=useState(a.team.find(e=>e.active)?.id),[code,C]=useState(''),[error,fail]=useState(''),[busy,wait]=useState(false)
 useEffect(()=>{request('private/directory',a.token).then(set).catch(e=>fail(message(e)))},[a.token])
 const current=list?.find(e=>e.staff===id)
 async function apply(action:string,email?:string){
  if(current&&!window.confirm('Текущий доступ сотрудника будет закрыт. Продолжить?'))return
  wait(true);fail('')
  try{const r=await request('private/access',a.token,{action,staff:id,email});set(r.list);C(r.code||'')}catch(e){fail(message(e))}finally{wait(false)}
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
type Agenda={company:string,person:Employee,location:Branch,rows:{id:number,name:string,phone:string,price:number,service:string,detail?:string,start:number,minutes:number,branch:string,date:string}[]}
export function StaffPortal({back}:{back:()=>void}){
 const recoveryToken=new URLSearchParams(window.location.search).get('token')||''
 const yandexParams=new URLSearchParams(window.location.hash.slice(1)),yandexToken=yandexParams.get('yandex')==='staff'?yandexParams.get('token')||'':''
 const [token,session]=useState(()=>yandexToken||localStorage.getItem('slotgo_staff_token')||''),[first,toggle]=useState(false),[day,D]=useState(today),[data,set]=useState<Agenda>(),[error,fail]=useState(''),[busy,wait]=useState(false),[rev,R]=useState(0)
 const [view,V]=useState<'agenda'|'profile'>('agenda'),[profileMenu,PM]=useState(false),[page,P]=useState(0),[expanded,E]=useState<number|null>(null)
 const weekStart=(value:string)=>{const d=new Date(value+'T00:00:00Z');return shift(value,-((d.getUTCDay()+6)%7))}
 const days=Array.from({length:7},(_,i)=>shift(weekStart(day),i))
 const dateLabel=(value:string,options:Intl.DateTimeFormatOptions={day:'2-digit',month:'2-digit'})=>new Intl.DateTimeFormat('ru-RU',{...options,timeZone:'UTC'}).format(new Date(value+'T00:00:00Z'))
 const rangeLabel=dateLabel(days[0],{day:'2-digit',month:'2-digit',year:'numeric'})+' – '+dateLabel(days[6],{day:'2-digit',month:'2-digit',year:'numeric'})
 useEffect(()=>{if(yandexToken){localStorage.setItem('slotgo_staff_token',yandexToken);window.history.replaceState({},'',window.location.pathname+window.location.search)}},[yandexToken])
 useEffect(()=>{
  if(!token||!day)return
  let live=true
  const load=()=>Promise.all(days.map(d=>request('staff/agenda?day='+d,token))).then(results=>{
   if(live){const firstDay=results[0];set({...firstDay,rows:results.flatMap((result,i)=>result.rows.map((row:any)=>({...row,date:days[i]}))).sort((a:any,b:any)=>a.start-b.start)});fail('')}
  }).catch(e=>{if(live){set(undefined);fail(message(e));if(e.status===401){localStorage.removeItem('slotgo_staff_token');session('')}}})
  load();const interval=setInterval(load,30000)
  return ()=>{live=false;clearInterval(interval)}
 },[token,day,rev])
 async function uploadMyAvatar(file:File){
  if(file.size>3*1024*1024||!['image/png','image/jpeg','image/webp'].includes(file.type)){fail('Выберите PNG, JPEG или WebP размером до 3 МБ.');return}
  const image=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('Не удалось прочитать файл.'));reader.readAsDataURL(file)})
  wait(true);fail('');try{const result=await request('staff/avatar',token,{image});set(current=>current?{...current,person:{...current.person,avatar:result.avatar}}:current)}catch(e){fail(message(e))}finally{wait(false)}
 }
 async function logout(){try{await request('staff/logout',token,{})}finally{localStorage.removeItem('slotgo_staff_token');session('');set(undefined);back()}}
 function go(d:string){D(d);P(0);E(null)}
 const visibleRows=(data?.rows||[]).slice(page*5,page*5+5),pages=Math.max(1,Math.ceil((data?.rows.length||0)/5))
 const initials=data?.person.name.trim().split(/\\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase()
 if(!token)return <div className="owner auth"><header><Brand/><button onClick={back}><ArrowLeft/>Назад</button></header><article>
  <h1>{recoveryToken?'Новый пароль':'Кабинет сотрудника'}</h1>{!recoveryToken&&<div className="toggle">{['Вход','Первый вход'].map((s,i)=><button key={s} className={first===!!i?'on':''} onClick={()=>{toggle(!!i);fail('')}}>{s}</button>)}</div>}
  <form key={String(first)+recoveryToken} onSubmit={async e=>{
   e.preventDefault();wait(true);fail('')
   try{const values=Object.fromEntries(new FormData(e.currentTarget));if(recoveryToken){await request('staff/password/reset','',{...values,token:recoveryToken});fail('Пароль изменён. Войдите с новым паролем.');window.history.replaceState({},'',window.location.pathname);return}const r=await request('staff/login','',values);localStorage.setItem('slotgo_staff_token',r.token);session(r.token);D(today())}catch(e){fail(message(e))}finally{wait(false)}
  }}>
   <label>Почта сотрудника<input type="email" name="email" autoComplete="email" required/></label>
   {!recoveryToken&&first&&<label>Код от владельца<input required name="code" autoComplete="off"/></label>}
   <label>{recoveryToken?'Новый пароль':first?'Придумайте пароль':'Пароль'}<input type="password" required minLength={8} maxLength={128} name="password" autoComplete={first?'new-password':'current-password'} placeholder="Не менее 8 символов"/></label>
   {error&&<p role="alert">{error}</p>}<button disabled={busy} className="primary wide">{recoveryToken?'Сохранить пароль':first?'Активировать кабинет':'Войти'}</button>
   <small>Для первого входа получите одноразовый код у владельца.</small></form>{!recoveryToken&&<button type="button" className="border wide" onClick={()=>window.location.assign('/api/auth/yandex/start?role=staff')}>Войти через Yandex ID</button>}{!first&&!recoveryToken&&<button className="link wide" onClick={()=>{const email=(document.querySelector('.owner.auth input[name=email]') as HTMLInputElement)?.value||'';wait(true);fail('');request('staff/password/request','',{email}).then(()=>fail('Если адрес привязан к активному кабинету, письмо со ссылкой отправлено.')).catch(e=>fail(message(e))).finally(()=>wait(false))}}>Забыли пароль?</button>}</article></div>
 return <div className="staffPortal">
  <header className="staffTopbar"><Brand/><button className="staffUserMenu" onClick={()=>PM(!profileMenu)} aria-expanded={profileMenu}>
   {data?.person.avatar?<img src={data.person.avatar} alt=""/>:<span className="staffTopAvatar">{initials||'С'}</span>}
   <span><b>{data?.person.name||'Сотрудник'}</b><small>Сотрудник</small></span><ChevronDown size={18}/>
  </button>{profileMenu&&<div className="staffDropdown"><button onClick={()=>{V('profile');PM(false)}}><UserRound/>Профиль</button><button onClick={logout}><LogOut/>Выйти</button></div>}</header>
  <aside className="staffSidebar">
   <nav><button className={view==='agenda'?'active':''} onClick={()=>V('agenda')}><CalendarDays/>Мои записи</button><button className={view==='profile'?'active':''} onClick={()=>V('profile')}><UserRound/>Профиль</button><button onClick={logout}><LogOut/>Выход</button></nav>
   <div className="staffHelp"><CircleHelp/><b>Нужна помощь?</b><span>Обратитесь<br/>к владельцу салона</span></div>
  </aside>
  <main className="staffMain">
   {view==='profile'?<section className="staffProfilePage"><h1>Профиль</h1>{data?<div className="staffProfileCard">
    <div className="staffProfileHeading">{data.person.avatar?<img className="staffPortalAvatar" src={data.person.avatar} alt="Аватар"/>:<span className="staffPortalAvatar staffPortalPlaceholder">{initials}</span>}<div><h2>{data.person.name}</h2><label className="avatarUpload">Изменить фото<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={event=>{const file=event.target.files?.[0];if(file)uploadMyAvatar(file);event.target.value=''}}/></label></div></div>
    <div className="staffProfileFields"><div><small>Организация</small><b>{data.company}</b></div><div><small>Филиал</small><b>{data.location.name}</b></div><div><small>Адрес</small><b>{data.location.address||'Не указан'}</b></div><div><small>Рабочие дни</small><b>{week.filter((_,i)=>data.person.days.includes(i)).join(', ')||'Не заданы'}</b></div><div><small>График</small><b>{time(data.person.from)} – {time(data.person.to)} МСК</b></div></div>
   </div>:<p>Загрузка профиля…</p>}</section>:<section className="staffAgendaPage">
    <div className="staffPageHeading"><h1>Мои записи</h1><label className="staffDateRange"><CalendarDays/><span>{rangeLabel}</span><input aria-label="Выбрать неделю" type="date" value={day} onChange={e=>go(e.target.value)}/><ChevronDown/></label></div>
    <div className="staffWeekNav"><button aria-label="Предыдущая неделя" onClick={()=>go(shift(day,-7))}><ChevronLeft/></button><button onClick={()=>go(today())}>Сегодня</button><button aria-label="Следующая неделя" onClick={()=>go(shift(day,7))}><ChevronRight/></button><button className="staffRefresh" onClick={()=>R(rev+1)}><RefreshCw/>Обновить</button></div>
    {error?<p role="alert">{error}</p>:!data?<p>Загрузка записей…</p>:<>
     <div className="staffWeekSummary"><b>{data.rows.length}</b><span>записей за неделю</span><i/> <b>{data.rows.reduce((sum,r)=>sum+r.price,0).toLocaleString('ru-RU')} ₽</b><span>сумма услуг</span></div>
     <div className="staffVisitList">{visibleRows.map(v=><article key={v.id+'-'+v.date} className="staffVisitCard">
      <div className="staffClient"><span className="staffClientAvatar">{v.name.trim().split(/\\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase()}</span><div><b>{v.name}</b><a href={'tel:'+v.phone}><Phone size={15}/>{v.phone}</a></div></div>
      <div className="staffService"><Scissors/><div><b>{v.service}</b><span>{v.detail||'Услуга'}</span><strong>{v.price.toLocaleString('ru-RU')} ₽</strong></div></div>
      <div className="staffVisitWhen"><span><Clock3/>{dateLabel(v.date,{day:'2-digit',month:'2-digit',year:'numeric'})}, {time(v.start)}</span><span><MapPin/>{v.branch}</span></div>
      <button className="staffDetails" aria-expanded={expanded===v.id} onClick={()=>E(expanded===v.id?null:v.id)}>{expanded===v.id?'Скрыть':'Подробнее'}</button>
      {expanded===v.id&&<div className="staffVisitDetails"><b>Длительность:</b> {v.minutes} мин <span>·</span> <b>Клиент:</b> {v.name} <span>·</span> <b>Телефон:</b> {v.phone}</div>}
     </article>)}</div>
     {!data.rows.length&&<div className="staffEmpty">На этой неделе записей нет.</div>}
     {pages>1&&<div className="staffPagination"><button aria-label="Предыдущая страница" disabled={page===0} onClick={()=>P(page-1)}><ChevronLeft/></button>{Array.from({length:pages},(_,i)=><button key={i} className={page===i?'active':''} onClick={()=>P(i)}>{i+1}</button>)}<button aria-label="Следующая страница" disabled={page===pages-1} onClick={()=>P(page+1)}><ChevronRight/></button></div>}
    </>}
   </section>}
   {error&&view==='profile'&&<p role="alert">{error}</p>}
  </main>
 </div>
}
