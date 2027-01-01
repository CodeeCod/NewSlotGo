import {useEffect,useRef,useState} from 'react'
import {Archive,Clock3,Pencil,Plus,RotateCcw,Search,Tags,X} from 'lucide-react'
import {assigned,offered,serviceOrder,type Service,type PriceUpdate} from '@shared/model'
import './prices.css'
import type {Branch,Employee} from '@shared/team'
const fresh:Service={id:-1,name:'',minutes:60,price:0,active:true}
export function Services({items,save,team,branches,token}:{branches:Branch[],items:Service[],save:(item:Service|PriceUpdate)=>Promise<void>,team:Employee[],token:string}){
 const [batch,start]=useState<Service[]|null>(null),[saved,tell]=useState(0)
 const [location,filter]=useState(-1)
 const tokenRef=useRef(token);tokenRef.current=token
 useEffect(()=>{start(null);tell(0);filter(-1);archive(false);find('');edit(null);ask(false);wait(false);report('')},[token])
 const locations=branches.filter(b=>b.active)
 const allEmployees=team.filter(e=>e.active)
 const caption=(s:Service)=>s.branchIds?branches.filter(b=>s.branchIds!.includes(b.id)).map(b=>b.name+(b.active?'':' (архив)')).join(', '):'Все филиалы'
 const included=(s:Service)=>location<0||offered(s,location)
 function summary(s:Service){
 const people=allEmployees.filter(e=>(location<0||e.branch===location)&&assigned(s,e.id,e.branch??0))
 if(!people.length)return <small className="noStaff">Нет активных исполнителей</small>
 return <small>{s.staffIds?people.map(e=>e.name).join(', '):'Все сотрудники'}</small>
 }
 const [archived,archive]=useState(false),[search,find]=useState(''),[draft,edit]=useState<Service|null>(null),[confirm,ask]=useState(false),[busy,wait]=useState(false),[error,report]=useState('')
 const employees=allEmployees.filter(e=>!draft||offered(draft,e.branch??0))
 const active=items.filter(s=>!s.retired&&s.active&&included(s)).sort(serviceOrder),hidden=items.filter(s=>!s.retired&&!s.active&&included(s))
 const shown=(archived?hidden:active).filter(s=>s.name.toLowerCase().includes(search.trim().toLowerCase()))
 function open(s:Service,confirm=false){ask(confirm);edit(s);report('');tell(0)}
 async function submit(s:Service){
 const requestToken=token
 wait(true);report('')
 try{await save(s);if(tokenRef.current!==requestToken)return;edit(null);find('');archive(confirm?archived:!s.active)}
 catch(e:any){if(tokenRef.current===requestToken)report(e.status?e.message:'Не удалось сохранить. Повторите попытку.')}
 finally{if(tokenRef.current===requestToken)wait(false)}
 }
 if(batch)return <PriceEditor branches={branches} rows={batch} cancel={()=>start(null)} commit={async prices=>{
  const requestToken=token
  await save({prices});if(tokenRef.current!==requestToken)return
  tell(prices.length);start(null);find('');archive(false)
 }}/>
 return <section className="services">
 <div className="row priceHead"><h1>Услуги</h1>
 {!!active.length&&<button className="border" onClick={()=>{tell(0);start(active)}}><Clock3/>Цены и время</button>}
 <button className="primary" onClick={()=>open(location<0?fresh:{...fresh,branchIds:[location]})}><Plus/>Добавить услугу</button></div>
 {branches.length>1&&<label className="priceLocation">Филиал<select aria-label="Филиал прайса" value={location} onChange={e=>{filter(+e.target.value);find('');tell(0)}}><option value={-1}>Все филиалы</option>{branches.map(b=><option key={b.id} value={b.id} disabled={!b.active}>{b.name}{!b.active?' (архив)':''}</option>)}</select></label>}
 {!!saved&&<p role="status" className="priceNotice">Прайс сохранён. Обновлено услуг: {saved}.</p>}
 <div className="row tools"><div className="toggle">{['В прайсе','Архив'].map((name,i)=><button key={name} className={archived===!!i?'on':''} onClick={()=>{archive(!!i);find('')}}>{name} · {i?hidden.length:active.length}</button>)}</div><label className="search"><Search/><input aria-label="Поиск услуг" placeholder="Найти услугу" value={search} onChange={e=>find(e.target.value)}/></label></div>
 {shown.length?<div className="members">
 <div className="serviceRow labels"><span>Название</span><span>Длительность</span><span>Цена</span></div>
 {shown.map(s=><div className="serviceRow" key={s.id}>
 <b>{s.name}{branches.length>1&&<small className="locationText">{caption(s)}</small>}{summary(s)}</b><span><Clock3/>{s.minutes} мин</span><b>{s.price.toLocaleString('ru')} ₽</b>
 <div className="actions">{!archived&&<button onClick={()=>open(s)}><Pencil/>Изменить</button>}
 <button aria-label={archived?'Восстановить':'В архив'} title={archived?'Восстановить':'В архив'} onClick={()=>open(s,true)}>{archived?<><RotateCcw/>Восстановить</>:<Archive/>}</button></div>
 </div>)}</div>:<div className="empty"><Tags/><h2>{search?'Ничего не найдено':archived?'Архив пуст':'Добавьте услугу'}</h2><p>{search?'Попробуйте другое название.':archived?'Сюда попадут услуги, скрытые из онлайн-записи.':'Для онлайн-записи нужна хотя бы одна услуга в прайсе.'}</p></div>}
 {draft&&<div className="veil"><article role="dialog"><div className="row"><h2>{confirm?archived?'Вернуть в прайс?':'Переместить в архив?':draft.id===-1?'Новая услуга':'Изменить услугу'}</h2><button aria-label="Закрыть" disabled={busy} onClick={()=>edit(null)}><X/></button></div>
 {confirm?<><h3>{draft.name}</h3><p>{archived?'Услуга снова появится в онлайн-записи.':'Услуга исчезнет из списка для новых записей. Существующие визиты сохранятся.'}</p><button className="primary wide" disabled={busy} onClick={()=>submit({...draft,active:!draft.active})}>{archived?'Вернуть в прайс':'В архив'}</button></>:
 <form onSubmit={e=>{e.preventDefault();submit(draft)}}>
 <label>Название услуги<input autoFocus required maxLength={60} value={draft.name} placeholder="Название" onChange={e=>edit({...draft,name:e.target.value})}/></label>
 <div className="pair"><label>Цена, ₽<input required type="number" min="0" max="9999999" step="1" defaultValue={draft.id===-1?'':draft.price} placeholder="1500" onChange={e=>edit({...draft,price:e.target.valueAsNumber})}/></label>
 <label>Длительность, мин<input required type="number" min="30" max="660" step="15" defaultValue={draft.minutes} onChange={e=>edit({...draft,minutes:e.target.valueAsNumber})}/></label></div>
 <small>От 30 до 660 минут с шагом 15 минут. Услуга должна полностью помещаться в смену сотрудника.</small>
 {branches.length>1&&<fieldset className="assignment"><legend>Где доступна услуга</legend>
 <div className="toggle">{['Все филиалы','Выбрать филиалы'].map((text,i)=><button type="button" key={text} className={!!draft.branchIds===!!i?'on':''} aria-pressed={!!draft.branchIds===!!i} onClick={()=>edit({...draft,branchIds:i?draft.branchIds??(location<0?[]:[location]):undefined})}>{text}</button>)}</div>
 {draft.branchIds?<div className="choosers branchList">{branches.filter(b=>b.active||draft.branchIds?.includes(b.id)).map(b=><label key={b.id}>
 <input type="checkbox" checked={draft.branchIds!.includes(b.id)} onChange={ev=>edit({...draft,branchIds:ev.target.checked?[...draft.branchIds!,b.id]:draft.branchIds!.filter(id=>id!==b.id)})}/>
 <span>{b.name}<small>{b.active?b.address:'В архиве'}</small></span></label>)}</div>:<small>Включая филиалы, которые вы добавите позже.</small>}
 {draft.branchIds&&!locations.some(b=>offered(draft,b.id))&&<small className="noStaff">Выберите хотя бы один действующий филиал.</small>}
 <small>У выбранных филиалов общая цена и длительность. Для разных цен создайте отдельные услуги с тем же названием в разных филиалах.</small>
 </fieldset>}
 <fieldset className="assignment"><legend>Кто оказывает услугу</legend>
 <div className="toggle">{['Все сотрудники','Выбрать вручную'].map((text,i)=><button type="button" key={text} className={!!draft.staffIds===!!i?'on':''} aria-pressed={!!draft.staffIds===!!i} onClick={()=>edit({...draft,staffIds:i?draft.staffIds??[]:undefined})}>{text}</button>)}</div>
 {!draft.staffIds?<small>Включая новых сотрудников, которых вы добавите позже.</small>:<>
 <div className="choosers">{employees.map(e=><label key={e.id}><input type="checkbox" checked={draft.staffIds!.includes(e.id)} onChange={ev=>edit({...draft,staffIds:ev.target.checked?[...draft.staffIds!,e.id]:draft.staffIds!.filter(id=>id!==e.id)})}/><span>{e.name}<small>{e.role}{branches.length>1?' · '+branches.find(b=>b.id===e.branch)?.name:''}</small></span></label>)}</div>
 {!employees.length?<small>В выбранных филиалах нет активных сотрудников.</small>:!employees.some(e=>assigned(draft,e.id,e.branch??0))&&<small className="noStaff">Выберите хотя бы одного исполнителя.</small>}
 {team.some(e=>!e.active&&assigned(draft,e.id,e.branch??0))&&<small>Архивные сотрудники станут доступны после восстановления.</small>}
 </>}
 </fieldset>
 {draft.id!==-1&&<p>Новые условия применятся только к будущим бронированиям. Уже оформленные записи не изменятся.</p>}
 <button className="primary wide" disabled={busy||!draft.name.trim()||!!draft.branchIds&&!locations.some(b=>offered(draft,b.id))||!!draft.staffIds&&!employees.some(e=>assigned(draft,e.id,e.branch??0))}>{draft.id===-1?'Добавить в прайс':'Сохранить изменения'}</button>
 </form>}
 {error&&<p role="alert">{error}</p>}</article></div>}
 </section>
}
function PriceEditor({branches,rows,cancel,commit}:{branches:Branch[],rows:Service[],cancel:()=>void,commit:(p:PriceUpdate['prices'])=>Promise<void>}){
 const [values,set]=useState(()=>rows.map(s=>({price:String(s.price),minutes:String(s.minutes)})))
 const [busy,wait]=useState(false),[error,fail]=useState('')
 const changed=rows.map((s,i)=>+values[i].price!==s.price||+values[i].minutes!==s.minutes||!values[i].minutes||!values[i].price)
 const count=changed.filter(Boolean).length
 function change(i:number,key:'price'|'minutes',v:string){
  set(prev=>prev.map((x,j)=>i===j?{...x,[key]:v}:x));fail('')
 }
 return <section className="services priceEdit"><h2>Цены и длительность</h2>
 <p>Время указывается в минутах, от 30 до 660 с шагом 15. Новые условия действуют только для новых записей.{branches.length>1?' Изменения применятся во всех филиалах, указанных под названием услуги.':''}</p>
 <form onSubmit={async e=>{
  e.preventDefault();if(!count||busy)return
  wait(true);fail('')
  try{await commit(rows.flatMap((s,i)=>changed[i]?[{id:s.id,price:+values[i].price,minutes:+values[i].minutes}]:[]))}
  catch(e:any){fail(e.status?e.message:'Не удалось сохранить прайс. Проверьте подключение.')}
  finally{wait(false)}
 }}>
 <div className="priceTable">
 {rows.map((s,i)=><div key={s.id} className={changed[i]?'priceLine adjusted':'priceLine'}>
 <div><b>{s.name}</b>{branches.length>1&&<small>{s.branchIds?branches.filter(b=>s.branchIds!.includes(b.id)).map(b=>b.name).join(', '):'Все филиалы'}</small>}<small>{s.price.toLocaleString('ru')} ₽ · {s.minutes} мин</small></div>
 <label>Цена, ₽<input aria-label={'Цена: '+s.name} disabled={busy} type="number" required min="0" max="9999999" step="1" value={values[i].price} onChange={e=>change(i,'price',e.target.value)}/></label>
 <label>Длительность, мин<input aria-label={'Длительность: '+s.name} disabled={busy} type="number" required min="30" max="660" step="15" value={values[i].minutes} onChange={e=>change(i,'minutes',e.target.value)}/></label>
 </div>)}
 </div>
 {error&&<p role="alert">{error}</p>}
 <div className="priceFooter"><small>Изменено: {count} из {rows.length}</small><button type="button" disabled={busy} onClick={cancel}>Отмена</button>
 <button className="primary" disabled={!count||busy}>{busy?'Сохраняем…':'Сохранить прайс'}</button></div>
 </form></section>
}
