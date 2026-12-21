import {Branches,Report,Access,StaffPortal} from './Workspace'
import {MapPin,BarChart3,KeyRound,Settings} from 'lucide-react'
import {Services} from './Services'
import {Tags,Link2} from 'lucide-react'
import {BookingSettings} from './Booking'
import {useState} from 'react'
import {ArrowLeft,Plus,LogOut,CalendarDays,Check,Pencil,UsersRound,Archive,RotateCcw,Search,Clock3,X,Store,UserRound} from 'lucide-react'
import {API_BASE} from './lib/queryClient'
import type {Account,Employee} from '@shared/team'
import {profiles,time} from '@shared/model'
export async function request(path:string,token='',body?:unknown){
 const r=await fetch(API_BASE+'/api/'+path,{method:body?'POST':'GET',headers:{...(body?{'Content-Type':'application/json'}:{}),...(token?{'X-Slot':token}:{})},body:JSON.stringify(body)})
 if(!r.ok)throw Object.assign(new Error(await r.text()),{status:r.status})
 return r.json()
}
const week=['Пн','Вт','Ср','Чт','Пт','Сб','Вс']
const hours=Array.from({length:23},(_,i)=>540+i*30)
const blank:Employee={id:0,name:'',role:'',from:540,to:1080,days:[0,1,2,3,4],active:true}
export function initials(name:string){return name.trim().split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase()}
import {Brand,site} from './Site'
const brand=<Brand/>
type Props={showServices:boolean,account:Account|null,set:(a:Account|null)=>void,back:()=>void,embedded?:boolean,login?:boolean,plan?:string,choose?:(id:string)=>void}
export function Owner({account:a,set,back,showServices,embedded,login,plan,choose}:Props){
 const [extra,view]=useState(''),[access,permit]=useState(false),[staff,portal]=useState(new URLSearchParams(window.location.search).get('recover')==='staff')
 const [services,tab]=useState(showServices),[share,show]=useState(false)
 const [reg,R]=useState(site.registration&&!login),[error,E]=useState(''),[busy,P]=useState(false),[draft,D]=useState<Employee|null>(null),[archive,H]=useState(false),[search,S]=useState(''),[confirm,C]=useState(false),[recover,Rcv]=useState(new URLSearchParams(window.location.search).get('recover')==='owner')
 async function run(fn:()=>Promise<void>){E('');P(true);try{await fn()}catch(e:any){E(e.status?e.message:'Проверьте подключение и повторите попытку.')}finally{P(false)}}
 const warn=error&&<p role="alert">{error}</p>
 if(!a&&staff)return <StaffPortal back={()=>portal(false)}/>
 if(!a)return <div className="owner auth">{!embedded&&<header>{brand}<button onClick={back}><ArrowLeft/>{login?'На главную':'Календарь'}</button></header>}
 <article>{!embedded&&<><h1>Кабинет владельца</h1><p>{reg?'Создайте организацию, чтобы добавить сотрудников и открыть запись.':'Войдите, чтобы управлять командой и расписанием.'}</p></>}
 {site.registration?<div className="toggle">{['Регистрация','Вход'].map((s,i)=><button key={s} className={reg===!i?'on':''} onClick={()=>{E('');R(!i)}}>{s}</button>)}</div>:<small>Регистрация новых организаций отключена.</small>}
 <form onSubmit={e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.currentTarget));run(async()=>set(await request('account/'+(reg?'register':'login'),'',{...data,biz:Number(data.biz)})))}}>
 {reg&&<><label>Ваше имя<input name="owner" required maxLength={60} placeholder="Алексей Смирнов"/></label><label>Название организации<input name="company" required maxLength={60} placeholder="Студия на Невском"/></label><label>Тип бизнеса<select name="biz">{profiles.map((p,i)=><option key={i} value={i}>{p.label}</option>)}</select></label></>}
 {reg&&<><input type="hidden" name="revision" value={site.pricing.revision}/><label>Тариф<select name="plan" value={plan} onChange={e=>choose?.(e.target.value)}>{site.pricing.plans.filter(p=>p.status==='active').map(p=><option key={p.id} value={p.id}>{p.name} · {p.price} ₽/мес.</option>)}</select></label></>}
 <label>Электронная почта<input name="email" type="email" required autoComplete="email" placeholder="name@example.com"/></label>
 <label>Пароль<input type="password" name="password" minLength={8} maxLength={128} required autoComplete={reg?'new-password':'current-password'} placeholder="Не менее 8 символов"/></label>
 {warn}<button className="primary wide" disabled={busy}>{busy?'Подождите…':reg?'Создать кабинет':'Войти'}</button>
 </form>{!reg&&<button className="link wide" type="button" onClick={()=>{E('');Rcv(true)}}>Забыли пароль?</button>}{recover&&<div className="veil"><article role="dialog"><div className="row"><h2>{new URLSearchParams(window.location.search).get('token')?'Новый пароль':'Восстановление пароля'}</h2><button aria-label="Закрыть" onClick={()=>{Rcv(false);E('')}}>×</button></div><form onSubmit={e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.currentTarget));const token=new URLSearchParams(window.location.search).get('token')||'';run(async()=>{await request('account/password/'+(token?'reset':'request'),'',token?{...data,token}:data);E(token?'Пароль изменён. Войдите с новым паролем.':'Если адрес зарегистрирован, письмо со ссылкой отправлено.');if(token){window.history.replaceState({},'',window.location.pathname);Rcv(false)}})}}>{new URLSearchParams(window.location.search).get('token')?<label>Новый пароль<input type="password" name="password" minLength={8} maxLength={128} autoComplete="new-password" required/></label>:<label>Электронная почта<input type="email" name="email" autoComplete="email" required/></label>}{warn}<button className="primary wide" disabled={busy}>{busy?'Подождите…':new URLSearchParams(window.location.search).get('token')?'Сохранить пароль':'Отправить ссылку'}</button></form></article></div>}{!embedded&&<button className="link wide" onClick={()=>portal(true)}>Я сотрудник</button>}</article></div>
 const team=a.team.filter(e=>e.active!==archive),visible=team.filter(e=>(e.name+' '+e.role).toLowerCase().includes(search.trim().toLowerCase()))
 function edit(e:Employee,ask=false){E('');C(ask);D(e)}
 function save(u:Employee){run(async()=>{const result=await request('private/team',a!.token,u);set({...a!,team:result});D(null);S('');H(!u.active)})}
 const posts=profiles[a.biz].post
 const add=<div style={{display:'flex',gap:6,flexWrap:'wrap'}}>{a.team.some(e=>e.active)&&<button className="border" onClick={()=>permit(true)}><KeyRound/>Доступ</button>}{posts&&<button className="border" onClick={()=>edit({...blank,name:'Пост № '+(a.team.length+1),role:profiles[a.biz].label})}><Plus/>Добавить пост</button>}<button className="primary" onClick={()=>edit(blank)}><Plus/>Добавить сотрудника</button></div>
 return <div className="owner ownerManage"><header>{brand}<nav><button onClick={back}><CalendarDays/>Календарь</button><button className={!extra&&!services&&!share?'selected':''} onClick={()=>{view('');show(false);tab(false);H(false);S('')}}><UsersRound/>Сотрудники</button><button className={!extra&&services&&!share?'selected':''} onClick={()=>{view('');show(false);tab(true)}}><Tags/>Услуги</button><button className={!extra&&share?'selected':''} onClick={()=>{view('');show(true)}}><Link2/>Онлайн-запись</button>
 <button className={extra==='branches'?'selected':''} onClick={()=>view('branches')}><MapPin/>Филиалы</button>
 <button className={extra==='report'?'selected':''} onClick={()=>view('report')}><BarChart3/>Отчёты</button>
 <button className={extra==='settings'?'selected':''} onClick={()=>{view('settings');show(false);tab(false)}}><Settings/>Настройки</button></nav><button className="logout" onClick={()=>run(async()=>{await request('private/logout',a.token,{});set(null)})}><LogOut/>Выйти</button></header>
 <div className="workspace"><aside><small>ОРГАНИЗАЦИЯ</small><h2><Store/>{a.company}</h2><p>{profiles[a.biz].label}</p>
 <div className="divider"><small>ТАРИФ</small><h3>{a.plan.name}</h3><p>{a.plan.price} ₽/мес. · {a.plan.limit?'Лимит сотрудников: '+a.plan.limit:'Без лимита сотрудников'}</p></div>
 <div className="divider"><small>ВЛАДЕЛЕЦ</small><h3>{a.owner}</h3><p>{a.email}</p></div>
