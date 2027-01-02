import {useQuery} from '@tanstack/react-query'
import {CalendarDays,Clock3,UsersRound,Scissors,CheckCircle2,Circle,ArrowRight,AlertCircle} from 'lucide-react'
import type {Account} from '@shared/team'
import type {Visit} from '@shared/schema'
import {today,time,minute,profiles,type Service} from '@shared/model'
import {request} from './Owner'
import {ownerReadiness} from './owner-navigation'

export function OwnerOverview({a,go}:{a:Account,go:(page:string)=>void}){
  const enabled=a.plan.options.includes('calendar')
  const online=enabled&&a.plan.online
  const q=useQuery<{rows:Visit[],items:Service[]}>({queryKey:['private',a.email],queryFn:()=>request('private/calendar',a.token),enabled,refetchInterval:30000})
  const rows=(q.data?.rows??[]).filter(row=>row.day===today()&&row.biz===a.biz).sort((x,y)=>x.start-y.start)
  const upcoming=rows.filter(row=>row.start>=minute())
  const staff=a.team.filter(member=>member.active)
  const services=a.catalog.filter(service=>service.active&&!service.retired)
  const steps=ownerReadiness(a),done=steps.filter(step=>step.done).length
  const date=new Date(today()+'T00:00:00Z').toLocaleDateString('ru-RU',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'})
  const loading=q.isPending||q.isError
  return <section className="osOverview" aria-label="Главная">
    <div className="osOverviewHeading"><div><small>{date} · Московское время</small><h1>Главная</h1><p>{a.company} · {profiles[a.biz].label}</p></div><b className="osPlanName">{a.plan.name}</b></div>
    {!!a.billing?.debtKop&&<div className="osAttention" role="status"><AlertCircle/><span>Есть задолженность. Онлайн-запись приостановлена.</span><button onClick={()=>go('billing')}>Тариф и оплата <ArrowRight/></button></div>}
    <div className="osStats">
      {enabled&&<><button className="osStat" onClick={()=>go('calendar')}><CalendarDays/><span>Записи сегодня</span><strong>{loading?'—':rows.length}</strong><small>Открыть календарь</small></button>
      <button className="osStat" onClick={()=>go('calendar')}><Clock3/><span>Предстоящие сегодня</span><strong>{loading?'—':upcoming.length}</strong><small>Все филиалы</small></button></>}
      <button className="osStat" onClick={()=>go('team')}><UsersRound/><span>{profiles[a.biz].post?'Активные посты и мастера':'Активные сотрудники'}</span><strong>{staff.length}</strong><small>Команда и графики</small></button>
      {a.plan.options.includes('services')&&<button className="osStat" onClick={()=>go('services')}><Scissors/><span>Активные услуги</span><strong>{services.length}</strong><small>Услуги и цены</small></button>}
    </div>
    <div className="osOverviewGrid">
      {enabled&&<article className="osOverviewCard"><h2>Ближайшие записи</h2>
        {q.isError?<div role="alert"><p>Не удалось загрузить записи.</p><button className="border" onClick={()=>q.refetch()}>Повторить</button></div>:q.isPending?<p role="status">Загрузка записей…</p>:upcoming.length===0?<p>Предстоящих записей на сегодня нет.</p>:<ul className="osAppointments">{upcoming.slice(0,5).map(row=><li key={row.id}><b>{time(row.start)}</b><div><strong>{row.name}</strong><small>{(q.data?.items??a.catalog).find(service=>service.id===row.service)?.name??'Услуга'} · {a.team.find(member=>member.id===row.staff)?.name??'Сотрудник'}</small></div></li>)}</ul>}
        <button className="osTextAction" onClick={()=>go('calendar')}>Открыть календарь <ArrowRight/></button>
      </article>}
      <article className="osOverviewCard"><h2>Подготовка организации</h2><p>{done} из {steps.length} базовых шагов выполнено</p><progress value={done} max={steps.length} aria-label="Базовые шаги настройки"/>
        <ul className="osChecklist">{steps.map(step=><li key={step.label}><button onClick={()=>go(step.page)}>{step.done?<CheckCircle2 className="osDone"/>:<Circle/>}<span><strong>{step.label}</strong><small>{step.detail}</small></span><ArrowRight/></button></li>)}</ul>
        <small>Готовность к записи зависит также от настроек услуг, филиалов и тарифа.</small>
      </article>
      <article className="osOverviewCard osNextSteps"><h2>Что можно настроить</h2>
        {online&&<button onClick={()=>go('booking')}><span><strong>Онлайн-запись</strong><small>Проверить страницу, ссылку и QR-код</small></span><ArrowRight/></button>}
        <button onClick={()=>go('notifications')}><span><strong>Каналы связи</strong><small>Проверить подключение и события отправки</small></span><ArrowRight/></button>
        <button onClick={()=>go('templates')}><span><strong>Шаблоны сообщений</strong><small>Выбрать системные или собственные тексты</small></span><ArrowRight/></button>
        {!enabled&&<button onClick={()=>go('billing')}><span><strong>Календарь недоступен</strong><small>Проверьте возможности текущего тарифа</small></span><ArrowRight/></button>}
      </article>
    </div>
  </section>
}
