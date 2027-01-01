import {useEffect,useRef,useState} from 'react'
import {CalendarCheck,Check,ChevronLeft,ChevronRight,Copy,Eye,Link2,Store} from 'lucide-react'
import {request} from './Owner'
import {QrDesigner} from './QrDesigner'
import {API_BASE} from './lib/queryClient'
import {site} from './Site'
import {PublicLayout,PublicHeader,PublicFooter} from './PublicLayout'
import type {Account,Branch} from '@shared/team'
import {profiles,time,today,shift} from '@shared/model'
import {normalizePhone} from '@shared/phone'
type Page={slug:string,enabled:boolean,paused:boolean,restricted:boolean,billingPaused:boolean}
type TelegramLink={url:string,expiresAt:number}
type Info={branches:Branch[],company:string,biz:number,crmEnabled?:boolean,smsVerificationEnabled?:boolean,promoEnabled?:boolean,services:{id:number,name:string,minutes:number,price:number,people:{id:number,name:string,role:string,branch:number}[]}[]}
const money=(n:number)=>n.toLocaleString('ru')+' ₽'
const date=(d:string,opts:Intl.DateTimeFormatOptions)=>new Date(d).toLocaleDateString('ru',{...opts,timeZone:'UTC'})
const pretty=(day:string)=>date(day,{day:'numeric',month:'long',weekday:'short'})
type BookingAttribution={sourceType:'direct'|'organization'|'branch'|'staff'|'campaign',sourceId:number,branch:number|null,staff:number|null}
function bookingAttribution():BookingAttribution{
 const params=new URLSearchParams(window.location.search)
 const campaign=Number(params.get('sg_campaign'))
 if(Number.isSafeInteger(campaign)&&campaign>0)return {sourceType:'campaign',sourceId:campaign,branch:null,staff:null}
 const type=params.get('sg_source')==='qr'?params.get('sg_qr'):params.has('staff')?'staff':params.has('branch')?'branch':'direct'
 if(type==='organization')return {sourceType:'organization',sourceId:0,branch:null,staff:null}
 if(type==='branch'){
  const branch=Number(params.get('branch'))
  if(Number.isSafeInteger(branch)&&branch>=0)return {sourceType:'branch',sourceId:branch,branch,staff:null}
 }
 if(type==='staff'){
  const staff=Number(params.get('staff')),branch=Number(params.get('branch'))
  if(Number.isSafeInteger(staff)&&staff>0&&Number.isSafeInteger(branch)&&branch>=0)return {sourceType:'staff',sourceId:staff,branch,staff}
 }
 return {sourceType:'direct',sourceId:0,branch:null,staff:null}
}
function bookingAnalyticsSession(){
 try{
  const key='slotgo-booking-analytics-session'
  let value=sessionStorage.getItem(key)
  if(!value){value=crypto.randomUUID();sessionStorage.setItem(key,value)}
  return value
 }catch{return crypto.randomUUID()}
}
export function BookingSettings({a}:{a:Account}){
 const [page,set]=useState<Page>(),[error,fail]=useState(''),[busy,wait]=useState(false),[preview,view]=useState(false),[copied,copy]=useState(false)
 const [editingSlug,editSlug]=useState(false),[slugDraft,setSlugDraft]=useState(''),[slugError,setSlugError]=useState(''),[slugAvailable,setSlugAvailable]=useState<boolean|null>(null),[slugChecking,setSlugChecking]=useState(false)
 const sandbox=!site.url&&(location.hostname==='sites.pplx.app'||location.pathname.includes('/proxy/')||location.hostname.startsWith('preview--')||location.origin==='null')
 const slug=page?.slug||''
 const path='/book/'+encodeURIComponent(slug)
 const url=sandbox?path:(site.url||location.origin)+path
 async function load(enabled?:boolean){
 wait(true);fail('')
 try{set(await request('private/page',a.token,enabled===undefined?undefined:{enabled}))}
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
 if(preview&&page)return <div className="clientPreview"><button className="border" onClick={()=>view(false)}><ChevronLeft/>В кабинет</button><Booking slug={page.slug}/></div>
 return <section className="sharing"><h1>Онлайн-запись</h1>
 {error&&<p role="alert">{error} <button onClick={()=>load()}>Повторить</button></p>}
 {page&&<><div className="publicStatus"><div><h3>{page.enabled?'Запись открыта':'Запись выключена'}</h3><p>По ссылке клиенты увидят название организации, услуги, цены, имена специалистов и свободное время. Вход не нужен.</p></div>
 {page.paused?<small>{page.billingPaused?'Запись приостановлена из-за задолженности по абонентской плате. Для восстановления обратитесь к суперадминистратору.':page.restricted?'Онлайн-запись не входит в тариф':'Запись приостановлена администратором'}</small>:<button disabled={busy} className={page.enabled?'border':'primary'} onClick={()=>load(!page.enabled)}>{page.enabled?'Приостановить':'Открыть запись'}</button>}</div>
 <div className="shareGrid"><div><h3><Link2/>Ссылка для клиентов</h3>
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
 </div>{!sandbox&&<div className="qrbox"><h3>QR-код для записи</h3><QrDesigner url={url+'?sg_source=qr&sg_qr=organization'} slug={page.slug}/>
 <details className="qrTargetDetails"><summary>Отдельные QR-коды филиалов и сотрудников</summary>
 <div className="qrTargetGroup"><h4>Филиалы</h4>{a.branches.filter(b=>b.active).map(b=><div className="qrTargetItem" key={'branch-'+b.id}><h5>{b.name}</h5><QrDesigner url={url+'?sg_source=qr&sg_qr=branch&branch='+b.id} slug={page.slug+'-branch-'+b.id} caption={'Запись · '+b.name.slice(0,32)} compact/></div>)}</div>
 <div className="qrTargetGroup"><h4>Сотрудники</h4>{a.team.filter(e=>e.active&&a.branches.some(b=>b.active&&b.id===(e.branch??0))&&a.catalog.some(s=>s.active&&(s.staffIds===undefined||s.staffIds.includes(e.id))&&(s.branchIds===undefined||s.branchIds.includes(e.branch??0)))).map(e=>{const branchId=e.branch??0;const branchName=a.branches.find(b=>b.id===branchId)?.name||'Филиал';return <div className="qrTargetItem" key={'staff-'+e.id}><h5>{e.name} · {branchName}</h5><QrDesigner url={url+'?sg_source=qr&sg_qr=staff&branch='+branchId+'&staff='+e.id} slug={page.slug+'-staff-'+e.id} caption={'Запись · '+e.name.slice(0,32)} compact/></div>})}</div>
 </details></div>}</div></>}
 </section>
}
function ClientHistoryAccess({slug}:{slug:string}){
 const api='book/'+encodeURIComponent(slug)
 const [phone,setPhone]=useState(''),[challenge,setChallenge]=useState(''),[code,setCode]=useState(''),[history,setHistory]=useState<any>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('')
 async function requestCode(){
  const normalized=normalizePhone(phone)
  if(!normalized){setError('Укажите корректный номер телефона.');return}
  setBusy(true);setError('');setNotice('');setHistory(null)
  try{
   const response=await fetch(API_BASE+'/api/'+api+'/otp/request',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:normalized,purpose:'client_history'})})
   if(!response.ok)throw new Error(await response.text())
   const result=await response.json() as {challengeId?:string}
   setChallenge(result.challengeId||'')
   setNotice('Если этот номер связан с клиентской карточкой организации, SMS-код будет отправлен.')
  }catch(e:any){setError(e.message||'Не удалось запросить код.')}
  finally{setBusy(false)}
 }
 async function verifyCode(){
  const normalized=normalizePhone(phone)
  if(!challenge||!/^\\d{6}$/.test(code)){setError('Введите шестизначный код из SMS.');return}
  setBusy(true);setError('')
  try{
   const response=await fetch(API_BASE+'/api/'+api+'/otp/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:normalized,purpose:'client_history',challengeId:challenge,code})})
   if(!response.ok)throw new Error(await response.text())
   const result=await response.json() as {sessionToken:string}
   const data=await fetch(API_BASE+'/api/'+api+'/client/history',{headers:{Authorization:'Bearer '+result.sessionToken}})
   if(!data.ok)throw new Error(await data.text())
   setHistory(await data.json());setNotice('Телефон подтверждён. Ниже показана ваша история записей.')
  }catch(e:any){setError(e.message||'Не удалось открыть историю.')}
  finally{setBusy(false)}
 }
 return <section className="paper clientHistoryAccess">
  <h2>История ваших записей</h2>
  <p>Введите номер телефона, указанный при записи, и подтвердите его одноразовым SMS-кодом. Сам по себе номер не открывает историю.</p>
  <label>Телефон<input type="tel" autoComplete="tel" value={phone} onChange={e=>{setPhone(e.target.value);setChallenge('');setCode('');setHistory(null)}} placeholder="+7 999 000-00-00"/></label>
  <button type="button" className="border wide" disabled={busy||!phone.trim()} onClick={requestCode}>{busy?'Отправка…':'Получить код доступа'}</button>
  {challenge&&<><label>Код из SMS<input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={e=>setCode(e.target.value.replace(/\\D/g,'').slice(0,6))} placeholder="000000"/></label><button type="button" className="primary wide" disabled={busy||code.length!==6} onClick={verifyCode}>{busy?'Проверка…':'Открыть историю'}</button></>}
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
  {history&&<div className="clientHistoryResults">
   <h3>{history.client.name}</h3><p>{history.client.phone}</p>
   <h4>Ваши записи</h4>
   {!history.appointments.length?<p>Активных записей сейчас нет.</p>:history.appointments.map((item:any)=><p key={item.id}>{item.day} · {String(Math.floor(item.start/60)).padStart(2,'0')}:{String(item.start%60).padStart(2,'0')}</p>)}
   <h4>История</h4>
   {!history.events.length?<p>История пока пуста.</p>:history.events.map((event:any)=><p key={event.id}>{event.type==='booking_created'?'Запись создана':event.type==='booking_updated'?'Запись изменена':event.type==='booking_cancelled'?'Запись отменена':event.type==='legacy_import'?'История перенесена':event.type} · {new Date(event.createdAt).toLocaleString('ru-RU')}</p>)}
  </div>}
 </section>
}
export function Booking({slug}:{slug:string}){
 const api='book/'+encodeURIComponent(slug)
 const [info,set]=useState<Info>(),[si,S]=useState(0),[pi,P]=useState(0),[day,D]=useState(today),[start,T]=useState(-1),[times,L]=useState<number[]|null>(null),[error,E]=useState(''),[busy,B]=useState(false),[done,F]=useState(false),[rev,R]=useState(0),[telegramLink,setTelegramLink]=useState<TelegramLink|null>(null)
 const [location,pick]=useState(0),idempotency=useRef<string|null>(null),analyticsSession=useRef(''),bookingStarted=useRef(false)
 const [phoneInput,setPhoneInput]=useState(''),[otpCode,setOtpCode]=useState(''),[otpChallengeId,setOtpChallengeId]=useState(''),[verificationToken,setVerificationToken]=useState(''),[otpBusy,setOtpBusy]=useState(false),[otpNotice,setOtpNotice]=useState('')
 const [promoCode,setPromoCode]=useState(''),[promoState,setPromoState]=useState<{code:string,kind:'percent'|'fixed',value:number}|null>(null),[promoBusy,setPromoBusy]=useState(false),[loyaltyQuote,setLoyaltyQuote]=useState<{discount:{discountPercent:number,source:string}|null}|null>(null),[loyaltyQuoteBusy,setLoyaltyQuoteBusy]=useState(false)
 const branch=info?.branches[location]
 const services=info?.services.filter(s=>s.people.some(e=>e.branch===branch?.id))||[]
 const service=services[si],person=service?.people.filter(e=>e.branch===branch?.id)[pi]
 function trackBookingStart(){
  if(bookingStarted.current||!analyticsSession.current)return
  bookingStarted.current=true
  void fetch(API_BASE+'/api/'+api+'/analytics',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({event:'booking_start',sessionId:analyticsSession.current,attribution:bookingAttribution()})}).catch(()=>{})
 }
 useEffect(()=>{
  const sessionId=bookingAnalyticsSession()
  analyticsSession.current=sessionId
  const query=new URLSearchParams(window.location.search)
  query.set('sg_sid',sessionId)
  request(api+'?'+query.toString()).then(set).catch(e=>E(e.status===404?e.message:'Не удалось открыть страницу. Повторите попытку.'))
 },[api])
 useEffect(()=>{
  if(!info)return
  const params=new URLSearchParams(window.location.search)
  const requestedBranch=params.get('branch')
  const requestedStaff=Number(params.get('staff'))
  let branchId=requestedBranch!==null&&/^\d+$/.test(requestedBranch)?Number(requestedBranch):undefined
  const staffMatches=Number.isSafeInteger(requestedStaff)&&requestedStaff>0
   ?info.services.flatMap(s=>s.people).filter(p=>p.id===requestedStaff)
   :[]
  if(branchId===undefined&&staffMatches.length)branchId=staffMatches[0].branch
  const branchIndex=branchId===undefined?-1:info.branches.findIndex(b=>b.id===branchId&&b.active)
  if(branchIndex<0)return
  pick(branchIndex)
  if(!staffMatches.length)return
  const targetServices=info.services.filter(service=>service.people.some(p=>p.branch===branchId))
  const targetIndex=targetServices.findIndex(service=>service.people.some(p=>p.id===requestedStaff&&p.branch===branchId))
  if(targetIndex<0)return
  const people=targetServices[targetIndex].people.filter(p=>p.branch===branchId)
  const personIndex=people.findIndex(p=>p.id===requestedStaff)
  if(personIndex>=0){S(targetIndex);P(personIndex)}
 },[info])
 useEffect(()=>{
 if(!person||!service||done)return
 let current=true
 L(null)
 request(api+'/times?day='+day+'&staff='+person.id+'&service='+service.id).then(t=>{if(current)L(t)}).catch(e=>{if(current){L([]);E(e.status===404?e.message:'Не удалось загрузить время. Обновите страницу.')}})
 return ()=>{current=false}
 },[day,service,person,rev,done])
 async function requestPhoneCode(){
  const phone=normalizePhone(phoneInput)
  if(!phone){E('Укажите корректный номер телефона.');return}
  setOtpBusy(true);E('');setOtpNotice('')
  try{
   const response=await fetch(API_BASE+'/api/'+api+'/otp/request',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone,purpose:'booking'})})
   if(!response.ok)throw new Error(await response.text())
   const result=await response.json() as {challengeId?:string}
   if(!result.challengeId)throw new Error('Не удалось создать запрос кода.')
   setOtpChallengeId(result.challengeId);setOtpCode('');setVerificationToken('')
   setOtpNotice('SMS-код отправлен. Он действует 5 минут.')
  }catch(e:any){E(e.message||'Не удалось отправить SMS-код.')}
  finally{setOtpBusy(false)}
 }
 async function verifyPhoneCode(){
  const phone=normalizePhone(phoneInput)
  if(!otpChallengeId||!/^\d{6}$/.test(otpCode)){E('Введите шестизначный код из SMS.');return}
  setOtpBusy(true);E('');setOtpNotice('')
  try{
   const response=await fetch(API_BASE+'/api/'+api+'/otp/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone,purpose:'booking',challengeId:otpChallengeId,code:otpCode})})
   if(!response.ok)throw new Error(await response.text())
   const result=await response.json() as {verificationToken:string}
   setVerificationToken(result.verificationToken);setOtpNotice('Телефон подтверждён.')
  }catch(e:any){E(e.message||'Не удалось подтвердить телефон.')}
  finally{setOtpBusy(false)}
 }
 async function checkLoyaltyDiscount(){
  const phone=normalizePhone(phoneInput);if(!phone){E('Сначала укажите корректный телефон.');return}
  setLoyaltyQuoteBusy(true);E('')
  try{const response=await fetch(API_BASE+'/api/'+api+'/loyalty/quote',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone})});if(!response.ok)throw new Error(await response.text());setLoyaltyQuote(await response.json())}
  catch(err:any){E(err.message||'Не удалось проверить персональную скидку.')}finally{setLoyaltyQuoteBusy(false)}
 }
 async function validatePromo(){
  const code=promoCode.trim(),phone=normalizePhone(phoneInput)
  if(!code){E('Введите промокод.');return}if(!phone){E('Сначала укажите корректный телефон.');return}
  setPromoBusy(true);E('')
  try{const response=await fetch(API_BASE+'/api/'+api+'/promo/validate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code,phone})});if(!response.ok)throw new Error(await response.text());const result=await response.json();setPromoState(result);setPromoCode(result.code)}
  catch(err:any){setPromoState(null);E(err.message||'Не удалось проверить промокод.')}finally{setPromoBusy(false)}
 }
 function reset(){idempotency.current=null;T(-1);L(null);E('')}
 const publicHeader=<PublicHeader className="guestTop" actions={<span>Онлайн-запись</span>}/>
 const publicFooter=<PublicFooter className="guestFooter" links={[{label:'Пользовательское соглашение',href:'/terms'},{label:'Руководство пользователя',href:'/help'}]}/>
 if(!info)return <PublicLayout className="guest sg-publicBooking" header={publicHeader} footer={publicFooter}><div className="guestContent"><p>{error||'Загрузка…'}</p></div></PublicLayout>
 const promoDiscount=service&&promoState?(promoState.kind==='percent'?Math.floor(service.price*promoState.value/100):Math.min(service.price,promoState.value)):0
 const personalDiscount=service&&loyaltyQuote?.discount?Math.floor(service.price*loyaltyQuote.discount.discountPercent/100):0
 const appliedDiscount=Math.max(promoDiscount,personalDiscount)
 const summary=service&&person&&<div className="recap"><b>{service.name}</b><p>{person.name} · {person.role}</p><p>{pretty(day)}{start>=0?' · '+time(start)+' – '+time(start+service.minutes)+' МСК':''}</p><div className="row"><span>{service.minutes} мин</span><strong>{appliedDiscount?<><s>{money(service.price)}</s> {money(service.price-appliedDiscount)}</>:money(service.price)}</strong></div>{promoDiscount>=personalDiscount&&promoDiscount>0&&<small>Скидка по промокоду {promoState?.code}: −{money(promoDiscount)}</small>}{personalDiscount>promoDiscount&&<small>Персональная скидка: −{money(personalDiscount)}</small>}</div>
 const limit=shift(today(),90)
 return <PublicLayout className="guest sg-publicBooking" header={publicHeader} footer={publicFooter}><div className="guestContent">
 <h1><Store/>{info.company}</h1>
 {branch&&<div className="branchChoice">{!done&&info.branches.length>1?<label>Филиал<select value={location} onChange={e=>{pick(+e.target.value);S(0);P(0);reset()}}>{info.branches.map((b,i)=><option key={b.id} value={i}>{b.name}{b.address?' · '+b.address:''}</option>)}</select></label>:<b>{branch.name}</b>}{branch.address&&<p>{branch.address}</p>}</div>}
 {!service||!person?<div className="paper">Пока нет доступных услуг. Свяжитесь с организацией.</div>:done?<div className="paper successBox"><CalendarCheck/><h2>Вы записаны</h2>{summary}{telegramLink&&<div className="telegramInvite"><p>Хотите получать напоминания в Telegram? Это необязательно — запись уже оформлена.</p><a className="primary wide" href={telegramLink.url} target="_blank" rel="noreferrer">Подключить Telegram</a><small>Ссылка действует 15 минут. Подключение можно отменить командой /stop в боте.</small></div>}<button className="border wide" onClick={()=>{F(false);setTelegramLink(null);reset()}}>Записаться ещё</button></div>:
 <form onFocusCapture={trackBookingStart} onSubmit={async e=>{
 e.preventDefault();if(busy||!times?.includes(start))return
 if(info.smsVerificationEnabled&&!verificationToken){E('Сначала подтвердите номер телефона по SMS.');return}
 const fields=Object.fromEntries(new FormData(e.currentTarget))
 B(true);E('')
 try{
  const key=idempotency.current||(idempotency.current=crypto.randomUUID())
  const response=await fetch(API_BASE+'/api/'+api,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},
   body:JSON.stringify({...fields,phone:normalizePhone(String(fields.phone||'')),...(verificationToken?{verificationToken}:{}),branch:branch?.id,service:service.id,staff:person.id,day,start,analyticsSession:analyticsSession.current,attribution:bookingAttribution(),...(promoState?{promoCode:promoState.code}:{})})})
  if(!response.ok)throw Object.assign(new Error(await response.text()),{status:response.status})
  const result=await response.json() as {telegramLink?:TelegramLink};setTelegramLink(result.telegramLink||null);idempotency.current=null;setVerificationToken('');setOtpChallengeId('');setOtpCode('');F(true);window.scrollTo(0,0)
 }
 catch(e:any){if(e.status===409){idempotency.current=null;T(-1);R(rev+1)}E(e.status?e.message:'Проверьте подключение к сети.')}finally{B(false)}
 }}>
 <fieldset disabled={busy} className="paper">
 <h2>Услуга</h2>
 {services.map((s,i)=><button className={'pick '+(i===si?'picked':'')} type="button" key={s.id} aria-pressed={i===si} onClick={()=>{if(i!==si){S(i);P(0);reset()}}}><span>{s.name}<small>{s.minutes} мин</small></span><b>{money(s.price)}</b>{i===si&&<Check/>}</button>)}
 <h2>{profiles[info.biz].post?'Мастер или пост':'Специалист'}</h2>
 <div className="people">{service.people.filter(e=>e.branch===branch?.id).map((u,i)=><button type="button" key={u.id} className={'pick '+(i===pi?'picked':'')} onClick={()=>{if(i!==pi){P(i);reset()}}}><span>{u.name}<small>{u.role}</small></span>{pi===i&&<Check/>}</button>)}</div>
 <h2>Дата и время <small>Москва · UTC+3</small></h2>
 <div className="daypick"><button type="button" aria-label="Предыдущий день" disabled={day<=today()} onClick={()=>{D(shift(day,-1));reset()}}><ChevronLeft/></button><input aria-label="Дата" type="date" required value={day} min={today()} max={limit} onChange={e=>{if(e.target.value){D(e.target.value);reset()}}}/><button type="button" aria-label="Следующий день" disabled={day>=limit} onClick={()=>{D(shift(day,1));reset()}}><ChevronRight/></button></div>
 {!times?<p>Ищем свободное время…</p>:!times.length?<p>Свободного времени нет. Выберите другую дату или специалиста.</p>:<div className="slots">{times.map(t=><button key={t} type="button" className={t===start?'active':'border'} onClick={()=>{idempotency.current=null;T(t);E('')}}>{time(t)}</button>)}</div>}
 </fieldset>
 <fieldset disabled={busy} className="paper contact"><h2>Ваша запись</h2>{summary}
 <label>Ваше имя<input required name="name" maxLength={60} autoComplete="name" placeholder="Имя" onChange={()=>{idempotency.current=null}}/></label>
 <label>Телефон<input required name="phone" type="tel" autoComplete="tel" maxLength={22} value={phoneInput} placeholder="+7 000 000-00-00" onChange={e=>{setPhoneInput(e.target.value);idempotency.current=null;setVerificationToken('');setOtpChallengeId('');setOtpNotice('');setPromoState(null);setLoyaltyQuote(null)}} onBlur={e=>{const normalized=normalizePhone(e.currentTarget.value);if(normalized){setPhoneInput(normalized);e.currentTarget.value=normalized}}}/></label>
 <small>Телефон будет сохранён в международном формате, например +79998882211.</small>
 <label>Email (необязательно)<input name="email" type="email" autoComplete="email" maxLength={200} placeholder="name@example.com"/></label>
 <label className="consent"><input type="checkbox" name="emailConsent" value="on"/> Согласен получать по Email подтверждение этой записи.</label>
 <small>Email можно не указывать. Без адреса и отдельного согласия письма не отправляются.</small>
 <div className="bookingPromo">
  {info.promoEnabled!==false&&<>
   <label>Промокод<input value={promoCode} maxLength={32} onChange={e=>{setPromoCode(e.target.value.toUpperCase());setPromoState(null)}} placeholder="Введите промокод"/></label>
   <button type="button" className="border" disabled={promoBusy||!promoCode.trim()} onClick={validatePromo}>{promoBusy?'Проверяем…':'Применить'}</button>
   {promoState&&<small role="status">Промокод применён: {promoState.kind==='percent'?promoState.value+'%':'−'+money(promoState.value)}</small>}
  </>}
  <button type="button" className="border" disabled={loyaltyQuoteBusy||!phoneInput.trim()} onClick={checkLoyaltyDiscount}>{loyaltyQuoteBusy?'Проверяем…':'Проверить персональную скидку'}</button>
  {loyaltyQuote?.discount&&<small role="status">Ваша персональная скидка: {loyaltyQuote.discount.discountPercent}%</small>}
 </div>
 {info.smsVerificationEnabled&&<div className="bookingPhoneVerification">
  {!verificationToken?<><button type="button" className="border wide" disabled={otpBusy||!phoneInput.trim()} onClick={requestPhoneCode}>{otpBusy?'Отправка…':'Получить SMS-код'}</button>
   {otpChallengeId&&<><label>Код из SMS<input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otpCode} onChange={e=>setOtpCode(e.target.value.replace(/\D/g,'').slice(0,6))} placeholder="000000"/></label><button type="button" className="border wide" disabled={otpBusy||otpCode.length!==6} onClick={verifyPhoneCode}>{otpBusy?'Проверка…':'Подтвердить телефон'}</button></>}
  </>:<p role="status">Телефон подтверждён <Check/></p>}
  {otpNotice&&<small role="status">{otpNotice}</small>}
 </div>}
 {error&&<p role="alert">{error}</p>}
 <button className="primary wide" disabled={busy||!times?.includes(start)||(!!info.smsVerificationEnabled&&!verificationToken)}>{busy?'Сохраняем…':'Подтвердить запись'}</button>
 </fieldset></form>}{info.crmEnabled&&<ClientHistoryAccess slug={slug}/>}</div>
 </PublicLayout>
}
