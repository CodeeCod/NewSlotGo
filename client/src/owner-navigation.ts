import type {Account} from '../../shared/team'

export type OwnerPage='overview'|'calendar'|'clients'|'loyalty'|'promos'|'team'|'services'|'branches'|'booking'|'notifications'|'templates'|'report'|'settings'|'crm'|'billing'
export type OwnerGroupId='home'|'clients'|'organization'|'communications'|'analytics'|'settings'
export type OwnerTab=[OwnerPage,string]
export type OwnerGroup={id:OwnerGroupId,label:string,tabs:OwnerTab[]}

// Keep route identifiers stable: navigation is presentation, not an entitlement check.
export function ownerNavigation(a:Pick<Account,'plan'>,posts=false):OwnerGroup[]{
  const has=(option:string)=>a.plan.options.includes(option)
  const work:OwnerTab[]=[],organization:OwnerTab[]=[['team',posts?'Команда и посты':'Сотрудники и графики']]
  const settings:OwnerTab[]=[['settings','Профиль и безопасность']]
  if(has('calendar'))work.push(['calendar','Календарь'])
  if(has('crm')){
    work.push(['clients','Клиенты'],['loyalty','Лояльность'],['promos','Маркетинг'])
    settings.push(['crm','Настройки CRM'])
  }
  if(has('services'))organization.push(['services','Услуги и цены'])
  if(has('branches'))organization.push(['branches','Филиалы'])
  if(has('calendar')&&a.plan.online)organization.push(['booking','Онлайн-запись'])
  settings.push(['billing','Тариф и оплата'])
  const groups:OwnerGroup[]=[
    {id:'home',label:'Главная',tabs:[['overview','Главная']]},
    {id:'clients',label:'Работа с клиентами',tabs:work},
    {id:'organization',label:'Организация',tabs:organization},
    {id:'communications',label:'Коммуникации',tabs:[['notifications','Каналы связи'],['templates','Шаблоны сообщений']]},
    {id:'analytics',label:'Аналитика',tabs:has('reports')?[['report','Отчёты']]:[]},
    {id:'settings',label:'Настройки',tabs:settings},
  ]
  return groups.filter(group=>group.tabs.length>0)
}

export function resolveOwnerPage(groups:OwnerGroup[],target:string):OwnerPage{
  return groups.flatMap(group=>group.tabs).find(([id])=>id===target)?.[0]??'overview'
}

export type ReadinessStep={page:OwnerPage,label:string,done:boolean,detail:string}

// Readiness is derived from the current account, not a local checklist or demo data.
// A completed step confirms only the fact described, not overall bookability.
export function ownerReadiness(a:Pick<Account,'team'|'branches'|'catalog'|'plan'>):ReadinessStep[]{
  const staff=a.team.filter(member=>member.active)
  const shifts=staff.some(member=>(member.schedule??member.days.map(day=>({day,from:member.from,to:member.to}))).some(shift=>shift.to>shift.from))
  const services=a.catalog.filter(service=>service.active&&!service.retired)
  const branches=a.branches.filter(branch=>branch.active)
  const steps:ReadinessStep[]=[
    {page:'team',label:'Добавить сотрудника или пост',done:staff.length>0,detail:staff.length+' активных'},
    {page:'team',label:'Задать график работы',done:shifts,detail:shifts?'Есть рабочая смена':'Нет активных смен'},
  ]
  if(a.plan.options.includes('services'))steps.push({page:'services',label:'Добавить услуги',done:services.length>0,detail:services.length+' активных'})
  if(a.plan.options.includes('branches'))steps.push({page:'branches',label:'Проверить филиалы',done:branches.length>0,detail:branches.length+' активных'})
  return steps
}
