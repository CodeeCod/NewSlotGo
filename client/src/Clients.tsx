import {useEffect,useState} from 'react'
import {Search,UsersRound,Phone,CalendarDays,Clock3,Save,ArrowLeft,History} from 'lucide-react'
import {API_BASE} from './lib/queryClient'

type ClientRow={id:number,name:string,phone:string,notes:string,createdAt:number,updatedAt:number,interactions:number,lastInteraction:number|null}
type ClientDetail={client:ClientRow,events:Array<{id:number,appointmentId:number|null,type:string,payload:Record<string,unknown>,createdAt:number}>,interactions:Array<{id:number,eventType:string,channel:string,direction:string,status:string,summary:string,provider:string|null,metadata:Record<string,unknown>,occurredAt:number}>,appointments:Array<{id:number,day:string,start:number,service:number,staff:number,branch?:number,visitStatus?:'arrived'|'no_show'|'completed'|null}>}
type Page<T>={items:T[],total:number,page:number,pageSize:number,pages:number}
type ClientPreferences={preferredTime:'any'|'morning'|'afternoon'|'evening',preferredDays:number[],preferredServices:string[],preferredStaff:string}
type ClientSegment={id:number,name:string,filters:{q:string,branch:number|null,staff:number|null,category:number|null,tag:string}}
type TimelineItem={id:number,kind:'interaction'|'event',type:string,channel:string|null,direction:string|null,status:string|null,summary:string|null,provider:string|null,metadata:Record<string,unknown>,payload:Record<string,unknown>,at:number,appointmentId:number|null}
const date=(value:number)=>new Date(value).toLocaleString('ru-RU',{dateStyle:'medium',timeStyle:'short'})
const channelName=(channel:string)=>({booking:'Запись',sms:'SMS',email:'Email',max:'MAX',telegram:'Telegram',push:'Push',system:'Система'} as Record<string,string>)[channel]||channel
const statusName=(status:string)=>({created:'Создано',queued:'В очереди',accepted:'Принято провайдером',delivered:'Доставлено',read:'Прочитано',opened:'Открытие зафиксировано',clicked:'Переход по ссылке',complained:'Жалоба на спам',failed:'Ошибка',cancelled:'Отменено',unknown:'Статус неизвестен',completed:'Завершено'} as Record<string,string>)[status]||status
const eventName=(type:string)=>({booking_created:'Запись создана',booking_updated:'Запись изменена',booking_cancelled:'Запись отменена',legacy_import:'История перенесена',note_updated:'Заметка обновлена',client_imported:'Клиент импортирован'} as Record<string,string>)[type]||type
const visitStatusName=(status?:string|null)=>({arrived:'Клиент пришёл',no_show:'Неявка',completed:'Услуга завершена'} as Record<string,string>)[status||'']||'Ожидает посещения'
async function api<T>(path:string,token:string,body?:unknown,method?:'GET'|'PUT'|'POST'|'DELETE'):Promise<T>{
 const requestMethod=method||(body?'PUT':'GET')
 const response=await fetch(API_BASE+'/api/private/'+path,{method:requestMethod,headers:{...(body?{'Content-Type':'application/json'}:{}),'X-Slot':token},body:body?JSON.stringify(body):undefined})
 if(!response.ok)throw new Error(await response.text()||'Не удалось загрузить данные.')
 return response.json()
}
export function Clients({token}:{token:string}){
 const [rows,setRows]=useState<ClientRow[]>([]),[query,setQuery]=useState(''),[selected,setSelected]=useState<ClientDetail|null>(null),[notes,setNotes]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('')
 const [page,setPage]=useState(1),[pages,setPages]=useState(1),[total,setTotal]=useState(0),[branch,setBranch]=useState(''),[staff,setStaff]=useState(''),[filterOptions,setFilterOptions]=useState<{branches:number[],staff:number[]}>({branches:[],staff:[]})
 const [timeline,setTimeline]=useState<TimelineItem[]>([]),[timelinePage,setTimelinePage]=useState(1),[timelinePages,setTimelinePages]=useState(1),[timelineTotal,setTimelineTotal]=useState(0),[timelineChannel,setTimelineChannel]=useState(''),[timelineType,setTimelineType]=useState(''),[timelineFrom,setTimelineFrom]=useState(''),[timelineTo,setTimelineTo]=useState('')
 const [smsVerificationEnabled,setSmsVerificationEnabled]=useState(false),[settingsBusy,setSettingsBusy]=useState(false)
 const [clientTags,setClientTags]=useState<Array<{id:number,name:string}>>([]),[tagDraft,setTagDraft]=useState('')
 const [categoryOptions,setCategoryOptions]=useState<Array<{id:number,name:string,clients:number}>>([]),[categoryDraft,setCategoryDraft]=useState('')
 const [tagOptions,setTagOptions]=useState<Array<{id:number,name:string,clients:number}>>([]),[categoryFilter,setCategoryFilter]=useState(''),[tagFilter,setTagFilter]=useState('')
 const [savedSegments,setSavedSegments]=useState<ClientSegment[]>([]),[segmentName,setSegmentName]=useState(''),[selectedSegment,setSelectedSegment]=useState('')
 const [interactionKind,setInteractionKind]=useState<'call'|'message'|'note'|'other'>('call'),[interactionChannel,setInteractionChannel]=useState('system'),[interactionDirection,setInteractionDirection]=useState<'inbound'|'outbound'|'internal'>('outbound'),[interactionSummary,setInteractionSummary]=useState('')
 const [transferFile,setTransferFile]=useState<File|null>(null),[transferPreview,setTransferPreview]=useState<{total:number,new:number,duplicates:number,invalid:number,rows:Array<{row:number,name:string,phone:string,status:string,reason?:string}>}|null>(null),[transferResult,setTransferResult]=useState<{imported:number,updated:number,skipped:number,invalid:number}|null>(null),[duplicatePolicy,setDuplicatePolicy]=useState<'skip'|'update_name'>('skip')
 const [preferences,setPreferences]=useState<ClientPreferences>({preferredTime:'any',preferredDays:[],preferredServices:[],preferredStaff:''}),[daysDraft,setDaysDraft]=useState(''),[servicesDraft,setServicesDraft]=useState('')
 const [smsProviders,setSmsProviders]=useState<any>({providers:[],providerId:'greensms',override:null}),[providerOverride,setProviderOverride]=useState('')
 async function load(){setError('');try{const params=new URLSearchParams({page:String(page),pageSize:'25'});if(query)params.set('q',query);if(branch)params.set('branch',branch);if(staff)params.set('staff',staff);if(categoryFilter)params.set('category',categoryFilter);if(tagFilter)params.set('tag',tagFilter);const [clients,settings,providers,filters,categories,tags,segments]=await Promise.all([api<Page<ClientRow>>('clients?'+params.toString(),token),api<{smsVerificationEnabled:boolean}>('clients/settings',token),api<any>('sms/provider',token),api<{branches:number[],staff:number[]}>('clients/filters',token),api<{items:Array<{id:number,name:string,clients:number}>}>('client-categories',token),api<{items:Array<{id:number,name:string,clients:number}>}>('client-tags',token),api<{items:ClientSegment[]}>('client-segments',token)]);setRows(clients.items);setTotal(clients.total);setPages(Math.max(1,clients.pages));setFilterOptions(filters);setSmsVerificationEnabled(settings.smsVerificationEnabled);setSmsProviders(providers);setProviderOverride(providers.override||'');setCategoryOptions(categories.items);setTagOptions(tags.items);setSavedSegments(segments.items)}catch(e:any){setError(e.message)}}
 useEffect(()=>{void load()},[token,query,page,branch,staff,categoryFilter,tagFilter])
 async function loadTimeline(id:number,nextPage=1){const params=new URLSearchParams({page:String(nextPage),pageSize:'30'});if(timelineChannel)params.set('channel',timelineChannel);if(timelineType)params.set('type',timelineType);if(timelineFrom)params.set('from',timelineFrom);if(timelineTo)params.set('to',timelineTo);const result=await api<Page<TimelineItem>>('clients/'+id+'/timeline?'+params.toString(),token);setTimeline(result.items);setTimelinePage(result.page);setTimelinePages(Math.max(1,result.pages));setTimelineTotal(result.total)}
 async function open(id:number){setBusy(true);setError('');try{const value=await api<ClientDetail>('clients/'+id,token);setSelected(value);setNotes(value.client.notes||'');const [tags,categories,category,prefs]=await Promise.all([api<{items:Array<{id:number,name:string}>}>('clients/'+id+'/tags',token),api<{items:Array<{id:number,name:string,clients:number}>}>('client-categories',token),api<{category:{id:number,name:string}|null}>('clients/'+id+'/category',token),api<{preferences:ClientPreferences}>('clients/'+id+'/preferences',token)]);setClientTags(tags.items);setTagDraft(tags.items.map(x=>x.name).join(', '));setCategoryOptions(categories.items);setCategoryDraft(category.category?.name||'');const p=prefs.preferences||{preferredTime:'any',preferredDays:[],preferredServices:[],preferredStaff:''};setPreferences(p);setDaysDraft((p.preferredDays||[]).join(', '));setServicesDraft((p.preferredServices||[]).join(', '));await loadTimeline(id,1)}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 useEffect(()=>{if(selected)void loadTimeline(selected.client.id,1).catch((e:any)=>setError(e.message))},[timelineChannel,timelineType,timelineFrom,timelineTo])
 async function saveVisitStatus(appointmentId:number,status:'arrived'|'no_show'|'completed'){
  if(!selected)return
  setBusy(true);setError('')
  try{await api('visits/'+appointmentId+'/status',token,{status});await open(selected.client.id)}
  catch(e:any){setError(e.message)}
  finally{setBusy(false)}
 }
 async function saveClientTags(){if(!selected)return;setBusy(true);setError('');try{const result=await api<{items:Array<{id:number,name:string}>}>('clients/'+selected.client.id+'/tags',token,{tags:tagDraft.split(',').map(v=>v.trim()).filter(Boolean)});setClientTags(result.items);setTagDraft(result.items.map(x=>x.name).join(', '))}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function saveCategory(){if(!selected)return;setBusy(true);setError('');try{await api('clients/'+selected.client.id+'/category',token,{category:categoryDraft.trim()||null});const result=await api<{items:Array<{id:number,name:string,clients:number}>}>('client-categories',token);setCategoryOptions(result.items);setCategoryDraft(categoryDraft.trim())}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function savePreferences(){if(!selected)return;setBusy(true);setError('');try{const next={...preferences,preferredDays:daysDraft.split(',').map(v=>v.trim()).filter(Boolean).map(Number),preferredServices:servicesDraft.split(',').map(v=>v.trim()).filter(Boolean)};const result=await api<{preferences:ClientPreferences}>('clients/'+selected.client.id+'/preferences',token,{preferences:next});setPreferences(result.preferences);setDaysDraft(result.preferences.preferredDays.join(', '));setServicesDraft(result.preferences.preferredServices.join(', '))}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function saveSegment(){if(!segmentName.trim())return;setBusy(true);setError('');try{const result=await api<ClientSegment>('client-segments',token,{name:segmentName.trim(),filters:{q:query,branch:branch||null,staff:staff||null,category:categoryFilter||null,tag:tagFilter}},'POST');setSavedSegments(old=>[...old.filter(x=>x.id!==result.id),result].sort((a,b)=>a.name.localeCompare(b.name,'ru')));setSegmentName('');setSelectedSegment(String(result.id))}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function deleteSegment(){if(!selectedSegment)return;const id=Number(selectedSegment);setBusy(true);setError('');try{await api('client-segments/'+id,token,undefined,'DELETE');setSavedSegments(old=>old.filter(x=>x.id!==id));setSelectedSegment('')}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 function applySegment(id:string){setSelectedSegment(id);const item=savedSegments.find(x=>String(x.id)===id);if(!item)return;setQuery(item.filters.q||'');setBranch(item.filters.branch==null?'':String(item.filters.branch));setStaff(item.filters.staff==null?'':String(item.filters.staff));setCategoryFilter(item.filters.category==null?'':String(item.filters.category));setTagFilter(item.filters.tag||'');setPage(1)}
 async function transferPayload(){if(!transferFile)throw new Error('Выберите файл CSV или XLSX.');if(transferFile.size>3*1024*1024)throw new Error('Размер файла не должен превышать 3 МБ.');const format=transferFile.name.toLowerCase().endsWith('.xlsx')?'xlsx':'csv';if(format==='csv')return {format,content:await transferFile.text()};const bytes=new Uint8Array(await transferFile.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...Array.from(bytes.subarray(i,i+0x8000)));return {format,content:btoa(binary)}}
 async function previewImport(){setBusy(true);setError('');setTransferResult(null);try{const payload=await transferPayload();const result=await api<typeof transferPreview>('clients/import/preview',token,payload,'POST');setTransferPreview(result)}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function commitImport(){if(!transferPreview)return;setBusy(true);setError('');try{const payload=await transferPayload();const result=await api<{imported:number,updated:number,skipped:number,invalid:number}>('clients/import/commit',token,{...payload,confirm:true,duplicatePolicy},'POST');setTransferResult(result);setTransferPreview(null);setTransferFile(null);await load()}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function exportClients(format:'csv'|'xlsx'){setBusy(true);setError('');try{const response=await fetch(API_BASE+'/api/private/clients/export?format='+format,{headers:{'X-Slot':token}});if(!response.ok)throw new Error(await response.text()||'Не удалось экспортировать клиентов.');const blob=await response.blob(),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='slotgo-clients.'+format;document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url)}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function logInteraction(){if(!selected||!interactionSummary.trim())return;setBusy(true);setError('');try{await api('clients/'+selected.client.id+'/interactions',token,{kind:interactionKind,channel:interactionChannel,direction:interactionDirection,summary:interactionSummary.trim()},'POST');setInteractionSummary('');await loadTimeline(selected.client.id,1)}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function saveNotes(){if(!selected)return;setBusy(true);setError('');try{await api('clients/'+selected.client.id+'/notes',token,{notes});setSelected({...selected,client:{...selected.client,notes}})}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function saveSmsVerification(next:boolean){setSettingsBusy(true);setError('');try{await api('clients/settings',token,{smsVerificationEnabled:next});setSmsVerificationEnabled(next)}catch(e:any){setError(e.message)}finally{setSettingsBusy(false)}}
 async function saveSmsProvider(){setSettingsBusy(true);setError('');try{const result=await api<any>('sms/provider',token,{providerId:providerOverride||null});setSmsProviders((old:any)=>({...old,...result}));setProviderOverride(result.override||'')}catch(e:any){setError(e.message)}finally{setSettingsBusy(false)}}
 return <section className="ownerSettings">
  <div className="row" style={{justifyContent:'space-between',flexWrap:'wrap'}}><div><h1>Клиенты</h1><p>Поиск по имени и телефону, фильтры по филиалам и сотрудникам.</p></div><b>{total} клиентов</b></div>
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
  <div className="row" style={{gap:8,flexWrap:'wrap',alignItems:'end'}}>
   <label>Категория<select value={categoryFilter} onChange={e=>{setCategoryFilter(e.target.value);setPage(1)}}><option value="">Все категории</option>{categoryOptions.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
   <label>Метка<select value={tagFilter} onChange={e=>{setTagFilter(e.target.value);setPage(1)}}><option value="">Все метки</option>{tagOptions.map(x=><option key={x.id} value={x.name}>{x.name}</option>)}</select></label>
   <label>Сохранённый сегмент<select value={selectedSegment} onChange={e=>applySegment(e.target.value)}><option value="">Выбрать сегмент</option>{savedSegments.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
   <button type="button" className="border" disabled={busy||!selectedSegment} onClick={deleteSegment}>Удалить сегмент</button>
   <label>Название нового сегмента<input maxLength={50} value={segmentName} onChange={e=>setSegmentName(e.target.value)} placeholder="Например, VIP клиенты"/></label>
   <button type="button" className="border" disabled={busy||!segmentName.trim()} onClick={saveSegment}>Сохранить сегмент</button>
  </div>
  {!selected&&<article className="settingsCard">
   <h2>Импорт и экспорт клиентской базы</h2>
   <p>Экспортируйте клиентов в CSV или XLSX. Для импорта сначала загрузите файл и проверьте предварительный просмотр; email клиента не требуется.</p>
   <div className="row" style={{gap:8,flexWrap:'wrap'}}>
    <button type="button" className="border" disabled={busy} onClick={()=>exportClients('csv')}>Экспорт CSV</button>
    <button type="button" className="border" disabled={busy} onClick={()=>exportClients('xlsx')}>Экспорт XLSX</button>
    <label>Файл для импорта<input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={e=>{setTransferFile(e.target.files?.[0]||null);setTransferPreview(null);setTransferResult(null)}}/></label>
    <button type="button" className="border" disabled={busy||!transferFile} onClick={previewImport}>Проверить файл</button>
   </div>
   {transferPreview&&<div className="settingsCard">
    <b>Предварительный просмотр</b>
    <p>Всего строк: {transferPreview.total} · Новых: {transferPreview.new} · Дубликатов: {transferPreview.duplicates} · Ошибок: {transferPreview.invalid}</p>
    <label>Что делать с дубликатами<select value={duplicatePolicy} onChange={e=>setDuplicatePolicy(e.target.value as 'skip'|'update_name')}><option value="skip">Пропустить, не менять существующие карточки</option><option value="update_name">Обновить только имя существующего клиента</option></select></label>
    <div>{transferPreview.rows.slice(0,10).map(row=><p key={row.row}><b>Строка {row.row} · {row.status==='new'?'Новая':row.status==='duplicate'?'Дубликат':'Ошибка'}</b> — {row.name} {row.phone} {row.reason||''}</p>)}</div>
    <button type="button" className="primary" disabled={busy||transferPreview.new+transferPreview.duplicates===0} onClick={commitImport}>Подтвердить импорт</button>
   </div>}
   {transferResult&&<p>Импорт завершён: добавлено {transferResult.imported}, обновлено имён {transferResult.updated}, пропущено {transferResult.skipped}, ошибок {transferResult.invalid}.</p>}
  </article>}
  {error&&<p role="alert">{error}</p>}
  {selected?<><button className="border" onClick={()=>setSelected(null)}><ArrowLeft/>К списку клиентов</button>
   <article className="settingsCard"><div className="settingsHeading"><UsersRound/><div><h2>{selected.client.name}</h2><p><Phone size={14}/> {selected.client.phone}</p></div></div>
    <p>Событий в хронологии: {timelineTotal} · Текущих записей: {selected.appointments.length}</p>
    <label>Метки клиента (через запятую, до 10 меток)<input maxLength={260} value={tagDraft} onChange={e=>setTagDraft(e.target.value)} placeholder="Постоянный, VIP, предпочитает утро"/></label>
    <div className="row" style={{gap:6,flexWrap:'wrap'}}>{clientTags.map(tag=><span className="badge" key={tag.id}>{tag.name}</span>)}</div>
    <button type="button" className="border" disabled={busy} onClick={saveClientTags}>Сохранить метки</button>
    <label>Категория клиента<input list="client-category-options" maxLength={32} value={categoryDraft} onChange={e=>setCategoryDraft(e.target.value)} placeholder="Например, VIP или Постоянный"/></label>
    <datalist id="client-category-options">{categoryOptions.map(item=><option key={item.id} value={item.name}/>)}</datalist>
    <button type="button" className="border" disabled={busy} onClick={saveCategory}>Сохранить категорию</button>
    <h3>Предпочтения клиента</h3>
    <label>Предпочтительное время<select value={preferences.preferredTime} onChange={e=>setPreferences({...preferences,preferredTime:e.target.value as ClientPreferences['preferredTime']})}><option value="any">Без предпочтений</option><option value="morning">Утро</option><option value="afternoon">День</option><option value="evening">Вечер</option></select></label>
    <label>Дни недели (0 — воскресенье, 6 — суббота)<input value={daysDraft} onChange={e=>setDaysDraft(e.target.value)} placeholder="1, 3, 5"/></label>
    <label>Предпочитаемые услуги (через запятую)<input value={servicesDraft} onChange={e=>setServicesDraft(e.target.value)} placeholder="Стрижка, окрашивание"/></label>
    <label>Предпочитаемый сотрудник<input maxLength={80} value={preferences.preferredStaff} onChange={e=>setPreferences({...preferences,preferredStaff:e.target.value})} placeholder="Имя сотрудника"/></label>
    <button type="button" className="border" disabled={busy} onClick={savePreferences}>Сохранить предпочтения</button>
    <label>Заметки организации<textarea rows={4} maxLength={4000} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Предпочтения, важные детали обслуживания…"/></label>
    <button className="primary" disabled={busy} onClick={saveNotes}><Save/>Сохранить заметки</button>
   </article>
   <article className="settingsCard"><div className="settingsHeading"><History/><div><h2>История взаимодействий</h2><p>Записи, сообщения и подтверждённые статусы доставки.</p></div></div>
    <div className="row" style={{gap:8,flexWrap:'wrap'}}><label>Канал<select value={timelineChannel} onChange={e=>setTimelineChannel(e.target.value)}><option value="">Все каналы</option>{['booking','sms','email','max','telegram','push','system'].map(v=><option key={v} value={v}>{channelName(v)}</option>)}</select></label><label>Тип события<input value={timelineType} onChange={e=>setTimelineType(e.target.value)} placeholder="Например, booking_created"/></label><label>С даты<input type="date" value={timelineFrom} onChange={e=>setTimelineFrom(e.target.value)}/></label><label>По дату<input type="date" value={timelineTo} onChange={e=>setTimelineTo(e.target.value)}/></label></div>
    <div className="settingsCard">
     <h3>Добавить обращение или контакт</h3>
     <div className="row" style={{gap:8,flexWrap:'wrap'}}>
      <label>Тип<select value={interactionKind} onChange={e=>setInteractionKind(e.target.value as 'call'|'message'|'note'|'other')}><option value="call">Звонок</option><option value="message">Сообщение (зафиксировать вручную)</option><option value="note">Заметка о контакте</option><option value="other">Другое обращение</option></select></label>
      <label>Канал<select value={interactionChannel} onChange={e=>setInteractionChannel(e.target.value)}><option value="system">Телефон / лично</option><option value="sms">SMS</option><option value="email">Email</option><option value="max">MAX</option><option value="telegram">Telegram</option><option value="push">Push</option></select></label>
      <label>Направление<select value={interactionDirection} onChange={e=>setInteractionDirection(e.target.value as 'inbound'|'outbound'|'internal')}><option value="outbound">Исходящее</option><option value="inbound">Входящее</option><option value="internal">Внутреннее</option></select></label>
     </div>
     <label>Краткий итог (до 240 символов)<textarea rows={2} maxLength={240} value={interactionSummary} onChange={e=>setInteractionSummary(e.target.value)} placeholder="Например: клиент подтвердил время следующего визита"/></label>
     <button type="button" className="border" disabled={busy||!interactionSummary.trim()} onClick={logInteraction}>Добавить в историю</button>
     <small>Запись фиксирует факт контакта, но не отправляет сообщение. Для вручную отмеченного сообщения статус доставки остаётся неизвестным.</small>
    </div>
    {!timeline.length?<p>По выбранным условиям событий нет.</p>:timeline.map(item=><div className="member" key={item.kind+'-'+item.id}><div><b>{item.kind==='interaction'?(item.summary||item.type):eventName(item.type)}</b><small>{date(item.at)}{item.channel?' · '+channelName(item.channel):''}{item.direction?' · '+(item.direction==='outbound'?'Исходящее':item.direction==='inbound'?'Входящее':'Внутреннее'):''}{item.status?' · '+statusName(item.status):''}{item.provider?' · '+item.provider:''}{item.appointmentId?' · Запись №'+item.appointmentId:''}</small></div></div>)}
    <div className="row" style={{justifyContent:'space-between',alignItems:'center'}}><small>{timelineTotal} событий · Страница {timelinePage} из {timelinePages}</small><div className="row" style={{gap:8}}><button type="button" className="border" disabled={timelinePage<=1||busy} onClick={()=>void loadTimeline(selected.client.id,timelinePage-1)}>Назад</button><button type="button" className="border" disabled={timelinePage>=timelinePages||busy} onClick={()=>void loadTimeline(selected.client.id,timelinePage+1)}>Далее</button></div></div>
   </article>
   <article className="settingsCard"><div className="settingsHeading"><CalendarDays/><div><h2>Текущие записи</h2></div></div>
    {!selected.appointments.length?<p>Активных записей нет.</p>:selected.appointments.map(item=><div className="member" key={item.id}><b>{item.day} · {String(Math.floor(item.start/60)).padStart(2,'0')}:{String(item.start%60).padStart(2,'0')}</b><small>Запись №{item.id} · услуга #{item.service} · сотрудник #{item.staff} · {visitStatusName(item.visitStatus)}</small>
     {!item.visitStatus?<div className="row" style={{gap:8,flexWrap:'wrap'}}>
      <button type="button" className="border" disabled={busy} onClick={()=>saveVisitStatus(item.id,'arrived')}>Клиент пришёл</button>
      <button type="button" className="border" disabled={busy} onClick={()=>saveVisitStatus(item.id,'no_show')}>Неявка</button>
     </div>:item.visitStatus==='arrived'?<button type="button" className="border" disabled={busy} onClick={()=>saveVisitStatus(item.id,'completed')}>Услуга завершена</button>:null}
    </div>)}
   </article>
  </>:<><label className="search"><Search/><input value={query} onChange={e=>{setQuery(e.target.value);setPage(1)}} placeholder="Имя или телефон клиента"/></label><div className="row" style={{gap:8,flexWrap:'wrap'}}><label>Филиал<select value={branch} onChange={e=>{setBranch(e.target.value);setPage(1)}}><option value="">Все филиалы</option>{filterOptions.branches.map(v=><option key={v} value={String(v)}>Филиал #{v}</option>)}</select></label><label>Сотрудник<select value={staff} onChange={e=>{setStaff(e.target.value);setPage(1)}}><option value="">Все сотрудники</option>{filterOptions.staff.map(v=><option key={v} value={String(v)}>Сотрудник #{v}</option>)}</select></label></div>
   {!rows.length?<div className="empty"><UsersRound/><h2>Клиентов пока нет</h2><p>После первой записи клиент автоматически появится здесь. Отдельная регистрация клиента не требуется.</p></div>:
    <div className="members">{rows.map(client=><button type="button" className="member" key={client.id} onClick={()=>open(client.id)} style={{width:'100%',textAlign:'left',cursor:'pointer'}}><div className="person"><span className="initial"><UsersRound/></span><div><b>{client.name}</b><small><Phone size={13}/> {client.phone}</small></div></div><div className="schedule"><b>{client.interactions} событий</b><small>{client.lastInteraction?date(client.lastInteraction):'Без истории'}</small></div></button>)}</div>}<div className="row" style={{justifyContent:"space-between",alignItems:"center"}}><small>{total} клиентов · Страница {page} из {pages}</small><div className="row" style={{gap:8}}><button type="button" className="border" disabled={page<=1} onClick={()=>setPage(v=>v-1)}>Назад</button><button type="button" className="border" disabled={page>=pages} onClick={()=>setPage(v=>v+1)}>Далее</button></div></div>
  </>}
 </section>
}
