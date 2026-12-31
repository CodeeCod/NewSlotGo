import {useEffect, useRef, useState, type ReactNode} from 'react'
import {LayoutDashboard, CalendarDays, Contact, ChartColumn, Store, Link2, Megaphone,
  Bell, Wallet, Settings, PanelLeftClose, PanelLeftOpen, Plus, Ellipsis, X, LogOut,
  CircleHelp, UserRound, type LucideIcon} from 'lucide-react'
import {useQuery} from '@tanstack/react-query'
import type {Account} from '@shared/team'
import type {Visit} from '@shared/schema'
import {today,time,minute,profiles} from '@shared/model'
import {Brand} from './Site'
import {request} from './Owner'
import './owner-shell.css'

type Item={label:string,icon:LucideIcon,tabs:[string,string][]}
export function ownerMenu(a:Account){
  const has=(option:string)=>a.plan.options.includes(option)
  const groups:Record<string,Item[]>={'Работа':[], 'Управление':[], 'Система':[]}
  const work=groups['Работа'], business=groups['Управление'], system=groups['Система']
  function add(group:Item[],key:string,label:string,icon:LucideIcon){
    const item:Item={label,icon,tabs:[[key,label]]}
    group.push(item)
    return item.tabs
  }
  add(work,'overview','Обзор',LayoutDashboard)
  if(has('calendar')) add(work,'calendar','Календарь',CalendarDays)
  if(has('crm')){
    const crm=add(work,'clients','Клиенты',Contact)
    crm[0][1]='База клиентов'
    crm.push(['loyalty','Лояльность'],['crm','Настройки CRM'])
  }
  if(has('reports')) add(work,'report','Отчёты',ChartColumn)
  const team=add(business,'team','Бизнес',Store)
  team[0][1]=profiles[a.biz].post?'Команда и посты':'Сотрудники'
  if(has('services')) team.push(['services','Услуги и цены'])
  if(has('branches')) team.push(['branches','Филиалы'])
  if(has('calendar') && a.plan.online) add(business,'booking','Онлайн-запись',Link2)
  if(has('crm')) add(business,'promos','Маркетинг',Megaphone)
  const channels=add(system,'notifications','Уведомления',Bell)
  channels[0][1]='Каналы связи'
  channels.push(['templates','Шаблоны'])
  add(system,'billing','Тариф и оплата',Wallet)
  add(system,'settings','Настройки',Settings)
  return groups
}

