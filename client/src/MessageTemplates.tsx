import { useEffect, useMemo, useState } from 'react'
import { API_BASE } from './lib/queryClient'

type Template = { id?:number; event:string; channel:string; language:string; name:string; subject:string; body:string; enabled:boolean|number; updatedAt?:number }
const events = [
 ['booking_created','Новая запись'],['booking_changed','Изменение записи'],['booking_cancelled','Отмена записи'],
 ['reminder_24h','Напоминание за 24 часа'],['reminder_2h','Напоминание за 2 часа'],
 ['email_verification','Подтверждение почты'],['staff_invitation','Приглашение сотрудника'],
 ['password_recovery','Восстановление пароля'],['custom','Произвольное сообщение'],
]
const channels = [['sms','SMS'],['email','Email'],['telegram','Telegram'],['viber','Viber'],['whatsapp','WhatsApp']]
const variables = ['client_name','service_name','employee_name','booking_date','booking_time','branch_name','branch_address','company_name','booking_link','verification_link','recovery_link','invite_code','site_name','message']
const empty:Template = {event:'booking_created',channel:'sms',language:'ru',name:'Подтверждение записи',subject:'',body:'Здравствуйте, {{client_name}}! Ваша запись в {{company_name}} подтверждена на {{booking_date}} в {{booking_time}}.',enabled:true}

// MAX connection settings belong to «Каналы связи», not to message templates.
// Hide obsolete legacy entries without deleting their stored history.
export function isVisibleOwnerMessageTemplate(row:Pick<Template,'name'|'channel'>){
 const legacyName=row.name.trim().toLocaleLowerCase('ru-RU')
 return String(row.channel).trim().toLowerCase()!=='max' && legacyName!=='уведомления через max'
}

