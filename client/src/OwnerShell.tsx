import {useEffect, useRef, useState, type ReactNode} from 'react'
import {LayoutDashboard, CalendarDays, Contact, ChartColumn, Store,
  Bell, Wallet, Settings, PanelLeftClose, PanelLeftOpen, Plus, Ellipsis, X, LogOut,
  CircleHelp, UserRound, type LucideIcon} from 'lucide-react'
import type {Account} from '@shared/team'
import {profiles} from '@shared/model'
import {Brand} from './Site'
import {OwnerOverview} from './OwnerOverview'
import {ownerNavigation,resolveOwnerPage,type OwnerGroup,type OwnerGroupId,type OwnerPage} from './owner-navigation'
import './owner-shell.css'

const icons:Record<OwnerGroupId,LucideIcon>={home:LayoutDashboard,clients:CalendarDays,organization:Store,communications:Bell,analytics:ChartColumn,settings:Settings}
export function ownerMenu(a:Account){return ownerNavigation(a,!!profiles[a.biz].post)}

type Go=(page:string)=>void
type Props={a:Account,initial:string,logout:()=>void,children:(page:string,go:Go,create:number,overview?:ReactNode)=>ReactNode}
export function OwnerShell({a,initial,logout,children}:Props){
  const groups=ownerMenu(a)
  const valid=(page:string)=>groups.some(group=>group.tabs.some(([id])=>page===id))
  const read=()=>location.hash.startsWith('#/owner/')?location.hash.slice(8):initial
  const [target,setTarget]=useState(read)
  const [compact,collapse]=useState(()=>localStorage.getItem('slotgo.compact')==='1')
  const [create,setCreate]=useState(0)
  const dialog=useRef<HTMLDialogElement>(null)
  const page=resolveOwnerPage(groups,target)
  const current=groups.find(group=>group.tabs.some(([id])=>id===page))!
  useEffect(()=>{
    const change=()=>{setTarget(read());setCreate(0);dialog.current?.close();window.scrollTo(0,0)}
    window.addEventListener('popstate',change)
    window.addEventListener('hashchange',change)
    return ()=>{window.removeEventListener('popstate',change);window.removeEventListener('hashchange',change)}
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
    if(!valid('calendar'))return
    go('calendar')
    setCreate(Date.now())
  }
  function entry(group:OwnerGroup){
    const Icon=icons[group.id]
    return <button key={group.id} title={group.label} aria-label={group.label} aria-current={group===current?'page':undefined}
      onClick={()=>go(group===current?page:group.tabs[0][0])}><Icon/><span>{group.label}</span></button>
  }
  const menu=<div className="osGroup">{groups.map(entry)}</div>
  const profile=<div className="osGroup osProfile">
    <button onClick={()=>go('settings')} title={a.owner}><UserRound/><span>{a.owner}</span></button>
    <a href="/help" title="Справка"><CircleHelp/><span>Справка</span></a>
    <button onClick={logout} title="Выйти"><LogOut/><span>Выйти</span></button>
  </div>
  const quick:{id:OwnerPage,label:string,icon:LucideIcon}[]=[{id:'overview',label:'Главная',icon:LayoutDashboard},{id:'calendar',label:'Календарь',icon:CalendarDays},{id:'clients',label:'Клиенты',icon:Contact}]
  const shortcuts=quick.filter(item=>valid(item.id))
  const quickEntry=(item:typeof quick[number])=><button key={item.id} aria-current={page===item.id?'page':undefined} onClick={()=>go(item.id)}><item.icon/><span>{item.label}</span></button>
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
      {page!=='overview'&&<div className="osSectionTitle">{current.label}</div>}
      {current.tabs.length>1&&<div className="osTabs" role="navigation" aria-label={current.label}>
        {current.tabs.map(([id,label])=><button key={id} aria-current={page===id?'page':undefined} onClick={()=>go(id)}>{label}</button>)}
      </div>}
      {children(page,go,create,page==='overview'?<OwnerOverview a={a} go={go}/>:undefined)}
    </div>
    <div className="osBottom" role="navigation" aria-label="Быстрый доступ">
      {shortcuts.slice(0,2).map(quickEntry)}
      {valid('calendar')&&<button className="osCreate" aria-label="Новая запись" onClick={start}><Plus/></button>}
      {shortcuts.slice(2).map(quickEntry)}
      <button aria-current={!shortcuts.some(item=>item.id===page)?'page':undefined} onClick={()=>dialog.current?.showModal()}><Ellipsis/>Ещё</button>
    </div>
  </div>
}
