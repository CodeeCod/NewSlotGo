import {OwnerShell} from './OwnerShell'
import {normalizePhone} from '@shared/phone'
import {Owner,initials,request} from './Owner'
import {Brand} from './Site'
import {Landing} from './Landing'
import {working,type Account} from '@shared/team'
import {UserRound} from 'lucide-react'
import {useState as state,useEffect,useRef} from 'react'
import {CalendarDays,CalendarPlus,ChevronLeft,ChevronRight,ChevronDown,Plus,Check,Scissors,Car,Clock3,X,Columns3,List,CalendarCheck,UsersRound} from 'lucide-react'
import {QueryClientProvider,useQuery} from '@tanstack/react-query'
import {queryClient,apiRequest} from './lib/queryClient'
import {profiles,assigned as canServe,businesses as shops,names as demoNames,photos,roles as demoRoles,initialCatalog,iso,today,minute,shift,time,type Service} from '@shared/model'
import type {Visit} from '@shared/schema'
const range=(n:number)=>Array.from({length:n},(_,i)=>i)
const fmt=(d:string,opts:Intl.DateTimeFormatOptions)=>new Date(d).toLocaleDateString('ru',{...opts,timeZone:'UTC'})
const dateLabel=(d:string)=>fmt(d,{day:'numeric',month:'long'})
const cap=(s:string)=>s[0].toUpperCase()+s.slice(1)
const demoAvatar=(i:number)=><img src={'./'+photos[i]+'.jpg'} alt=""/>
const empty={id:0,start:-1,service:0,staff:0,name:'',phone:'',biz:0,day:''}
export default function App(){
 const recovery=new URLSearchParams(window.location.search).get('recover')
 const isImpersonating=new URLSearchParams(window.location.search).get('admin_impersonation')==='1'
 const yandexParams=new URLSearchParams(window.location.hash.slice(1)),yandexRole=yandexParams.get('yandex'),yandexToken=yandexParams.get('token')||''
 const [impersonationToken]=state(yandexToken)
 const [showServices,tab]=state(false),[authPending,authWait]=state(yandexRole==='owner'&&!!yandexToken),[a,set]=state<Account|null>(()=>{try{if(yandexRole==='owner'&&yandexToken){window.history.replaceState({},'',window.location.pathname+window.location.search);return {token:yandexToken} as Account}const saved=localStorage.getItem('slotgo_account'),token=localStorage.getItem('slotgo_token');return saved&&token?{...JSON.parse(saved),token}:null}catch{return null}}),[owner,O]=state(!!recovery||yandexRole==='register'||yandexRole==='staff'||yandexRole==='delete'||isImpersonating||!!localStorage.getItem('slotgo_staff_token'))
 const [demo,preview]=state(false)
 const accountRevision=useRef(0),billingRevision=useRef(0)
 const accountRef=useRef(a)
 accountRef.current=a
 useEffect(()=>{
  if(!a?.token)return
  let active=true
  const revisionAtRequest=accountRevision.current,billingRevisionAtRequest=billingRevision.current
  request('private/me',a.token).then(data=>{
   if(active&&accountRevision.current===revisionAtRequest){const current=accountRef.current??a;const refreshed={...current,...data,token:a.token};if(billingRevision.current!==billingRevisionAtRequest)refreshed.billing=current.billing;accountRef.current=refreshed;set(refreshed);try{localStorage.setItem('slotgo_token',a.token);localStorage.setItem('slotgo_account',JSON.stringify(refreshed))}catch{}authWait(false)}
  }).catch((error:any)=>{
   if(active&&accountRevision.current===revisionAtRequest){authWait(false);if(error.status===401){localStorage.removeItem('slotgo_account');localStorage.removeItem('slotgo_token');accountRef.current=null;set(null)}}
  })
  return ()=>{active=false}
 },[])
 function update(u:Account|null){
   accountRevision.current+=1
   accountRef.current=u
   try{
    if(u){localStorage.setItem('slotgo_token',u.token);localStorage.setItem('slotgo_account',JSON.stringify(u))}
    else{localStorage.removeItem('slotgo_token');localStorage.removeItem('slotgo_account')}
   }catch{}
   if(a&&u){queryClient.clear();set(u);return}
   queryClient.clear();set(u);preview(false);tab(false);O(!!u);window.scrollTo(0,0)
 }
 function patchAccount(patch:Partial<Account>|((current:Account)=>Account)){
   const current=accountRef.current
   if(!current)return
   const next=typeof patch==='function'?patch(current):{...current,...patch}
   const nonBillingChanged=Object.keys(next).some(key=>key!=='billing'&&next[key as keyof Account]!==current[key as keyof Account])
   if(nonBillingChanged)accountRevision.current+=1
   if(next.billing!==current.billing)billingRevision.current+=1
   accountRef.current=next
   set(next)
   try{localStorage.setItem('slotgo_token',next.token);localStorage.setItem('slotgo_account',JSON.stringify(next))}catch{}
 }
 const ownerOnly=owner||(!demo&&!!a&&!!a.plan&&!a.plan.options.includes('calendar'))
 async function stopImpersonation(){
  const entry=sessionStorage.getItem('slotgo_admin_entry')||'/'
  const token=impersonationToken||sessionStorage.getItem('slotgo_impersonation_token')||a?.token||''
  try{await request('admin/impersonation/exit',sessionStorage.getItem('slotgo_admin_token')||'',{token})}
  catch(error:any){if(error.status!==401&&error.status!==404){window.alert(error.message||'Не удалось завершить режим имперсонации.');return}}
  const previousToken=sessionStorage.getItem('slotgo_pre_impersonation_token')||'',previousAccount=sessionStorage.getItem('slotgo_pre_impersonation_account')||''
  if(previousToken&&previousAccount){localStorage.setItem('slotgo_token',previousToken);localStorage.setItem('slotgo_account',previousAccount)}
  else{localStorage.removeItem('slotgo_token');localStorage.removeItem('slotgo_account')}
  sessionStorage.removeItem('slotgo_pre_impersonation_token')
  sessionStorage.removeItem('slotgo_pre_impersonation_account')
  sessionStorage.removeItem('slotgo_impersonation_token')
  window.location.assign(entry)
 }
 return <QueryClientProvider client={queryClient}><>
 {isImpersonating&&<div className="impersonationBanner" role="status"><div><strong>Режим имперсонации</strong><span>{a?<>Вы работаете от имени владельца {a.owner} · {a.company}</>:'Сессия владельца завершена. Вернитесь в панель суперадминистратора.'}</span></div><button onClick={stopImpersonation}>Вернуться в Суперадминистратор</button></div>}
 {authPending?<div className="owner auth"><article>Входим через Yandex ID…</article></div> :a?.plan&&!localStorage.getItem('slotgo_staff_token')?
 <OwnerShell a={a} initial={yandexRole==='delete'?'settings':'overview'} logout={async()=>{
   try{await request('private/logout',a.token,{});if(accountRef.current?.token===a.token){history.replaceState(null,'',location.pathname);update(null)}}
   catch{if(accountRef.current?.token===a.token)window.alert('Не удалось выйти. Повторите попытку.')}
 }}>
  {(page,go,create,overview)=>page==='calendar'?<Calendar a={a} create={create} manage={services=>go(services?'services':'team')} home={()=>go('overview')}/>:
    <Owner page={page} overview={overview} showServices={false} account={a} set={update} patch={patchAccount} back={()=>go('calendar')}/>}
 </OwnerShell>:ownerOnly?<Owner showServices={showServices} account={a} set={update} patch={patchAccount} back={()=>O(false)}/>:!a&&!demo?<Landing enter={update} demo={()=>{preview(true);window.scrollTo(0,0)}}/>:<Calendar a={a} manage={(s=false)=>{tab(s);O(true)}} home={()=>preview(false)}/>}
 </></QueryClientProvider>
}
function Calendar({a,manage,home,create}:{create?:number,a:Account|null,manage:(s?:boolean)=>void,home:()=>void}){
 const [branch,selectBranch]=state(-1)
 const team=a?.team.filter(e=>e.active)||[]
 const active=team.filter(e=>branch===-1||(e.branch??0)===branch)
 const initialIds=a?active.map(e=>e.id):range(4)
 const [day,D]=state(today),[month,M]=state(today().slice(0,7)+'-01'),[biz,B]=state(a?.biz??0),[shown,F]=state(initialIds),[list,L]=state(()=>matchMedia('(max-width:760px)').matches),[dialog,A]=state(''),[v,V]=state<Visit>(empty),[error,E]=state(''),[busy,P]=state(false),[clock,T]=state(minute),[mobile]=state(()=>matchMedia('(max-width:760px)').matches)
 const {data:bundle,isError,refetch,isPending}=useQuery<{rows:Visit[],items:Service[]}>({queryKey:a?['private',a.email]:['demo',biz],queryFn:async()=>a?request('private/calendar',a.token):{rows:await request('visits'),items:initialCatalog(biz)},refetchOnMount:'always',refetchOnWindowFocus:'always',refetchInterval:10000})
 const data=bundle?.rows||[],items=bundle?.items||a?.catalog||initialCatalog(biz)
 // Archived employees remain visible only on dates with existing appointments; they never become eligible for new bookings.
 const historical=a?a.team.filter(e=>!e.active&&data.some(r=>r.staff===e.id&&r.biz===biz&&r.day===day&&(branch<0||(r.branch??0)===branch))):[]
 const calendarPeople=[...active,...historical]
 const ids=a?calendarPeople.map(e=>e.id):initialIds
 const names=a?[] as string[]:demoNames,roles=a?shops.map(()=>[] as string[]):demoRoles,businesses=[...shops]
 if(a){businesses[a.biz]=a.company;for(const e of calendarPeople){names[e.id]=e.name;roles[a.biz][e.id]=e.role}}
 const avatar=(i:number)=>{if(!a)return demoAvatar(i);const person=a.team.find(e=>e.id===i);return person?.avatar?<img className="initial staffAvatar" src={person.avatar} alt={'Аватар '+person.name}/>:<span className={'initial c'+i%4}>{initials(names[i]||'')}</span>}
 const work=(i:number,d:string,t:number,len:number)=>!a||working(active.find(e=>e.id===i),d,t,len)
 // On mount, shown starts with active staff, even if a dashboard query already populated the cache.
 const previousIds=useRef(initialIds)
 useEffect(()=>{const previous=previousIds.current,allPreviouslyVisible=previous.length>0&&previous.every(id=>shown.includes(id)),valid=shown.filter(id=>ids.includes(id)),next=allPreviouslyVisible?ids:valid.length?valid:ids;if(next.length!==shown.length||next.some((id,index)=>id!==shown[index]))F(next);previousIds.current=ids},[ids.join(','),shown])
 const [fixed,lock]=state<number|null>(null)
 const calendarTokenRef=useRef(a?.token);calendarTokenRef.current=a?.token
 useEffect(()=>{A('');E('');P(false);V(empty)},[a?.token])
 const assigned=(service:Service,id:number)=>active.some(e=>e.id===id)&&canServe(service,id,active.find(e=>e.id===id)?.branch??0)
 const eligible=(service:Service)=>active.map(e=>e.id).filter(id=>assigned(service,id))
 const original=(s:Service)=>data.some(r=>r.id===v.id&&r.service===s.id)
 const choices=items.filter(s=>original(s)||s.active&&(fixed===null?eligible(s).length>0:assigned(s,fixed)))
 const specialists=items[v.service]?eligible(items[v.service]).filter(i=>fixed===null||fixed===i):[]
 function changeService(service:number){
 const people=eligible(items[service])
 update({service,staff:people.includes(v.staff)?v.staff:people[0]??-1,start:-1})
 }
 const length=(r:Visit)=>items[r.service]?.minutes??60
 const end=(r:Visit)=>r.start+length(r)
 const times=range(a?43:22).map(i=>540+i*(a?15:30))
 useEffect(()=>{const t=setInterval(()=>T(minute()),15000);return ()=>clearInterval(t)},[])
 useEffect(()=>{const key=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!busy)A('')};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)},[busy])
 const go=(d:string)=>{D(d);M(d.slice(0,7)+'-01')}
 const change=(n:number)=>{const d=new Date(month);d.setUTCMonth(d.getUTCMonth()+n);M(iso(d))}
 const first=shift(month,-((new Date(month).getUTCDay()+6)%7))
 const rows=data.filter(r=>r.biz===biz&&r.day===day&&shown.includes(r.staff)&&(branch<0||(r.branch??0)===branch)).sort((a,b)=>a.start-b.start)
 const clientBookings=v.phone?data.filter(r=>r.id!==v.id&&r.phone.replace(/\D/g,'')===v.phone.replace(/\D/g,'')&&(r.day>today()||r.day===today()&&r.start>=minute())).sort((x,y)=>x.day.localeCompare(y.day)||x.start-y.start):[]
 const free=(u:Visit,t:number)=>!!items[u.service]&&assigned(items[u.service],u.staff)&&work(u.staff,u.day,t,length(u))&&u.day>=today()&&(u.day!==today()||t>minute())&&t+length(u)<=1200&&!data.some(r=>r.id!==u.id&&r.biz===biz&&r.day===u.day&&r.staff===u.staff&&r.start<t+length(u)&&end(r)>t)
 const slots=choices.some(s=>s.id===v.service)&&specialists.includes(v.staff)?times.filter(t=>free(v,t)):[]
 useEffect(()=>{if(create) open('Новая запись')},[create])
 function open(mode:string,staff=shown[0],start=-1){
 if(!active.length){manage();return}
 const pinned=a&&start>=0?staff:null
 lock(pinned)
 const options=items.filter(s=>s.active&&(pinned===null?eligible(s).length>0:assigned(s,pinned)))
 if(!options.length){E('');A('Нет доступных услуг');return}
 if(!assigned(options[0],staff))staff=eligible(options[0])[0]
 let day0=day<today()?today():day
 let u={...empty,service:options[0].id,day:day0,biz,staff,start}
 if(start>=0&&!free(u,start)){
 const fit=options.find(s=>free({...u,service:s.id},start))
 if(fit)u.service=fit.id;else u.start=-1
 }
 if(start<0&&day0===today()&&!times.some(t=>free(u,t)))u.day=range(14).map(i=>shift(day0,i+1)).find(day=>times.some(t=>free({...u,day},t)))||shift(day0,1)
 V(u);E('');A(mode)
 }
 function detail(r:Visit){lock(null);V(r);E('');A('Запись')}
 function update(p:Partial<Visit>){V({...v,...p});E('')}
 async function save(cancel=false){
 const requestToken=a?.token
 P(true);E('')
 try{
 const item=a?await request('private/visits',requestToken,{...v,cancel}):await (await apiRequest('POST','/api/visits',{...v,cancel})).json()
 if(calendarTokenRef.current!==requestToken)return
 await refetch()
 if(calendarTokenRef.current!==requestToken)return
 if(cancel){A('Запись отменена');return}
 V(item);go(item.day);F(ids);A('Запись подтверждена')
 }catch(e){if(calendarTokenRef.current===requestToken){await refetch();if(['APPOINTMENT_VERSION_CONFLICT','APPOINTMENT_NOT_FOUND'].includes((e as any).code)){A('Запись изменена');E('Запись изменена в другом канале или на другом устройстве. Ваши изменения не сохранены. Откройте актуальную запись в календаре.');return}E((e as any).status===422?(e as Error).message:String(e).includes('409')||(e as any).status===409?'Время уже недоступно. Выберите другой интервал.':'Не удалось сохранить запись. Проверьте данные и подключение.')}}finally{if(calendarTokenRef.current===requestToken)P(false)}
 }
 const view=['Запись','Запись подтверждена','Запись отменена','Отменить запись?'].includes(dialog)
 const archived=(i:number)=>!!a&&a.team.find(e=>e.id===i)?.active===false
 const photoHead=(i:number)=><div className="person">{avatar(i)}<div><b>{names[i]}</b><small>{roles[biz][i]}</small>{archived(i)&&<small className="archivedLabel">В архиве</small>}</div></div>
 const arrows=(fn:(n:number)=>void)=><div className="arrows"><button aria-label="Назад" onClick={()=>fn(-1)}><ChevronLeft/></button><button aria-label="Вперёд" onClick={()=>fn(1)}><ChevronRight/></button></div>
 const filters=<aside>
 <div className="row"><strong>{cap(fmt(month,{month:'long'}))} {month.slice(0,4)}</strong>{arrows(change)}</div>
 <div className="mini">{'Пн Вт Ср Чт Пт Сб Вс'.split(' ').map(s=><small key={s}>{s}</small>)}{range(42).map(i=>{const d=shift(first,i);return <button key={d} className={d===day?'active':d===today()?'now':d.slice(0,7)!==month.slice(0,7)?'muted':''} onClick={()=>{go(d);A('')}}>{+d.slice(-2)}</button>})}</div>
 <div className="row divider"><strong>{profiles[biz].post?'Команда и посты':'Специалисты'}</strong><button className="link" onClick={()=>F(ids)}>Все</button></div>
 {a&&a.plan.options.includes('branches')&&a.branches.length>1&&<select aria-label="Филиал календаря" value={branch} onChange={e=>{const key=+e.target.value;selectBranch(key);F(team.filter(x=>key<0||x.branch===key).map(x=>x.id))}}><option value={-1}>Все филиалы</option>{a.branches.filter(b=>b.active&&team.some(x=>x.branch===b.id)).map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select>}
 {names.map((n,i)=><button className={'filter c'+i%4} key={i} onClick={()=>F(shown.includes(i)?shown.length>1?shown.filter(j=>i!==j):ids:[...shown,i].sort((a,b)=>a-b))}><span className={shown.includes(i)?'checked':''}>{shown.includes(i)&&<Check size={14} strokeWidth={3}/>}</span>{avatar(i)}{n}{archived(i)&&<small className="archivedLabel">Архив</small>}</button>)}
 <div className="divider summary"><strong>За день</strong><div className="row">Записей <b>{rows.length}</b></div><div className="row">На сумму <b>{rows.reduce((a,r)=>a+items[r.service].price,0).toLocaleString('ru')} ₽</b></div></div>
 {dialog==='Фильтры'&&<button className="primary wide" onClick={()=>A('')}>Готово</button>}</aside>
 return <>{!a&&<header className="calendarTop"><button style={{padding:0}} aria-label="На главную" onClick={home}><Brand/></button>
 <nav><button className="selected" onClick={()=>{go(today());L(false)}}><CalendarDays/>Календарь</button><button onClick={()=>open('Онлайн-запись')}><CalendarPlus/>Онлайн-запись</button></nav>
 <div className="shop">{biz>0&&biz<4?<Car/>:<Scissors/>}{businesses[biz]}<ChevronDown/><select aria-label="Организация" value={biz} onChange={e=>{B(+e.target.value);F(ids)}}>{businesses.map((n,i)=><option key={i} value={i}>{n}</option>)}</select></div><button className="ownerButton" onClick={()=>manage()}><UserRound/>Кабинет владельца</button></header>}
 <main>{filters}<section>
 <div className="toolbar"><button className="border" onClick={()=>go(today())}>Сегодня</button>{arrows(n=>go(shift(day,n)))}<h1 onClick={()=>mobile&&A('Фильтры')}>{dateLabel(day)}<span>, {fmt(day,{weekday:'long'})}</span></h1>
 <button className="mobile" aria-label="Дата и специалисты" onClick={()=>A('Фильтры')}><UsersRound/></button>
 <div className="toggle"><button title="Календарь" className={!list?'on':''} onClick={()=>L(false)}><Columns3/></button><button title="Список" className={list?'on':''} onClick={()=>L(true)}><List/></button></div>
 <button className="primary" onClick={()=>open('Новая запись')}><Plus/>Новая запись</button></div>
 {!ids.length?<div className="empty"><UsersRound/><h2>В команде пока нет сотрудников</h2><button className="primary" onClick={()=>manage()}>Управление командой</button></div>:isError?<button onClick={()=>refetch()}>Не удалось загрузить календарь. Повторить</button>:isPending?<p>Загрузка расписания…</p>:list?<div className="agenda">{rows.length===0&&<p>На этот день записей нет</p>}{rows.map(r=><button key={r.id} onClick={()=>detail(r)}><b>{time(r.start)} – {time(end(r))}</b><strong>{r.name}</strong><span>{items[r.service]?.name}</span>{photoHead(r.staff)}<ChevronRight/></button>)}</div>:
 <div className="scroll"><div className="grid" style={{gridTemplateColumns:'var(--rail) repeat('+shown.length+',minmax(var(--col),1fr))'}}>
 <div className="corner"><Clock3/>МСК</div>{shown.map(i=><div className={'head c'+i%4} key={i}>{photoHead(i)}<i/></div>)}
 <div className="rail">{range(11).map(i=><span key={i}>{time(540+i*60)}</span>)}</div>
 {shown.map(i=><div className={'column c'+i%4} key={i}>{range(22).map(j=>{const t=540+j*30;return <button key={j} className={work(i,day,t,30)?'cell':'cell off'} aria-label={names[i]+' '+time(t)} disabled={!work(i,day,t,30)||day<today()||day===today()&&t<=clock} onClick={()=>open('Новая запись',i,t)}><Plus/></button>})}
 {rows.filter(r=>r.staff===i).map(r=><button key={r.id} className={'event '+(length(r)<=45?'short':'')} style={{top:(r.start-540)*1.5+3,height:length(r)*1.5-6}} onClick={()=>detail(r)}><small>{time(r.start)} – {time(end(r))}</small><b>{r.name}</b><span>{items[r.service]?.name}</span></button>)}</div>)}
 {day===today()&&clock>=540&&clock<1200&&<div className="line" style={{top:76+(clock-540)*1.5}}><span>{time(clock)}</span></div>}
 </div></div>}</section></main>
 {dialog&&<div className="veil" onClick={e=>{if(e.target===e.currentTarget&&!busy)A('')}}><article role="dialog" aria-label={dialog}><div className="row"><h2>{dialog}</h2><button aria-label="Закрыть" disabled={busy} onClick={()=>A('')}><X/></button></div>
 {dialog==='Запись изменена'?<button className="primary wide" onClick={()=>A('')}>Вернуться в календарь</button>:dialog==='Нет доступных услуг'?<><p>{fixed!==null?names[fixed]+': нет назначенных услуг.':'В прайсе нет услуг с активными исполнителями.'}</p><button className="primary wide" onClick={()=>manage(true)}>Настроить услуги</button></>:dialog==='Фильтры'?filters:view?<>{(dialog==='Запись подтверждена'||dialog==='Запись отменена')&&<CalendarCheck className="success"/>}<h3>{items[v.service]?.name} · {items[v.service]?.price} ₽</h3><p>{businesses[biz]} · {names[v.staff]}</p>{a&&<p>{a.branches.find(b=>b.id===(v.branch??0))?.name}</p>}<p>{dateLabel(v.day)}, {time(v.start)} – {time(end(v))} МСК · {length(v)} мин</p><p>{v.name} · {v.phone?<a href={'tel:'+v.phone}>{v.phone}</a>:'Демозапись'}</p>{a&&dialog==='Запись'&&clientBookings.length>0&&<div className="client-bookings"><strong>Другие активные записи клиента ({clientBookings.length})</strong>{clientBookings.slice(0,3).map(r=><div key={r.id}><span>{dateLabel(r.day)} · {time(r.start)}</span><small>{items[r.service]?.name} · {names[r.staff]}</small></div>)}</div>}{a&&v.detail&&<p style={{overflowWrap:'anywhere'}}>{profiles[biz].detail}: {v.detail}</p>}
 {dialog==='Запись отменена'?<button className="primary wide" onClick={()=>A('')}>Готово</button>:dialog==='Отменить запись?'?<><button className="danger wide" disabled={busy} onClick={()=>save(true)}>Да, отменить запись</button><button className="wide" onClick={()=>A('Запись')}>Оставить</button></>:dialog==='Запись подтверждена'?<button className="primary wide" onClick={()=>A('')}>Открыть календарь</button>:<><button className="primary wide" onClick={()=>{if(v.day<today()||v.day===today()&&v.start<=minute())update({day:shift(today(),1),start:-1});A('Изменить запись')}}>Изменить запись</button><button className="wide danger" onClick={()=>A('Отменить запись?')}>Отменить запись</button></>}</>:
 <form onSubmit={e=>{e.preventDefault();save()}}><p>{businesses[biz]} · {a?a.branches.find(b=>b.id===active.find(e=>e.id===v.staff)?.branch)?.name:'Москва'}</p>
 <label>Услуга<select value={v.service} onChange={e=>changeService(+e.target.value)}>{!choices.some(s=>s.id===v.service)&&<option value={v.service} disabled>Выберите услугу</option>}{choices.map(s=><option key={s.id} value={s.id}>{s.name} · {s.minutes} мин · {s.price} ₽{!s.active?' (исходная запись)':''}</option>)}</select></label>
 <div className="pair"><label>{profiles[biz].post?'Мастер или пост':'Специалист'}<select disabled={fixed!==null} value={v.staff} onChange={e=>update({staff:+e.target.value,start:-1})}>{!specialists.includes(v.staff)&&<option value={v.staff} disabled>Выберите специалиста</option>}{specialists.map(i=><option key={i} value={i}>{names[i]}{a&&a.branches.length>1?' · '+a.branches.find(b=>b.id===active.find(e=>e.id===i)?.branch)?.name:''}</option>)}</select></label><label>Дата<input type="date" required min={today()} value={v.day} onChange={e=>update({day:e.target.value,start:-1})}/></label></div>
 {fixed!==null&&<button className="link" type="button" onClick={()=>lock(null)}>Показать все услуги и сменить специалиста</button>}
 <strong>Свободное время · МСК</strong><div className="slots" role="group" aria-label="Выбор времени записи">{slots.map(t=><button type="button" key={t} aria-pressed={v.start===t} aria-label={'Начало записи '+time(t)} className={v.start===t?'active':'border'} onClick={()=>update({start:t})}>{time(t)}</button>)}</div>
 {slots.includes(v.start)&&<p className="booking-summary" aria-live="polite">Выбрано: {dateLabel(v.day)} · {time(v.start)} · {length(v)} мин · {items[v.service]?.price} ₽</p>}
 {!slots.length&&<p>{!specialists.includes(v.staff)?'Прежний исполнитель недоступен. Выберите другого специалиста или услугу.':'Нет свободного времени. Выберите другую дату или специалиста.'}</p>}
 <div className="pair"><label>Имя<input autoComplete="name" required maxLength={48} placeholder="Александр" value={v.name} onChange={e=>update({name:e.target.value})}/></label><label>Телефон<input type="tel" inputMode="tel" autoComplete="tel" required maxLength={22} placeholder="+7 000 000-00-00" value={v.phone} onChange={e=>update({phone:e.target.value})} onBlur={e=>{const normalized=normalizePhone(e.currentTarget.value);if(normalized)update({phone:normalized})}}/></label></div>
 {a&&profiles[biz].detail&&<label>{profiles[biz].detail} (необязательно)<input maxLength={160} placeholder={profiles[biz].example} value={v.detail||''} onChange={e=>update({detail:e.target.value})}/></label>}
 {!a&&<small>Деморежим. Используйте вымышленные данные и номер из 10–15 цифр.</small>}
 <button className="primary wide" disabled={busy||!slots.includes(v.start)||!v.name.trim()||!normalizePhone(v.phone)}>{busy?'Сохранение…':v.id?'Сохранить изменения':'Подтвердить запись'}</button></form>}
 {error&&<p role="alert">{error}</p>}</article></div>}</>
}
