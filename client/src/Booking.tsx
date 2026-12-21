import {useEffect,useRef,useState} from 'react'
import QRCode from 'qrcode'
import {CalendarCheck,Check,ChevronLeft,ChevronRight,Copy,Download,Eye,Link2,Store} from 'lucide-react'
import {request} from './Owner'
import {API_BASE} from './lib/queryClient'
import {site,Brand} from './Site'
import type {Account,Branch} from '@shared/team'
import {profiles,time,today,shift} from '@shared/model'
type Page={slug:string,enabled:boolean,paused:boolean,restricted:boolean}

type BookingDesign={template:'classic'|'minimal'|'bold',font:'inter'|'system'|'serif',primary:string,background:string,text:string,logo:string,cover:string,title:string,description:string,welcome:string,showPrices:boolean,showServices:boolean,showStaff:boolean,showContacts:boolean,sectionOrder:'services-first'|'staff-first'}
const defaultDesign:BookingDesign={template:'classic',font:'inter',primary:'#2563eb',background:'#f5f6f8',text:'#172033',logo:'',cover:'',title:'',description:'',welcome:'Выберите услугу и удобное время',showPrices:true,showServices:true,showStaff:true,showContacts:true,sectionOrder:'services-first'}
const templates:Record<BookingDesign['template'],Partial<BookingDesign>>={
 classic:{primary:'#2563eb',background:'#f5f6f8',text:'#172033'},
 minimal:{primary:'#334155',background:'#ffffff',text:'#111827'},
 bold:{primary:'#7c3aed',background:'#f3e8ff',text:'#27134b'}
}
function DesignEditor({value,onChange,onSave,onPublish,busy,publishing}:{value:BookingDesign,onChange:(v:BookingDesign)=>void,onSave:()=>void,onPublish:()=>void,busy:boolean,publishing:boolean}){
 const patch=(v:Partial<BookingDesign>)=>onChange({...value,...v})
 return <div className="paper" style={{marginTop:18}}>
  <h2>Дизайн страницы записи</h2>
  <p>Настройте внешний вид клиентской страницы. Изменения сохраняются отдельно от услуг и расписания.</p>
  <label>Готовый шаблон<select value={value.template} onChange={e=>patch({template:e.target.value as BookingDesign['template'],...templates[e.target.value as BookingDesign['template']]})}><option value="classic">Классический</option><option value="minimal">Минимализм</option><option value="bold">Яркий</option></select></label>
  <div className="row" style={{gap:12,flexWrap:'wrap'}}>
   <label style={{flex:1,minWidth:130}}>Основной цвет<input type="color" value={value.primary} onChange={e=>patch({primary:e.target.value})}/></label>
   <label style={{flex:1,minWidth:130}}>Фон<input type="color" value={value.background} onChange={e=>patch({background:e.target.value})}/></label>
   <label style={{flex:1,minWidth:130}}>Цвет текста<input type="color" value={value.text} onChange={e=>patch({text:e.target.value})}/></label>
  </div>
  <label>Шрифт<select value={value.font} onChange={e=>patch({font:e.target.value as BookingDesign['font']})}><option value="inter">Inter</option><option value="system">Системный</option><option value="serif">С засечками</option></select></label>
  <label>Логотип — URL изображения<input value={value.logo} maxLength={500} onChange={e=>patch({logo:e.target.value})} placeholder="https://example.com/logo.png"/></label>
  <label>Обложка — URL изображения<input value={value.cover} maxLength={500} onChange={e=>patch({cover:e.target.value})} placeholder="https://example.com/cover.jpg"/></label>
  <label>Заголовок страницы<input value={value.title} maxLength={80} onChange={e=>patch({title:e.target.value})} placeholder="Название организации"/></label>
  <label>Приветствие<input value={value.welcome} maxLength={140} onChange={e=>patch({welcome:e.target.value})} placeholder="Выберите услугу и удобное время"/></label>
  <label>Описание<textarea value={value.description} maxLength={500} rows={3} onChange={e=>patch({description:e.target.value})} placeholder="Расскажите о вашей организации"/></label>
  <label>Порядок блоков<select value={value.sectionOrder} onChange={e=>patch({sectionOrder:e.target.value as BookingDesign['sectionOrder']})}><option value="services-first">Сначала услуги, затем специалисты</option><option value="staff-first">Сначала специалисты, затем услуги</option></select></label>
  <div className="toggle" style={{flexWrap:'wrap'}}>
   {([['showPrices','Показывать цены'],['showServices','Показывать услуги'],['showStaff','Показывать специалистов'],['showContacts','Показывать контакты филиала']] as const).map(([key,label])=><label key={key} className="row"><input type="checkbox" checked={value[key]} onChange={e=>patch({[key]:e.target.checked})}/>{label}</label>)}
  </div>
  <div className="row" style={{justifyContent:'space-between',marginTop:16}}><small>Ссылки на изображения должны начинаться с https://</small><div className="row"><button className="border" disabled={busy||publishing} onClick={onSave}>{busy?'Сохраняем…':'Сохранить черновик'}</button><button className="primary" disabled={busy||publishing} onClick={onPublish}>{publishing?'Публикуем…':'Опубликовать'}</button></div></div>
 </div>
}

