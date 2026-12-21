import type {Express} from 'express'
import mailer from 'nodemailer'
import dns from 'node:dns/promises'
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto'
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import ip from 'ipaddr.js'
import {z} from 'zod'
import {sql} from './storage'
import {publicSite} from './config'
sql.exec(`CREATE TABLE IF NOT EXISTS smtp_settings(id INTEGER PRIMARY KEY, settings TEXT, secret TEXT);
CREATE TABLE IF NOT EXISTS notification_outbox(
 id INTEGER PRIMARY KEY AUTOINCREMENT,event TEXT NOT NULL,account INTEGER NOT NULL,
 detail TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL DEFAULT 0,
 created INTEGER NOT NULL
)`)
const events={register:'Регистрация организации',created:'Новая запись',changed:'Изменение записи',cancelled:'Отмена записи'}
const schema=z.object({host:z.string().trim().toLowerCase().max(253).regex(/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/),port:z.union([z.literal(465),z.literal(587),z.literal(2525)]),user:z.string().trim().min(1).max(254),from:z.string().trim().email(),recipient:z.string().trim().email(),enabled:z.boolean(),register:z.boolean(),created:z.boolean(),changed:z.boolean(),cancelled:z.boolean()})
type Config=z.infer<typeof schema>
function key(){
 const file=process.env.SLOTGO_KEY_FILE||join(homedir(),'.slotgo-mail-key')
 if(!existsSync(file))writeFileSync(file,randomBytes(32),{mode:0o600,flag:'wx'})
 return readFileSync(file)
}
function seal(input:string){
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key(),iv)
 const body=Buffer.concat([cipher.update(input,'utf8'),cipher.final()])
 return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64')
}
function open(input:string){
 const bytes=Buffer.from(input,'base64'),cipher=createDecipheriv('aes-256-gcm',key(),bytes.subarray(0,12))
 cipher.setAuthTag(bytes.subarray(12,28))
 return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8')
}
function read(){
 const row=sql.prepare('SELECT settings,secret FROM smtp_settings WHERE id=1').get() as any
 return row?{config:JSON.parse(row.settings) as Config,secret:String(row.secret)}:null
}
async function transport(config:Config,secret:string){
 const result=await dns.lookup(config.host,{family:4})
 if(ip.parse(result.address).range()!=='unicast')throw Error('SMTP host unavailable')
 return mailer.createTransport({host:result.address,port:config.port,secure:config.port===465,requireTLS:true,
 tls:{servername:config.host,minVersion:'TLSv1.2',rejectUnauthorized:true},auth:{user:config.user,pass:open(secret)},
 connectionTimeout:8000,greetingTimeout:8000,socketTimeout:15000,disableFileAccess:true,disableUrlAccess:true})
}
type Log=(event:string,detail?:string)=>void
let record:Log=()=>{}
export function mailRoutes(app:Express,audit:Log){
 record=audit
 app.get('/api/admin/mail',(_,res)=>{const r=read();res.json(r?{...r.config,saved:true}:{saved:false})})
 app.post('/api/admin/mail/:action',async(req,res)=>{
 const action=req.params.action,old=read()
 if(action==='disconnect'){
 sql.prepare('DELETE FROM smtp_settings WHERE id=1').run();audit('SMTP отключён');res.json({ok:true});return
 }
 if(action==='disable'&&old){
 sql.prepare('UPDATE smtp_settings SET settings=? WHERE id=1').run(JSON.stringify({...old.config,enabled:false}))
 audit('Уведомления отключены');res.json({ok:true});return
 }
 if(!['verify','test','save'].includes(action)){res.status(400).send('Неизвестная операция SMTP.');return}
 const parsed=schema.safeParse(req.body)
 if(!parsed.success){res.status(400).send('Проверьте SMTP-сервер, порт, логин и адрес отправителя.');return}
 const config=parsed.data
 if((action!=='verify'||config.recipient!=='')&&!z.string().email().safeParse(config.recipient).success){res.status(400).send('Укажите корректный адрес получателя уведомлений.');return}
 const password=req.body.password
 const reuse=old&&config.host===old.config.host&&config.port===old.config.port&&config.user===old.config.user
 if((!password&&!reuse)||(password!==undefined&&(typeof password!=='string'||password.length>1024))){res.status(400).send('Введите пароль SMTP для выбранного сервера и логина.');return}
 try{
 const secret=password?seal(password):old!.secret
 const smtp=await transport(config,secret)
 if(action==='test')await smtp.sendMail({from:config.from,to:config.recipient,subject:publicSite.name+' · Проверка почты',text:'Это тестовое уведомление '+publicSite.name+'. Почтовый сервер принял подключение.'})
 else await smtp.verify()
 if(action==='save')sql.prepare('INSERT OR REPLACE INTO smtp_settings VALUES(1,?,?)').run(JSON.stringify(config),secret)
 audit(action==='test'?'Тестовое письмо принято SMTP':action==='save'?'Обновлены настройки SMTP':'SMTP проверен')
 res.json({ok:true})
 }catch{
 audit('Ошибка SMTP',action==='test'?'Тестовое письмо':'Подключение')
 res.status(422).send('Не удалось выполнить операцию SMTP. Проверьте сервер, TLS, доступность порта, логин и пароль приложения.')
 }
 })
}
let draining=false
async function drainOutbox(){
 if(draining)return
 draining=true
 try{
  for(;;){
   const row=sql.prepare('SELECT * FROM notification_outbox WHERE next_attempt<=? ORDER BY id LIMIT 1').get(Date.now()) as
    {id:number,event:keyof typeof events,account:number,detail:string,attempts:number}|undefined
   if(!row)break
   const setting=read()
   if(!setting)break
   const org=sql.prepare('SELECT company FROM owners WHERE id=?').get(row.account) as {company:string}|undefined
   if(!org){sql.prepare('DELETE FROM notification_outbox WHERE id=?').run(row.id);continue}
   const title=events[row.event]
   try{
    const smtp=await transport(setting.config,setting.secret)
    try{
     await smtp.sendMail({from:setting.config.from,to:setting.config.recipient,subject:publicSite.name+' · '+title,
      text:[title,'Организация № '+row.account+': '+org.company,row.detail,'Подробности доступны в кабинете '+publicSite.name+'.'].join('\n')})
    }finally{smtp.close()}
    sql.prepare('DELETE FROM notification_outbox WHERE id=?').run(row.id)
    record('Письмо принято SMTP',title+' · № '+row.account)
   }catch{
    const attempts=row.attempts+1
    const delay=Math.min(6*60*60*1000,30_000*2**Math.min(attempts-1,10))
    sql.prepare('UPDATE notification_outbox SET attempts=?,next_attempt=? WHERE id=?').run(attempts,Date.now()+delay,row.id)
    record('Ошибка отправки',title+' · № '+row.account+' · попытка '+attempts)
    break
   }
  }
 }finally{draining=false}
}
const worker=setInterval(()=>{void drainOutbox()},5_000)
worker.unref()
export function enqueueNotification(event:keyof typeof events,id:number,detail=''){
 const setting=read()
 if(!setting?.config.enabled||!setting.config[event])return
 sql.prepare('INSERT INTO notification_outbox(event,account,detail,created) VALUES(?,?,?,?)').run(event,id,detail,Date.now())
 void drainOutbox()
}
export const notify=enqueueNotification

export async function sendRecoveryMail(to:string,link:string){
 const setting=read()
 if(!setting)throw Error('SMTP is not configured')
 const smtp=await transport(setting.config,setting.secret)
 await smtp.sendMail({
  from:setting.config.from,to,
  subject:publicSite.name+' · Восстановление пароля',
  text:['Получен запрос на восстановление пароля.', 'Чтобы задать новый пароль, откройте ссылку:',link,'Ссылка действует 30 минут и может быть использована один раз. Если вы не запрашивали восстановление, просто проигнорируйте письмо.'].join('\\n')
 })
}
