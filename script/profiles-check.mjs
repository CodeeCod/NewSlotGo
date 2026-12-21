import {chromium} from 'playwright'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'

const dir=mkdtempSync(join(tmpdir(),'slotgo-profiles-'))
const url='http://localhost:5043'
const server=spawn(process.execPath,['dist/index.cjs'],{env:{...process.env,PORT:'5043',NODE_ENV:'production',
 SLOTGO_DB:join(dir,'test.db'),ALLOW_REGISTRATION:'true',SITE_URL:'',SUPERADMIN_LOGIN:'',SUPERADMIN_PASSWORD:''},stdio:['ignore','pipe','inherit']})
let b
try{
 await new Promise((ok,fail)=>{server.stdout.once('data',ok);server.once('exit',()=>fail(Error('Server stopped')))})
 b=await chromium.launch({executablePath:chromium.executablePath().replace('1259','1255')})
 const day=new Date(Date.now()+7*86400000)
 while([0,6].includes(day.getUTCDay()))day.setUTCDate(day.getUTCDate()+1)
 const date=day.toISOString().slice(0,10)
 for(const [biz,label,service,detail] of [[2,'Шиномонтаж','Сезонная смена шин','Kia Rio R16'],[3,'Автомойка','Мойка кузова','Toyota RAV4'],[4,'Салон красоты','Маникюр с покрытием','Снятие покрытия']]){
  const p=await b.newPage({viewport:{width:biz===3?375:1366,height:850}})
  p.setDefaultTimeout(10000)
  const click=t=>p.getByText(t,{exact:true}).last().click()
  await p.goto(url)
  await click('Смотреть демо')
  await p.locator('.shop select').selectOption(String(biz))
  await p.waitForSelector('.event')
  await click('Онлайн-запись')
  assert((await p.locator('article select').first().innerText()).includes(service))
  await p.goto(url)
  const email=randomUUID()+'@example.com',password=randomUUID()
  await p.locator('[name=biz]').selectOption({label})
  for(const [k,v] of Object.entries({owner:'Анна',company:label+' Пример',email,password}))await p.locator('[name='+k+']').fill(v)
  await click('Создать кабинет')
  for(let i=0;i<(biz===4?1:2);i++){
   await click(biz===4?'Добавить сотрудника':'Добавить пост')
   if(biz===4){
    await p.getByPlaceholder('Иван Петров').fill('Анна Котова')
    await p.getByPlaceholder('Мастер маникюра').fill('Мастер маникюра')
   }
   await click('Добавить в команду')
   await p.locator('.member').nth(i).waitFor()
  }
  await click('Услуги')
  await p.locator('.serviceRow:not(.labels)').first().waitFor()
  assert.equal(await p.locator('.serviceRow:not(.labels)').count(),4)
  await click('Цены и время')
  const field=(n,k)=>p.locator('.priceLine').nth(n).locator('input').nth(k)
  await field(0,0).fill('550')
  await click('Отмена')
  await click('Цены и время')
  assert.notEqual(await field(0,0).inputValue(),'550')
  await field(0,0).fill('1750')
  await field(0,1).fill('48')
  assert.equal(await field(0,1).evaluate(el=>el.validity.stepMismatch),true)
  await field(0,1).fill('45')
  await field(1,0).fill('2000')
  await field(1,1).fill('75')
  const boxes=await p.locator('.workspace aside .divider:visible').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect()))
  assert(boxes[0].bottom<=boxes[1].top)
  await p.screenshot({path:join(dir,'prices-'+biz+'.png'),fullPage:true})
  await click('Сохранить прайс')
  await p.getByText('Прайс сохранён. Обновлено услуг: 2.').waitFor()
  await click('Онлайн-запись')
  await click('Открыть запись')
  await p.getByText('Запись открыта').waitFor()
  const link=await p.locator('.shareGrid input').inputValue()
  const g=await b.newPage({viewport:p.viewportSize()})
  g.setDefaultTimeout(10000)
  await g.goto(link)
  await g.getByText(service,{exact:true}).first().waitFor()
  const choices=g.locator('.pick')
  assert.match((await choices.first().innerText()).replace(/\s/g,''),/45мин1750₽/)
  assert.match((await choices.nth(1).innerText()).replace(/\s/g,''),/75мин2000₽/)
  await g.getByLabel('Дата',{exact:true}).fill(date)
  await g.getByText('10:00',{exact:true}).click()
  await g.locator('[name=name]').fill('Дарья')
  await g.locator('[name=phone]').fill('70000000000')
  await g.locator('[name=detail]').fill(detail)
  await g.screenshot({path:join(dir,biz+'.png'),fullPage:true})
  await g.getByText('Подтвердить запись').click()
  await g.getByText('Вы записаны').waitFor()
  await click('Календарь')
  await p.waitForSelector('.column')
  const login=await p.request.post(url+'/api/account/login',{data:{email,password}})
  const u=await login.json()
  const headers={'X-Slot':u.token}
  const [v]=await (await p.request.get(url+'/api/private/visits',{headers})).json()
  assert.equal(v.detail,detail)
  assert.equal(v.biz,biz)
  const save=async data=>p.request.post(url+'/api/private/visits',{headers,data:{...data,cancel:false}})
  assert((await save({...v,detail:'Уточнение'})).ok())
  const second={...v,id:0,name:'Иван'}
  assert.equal((await save(second)).status(),409)
  if(biz!==4)assert((await save({...second,staff:u.team[1].id})).ok())
  const prices=prices=>p.request.post(url+'/api/private/services',{headers,data:{prices}})
  const edit={id:v.service,price:2300,minutes:60}
  const updated=await (await prices([edit])).json()
  assert.equal(updated[v.service].price,1750)
  assert.equal(updated[v.service].minutes,45)
  assert(updated[v.service].retired)
  assert.equal((await prices([{...edit,id:2},edit])).status(),409)
  const calendar=await (await p.request.get(url+'/api/private/calendar',{headers})).json()
  assert.deepEqual(calendar.items,updated)
  assert.equal(calendar.rows[0].service,v.service)
  console.log('OK',label)
  await g.close();await p.close()
 }
 console.log('Screenshots:',dir)
}finally{await b?.close();server.kill()}
