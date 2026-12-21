import {chromium} from 'playwright'
import {spawn,spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import assert from 'node:assert/strict'
const cwd=mkdtempSync(join(tmpdir(),'slotgo-site-'))
const main=resolve('dist/index.cjs')
const env={NODE_ENV:'production',PATH:process.env.PATH,HOME:cwd}
const password=randomUUID()+'#Test'
const file=join(cwd,'.env')
const write=text=>writeFileSync(file,text,{mode:0o600})
write('SUPERADMIN_LOGIN=manager')
const invalid=spawnSync(process.execPath,[main],{cwd,env,timeout:5000,encoding:'utf8'})
assert(invalid.status===1&&invalid.stderr.includes('SUPERADMIN_PASSWORD'))
write(['SITE_NAME="Студия Пример"','SITE_URL=https://example.com/','ALLOW_REGISTRATION=false','SUPERADMIN_URL=http://localhost:5027/staff/settings','SUPERADMIN_LOGIN=manager','SUPERADMIN_PASSWORD="'+password+'"','SUPERADMIN_SESSION_MINUTES=15','PORT=5027'].join('\n'))
const server=spawn(process.execPath,[main],{env,cwd,stdio:['ignore','pipe','inherit']})
let browser
try{
 await new Promise((resolve,reject)=>{server.stdout.on('data',b=>{if(b.toString().includes('serving on port'))resolve()});server.once('exit',()=>reject(Error('startup')))})
 const path=chromium.executablePath()
 browser=await chromium.launch({executablePath:existsSync(path)?path:path.replace('1259','1255')})
 const p=await browser.newPage({viewport:{width:375,height:812}})
 p.setDefaultTimeout(5000)
 const base='http://localhost:5027'
 assert.deepEqual(await (await p.request.get(base+'/api/site')).json(),{name:'Студия Пример',url:'https://example.com',registration:false})
 assert.equal((await p.request.post(base+'/api/account/register',{data:{}})).status(),403)
 await p.goto(base)
 await p.locator('.sg-top').getByText('Войти').click()
 await p.getByText('Регистрация новых организаций отключена.').waitFor()
 assert.equal(await p.getByText('Суперадминистратор').count(),0)
 await p.goto(base+'/?admin')
 await p.waitForSelector('.sg-stage')
 assert.equal(await p.locator('[name=company]').count(),0)
 assert.equal((await p.request.get(base+'/control.html')).status(),404)
 await p.goto(base+'/staff/settings')
 await p.getByText('Назад').click()
 await p.waitForSelector('.sg-stage')
 await p.goto(base+'/staff/settings')
 await p.locator('[name=email]').fill('manager')
 await p.locator('[name=password]').fill(password)
 await p.getByText('Войти в панель').click()
 await p.waitForSelector('.platform')
 await p.screenshot({path:join(tmpdir(),'slotgo-config-check.png')})
 assert((await p.title()).startsWith('Студия Пример'))
 console.log('OK: local .env, site name, URL, registration, admin sign-in, incomplete settings')
}finally{await browser?.close();server.kill()}