type Info={design?:BookingDesign,branches:Branch[],company:string,biz:number,services:{id:number,name:string,minutes:number,price:number,people:{id:number,name:string,role:string,branch:number}[]}[]}
const money=(n:number)=>n.toLocaleString('ru')+' ₽'
const date=(d:string,opts:Intl.DateTimeFormatOptions)=>new Date(d).toLocaleDateString('ru',{...opts,timeZone:'UTC'})
const pretty=(day:string)=>date(day,{day:'numeric',month:'long',weekday:'short'})
export function BookingSettings({a}:{a:Account}){
 const [page,set]=useState<Page>(),[error,fail]=useState(''),[busy,wait]=useState(false),[qr,image]=useState(''),[preview,view]=useState(false),[copied,copy]=useState(false)
 const [design,setDesign]=useState<BookingDesign>(defaultDesign),[designBusy,setDesignBusy]=useState(false),[publishing,setPublishing]=useState(false),[editingSlug,editSlug]=useState(false),[slugDraft,setSlugDraft]=useState(''),[slugError,setSlugError]=useState(''),[slugAvailable,setSlugAvailable]=useState<boolean|null>(null),[slugChecking,setSlugChecking]=useState(false)
 const sandbox=!site.url&&(location.hostname==='sites.pplx.app'||location.pathname.includes('/proxy/')||location.hostname.startsWith('preview--')||location.origin==='null')
 const slug=page?.slug||''
 const path='/book/'+encodeURIComponent(slug)
 const url=sandbox?path:(site.url||location.origin)+path
 async function load(enabled?:boolean){
 wait(true);fail('')
 try{set(await request('private/page',a.token,enabled===undefined?undefined:{enabled}));if(enabled===undefined){const d=await request('private/page/design',a.token);setDesign({...defaultDesign,...d})}}
 catch{fail('Не удалось загрузить настройки. Повторите попытку.')}finally{wait(false)}
 }
 useEffect(()=>{load()},[])
 useEffect(()=>{
  if(!editingSlug){setSlugAvailable(null);return}
  const value=slugDraft.trim().toLowerCase()
  if(value===slug||value.length<3||!/^[a-z0-9-]{3,40}$/.test(value)){setSlugAvailable(null);return}
  let cancelled=false
  const timer=window.setTimeout(async()=>{
   setSlugChecking(true)
   try{
    const response=await fetch('/api/private/page/check?slug='+encodeURIComponent(value),{headers:{'X-Slot':a.token}})
    const data=await response.json()
    if(!cancelled)setSlugAvailable(!!data.available)
   }catch{if(!cancelled)setSlugAvailable(null)}
   finally{if(!cancelled)setSlugChecking(false)}
  },350)
  return ()=>{cancelled=true;window.clearTimeout(timer)}
 },[slugDraft,editingSlug,slug,a.token])
 async function saveDesign(){setDesignBusy(true);fail('');try{const saved=await request('private/page/design',a.token,design);setDesign({...defaultDesign,...saved})}catch(e:any){fail(e.message||'Не удалось сохранить дизайн.')}finally{setDesignBusy(false)}}
 async function publishDesign(){setPublishing(true);fail('');try{const saved=await request('private/page/publish',a.token,design);setDesign({...defaultDesign,...saved})}catch(e:any){fail(e.message||'Не удалось опубликовать дизайн.')}finally{setPublishing(false)}}
 async function saveSlug(){
  const value=slugDraft.trim().toLowerCase()
  if(!/^[a-z0-9-]{3,40}$/.test(value)){setSlugError('3–40 символов: a-z, 0-9 и дефис.');return}
  if(value!==slug&&slugAvailable!==true){setSlugError(slugAvailable===false?'Этот адрес уже занят.':'Дождитесь проверки доступности адреса.');return}
  wait(true);setSlugError('')
  try{
   const response=await fetch('/api/private/page',{method:'PUT',headers:{'Content-Type':'application/json','X-Slot':a.token},body:JSON.stringify({slug:value})})
   if(!response.ok)throw Object.assign(new Error(await response.text()),{status:response.status})
   set(await response.json());editSlug(false);setSlugDraft('');setSlugAvailable(null)
  }catch(e:any){setSlugError(e.status===409?'Этот адрес уже занят.':e.message||'Не удалось изменить адрес.')}
  finally{wait(false)}
 }
 useEffect(()=>{if(page&&!sandbox)QRCode.toDataURL(url,{width:900,margin:4,errorCorrectionLevel:'M'}).then(image).catch(()=>fail('Не удалось создать QR-код.'))},[url])
 if(preview&&page)return <div className="clientPreview"><button className="border" onClick={()=>view(false)}><ChevronLeft/>В кабинет</button><Booking slug={page.slug}/></div>
 return <section className="sharing"><h1>Онлайн-запись</h1>
 {error&&<p role="alert">{error} <button onClick={()=>load()}>Повторить</button></p>}
 {page&&<><div className="publicStatus"><div><h3>{page.enabled?'Запись открыта':'Запись выключена'}</h3><p>По ссылке клиенты увидят название организации, услуги, цены, имена специалистов и свободное время. Вход не нужен.</p></div>
 {page.paused?<small>{page.restricted?'Онлайн-запись не входит в тариф':'Запись приостановлена администратором'}</small>:<button disabled={busy} className={page.enabled?'border':'primary'} onClick={()=>load(!page.enabled)}>{page.enabled?'Приостановить':'Открыть запись'}</button>}</div>
 <DesignEditor value={design} onChange={setDesign} onSave={saveDesign} onPublish={publishDesign} busy={designBusy} publishing={publishing}/><div className="shareGrid"><div><h3><Link2/>Ссылка для клиентов</h3>
 <p>Ссылка останется прежней, даже если вы приостановите запись или измените прайс.</p>
 <input aria-label="Ссылка для клиентов" readOnly onFocus={e=>e.target.select()} value={url}/>
 <div className="shareActions">
  {editingSlug?<><input aria-label="Короткий адрес" value={slugDraft} maxLength={40} onChange={e=>{setSlugDraft(e.target.value.toLowerCase());setSlugError('')}} placeholder="moy-salon"/><button className="primary" disabled={busy||slugChecking||slugAvailable===false||(slugDraft.trim()!==slug&&slugAvailable!==true)} onClick={saveSlug}>Сохранить адрес</button><button className="border" onClick={()=>{editSlug(false);setSlugError('')}}>Отмена</button></>:<button className="border" disabled={busy||page.paused} onClick={()=>{setSlugDraft(slug);setSlugError('');editSlug(true)}}>Изменить адрес</button>}
 </div>
 {editingSlug&&<small>{slugChecking?'Проверяем доступность…':slugAvailable===true?'Адрес свободен.':slugAvailable===false?'Адрес уже занят.':'3–40 символов: латинские буквы, цифры и дефис.'}</small>}
 {editingSlug&&slugError&&<p role="alert">{slugError}</p>}
 {sandbox&&<p>Это предпросмотр. Полная ссылка и QR-код появятся на опубликованном сайте. Проверить форму можно здесь.</p>}
 <div className="shareActions">{!sandbox&&<button className="primary" onClick={async()=>{try{await navigator.clipboard.writeText(url);copy(true);setTimeout(()=>copy(false),2200)}catch{fail('Выделите ссылку и скопируйте вручную.')}}}>{copied?<Check/>:<Copy/>}{copied?'Скопировано':'Скопировать'}</button>}
 <button disabled={!page.enabled} className="border" onClick={()=>view(true)}><Eye/>Предпросмотр</button></div>
 {!page.enabled&&<small>Включите запись, чтобы открыть клиентскую форму.</small>}
 {!a.team.some(e=>e.active)&&<p>Сначала добавьте сотрудника, чтобы появились доступные услуги.</p>}
 </div>{!sandbox&&<div className="qrbox"><h3>QR-код для записи</h3>{qr&&<><img src={qr} alt="QR-код для записи"/><a download={'SlotGo-'+page.slug+'.png'} href={qr}><Download/>Скачать PNG</a></>}</div>}</div></>}
 </section>
}
export function Booking({slug}:{slug:string}){
 const api='book/'+encodeURIComponent(slug)
 const [info,set]=useState<Info>(),[si,S]=useState(0),[pi,P]=useState(0),[day,D]=useState(today),[start,T]=useState(-1),[times,L]=useState<number[]|null>(null),[error,E]=useState(''),[busy,B]=useState(false),[done,F]=useState(false),[rev,R]=useState(0)
 const [location,pick]=useState(0),idempotency=useRef<string|null>(null)
 const branch=info?.branches[location]
 const services=info?.services.filter(s=>s.people.some(e=>e.branch===branch?.id))||[]
 const service=services[si],person=service?.people.filter(e=>e.branch===branch?.id)[pi]
 useEffect(()=>{request(api).then(set).catch(e=>E(e.status===404?e.message:'Не удалось открыть страницу. Повторите попытку.'))},[api])
 useEffect(()=>{
 if(!person||!service||done)return
 let current=true
 L(null)
 request(api+'/times?day='+day+'&staff='+person.id+'&service='+service.id).then(t=>{if(current)L(t)}).catch(e=>{if(current){L([]);E(e.status===404?e.message:'Не удалось загрузить время. Обновите страницу.')}})
 return ()=>{current=false}
 },[day,service,person,rev,done])
 function reset(){idempotency.current=null;T(-1);L(null);E('')}
 const logo=<Brand/>
 if(!info)return <div className="guest">{logo}<p>{error||'Загрузка…'}</p></div>
 const design={...defaultDesign,...info.design},summary=service&&person&&<div className="recap"><b>{service.name}</b><p>{person.name} · {person.role}</p><p>{pretty(day)}{start>=0?' · '+time(start)+' – '+time(start+service.minutes)+' МСК':''}</p><div className="row"><span>{service.minutes} мин</span>{design.showPrices&&<strong>{money(service.price)}</strong>}</div></div>
 const limit=shift(today(),90)
 const servicePicker=design.showServices&&<><h2>Услуга</h2>{services.map((s,i)=><button className={'pick '+(i===si?'picked':'')} type="button" key={s.id} aria-pressed={i===si} onClick={()=>{if(i!==si){S(i);P(0);reset()}}}><span>{s.name}<small>{s.minutes} мин</small></span><b>{design.showPrices?money(s.price):''}</b>{i===si&&<Check/>}</button>)}</>
 const staffPicker=design.showStaff&&<><h2>{profiles[info.biz].post?'Мастер или пост':'Специалист'}</h2><div className="people">{service?.people.filter(e=>e.branch===branch?.id).map((u,i)=><button type="button" key={u.id} className={'pick '+(i===pi?'picked':'')} onClick={()=>{if(i!==pi){P(i);reset()}}}><span>{u.name}<small>{u.role}</small></span>{pi===i&&<Check/>}</button>)}</div></>
 return <div className={'guest booking-'+design.template} style={{background:design.background,color:design.text,fontFamily:design.font==='serif'?'Georgia,serif':design.font==='system'?'system-ui,sans-serif':'Inter,system-ui,sans-serif','--booking-primary':design.primary} as React.CSSProperties}><div className="guestTop">{design.logo?<img src={design.logo} alt="Логотип" style={{maxHeight:48,maxWidth:150,objectFit:'contain'}}/>:logo}<span>Онлайн-запись</span></div>
 {design.cover&&<img src={design.cover} alt="Обложка" style={{width:'100%',maxHeight:220,objectFit:'cover',borderRadius:16,marginBottom:18}}/>}<h1>{design.title||info.company}</h1>{design.welcome&&<p>{design.welcome}</p>}{design.description&&<p>{design.description}</p>}
 {branch&&<div className="branchChoice">{!done&&info.branches.length>1?<label>Филиал<select value={location} onChange={e=>{pick(+e.target.value);S(0);P(0);reset()}}>{info.branches.map((b,i)=><option key={b.id} value={i}>{b.name}{design.showContacts&&b.address?' · '+b.address:''}</option>)}</select></label>:<b>{branch.name}</b>}{branch.address&&design.showContacts&&<p>{branch.address}</p>}</div>}
 {!service||!person?<div className="paper">Пока нет доступных услуг. Свяжитесь с организацией.</div>:done?<div className="paper successBox"><CalendarCheck/><h2>Вы записаны</h2>{summary}<button className="border wide" onClick={()=>{F(false);reset()}}>Записаться ещё</button></div>:
 <form onSubmit={async e=>{
 e.preventDefault();if(busy||!times?.includes(start))return
 const fields=Object.fromEntries(new FormData(e.currentTarget))
 B(true);E('')
 try{
  const key=idempotency.current||(idempotency.current=crypto.randomUUID())
  const response=await fetch(API_BASE+'/api/'+api,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},
   body:JSON.stringify({...fields,branch:branch?.id,service:service.id,staff:person.id,day,start})})
  if(!response.ok)throw Object.assign(new Error(await response.text()),{status:response.status})
  await response.json();idempotency.current=null;F(true);window.scrollTo(0,0)
 }
 catch(e:any){if(e.status===409){idempotency.current=null;T(-1);R(rev+1)}E(e.status?e.message:'Проверьте подключение к сети.')}finally{B(false)}
 }}>
 <fieldset disabled={busy} className="paper">
 {design.sectionOrder==='staff-first'?<>{staffPicker}{servicePicker}</>:<>{servicePicker}{staffPicker}</>}
 <h2>Дата и время <small>Москва · UTC+3</small></h2>
 <div className="daypick"><button type="button" aria-label="Предыдущий день" disabled={day<=today()} onClick={()=>{D(shift(day,-1));reset()}}><ChevronLeft/></button><input aria-label="Дата" type="date" required value={day} min={today()} max={limit} onChange={e=>{if(e.target.value){D(e.target.value);reset()}}}/><button type="button" aria-label="Следующий день" disabled={day>=limit} onClick={()=>{D(shift(day,1));reset()}}><ChevronRight/></button></div>
 {!times?<p>Ищем свободное время…</p>:!times.length?<p>Свободного времени нет. Выберите другую дату или специалиста.</p>:<div className="slots">{times.map(t=><button key={t} type="button" className={t===start?'active':'border'} onClick={()=>{idempotency.current=null;T(t);E('')}}>{time(t)}</button>)}</div>}
 </fieldset>
 <fieldset disabled={busy} className="paper contact"><h2>Ваша запись</h2>{summary}
 <label>Ваше имя<input required name="name" maxLength={60} autoComplete="name" placeholder="Имя" onChange={()=>{idempotency.current=null}}/></label>
 <label>Телефон<input required name="phone" type="tel" autoComplete="tel" maxLength={22} placeholder="+7 000 000-00-00" onChange={()=>{idempotency.current=null}}/></label>
 {profiles[info.biz].detail&&<label>{profiles[info.biz].detail} (необязательно)<input name="detail" maxLength={160} placeholder={profiles[info.biz].example} onChange={()=>{idempotency.current=null}}/></label>}
 <small>Прототип. Используйте тестовое имя и телефон из 10–15 цифр.</small>
 {error&&<p role="alert">{error}</p>}
 <button className="primary wide" disabled={busy||!times?.includes(start)}>{busy?'Сохраняем…':'Подтвердить запись'}</button>
 </fieldset></form>}</div>
}
