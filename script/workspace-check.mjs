import {chromium} from 'playwright'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const dir=mkdtempSync(join(tmpdir(),'sg-work-')),url='http://localhost:5048'
const server=spawn(process.execPath,['dist/index.cjs'],{env:{...process.env,PORT:'5048',NODE_ENV:'production',
 SLOTGO_DB:join(dir,'test.db'),ALLOW_REGISTRATION:'true',SITE_URL:'',SUPERADMIN_LOGIN:'',SUPERADMIN_PASSWORD:''},stdio:['ignore','pipe','inherit']})
let b
try{
 await new Promise((ok,fail)=>{server.stdout.once('data',ok);server.once('exit',()=>fail(Error('Server stopped')))})
 b=await chromium.launch({executablePath:chromium.executablePath().replace('1259','1255')})
 const p=await b.newPage({viewport:{width:1366,height:850}}),g=await b.newPage({viewport:{width:375,height:812}})
 for(const x of [p,g]){x.setDefaultTimeout(8000);x.on('pageerror',e=>console.log(e.message))}
 const click=(s,x=p)=>x.getByText(s,{exact:true}).last().click()
 const shot=async(name,x=p)=>{
  assert(await x.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await x.screenshot({path:join(dir,name+'.png'),fullPage:true})
 }
 const post=(path,data,token='')=>p.request.post(url+'/api/'+path,{data,headers:{'X-Slot':token}})
 const password=randomUUID(),email='manager@example.com'
 const u=await (await post('account/register',{owner:'Ирина',company:'Студия «Весна»',biz:4,email,password})).json()
 await p.goto(url);await click('Войти')
 await p.locator('[name=email]').fill(email);await p.locator('[name=password]').fill(password);await click('Войти')
 await click('Филиалы')
 for(const [action,title,address] of [['Изменить','Центр','ул. Садовая, 4'],['Добавить филиал','Север','пр. Мира, 18']]){
  await click(action);await p.getByLabel('Название филиала').fill(title);await p.getByLabel('Адрес',{exact:true}).fill(address)
  await click('Сохранить филиал');await p.locator('.locationGrid').getByText(title).waitFor()
 }
 for(const [i,name] of ['Мария Волкова','Анна Соколова'].entries()){
  await click('Сотрудники');await click('Добавить сотрудника')
  await p.getByPlaceholder('Иван Петров').fill(name);await p.getByPlaceholder('Мастер маникюра').fill('Мастер')
  await p.locator('article select').first().selectOption(String(i));await click('Добавить в команду')
  await p.getByText(name).waitFor()
 }
 await click('Филиалы');await shot('branches')
 await click('Услуги')
 const styling=p.locator('.serviceRow').filter({hasText:'Укладка волос'})
 await styling.getByText('Изменить').click()
 await click('Выбрать филиалы')
 assert(await p.getByText('Сохранить изменения',{exact:true}).isDisabled())
 await p.locator('.branchList input').first().check()
 await shot('branch-editor')
 await click('Сохранить изменения')
 await styling.getByText('Центр').waitFor()
 const filter=p.getByLabel('Филиал прайса')
 await filter.selectOption('1')
 assert.equal(await styling.count(),0)
 await click('Добавить услугу')
 assert(await p.locator('.branchList input').nth(1).isChecked())
 await p.getByPlaceholder('Название',{exact:true}).fill('Педикюр')
 await p.getByLabel('Цена, ₽').fill('1900')
 await click('Добавить в прайс')
 await p.locator('.serviceRow:has-text("Педикюр")').waitFor()
 await shot('north-catalog')
 await filter.selectOption('0')
 assert.equal(await p.locator('.serviceRow:has-text("Педикюр")').count(),0)
 const {slug}=await (await post('private/page',{enabled:true},u.token)).json()
 const t=new Date(Date.now()+3*86400000)
 while([0,6].includes(t.getUTCDay()))t.setUTCDate(t.getUTCDate()+1)
 const day=t.toISOString().slice(0,10)
 const north=(await (await p.request.get(url+'/api/book/'+slug)).json()).services[0].people.find(e=>e.branch===1)
 const invalid={staff:north.id,day,service:1,start:720,name:'Тест',phone:'70000000000'}
 assert.equal((await post('book/'+slug,invalid)).status(),409)
 assert.equal((await post('private/visits',{...invalid,id:0,biz:4,cancel:false},u.token)).status(),422)
 for(const [i,name] of ['Елена','Ольга'].entries()){
  await g.goto(url+'/?book='+slug)
  await g.getByLabel('Филиал').selectOption(String(i))
  await g.locator('.people').getByText(i?'Анна Соколова':'Мария Волкова').waitFor()
  assert.equal(await g.locator('.people button').count(),1)
  assert.equal(await g.locator('.pick:has-text("Укладка волос")').count(),i?0:1)
  assert.equal(await g.locator('.pick:has-text("Педикюр")').count(),i?1:0)
  await shot('booking-'+i,g)
  await g.getByLabel('Дата',{exact:true}).fill(day)
  await g.getByText('10:00',{exact:true}).click()
  await g.locator('[name=name]').fill(name);await g.locator('[name=phone]').fill('70000000000')
  await click('Подтвердить запись',g);await g.getByText('Вы записаны').waitFor()
 }
 await click('Календарь')
 await p.getByLabel('Филиал календаря').selectOption('1')
 await p.waitForSelector('.column')
 assert.equal(await p.locator('.column').count(),1)
 await click('Онлайн-запись')
 const menu=await p.locator('article select').first().innerText()
 assert(menu.includes('Педикюр')&&!menu.includes('Укладка волос'))
 await p.keyboard.press('Escape')
 await p.locator('.toolbar .arrows button').last().click()
 assert.equal(await p.getByLabel('Филиал календаря').inputValue(),'1')
 await click('Моя команда')
 await click('Отчёты')
 await p.locator('.reportFilter input').first().fill(day);await p.locator('.reportFilter input').last().fill(day)
 await p.locator('.reportTotals').getByText('17%').waitFor()
 assert.equal(await p.locator('.loadLine').count(),2)
 await shot('report')
 await p.locator('.reportFilter select').selectOption('1')
 assert.equal(await p.locator('.loadLine').count(),1)
 assert((await p.locator('.loadLine').innerText()).includes('Анна'))
 await p.setViewportSize({width:375,height:812});await shot('report-mobile')
 await click('Сотрудники');await click('Доступ')
 const staffEmail='maria@example.com'
 await p.getByLabel('Почта сотрудника').fill(staffEmail);await click('Создать приглашение')
 const code=await p.getByLabel('Код приглашения').inputValue()
 await g.goto(url);await click('Войти',g);await click('Я сотрудник',g);await click('Первый вход',g)
 const form={email:staffEmail,password:randomUUID(),code}
 for(const [k,v] of Object.entries(form))await g.locator('[name='+k+']').fill(v)
 await click('Активировать кабинет',g);await g.getByLabel('День').fill(day)
 await g.getByText('Елена · Центр').waitFor()
 assert(!(await g.locator('body').innerText()).includes('Ольга'))
 await shot('staff',g)
 assert.equal((await post('staff/login',form)).status(),401)
 const {token}=await (await post('staff/login',{email:form.email,password:form.password})).json()
 assert(token)
 const get=path=>p.request.get(url+'/api/'+path,{headers:{'X-Slot':token}})
 assert.equal((await get('private/visits')).status(),401)
 const staffAgenda=await (await get('staff/agenda?day='+day)).json()\n assert.equal(staffAgenda.rows.length,1)\n assert.equal(staffAgenda.rows[0].phone,'70000000000')\n assert.equal(staffAgenda.rows[0].price,2200)\n await g.getByText('70000000000',{exact:true}).waitFor()\n assert.equal(await g.locator('.visitContact b').innerText(),new Intl.NumberFormat('ru-RU').format(2200)+' ₽')
 p.once('dialog',d=>d.accept())
 await click('Отозвать доступ');await p.getByText('Создать приглашение').waitFor()
 assert.equal((await get('staff/agenda?day='+day)).status(),401)
 const item={id:-1,name:'Укладка волос',minutes:45,price:1250,active:true,branchIds:[1]}
 assert((await post('private/services',item,u.token)).ok())
 assert.equal((await post('private/services',{...item,branchIds:[0,1]},u.token)).status(),409)
 assert.equal((await post('private/services',{...item,branchIds:[999]},u.token)).status(),400)
 const list=await (await p.request.get(url+'/api/book/'+slug)).json()
 assert.deepEqual(list.services.filter(s=>s.name===item.name).map(s=>[s.price,s.people[0].branch]),[[1600,0],[1250,1]])
 const original=initial=>({...initial,branchIds:[0]})
 assert((await post('private/services',original(u.catalog[0]),u.token)).ok())
 const previous=await (await p.request.get(url+'/api/private/visits',{headers:{'X-Slot':u.token}})).json()
 assert.equal(previous.length,2)
 console.log('OK: separate catalogs, pricing, calendar, retained visits')
 console.log('OK: branches, public filtering, workload, activation, staff visibility, revoke',dir)
}finally{await b?.close();server.kill()}