<div className="divider"><small>ЧАСОВОЙ ПОЯС</small><p>Москва · UTC+3</p></div></aside>
 {extra==='settings'?<section className="ownerSettings"><div><h1>Настройки</h1><p>Управляйте основными данными вашей организации и владельца.</p></div><article className="settingsCard"><div className="settingsHeading"><Store/><div><h2>Данные организации</h2><p>Эти данные отображаются в кабинете и при онлайн-записи.</p></div></div><form onSubmit={e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.currentTarget));run(async()=>{const result=await request('private/profile',a.token,data);set({...a,...result})})}}><label>Название организации<input name="company" required maxLength={60} defaultValue={a.company}/></label><label>Имя владельца<input name="owner" required maxLength={60} defaultValue={a.owner}/></label>{warn}<button className="primary" disabled={busy}><Check/>{busy?'Сохранение…':'Сохранить изменения'}</button></form></article></section>:extra==='branches'?<Branches a={a} update={branches=>set({...a,branches})}/>:extra==='report'?<Report a={a}/>:share?<BookingSettings a={a}/>:services?<Services branches={a.branches} team={a.team} items={a.catalog} save={async item=>set({...a,catalog:await request('private/services',a.token,item)})}/>:<section><div className="row" style={{flexWrap:'wrap',gap:10}}><h1>{posts?'Команда и посты':'Сотрудники'}</h1>{add}</div>
 <div className="row tools"><div className="toggle">{['В команде','Архив'].map((s,i)=><button key={i} className={archive===!!i?'on':''} onClick={()=>{H(!!i);S('')}}>{s} · {a.team.filter(e=>e.active!==!!i).length}</button>)}</div><label className="search"><Search/><input aria-label="Поиск" value={search} onChange={e=>S(e.target.value)} placeholder="Имя или должность"/></label></div>
 {!draft&&warn}
 {!visible.length?<div className="empty"><UsersRound/><h2>{team.length?'Ничего не найдено':archive?'Архив пуст':posts?'Добавьте пост или мастера':'Добавьте первого сотрудника'}</h2><p>{team.length?'Измените поисковый запрос.':archive?'Здесь появятся сотрудники, которых вы отправите в архив.':posts?'Создайте отдельный график для каждого поста или мастера. Для одной записи клиент выбирает один пост или одного мастера.':'Укажите имя, должность и график. Сотрудник появится в календаре, а его рабочие часы станут доступны для записи.'}</p></div>:
 <div className="members">{visible.map(e=><div key={e.id} className="member"><div className="person"><span className={'initial c'+e.id%4}>{initials(e.name)}</span><div><b>{e.name}</b><small>{e.role} · {a.branches.find(b=>b.id===(e.branch??0))?.name}</small></div></div><div className="schedule"><b><Clock3/>{time(e.from)} – {time(e.to)}</b><small>{week.filter((_,i)=>e.days.includes(i)).join(', ')}</small></div><div className="actions">{e.active&&<button title="Изменить" onClick={()=>edit(e)}><Pencil/>Изменить</button>}<button title={e.active?'В архив':'Восстановить'} onClick={()=>edit(e,true)}>{e.active?<Archive/>:<><RotateCcw/>Восстановить</>}</button></div></div>)}</div>}
 </section>}</div>
 {access&&<Access a={a} close={()=>permit(false)}/>}
 {draft&&<div className="veil"><article role="dialog"><div className="row"><h2>{confirm?draft.active?'Переместить в архив?':'Вернуть в команду?':posts?(draft.id?'Изменить пост или мастера':'Новый пост или мастер'):draft.id?'Изменить сотрудника':'Новый сотрудник'}</h2><button aria-label="Закрыть" disabled={busy} onClick={()=>{E('');D(null)}}><X/></button></div>
 {confirm?<><p>{draft.name} · {draft.role}</p><p>{draft.active?'Сотрудник исчезнет из расписания. Данные можно восстановить из архива.':'Сотрудник снова будет доступен для записи по прежнему графику.'}</p>{warn}<button disabled={busy} className="primary wide" onClick={()=>save({...draft,active:!draft.active})}>{draft.active?'В архив':'Вернуть в команду'}</button></>:
 <form onSubmit={e=>{e.preventDefault();save(draft)}}>
 {posts&&<small>Для каждого поста задайте отдельный график. Пост учитывается в лимите сотрудников.</small>}
 <label>{posts?'Имя или название поста':'Имя и фамилия'}<input autoFocus required value={draft.name} maxLength={60} onChange={e=>D({...draft,name:e.target.value})} placeholder="Иван Петров"/></label>
 <label>{posts?'Должность или тип поста':'Должность'}<input required value={draft.role} maxLength={60} onChange={e=>D({...draft,role:e.target.value})} placeholder={profiles[a.biz].role}/></label>
 <label>Филиал<select value={draft.branch??0} onChange={e=>D({...draft,branch:+e.target.value})}>{a.branches.filter(b=>b.active).map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
 <strong>Рабочие дни</strong><div className="week">{week.map((w,i)=><button type="button" key={w} aria-pressed={draft.days.includes(i)} className={draft.days.includes(i)?'active':'border'} onClick={()=>D({...draft,days:draft.days.includes(i)?draft.days.filter(d=>d!==i):[...draft.days,i]})}>{w}</button>)}</div>
 <div className="pair">{(['from','to'] as const).map(k=><label key={k}>{k==='from'?'Начало':'Конец'} смены<select value={draft[k]} onChange={e=>D({...draft,[k]:+e.target.value})}>{hours.map(t=><option key={t} value={t}>{time(t)}</option>)}</select></label>)}</div>
 <small>Московское время. График повторяется каждую неделю.</small>
 {!draft.days.length?<p role="alert">Выберите рабочие дни.</p>:draft.to<=draft.from?<p role="alert">Конец смены должен быть позже начала.</p>:warn}
 <button className="primary wide" disabled={busy||!draft.days.length||draft.to<=draft.from||!draft.name.trim()||!draft.role.trim()}><Check/>{draft.id?'Сохранить изменения':'Добавить в команду'}</button></form>}</article></div>}
 </div>
}