export function MessageTemplatesAdmin({token}:{token:string}) {
 const [rows,setRows]=useState<Template[]>([]),[form,setForm]=useState<Template>(empty),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[historyFor,setHistoryFor]=useState(0),[historyRows,setHistoryRows]=useState<any[]>([])
 const headers={'Content-Type':'application/json','X-Slot':token}
 async function load(){const r=await fetch(API_BASE+'/api/admin/message-templates',{headers});if(!r.ok)throw new Error('Не удалось загрузить шаблоны.');const d=await r.json();setRows(d.rows||[])}
 useEffect(()=>{load().catch(e=>setError(e.message))},[])
 const previewValues:Record<string,string> = {client_name:'Анна',service_name:'Стрижка',employee_name:'Мария',booking_date:'28.12.2026',booking_time:'14:30',branch_name:'Центральный',branch_address:'ул. Примерная, 10',company_name:'Салон',booking_link:'https://slotgo.ru/book/example',message:'Текст сообщения'}
 const preview=useMemo(()=>form.body.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,(_match,key)=>previewValues[key] ?? '['+key+']'), [form.body])
 async function save(){setBusy(true);setError('');setNotice('');try{const r=await fetch(API_BASE+'/api/admin/message-templates',{method:'POST',headers,body:JSON.stringify((({id,updatedAt,...payload})=>payload)(form))});const d=await r.json();if(!r.ok)throw new Error(d.error||'Не удалось сохранить шаблон.');await load();setEditing(false);setNotice('Шаблон сохранён.')}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function loadHistory(id:number){try{const r=await fetch(API_BASE+'/api/admin/message-templates/'+id+'/history',{headers});const d=await r.json();if(!r.ok)throw new Error(d.error||'Не удалось загрузить историю.');setHistoryRows(d.rows||[]);setHistoryFor(id)}catch(e:any){setError(e.message)}}
 async function remove(id:number){if(!confirm('Удалить этот системный шаблон?'))return;setBusy(true);try{const r=await fetch(API_BASE+'/api/admin/message-templates/'+id+'/delete',{method:'POST',headers,body:'{}'});const d=await r.json();if(!r.ok)throw new Error(d.error||'Не удалось удалить шаблон.');await load();setNotice('Шаблон удалён.')}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 return <section className="greenSmsSection">
  <div className="greenSmsHeader"><div><h2>Шаблоны сообщений</h2><p>Системные шаблоны SlotGo для SMS, Email, Telegram и дополнительных каналов. Для WhatsApp продолжайте использовать только одобренные шаблоны GreenSMS; произвольный SMS-текст зависит от условий вашего аккаунта GreenSMS.</p></div><button className="primary" onClick={()=>{setForm({...empty});setEditing(true);setError('')}}>Создать шаблон</button></div>
  {error&&<p role="alert" className="error">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {editing&&<div className="rateAssign">
   <h3>{form.id?'Редактирование шаблона':'Новый шаблон'}</h3>
   <label>Название<input value={form.name} maxLength={100} onChange={e=>setForm({...form,name:e.target.value})}/></label>
   <div className="formGrid"><label>Событие<select disabled={!!form.id} value={form.event} onChange={e=>setForm({...form,event:e.target.value})}>{events.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label><label>Канал<select disabled={!!form.id} value={form.channel} onChange={e=>setForm({...form,channel:e.target.value})}>{channels.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label><label>Язык<input disabled={!!form.id} value={form.language} maxLength={5} onChange={e=>setForm({...form,language:e.target.value})}/></label></div>
   {form.channel==='email'&&<label>Тема письма<input value={form.subject} maxLength={200} onChange={e=>setForm({...form,subject:e.target.value})}/></label>}
   <label>Текст сообщения<textarea rows={7} maxLength={4000} value={form.body} onChange={e=>setForm({...form,body:e.target.value})}/></label>
   <p><b>Переменные:</b> {variables.map(v=><button type="button" className="border" key={v} onClick={()=>setForm({...form,body:form.body+' {{'+v+'}}'})}>{'{{'+v+'}}'}</button>)}</p>
   <div className="rateAssign"><b>Предварительный просмотр</b><p style={{whiteSpace:'pre-wrap'}}>{preview||'Введите текст шаблона.'}</p></div>
   <label><input type="checkbox" checked={!!form.enabled} onChange={e=>setForm({...form,enabled:e.target.checked})}/> Шаблон активен</label>
   <div className="row"><button className="primary" disabled={busy||!form.name.trim()||!form.body.trim()} onClick={save}>Сохранить</button><button className="border" disabled={busy} onClick={()=>setEditing(false)}>Отмена</button></div>
  </div>}
  <div className="registry">{rows.map(row=><div key={row.id} className="registryRow"><span><b>{row.name}</b><small>{events.find(x=>x[0]===row.event)?.[1]||row.event} · {channels.find(x=>x[0]===row.channel)?.[1]||row.channel} · {row.language}</small><small>{row.body}</small></span><span>{row.enabled?'Активен':'Отключён'}</span><button className="border" onClick={()=>{setForm({...row,enabled:!!row.enabled});setEditing(true)}}>Изменить</button><button className="border" disabled={busy} onClick={()=>row.id&&remove(row.id)}>Удалить</button>{row.id&&<details><summary>История</summary><button type="button" className="border" onClick={()=>loadHistory(row.id!)}>Показать изменения</button>{historyFor===row.id&&historyRows.map(v=><p key={v.id}><small>{new Date(v.changedAt).toLocaleString("ru-RU")} · {v.changeType}</small><br/><b>{v.name}</b><br/>{v.body}</p>)}</details>}</div>)}{!rows.length&&!editing&&<p>Системных шаблонов пока нет. Создайте первый шаблон.</p>}</div>
 </section>
}

export function MessageTemplatesOwner({token,greenSmsEnabled=true}:{token:string;greenSmsEnabled?:boolean}) {
 const [rows,setRows]=useState<Template[]>([]),[systemRows,setSystemRows]=useState<Template[]>([]),[mode,setMode]=useState<'system'|'organization'>('system'),[form,setForm]=useState<Template>({...empty,...(!greenSmsEnabled?{channel:'email'}:{})}),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[historyFor,setHistoryFor]=useState(0),[historyRows,setHistoryRows]=useState<any[]>([])
 const headers={'Content-Type':'application/json','X-Slot':token}
 async function load(){const r=await fetch(API_BASE+'/api/private/message-templates',{headers});if(!r.ok)throw new Error('Не удалось загрузить шаблоны организации.');const d=await r.json();setRows(d.rows||[]);setSystemRows(d.systemRows||[]);setMode(d.mode==='organization'?'organization':'system')}
 useEffect(()=>{load().catch(e=>setNotice(e.message))},[token])
 async function chooseMode(next:'system'|'organization'){setBusy(true);setNotice('');try{const r=await fetch(API_BASE+'/api/private/message-templates/mode',{method:'POST',headers,body:JSON.stringify({mode:next})});const d=await r.json();if(!r.ok)throw new Error(d.error||'Не удалось изменить режим шаблонов.');await load();setEditing(false);setNotice(next==='system'?'Используются системные шаблоны SlotGo.':'Создан и включён ваш набор шаблонов. Теперь его можно редактировать.')}catch(e:any){setNotice(e.message)}finally{setBusy(false)}}
 const activeRows=mode==='system'?systemRows:rows
 async function save(){setBusy(true);setNotice('');try{const r=await fetch(API_BASE+'/api/private/message-templates',{method:'POST',headers,body:JSON.stringify((({id,...payload})=>payload)(form))});const d=await r.json();if(!r.ok)throw new Error(d.error||'Не удалось сохранить шаблон.');await load();setEditing(false);setNotice('Шаблон сохранён.')}catch(e:any){setNotice(e.message)}finally{setBusy(false)}}
 async function loadHistory(id:number){try{const r=await fetch(API_BASE+'/api/private/message-templates/'+id+'/history',{headers});const d=await r.json();if(!r.ok)throw new Error(d.error||'Не удалось загрузить историю.');setHistoryRows(d.rows||[]);setHistoryFor(id)}catch(e:any){setNotice(e.message)}}
 async function remove(id:number){setBusy(true);try{const r=await fetch(API_BASE+'/api/private/message-templates/'+id+'/delete',{method:'POST',headers,body:'{}'});const d=await r.json();if(!r.ok)throw new Error(d.error||'Не удалось удалить шаблон.');await load();setNotice('Шаблон удалён.')}catch(e:any){setNotice(e.message)}finally{setBusy(false)}}
 const visibleChannels=greenSmsEnabled?channels:channels.filter(([key])=>!['sms','viber','whatsapp'].includes(String(key)))
 const visibleRows=(greenSmsEnabled?activeRows:activeRows.filter(row=>!['sms','viber','whatsapp'].includes(row.channel))).filter(isVisibleOwnerMessageTemplate)
 return <article className="settingsCard"><div className="settingsHeading"><div><h2>Шаблоны сообщений</h2><p>Выберите системные тексты SlotGo или собственный набор организации. Собственный набор создаётся из готовых шаблонов для всех основных событий и каналов, после чего его можно редактировать независимо от системного.</p><p>{greenSmsEnabled?'Произвольный SMS-текст в GreenSMS зависит от тарифа; WhatsApp отправляется только через одобренные шаблоны провайдера.':'Каналы SMS, Viber и WhatsApp временно скрыты: модуль GreenSMS отключён суперадминистратором.'}</p></div></div>
 <div className="row" role="group" aria-label="Режим шаблонов"><button type="button" className={mode==='system'?'primary':'border'} disabled={busy||mode==='system'} onClick={()=>chooseMode('system')}>Системные шаблоны</button><button type="button" className={mode==='organization'?'primary':'border'} disabled={busy||mode==='organization'} onClick={()=>chooseMode('organization')}>Собственные шаблоны</button></div>
 {mode==='organization'&&<div className="noticePanel"><b>Ваш набор шаблонов</b><p>В него скопированы готовые тексты SlotGo. Изменения затрагивают только вашу организацию и не меняют системные шаблоны.</p><button type="button" className="border" disabled={busy} onClick={()=>{setForm({...empty,...(!greenSmsEnabled?{channel:'email'}:{})});setEditing(true)}}>Добавить шаблон</button></div>}
 {mode==='system'&&<p>Системные шаблоны доступны только для просмотра. Переключитесь на собственные, чтобы получить редактируемую копию всего набора.</p>}
 {notice&&<p role="status">{notice}</p>}
 {editing&&<form onSubmit={e=>{e.preventDefault();save()}}>
  <label>Название<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required maxLength={100}/></label>
  <div className="formGrid"><label>Событие<select disabled={!!form.id} value={form.event} onChange={e=>setForm({...form,event:e.target.value})}>{events.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label><label>Канал<select disabled={!!form.id} value={form.channel} onChange={e=>setForm({...form,channel:e.target.value})}>{visibleChannels.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label><label>Язык<input disabled={!!form.id} value={form.language} onChange={e=>setForm({...form,language:e.target.value})} maxLength={5}/></label></div>
  {form.channel==='email'&&<label>Тема письма<input value={form.subject} onChange={e=>setForm({...form,subject:e.target.value})} maxLength={200}/></label>}
  <label>Текст<textarea rows={6} value={form.body} onChange={e=>setForm({...form,body:e.target.value})} maxLength={4000} required/></label>
  <div className="noticePanel"><b>Предварительный просмотр</b><p style={{whiteSpace:'pre-wrap'}}>{form.body.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,(_m,key)=>({client_name:'Анна',company_name:'Салон',booking_date:'28.12.2026',booking_time:'14:30',service_name:'Стрижка',employee_name:'Мария'} as Record<string,string>)[key]||'['+key+']')}</p></div>
  <p>Переменные: {variables.map(v=><button type="button" className="border" key={v} onClick={()=>setForm({...form,body:form.body+' {{'+v+'}}'})}>{'{{'+v+'}}'}</button>)}</p>
  <label><input type="checkbox" checked={!!form.enabled} onChange={e=>setForm({...form,enabled:e.target.checked})}/> Активен</label>
  <div className="row"><button className="primary" disabled={busy}>Сохранить</button><button type="button" className="border" onClick={()=>setEditing(false)}>Отмена</button></div>
 </form>}
 <div className="registry">{visibleRows.map(row=><div key={row.id} className="registryRow"><span><b>{row.name}</b><small>{events.find(x=>x[0]===row.event)?.[1]||row.event} · {channels.find(x=>x[0]===row.channel)?.[1]||row.channel} · {row.language}</small><small>{row.body}</small></span>{mode==='organization'&&<><button type="button" className="border" onClick={()=>{setForm({...row,enabled:!!row.enabled});setEditing(true)}}>Изменить</button><button type="button" className="border" disabled={busy} onClick={()=>row.id&&remove(row.id)}>Удалить</button></>}{row.id&&<details><summary>История</summary><button type="button" className="border" onClick={()=>loadHistory(row.id!)}>Показать изменения</button>{historyFor===row.id&&historyRows.map(v=><p key={v.id}><small>{new Date(v.changedAt).toLocaleString("ru-RU")} · {v.changeType}</small><br/><b>{v.name}</b><br/>{v.body}</p>)}</details>}</div>)}{!visibleRows.length&&<p>Для выбранного режима пока нет шаблонов.</p>}</div>
 </article>
}