type Go=(page:string)=>void
type Props={a:Account,initial:string,logout:()=>void,children:(page:string,go:Go,create:number)=>ReactNode}
export function OwnerShell({a,initial,logout,children}:Props){
  const groups=ownerMenu(a)
  const items=Object.values(groups).flat()
  const valid=(page:string)=>items.some(i=>i.tabs.some(([id])=>page===id))
  const read=()=>location.hash.startsWith('#/owner/')?location.hash.slice(8):initial
  const [target,setTarget]=useState(read)
  const [compact,collapse]=useState(()=>localStorage.getItem('slotgo.compact')==='1')
  const [create,setCreate]=useState(0)
  const dialog=useRef<HTMLDialogElement>(null)
  const page=valid(target)?target:'team'
  const current=items.find(i=>i.tabs.some(([id])=>id===page))!
  useEffect(()=>{
    const change=()=>{setTarget(read());setCreate(0);dialog.current?.close();window.scrollTo(0,0)}
    window.addEventListener('popstate',change)
    return ()=>window.removeEventListener('popstate',change)
  },[initial])
  function go(next:string){
    dialog.current?.close()
    if(!valid(next)) return
    if(next!==page){
      if(!location.hash)history.replaceState(null,'','#/owner/'+page)
      history.pushState(null,'','#/owner/'+next)
    }
    setCreate(0)
    setTarget(next)
    window.scrollTo(0,0)
  }
  function start(){
    go('calendar')
    setCreate(Date.now())
  }
  function entry(item:Item){
    const Icon=item.icon
    return <button key={item.label} title={item.label} aria-label={item.label} aria-current={item===current?'page':undefined}
      onClick={()=>go(item.tabs[0][0])}><Icon/><span>{item.label}</span></button>
  }
  const menu=Object.entries(groups).map(([title,rows])=><div className="osGroup" key={title}>
    <b>{title}</b>{rows.map(entry)}</div>)
  const profile=<div className="osGroup osProfile">
    <button onClick={()=>go('settings')} title={a.owner}><UserRound/><span>{a.owner}</span></button>
    <a href="/help" title="Справка"><CircleHelp/><span>Справка</span></a>
    <button onClick={logout} title="Выйти"><LogOut/><span>Выйти</span></button>
  </div>
  const quick=items.filter(i=>['overview','calendar','clients'].includes(i.tabs[0][0]))
  return <div className={'osShell'+(compact?' osCompact':'')}>
    <div className="osRail" role="navigation" aria-label="Кабинет владельца">
      <div className="osLogo"><Brand/><button aria-label={compact?'Развернуть меню':'Свернуть меню'} onClick={()=>{
        localStorage.setItem('slotgo.compact',compact?'0':'1');collapse(!compact)
      }}>{compact?<PanelLeftOpen/>:<PanelLeftClose/>}</button></div>
      <strong title={a.company}>{a.company}</strong>
      {valid('calendar')&&<button className="osCreate" aria-label="Новая запись" onClick={start}><Plus/><span>Новая запись</span></button>}
      <div className="osScroll">{menu}</div>
      {!!a.billing?.debtKop&&<button className="osDebt" title="Задолженность" onClick={()=>go('billing')}>Запись приостановлена</button>}
      <button className="osBalance" title="Баланс" onClick={()=>go('billing')}><Wallet/><span>Баланс · {((a.billing?.balanceKop??0)/100).toLocaleString('ru-RU')} ₽</span></button>
      <button title="Профиль владельца" onClick={()=>dialog.current?.showModal()}><UserRound/><span>{a.owner}</span><Ellipsis/></button>
    </div>
    <dialog className="osSheet" aria-label="Меню владельца" ref={dialog}>
      <div className="osLogo"><strong>{a.company}</strong><button aria-label="Закрыть" onClick={()=>dialog.current?.close()}><X/></button></div>
      <div className="osPhoneMenu">{menu}</div>{profile}
    </dialog>
    <div className="osBody">
      {current.tabs.length>1&&<div className="osTabs" role="navigation" aria-label={current.label}>
        {current.tabs.map(([id,label])=><button key={id} aria-current={page===id?'page':undefined} onClick={()=>go(id)}>{label}</button>)}
      </div>}
      {page==='overview'?<Overview a={a} go={go}/>:children(page,go,create)}
    </div>
    <div className="osBottom" role="navigation" aria-label="Быстрый доступ">
      {quick.slice(0,2).map(entry)}
      {valid('calendar')&&<button className="osCreate" aria-label="Новая запись" onClick={start}><Plus/></button>}
      {quick.slice(2).map(entry)}
      <button aria-current={!quick.includes(current)?'page':undefined} onClick={()=>dialog.current?.showModal()}><Ellipsis/>Ещё</button>
    </div>
  </div>
}

function Overview({a,go}:{a:Account,go:Go}){
  const enabled=a.plan.options.includes('calendar')
  const q=useQuery<{rows:Visit[]}>({queryKey:['private',a.email],queryFn:()=>request('private/calendar',a.token),enabled,refetchInterval:30000})
  const rows=(q.data?.rows??[]).filter(r=>r.day===today()&&r.biz===a.biz).sort((x,y)=>x.start-y.start)
  const upcoming=rows.filter(r=>r.start>=minute())
  return <div className="osOverview"><small>{profiles[a.biz].label} · Москва, UTC+3</small><h1>{a.company}</h1>
    <button className="border" onClick={()=>go('team')}>Команда: {a.team.filter(e=>e.active).length}</button>
    {enabled&&(q.isError?<button onClick={()=>q.refetch()}>Не удалось загрузить записи. Повторить</button>:q.isPending?<p>Загрузка…</p>:<>
      <h2>Записи сегодня: {rows.length}</h2>
      {upcoming.length===0?<p>На сегодня больше нет предстоящих записей.</p>:upcoming.map(r=>
        <div key={r.id}><b>{time(r.start)}</b><span>{r.name}</span><span>{a.team.find(e=>e.id===r.staff)?.name}</span></div>)}
      <button className="primary" onClick={()=>go('calendar')}>Открыть календарь</button></>)}
  </div>
}
