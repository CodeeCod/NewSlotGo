import test from 'node:test'
import assert from 'node:assert/strict'
import {ownerNavigation,resolveOwnerPage,ownerReadiness} from '../client/src/owner-navigation.ts'
import type {Account} from '../shared/team'

const account=(options:string[],online=true)=>({plan:{options,online}} as Account)
const routes=(a:Account)=>ownerNavigation(a).flatMap(group=>group.tabs.map(([id])=>id))

test('owner navigation exposes only entitled routes and retains stable deep links',()=>{
  const base=account([])
  assert.deepEqual(routes(base),['overview','team','notifications','templates','settings','billing'])
  assert.deepEqual(ownerNavigation(base).map(group=>group.id),['home','organization','communications','settings'])
  const full=account(['calendar','crm','services','branches','reports'])
  const groups=ownerNavigation(full)
  assert.deepEqual(groups.map(group=>group.id),['home','clients','organization','communications','analytics','settings'])
  assert.deepEqual(routes(full).sort(),['overview','calendar','clients','loyalty','promos','team','services','branches','booking','notifications','templates','report','settings','crm','billing'].sort())
  assert.equal(new Set(routes(full)).size,routes(full).length)
  assert.equal(resolveOwnerPage(groups,'templates'),'templates')
  assert.equal(resolveOwnerPage(groups,'crm'),'crm')
  assert.equal(resolveOwnerPage(ownerNavigation(base),'calendar'),'overview')
  assert.equal(resolveOwnerPage(groups,'not-a-page'),'overview')
  assert.ok(!routes(account(['calendar'],false)).includes('booking'))
})

test('CRM configuration has exactly one route under Settings, not client operations',()=>{
  const groups=ownerNavigation(account(['crm']))
  const settings=groups.find(group=>group.id==='settings')!
  assert.ok(settings.tabs.some(([page])=>page==='crm'))
  assert.ok(!groups.find(group=>group.id==='clients')!.tabs.some(([page])=>page==='crm'))
  assert.equal(groups.find(group=>group.id==='communications')?.tabs.length,2)
})

test('readiness follows actual active staff, schedules, services and branch records',()=>{
  const a={...account(['services','branches']),team:[],catalog:[],branches:[]}
  assert.equal(ownerReadiness(a).length,4)
  assert.equal(ownerReadiness(a).filter(step=>step.done).length,0)
  const member={id:1,name:'Мастер',role:'Мастер',active:true,days:[0],from:540,to:600}
  const service={id:1,name:'Услуга',price:1000,minutes:30,active:true}
  const branch={id:1,name:'Филиал',address:'',active:true}
  const ready={...a,team:[member],catalog:[service],branches:[branch]}
  assert.equal(ownerReadiness(ready).filter(step=>step.done).length,4)
  assert.equal(ownerReadiness({...ready,team:[{...member,schedule:[]}]}).find(step=>step.label==='Задать график работы')?.done,false)
  assert.equal(ownerReadiness({...ready,team:[{...member,active:false}],catalog:[{...service,retired:true}],branches:[{...branch,active:false}]}).filter(step=>step.done).length,0)
  assert.equal(ownerReadiness({...ready,plan:account([]).plan}).length,2)
})
