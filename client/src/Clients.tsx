import {useEffect,useState} from 'react'
import {Search,UsersRound,Phone,CalendarDays,Clock3,Save,ArrowLeft,History} from 'lucide-react'
import {API_BASE} from './lib/queryClient'

type ClientRow={id:number,name:string,phone:string,notes:string,createdAt:number,updatedAt:number,interactions:number,lastInteraction:number|null}
type ClientDetail={client:ClientRow,events:Array<{id:number,appointmentId:number|null,type:string,payload:Record<string,unknown>,createdAt:number}>,interactions:Array<{id:number,eventType:string,channel:string,direction:string,status:string,summary:string,provider:string|null,metadata:Record<string,unknown>,occurredAt:number}>,appointments:Array<{id:number,day:string,start:number,service:number,staff:number,branch?:number,visitStatus?:'arrived'|'no_show'|'completed'|null}>}
const date=(value:number)=>new Date(value).toLocaleString('ru-RU',{dateStyle:'medium',timeStyle:'short'})
const channelName=(channel:string)=>({booking:'Запись',sms:'SMS',email:'Email',max:'MAX',telegram:'Telegram',push:'Push',payment:'Оплата',system:'Система'} as Record<string,string>)[channel]||channel
const statusName=(status:string)=>({created:'Создано',queued:'В очереди',accepted:'Принято провайдером',delivered:'Доставлено',read:'Прочитано',opened:'Открытие зафиксировано',clicked:'Переход по ссылке',complained:'Жалоба на спам',failed:'Ошибка',cancelled:'Отменено',unknown:'Статус неизвестен',completed:'Завершено'} as Record<string,string>)[status]||status
const eventName=(type:string)=>({booking_created:'Запись создана',booking_updated:'Запись изменена',booking_cancelled:'Запись отменена',legacy_import:'История перенесена',note_updated:'Заметка обновлена',visit_arrived:'Клиент пришёл',visit_no_show:'Клиент не пришёл',visit_completed:'Услуга завершена'} as Record<string,string>)[type]||type
const visitStatusName=(status?:string|null)=>({arrived:'Клиент пришёл',no_show:'Неявка',completed:'Услуга завершена'} as Record<string,string>)[status||'']||'Ожидает посещения'
async function api<T>(path:string,token:string,body?:unknown):Promise<T>{
 const response=await fetch(API_BASE+'/api/private/'+path,{method:body?'PUT':'GET',headers:{...(body?{'Content-Type':'application/json'}:{}),'X-Slot':token},body:body?JSON.stringify(body):undefined})
 if(!response.ok)throw new Error(await response.text()||'Не удалось загрузить данные.')
 return response.json()
}
export function Clients({token}:{token:string}){
 const [rows,setRows]=useState<ClientRow[]>([]),[query,setQuery]=useState(''),[selected,setSelected]=useState<ClientDetail|null>(null),[notes,setNotes]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('')
 const [smsVerificationEnabled,setSmsVerificationEnabled]=useState(false),[settingsBusy,setSettingsBusy]=useState(false)
 const [smsProviders,setSmsProviders]=useState<any>({providers:[],providerId:'greensms',override:null}),[providerOverride,setProviderOverride]=useState('')
 async function load(){setError('');try{const [clients,settings,providers]=await Promise.all([api<ClientRow[]>('clients'+(query?'?q='+encodeURIComponent(query):''),token),api<{smsVerificationEnabled:boolean}>('clients/settings',token),api<any>('sms/provider',token)]);setRows(clients);setSmsVerificationEnabled(settings.smsVerificationEnabled);setSmsProviders(providers);setProviderOverride(providers.override||'')}catch(e:any){setError(e.message)}}
 useEffect(()=>{void load()},[token,query])
 async function open(id:number){setBusy(true);setError('');try{const value=await api<ClientDetail>('clients/'+id,token);setSelected(value);setNotes(value.client.notes||'')}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function saveVisitStatus(appointmentId:number,status:'arrived'|'no_show'|'completed'){
  if(!selected)return
  setBusy(true);setError('')
  try{await api('visits/'+appointmentId+'/status',token,{status});await open(selected.client.id)}
  catch(e:any){setError(e.message)}
  finally{setBusy(false)}
 }
 async function saveNotes(){if(!selected)return;setBusy(true);setError('');try{await api('clients/'+selected.client.id+'/notes',token,{notes});setSelected({...selected,client:{...selected.client,notes}})}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function saveSmsVerification(next:boolean){setSettingsBusy(true);setError('');try{await api('clients/settings',token,{smsVerificationEnabled:next});setSmsVerificationEnabled(next)}catch(e:any){setError(e.message)}finally{setSettingsBusy(false)}}
 async function saveSmsProvider(){setSettingsBusy(true);setError('');try{const result=await api<any>('sms/provider',token,{providerId:providerOverride||null});setSmsProviders((old:any)=>({...old,...result}));setProviderOverride(result.override||'')}catch(e:any){setError(e.message)}finally{setSettingsBusy(false)}}
 return <section className="ownerSettings">
  <div className="row" style={{justifyContent:'space-between',flexWrap:'wrap'}}><div><h1>Клиенты</h1><p>Единая история клиентов вашей организации. Поиск выполняется по имени и нормализованному номеру телефона.</p></div><b>{rows.length} клиентов</b></div>
  <article className="settingsCard">
   <div className="settingsHeading"><Phone/><div><h2>Подтверждение телефона при записи</h2><p>Если включить, клиент должен подтвердить номер одноразовым SMS-кодом до создания записи. По умолчанию настройка выключена.</p></div></div>
   <label><input type="checkbox" checked={smsVerificationEnabled} disabled={settingsBusy} onChange={event=>saveSmsVerification(event.target.checked)}/> Требовать SMS-подтверждение телефона</label>
   <small>Для отправки используется выбранный SMS-провайдер. OTP отправляется только по SMS, без Viber и WhatsApp.</small>
   <label>SMS-провайдер для этой организации<select value={providerOverride} disabled={settingsBusy} onChange={event=>setProviderOverride(event.target.value)}>
    <option value="">Платформенный по умолчанию ({smsProviders.providerId})</option>
    {(smsProviders.providers||[]).map((provider:any)=><option key={provider.id} value={provider.id}>{provider.name}</option>)}
   </select></label>
   <button type="button" className="border" disabled={settingsBusy} onClick={saveSmsProvider}>Сохранить SMS-провайдера</button>
  </article>
  {error&&<p role="alert">{error}</p>}
  {selected?<><button className="border" onClick={()=>setSelected(null)}><ArrowLeft/>К списку клиентов</button>
   <article className="settingsCard"><div className="settingsHeading"><UsersRound/><div><h2>{selected.client.name}</h2><p><Phone size={14}/> {selected.client.phone}</p></div></div>
    <p>Взаимодействий: {selected.events.length} · Записей сейчас: {selected.appointments.length}</p>
    <label>Заметки организации<textarea rows={4} maxLength={4000} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Предпочтения, важные детали обслуживания…"/></label>
    <button className="primary" disabled={busy} onClick={saveNotes}><Save/>Сохранить заметки</button>
   </article>
   <article className="settingsCard"><div className="settingsHeading"><History/><div><h2>История взаимодействий</h2><p>Записи, сообщения и статусы доставки в одной хронологии.</p></div></div>
    {(!selected.interactions?.length&&!selected.events.length)?<p>История пока пуста.</p>:[...(selected.interactions||[]).map(item=>({kind:'interaction' as const,sortAt:item.occurredAt,item})),...selected.events.map(event=>({kind:'booking' as const,sortAt:event.createdAt,event}))].sort((a,b)=>b.sortAt-a.sortAt).map(entry=>entry.kind==='interaction'?<div className="member" key={'i-'+entry.item.id}><div><b>{entry.item.summary}</b><small>{date(entry.item.occurredAt)} · {channelName(entry.item.channel)} · {entry.item.direction==='outbound'?'Исходящее':entry.item.direction==='inbound'?'Входящее':'Внутреннее'} · {statusName(entry.item.status)}{entry.item.provider?' · '+entry.item.provider:''}</small></div></div>:<div className="member" key={'e-'+entry.event.id}><div><b>{eventName(entry.event.type)}</b><small>{date(entry.event.createdAt)}{entry.event.appointmentId?' · Запись №'+entry.event.appointmentId:''}</small></div></div>)}
   </article>
   <article className="settingsCard"><div className="settingsHeading"><CalendarDays/><div><h2>Записи и посещения</h2></div></div>
    {!selected.appointments.length?<p>Активных записей нет.</p>:selected.appointments.map(item=><div className="member" key={item.id}><b>{item.day} · {String(Math.floor(item.start/60)).padStart(2,'0')}:{String(item.start%60).padStart(2,'0')}</b><small>Запись №{item.id} · услуга #{item.service} · сотрудник #{item.staff} · {visitStatusName(item.visitStatus)}</small>
     {!item.visitStatus?<div className="row" style={{gap:8,flexWrap:'wrap'}}>
      <button type="button" className="border" disabled={busy} onClick={()=>saveVisitStatus(item.id,'arrived')}>Клиент пришёл</button>
      <button type="button" className="border" disabled={busy} onClick={()=>saveVisitStatus(item.id,'no_show')}>Неявка</button>
     </div>:item.visitStatus==='arrived'?<button type="button" className="border" disabled={busy} onClick={()=>saveVisitStatus(item.id,'completed')}>Услуга завершена</button>:null}
    </div>)}
   </article>
  </>:<><label className="search"><Search/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Имя или телефон клиента"/></label>
   {!rows.length?<div className="empty"><UsersRound/><h2>Клиентов пока нет</h2><p>После первой записи клиент автоматически появится здесь. Отдельная регистрация клиента не требуется.</p></div>:
    <div className="members">{rows.map(client=><button type="button" className="member" key={client.id} onClick={()=>open(client.id)} style={{width:'100%',textAlign:'left',cursor:'pointer'}}><div className="person"><span className="initial"><UsersRound/></span><div><b>{client.name}</b><small><Phone size={13}/> {client.phone}</small></div></div><div className="schedule"><b>{client.interactions} событий</b><small>{client.lastInteraction?date(client.lastInteraction):'Без истории'}</small></div></button>)}</div>}
  </>}
 </section>
}
