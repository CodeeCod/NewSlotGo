import {useState} from 'react'
import {Plus,Pencil,X,Check,Trash2} from 'lucide-react'
import type {Pricing,Plan} from '@shared/plans'
const labels={active:'Доступен',soon:'В разработке',hidden:'Скрыт'}
type PricingOption={id:string,name:string,limit?:number,enabled?:boolean}
const builtInOptionIds=new Set(['calendar','services','branches','reports','push','telegram','vk','sms','smstraffic','crm'])
type Props={rates:Pricing,orgs:{plan:string}[],save:(data:Pricing)=>Promise<void>}
export function Rates({rates,orgs,save}:Props){
 const [plan,edit]=useState<Plan>(),[option,rename]=useState<PricingOption>()
 const [busy,wait]=useState(false),[error,fail]=useState('')
 const {plans,options}=rates
 const count=(id:string)=>orgs.filter(o=>o.plan===id).length
 function close(){edit(undefined);rename(undefined);fail('')}
 async function submit(next:Pricing){
  wait(true);fail('')
  try{await save(next);close()}catch(e:any){fail(e.status&&e.status<500?e.message:'Не удалось сохранить. Обновите страницу.')}finally{wait(false)}
 }
 function savePlan(form:HTMLFormElement){
  const f=new FormData(form),value=(key:string)=>String(f.get(key)??'').trim()
  const selectedOptions=f.getAll('option').map(String)
  const globallyDisabled=options.filter(o=>o.enabled===false).map(o=>o.id)
  const preservedDisabled=plan!.options.filter(id=>globallyDisabled.includes(id)&&!selectedOptions.includes(id))
  const p:Plan={id:plan!.id||crypto.randomUUID(),name:value('name'),price:+value('price'),limit:+value('limit'),
   status:value('status') as Plan['status'],description:value('description'),online:f.has('online'),options:[...selectedOptions,...preservedDisabled],
   optionLimits:{branches:selectedOptions.includes('branches')?Number(value('branchLimit')||0):0}}
  submit({...rates,plans:plan!.id?plans.map(x=>x.id===p.id?p:x):[...plans,p]})
 }
 const used=plans.filter(p=>option&&p.options.includes(option.id))
 const customOption=!!option?.id&&!builtInOptionIds.has(option.id)
 function deleteOption(){
  if(!option||!customOption)return
  const affected=used.map(p=>p.name)
  const prompt=affected.length
   ?'Удалить пользовательскую опцию «'+option.name+'»? Она также будет удалена из тарифов: '+affected.join(', ')+'. Организации на этих тарифах потеряют эту опцию в описании тарифа.'
   :'Удалить пользовательскую опцию «'+option.name+'» из справочника?'
  if(!window.confirm(prompt))return
  submit({...rates,options:options.filter(x=>x.id!==option.id),plans:plans.map(p=>({...p,options:p.options.filter(id=>id!==option.id)}))})
 }
 return <div className="rates">
 <div className="row"><h2>Тарифы · {plans.length}</h2><button className="primary" onClick={()=>edit({id:'',name:'',price:0,limit:0,description:'',status:'hidden',online:true,options:[]})}><Plus/>Добавить тариф</button></div>
 <p>Доступные тарифы можно выбрать при регистрации. Скрытые остаются у подключённых организаций. Списаний нет.</p>
 <div className="rateGrid">{plans.map(p=><div key={p.id}>
 <div className="row"><h3>{p.name}</h3><small className={p.status==='active'?'good':''}>{labels[p.status]}</small></div>
 <div><b>{p.price.toLocaleString('ru')} ₽</b> / месяц</div>
 <p>{p.description}</p>
 <span>Сотрудники: {p.limit||'без лимита'}</span><span>Онлайн-запись: {p.online?'включена':'выключена'}</span>
 {options.filter(o=>p.options.includes(o.id)).map(o=><span key={o.id}><Check/>{o.name}{o.id==='branches'?` · ${p.optionLimits?.branches?`до ${p.optionLimits.branches} филиалов`:'без лимита филиалов'}`:''}</span>)}
 <div className="row"><small>Организаций: {count(p.id)}</small><button className="link" onClick={()=>edit(p)}><Pencil/>Изменить</button></div>
 </div>)}</div>
 <div className="row"><h2>Опции · {options.length}</h2><button className="border" onClick={()=>rename({id:'',name:''})}><Plus/>Добавить опцию</button></div>
 <p>Системные опции управляют доступом к функциям. Лимит активных филиалов задаётся отдельно в редакторе каждого тарифа с включённой опцией «Управление несколькими филиалами».</p>
 <div className="rateOptions">{options.map(o=><button key={o.id} onClick={()=>rename(o)}>{o.name}<small>Тарифов: {plans.filter(p=>p.options.includes(o.id)).length}</small>{o.enabled===false&&<small>Глобально отключена</small>}<Pencil/></button>)}</div>
 {(plan||option)&&<div className="veil"><article role="dialog" aria-label={plan?'Настройки тарифа':'Настройки опции'}>
 <div className="row"><h2>{plan?plan.id?'Изменить тариф':'Новый тариф':option?.id?'Изменить опцию':'Новая опция'}</h2><button disabled={busy} aria-label="Закрыть" onClick={close}><X/></button></div>
 {plan&&<form onSubmit={e=>{e.preventDefault();savePlan(e.currentTarget)}}>
 <label>Название тарифа<input autoFocus required name="name" maxLength={40} defaultValue={plan.name}/></label>
 <label>Описание<input name="description" maxLength={180} defaultValue={plan.description}/></label>
 <label>Цена в месяц, ₽<input type="number" name="price" required min="0" max="9999999" defaultValue={plan.price}/></label>
 <label>Публикация<select name="status" defaultValue={plan.status}>{Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 <label>Лимит сотрудников (0 = без лимита)<input name="limit" type="number" required min="0" max="10000" defaultValue={plan.limit}/></label>
 {plan.options.includes('branches')&&<label>Максимум активных филиалов (0 = без лимита)<input name="branchLimit" type="number" required min="0" max="10000" step="1" defaultValue={plan.optionLimits?.branches??0}/></label>}
 <label className="switch"><input name="online" type="checkbox" defaultChecked={plan.online}/>Онлайн-запись и QR-код</label>
 <b>Опции в описании</b>
 {options.filter(o=>o.enabled!==false).map(o=><label key={o.id} className="switch"><input type="checkbox" name="option" value={o.id} defaultChecked={plan.options.includes(o.id)}/>{o.name}</label>)}
 {!!count(plan.id)&&<p>Изменения затронут организаций: {count(plan.id)}. Отключение записи закроет публичные ссылки. Снижение лимита не удалит сотрудников.</p>}
 {error&&<p role="alert">{error}</p>}<button className="primary wide" disabled={busy}>Сохранить тариф</button></form>}
 {option&&<form onSubmit={e=>{
 e.preventDefault()
 const f=new FormData(e.currentTarget),id=option.id||crypto.randomUUID()
 const o:PricingOption={id,name:String(f.get('name')).trim(),...(['crm','telegram','vk','sms','smstraffic'].includes(option.id)?{enabled:f.has('enabled')}:option.enabled===undefined?{}:{enabled:option.enabled})}
 submit({...rates,options:option.id?options.map(x=>x.id===o.id?o:x):[...options,o]})
 }}>
 <label>Название опции<input autoFocus required name="name" maxLength={90} defaultValue={option.name}/></label>
 {['crm','telegram','vk','sms','smstraffic'].includes(option.id)&&<><label className="switch"><input type="checkbox" name="enabled" defaultChecked={option.enabled!==false}/>{option.id==='telegram'?'Глобально включить Telegram на платформе':option.id==='vk'?'Глобально включить VK на платформе':option.id==='sms'?'Глобально включить общий аккаунт GreenSMS SlotGo':option.id==='smstraffic'?'SMS Traffic включён':'Глобально включить CRM на платформе'}</label><p>{option.id==='telegram'?'При отключении Telegram исчезнет из кабинетов владельцев и сотрудников и станет недоступен во всех тарифах и API. Настройки и привязки пользователей сохранятся; после повторного включения доступ восстановится согласно тарифам.':option.id==='vk'?'При отключении VK исчезнет из кабинетов владельцев и станет недоступна отправка уведомлений во всех тарифах и API. Подключения и настройки сообществ сохранятся; после повторного включения доступ восстановится согласно тарифам.':option.id==='sms'?'При отключении общий аккаунт GreenSMS SlotGo станет недоступен для всех организаций и исчезнет из тарифов. Владельцы смогут продолжать использовать собственные аккаунты GreenSMS независимо от этой настройки. Сохранённые настройки, токены и история отправок сохранятся; после повторного включения общий аккаунт снова станет доступен согласно тарифам. Для полного отключения интеграции используйте отдельный переключатель модуля GreenSMS в разделе GreenSMS.':option.id==='smstraffic'?'При отключении общий аккаунт SMS Traffic SlotGo станет недоступен для всех организаций и исчезнет из тарифов. Владельцы смогут продолжать использовать собственные аккаунты SMS Traffic независимо от этой настройки. Сохранённые настройки, API-ключи и история отправок сохранятся; после повторного включения общий аккаунт снова станет доступен согласно сохранённым назначениям тарифов. Для полного отключения интеграции используйте отдельный переключатель модуля SMS Traffic в разделе SMS Traffic.':'При отключении CRM станет недоступна всем организациям, независимо от тарифа. Данные и история клиентов сохранятся.'}</p></>}
 <p>{used.length?'Входит в тарифы: '+used.map(x=>x.name).join(', '):'Добавьте опцию в нужные тарифы через «Изменить».'}</p>
 {error&&<p role="alert">{error}</p>}<button className="primary wide" disabled={busy}>Сохранить опцию</button>
 {customOption&&<button type="button" className="wide danger" disabled={busy} onClick={deleteOption}><Trash2/>Удалить пользовательскую опцию</button>}
 </form>}
 </article></div>}
 </div>
}
