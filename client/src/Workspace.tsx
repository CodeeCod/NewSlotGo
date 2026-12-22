import {useEffect,useState} from 'react'
import {ArrowLeft,CalendarDays,CalendarCheck,ChevronDown,ChevronLeft,ChevronRight,Clock3,LogOut,MapPin,Phone,Plus,RefreshCw,Scissors,UserRound,X,CircleHelp} from 'lucide-react'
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
type Agenda={company:string,person:Employee,location:Branch,rows:{id:number,name:string,phone:string,price:number,service:string,detail?:string,start:number,minutes:number,branch:string,day:string}[]}
const dateText=(value:string,options:Intl.DateTimeFormatOptions)=>new Date(value+'T12:00:00').toLocaleDateString('ru-RU',options)
export function StaffPortal({back}:{back:()=>void}){
 const recoveryToken=new URLSearchParams(window.location.search).get('token')||''
 const yandexParams=new URLSearchParams(window.location.hash.slice(1)),yandexToken=yandexParams.get('yandex')==='staff'?yandexParams.get('token')||'':''
 const [token,session]=useState(()=>yandexToken||localStorage.getItem('slotgo_staff_token')||''),[first,toggle]=useState(false),[day,D]=useState(today),[data,set]=useState<Agenda>(),[error,fail]=useState(''),[busy,wait]=useState(false),[rev,R]=useState(0),[profileOpen,showProfile]=useState(false),[expanded,expand]=useState<number[]>([])
 useEffect(()=>{if(yandexToken){localStorage.setItem('slotgo_staff_token',yandexToken);window.history.replaceState({},'',window.location.pathname+window.location.search)}},[yandexToken])
 useEffect(()=>{
  if(!token||!day)return
  let live=true
  const dates=Array.from({length:7},(_,i)=>shift(day,i))
  const load=()=>Promise.all(dates.map(d=>request('staff/agenda?day='+d,token).then((agenda:Agenda)=>({agenda,day:d})))).then(results=>{
   if(live){const first=results[0].agenda;set({...first,rows:results.flatMap(({agenda,day:d})=>agenda.rows.map(row=>({...row,day:d}))).sort((a,b)=>a.day.localeCompare(b.day)||a.start-b.start)});fail('')}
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
 function go(d:string){set(undefined);D(d);expand([])}
 const avatar=data?.person.avatar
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
 return <div className="owner staffPortal">
  <header className="staffTopbar"><Brand/><button className="staffUserMenu" onClick={()=>showProfile(!profileOpen)} aria-expanded={profileOpen}>
   {avatar?<img className="staffTopAvatar" src={avatar} alt=""/>:<span className="staffTopAvatar staffPortalPlaceholder">{initials}</span>}
   <span><b>{data?.person.name||'Сотрудник'}</b><small>Сотрудник</small></span><ChevronDown/>
  </button></header>
  <div className="staffLayout">
   <aside className="staffSidebar">
    <nav aria-label="Меню сотрудника">
     <button className={!profileOpen?'selected':''} onClick={()=>showProfile(false)}><CalendarCheck/>Мои записи</button>
     <button className={profileOpen?'selected':''} onClick={()=>showProfile(true)}><UserRound/>Профиль</button>
     <button onClick={logout}><LogOut/>Выход</button>
    </nav>
    <div className="staffHelp"><CircleHelp/><b>Нужна помощь?</b><p>Обратитесь к владельцу салона или организации.</p></div>
   </aside>
   <main className="staffMain">
    {profileOpen?<section className="staffProfilePage">
     <div className="staffPageHeading"><div><h1>Профиль</h1><p>Личные данные и рабочее расписание</p></div></div>
     {!data?<p>{error||'Загрузка профиля…'}</p>:<div className="staffProfileCard">
      <div className="staffProfileHeading">{avatar?<img className="staffPortalAvatar" src={avatar} alt="Аватар"/>:<span className="staffPortalAvatar staffPortalPlaceholder">{initials}</span>}<div><h2>{data.person.name}</h2><label className="avatarUpload">Изменить фото<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={event=>{const file=event.target.files?.[0];if(file)uploadMyAvatar(file);event.target.value=''}}/></label></div></div>
      <dl><dt>Организация</dt><dd>{data.company}</dd><dt>Филиал</dt><dd>{data.location.name}</dd><dt>Адрес</dt><dd>{data.location.address||'Не указан'}</dd><dt>Рабочие дни</dt><dd>{week.filter((_,i)=>data.person.days.includes(i)).join(', ')||'Не указаны'}</dd><dt>График</dt><dd>{time(data.person.from)} – {time(data.person.to)} МСК</dd></dl>
     </div>}
    </section>:<section className="staffAgendaPage">
     <div className="staffPageHeading"><div><h1>Мои записи</h1><p>{data?.person.name||'Ваше расписание'} · расписание на неделю</p></div><button className="staffRefresh" onClick={()=>R(rev+1)} aria-label="Обновить записи"><RefreshCw/></button></div>
     <div className="staffDateBar"><div className="staffDateRange"><CalendarDays/><b>{dateText(day,{day:'2-digit',month:'2-digit',year:'numeric'})} – {dateText(shift(day,6),{day:'2-digit',month:'2-digit',year:'numeric'})}</b></div><div className="staffDateControls"><button aria-label="Предыдущая неделя" onClick={()=>go(shift(day,-7))}><ChevronLeft/></button><input type="date" aria-label="Начало недели" value={day} onChange={e=>go(e.target.value)}/><button aria-label="Следующая неделя" onClick={()=>go(shift(day,7))}><ChevronRight/></button><button className="staffToday" onClick={()=>go(today())}>Сегодня</button></div></div>
     {error?<p role="alert" className="staffError">{error}</p>:!data?<p className="staffLoading">Загружаем записи…</p>:<>
      <div className="staffWeekSummary"><b>{data.rows.length}</b> {data.rows.length===1?'запись':data.rows.length>=2&&data.rows.length<=4?'записи':'записей'} за неделю <span>·</span> {hours(data.rows.reduce((sum,row)=>sum+row.minutes,0))}</div>
      <div className="staffVisits">
       {data.rows.map(v=><article key={v.id} className="staffVisitCard">
        <div className="staffClient">
         <span className="staffClientAvatar">{v.name.trim().split(/\\s+/).slice(0,2).map(part=>part[0]).join('').toUpperCase()}</span>
         <div><b>{v.name}</b><a href={'tel:'+v.phone}><Phone/>{v.phone}</a></div>
        </div>
        <div className="staffService"><Scissors/><div><b>{v.service}</b><small>{v.detail||'Услуга'}</small><strong>{v.price.toLocaleString('ru-RU')} ₽</strong></div></div>
        <div className="staffVisitWhen"><div><Clock3/><b>{dateText(v.day,{day:'2-digit',month:'2-digit',year:'numeric'})}, {time(v.start)}</b></div><div><MapPin/><span>{v.branch}</span></div></div>
        <button className="staffDetailsButton" aria-expanded={expanded.includes(v.id)} onClick={()=>expand(current=>current.includes(v.id)?current.filter(id=>id!==v.id):[...current,v.id])}>{expanded.includes(v.id)?'Скрыть':'Подробнее'}</button>
        {expanded.includes(v.id)&&<div className="staffVisitDetails"><b>Длительность:</b> {hours(v.minutes)}{v.detail&&<><span> · </span><b>Комментарий:</b> {v.detail}</>}</div>}
       </article>)}
      </div>
      {!data.rows.length&&<div className="staffEmpty"><CalendarDays/><b>На этой неделе записей нет</b><p>Здесь появятся ваши ближайшие клиенты и записи.</p></div>}
     </>}
    </section>}
   </main>
  </div>
 </div>
}
