import {useEffect,useState,type FormEvent} from 'react'
import {request} from './Owner'
import {Bot,CheckCircle2,RefreshCw,ShieldCheck,Trash2,Power,AlertCircle} from 'lucide-react'

type BotInfo={id:number,account:number,label:string,botId:string,username:string,enabled:boolean,createdAt:number,updatedAt:number}
type MaxState={enabled:boolean,platformBot:{configured:boolean,enabled:boolean,label:string,botId:string,username:string}|null,organizationBots:BotInfo[]}
export function MaxAdminSettings({token}:{token:string}){
 const [data,setData]=useState<MaxState|null>(null),[secret,setSecret]=useState(''),[label,setLabel]=useState('SlotGo'),[enabled,setEnabled]=useState(true)
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState(''),[test,setTest]=useState<{botId:string,username:string,name:string}|null>(null)
 async function reload(){setData(await request('admin/max',token))}
 useEffect(()=>{let active=true;request('admin/max',token).then(value=>{if(!active)return;setData(value);setEnabled(!!value.platformBot?.enabled);setLabel(value.platformBot?.label||'SlotGo')}).catch(e=>{if(active)setError(e.message||'Не удалось загрузить настройки MAX.')});return()=>{active=false}},[token])
 async function action(fn:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await fn()}catch(e:any){setError(e.message||'Не удалось выполнить операцию.')}finally{setBusy(false)}}
 async function toggleModule(value:boolean){await action(async()=>{const result=await request('admin/max/module',token,{enabled:value});await reload();const failures=(result.webhookResults||[]).filter((item:any)=>item&&!item.ok);if(failures.length)setError('Модуль изменён, но не все Webhook-подписки обновлены: '+failures.map((item:any)=>item.error).join('; '));setNotice(value?'Модуль MAX включён.':'Модуль MAX полностью отключён.')})}
 async function testToken(){if(!secret.trim()){setError('Введите токен центрального бота.');return}await action(async()=>{const result=await request('admin/max/platform-bot/test',token,{token:secret.trim()});setTest(result);setNotice('Подключение к MAX API подтверждено.')})}
 async function saveBot(e:FormEvent){e.preventDefault();await action(async()=>{const result=await request('admin/max/platform-bot',token,{enabled,token:secret.trim(),label});if(result.webhook&&!result.webhook.ok)setError('Бот сохранён, но Webhook не подключён: '+result.webhook.error);setSecret('');setTest(null);await reload();setNotice('Настройки центрального бота сохранены.')})}
 async function setOrganizationBot(account:number,value:boolean){await action(async()=>{const result=await request('admin/max/organization-bots/status',token,{account,enabled:value});if(result.webhook&&!result.webhook.ok)setError(result.webhook.error);await reload()})}
 async function removeOrganizationBot(account:number){if(!window.confirm('Удалить подключение MAX-бота этой организации?'))return;await action(async()=>{await request('admin/max/organization-bots/remove',token,{account});await reload();setNotice('Подключение организации удалено.')})}
 return <section className="maxSettings">
  <div className="maxIntro"><Bot/><div><h2>Интеграция MAX</h2><p>Независимый канал уведомлений с центральным ботом SlotGo и ботами организаций, привязкой получателей с согласием и доставкой через устойчивую очередь.</p></div></div>
  {error&&<p role="alert" className="maxError"><AlertCircle/> {error}</p>}{notice&&<p role="status" className="maxNotice">{notice}</p>}
  <article className="settingsCard maxCard">
   <div className="settingsHeading"><Power/><div><h2>Глобальное управление модулем</h2><p>Отключение блокирует будущие операции MAX, но не удаляет сохранённые токены и подключения.</p></div></div>
   <label className="switch"><input type="checkbox" checked={!!data?.enabled} disabled={!data||busy} onChange={e=>toggleModule(e.target.checked)}/> Включить модуль MAX</label>
   <small>{data?.enabled?'Модуль включён':'Модуль отключён'}</small>
  </article>
  <article className="settingsCard maxCard">
   <div className="settingsHeading"><ShieldCheck/><div><h2>Центральный бот SlotGo</h2><p>Токен хранится на сервере в зашифрованном виде и никогда не возвращается в интерфейс.</p></div></div>
   <div className="maxStatus">{data?.platformBot?.configured?<><CheckCircle2/> Токен сохранён{data.platformBot.username?' · @'+data.platformBot.username:''}</>:<><AlertCircle/> Центральный бот ещё не подключён</>}</div>
   <form onSubmit={saveBot}>
    <label>Название подключения<input value={label} maxLength={100} onChange={e=>setLabel(e.target.value)} placeholder="SlotGo"/></label>
    <label>{data?.platformBot?.configured?'Новый токен (оставьте пустым, чтобы не менять)':'Токен центрального бота'}<input type="password" autoComplete="new-password" value={secret} onChange={e=>{setSecret(e.target.value);setTest(null)}} maxLength={512} placeholder="Токен из MAX для бота SlotGo"/></label>
    <label className="switch"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> Использовать центрального бота</label>
    {test&&<p role="status">Проверен: {test.name||'MAX-бот'} · ID {test.botId}{test.username?' · @'+test.username:''}</p>}
    <div className="maxActions"><button type="button" className="border" disabled={busy||!secret.trim()} onClick={testToken}><CheckCircle2/>Проверить токен</button><button className="primary" disabled={busy||(!secret.trim()&&!data?.platformBot?.configured&&enabled)}>{busy?'Сохранение…':'Сохранить подключение'}</button></div>
   </form>
  </article>
  <article className="settingsCard maxCard">
   <div className="settingsHeading"><Bot/><div><h2>Собственные боты организаций</h2><p>Подключения, добавленные владельцами в своих кабинетах.</p></div></div>
   {!data?.organizationBots.length?<p>Пока нет подключённых ботов организаций.</p>:<div className="maxOrgList">{data.organizationBots.map(bot=><div className="maxOrgRow" key={bot.id}><div><b>{bot.label||'MAX-бот организации'}</b><small>Организация № {bot.account}{bot.username?' · @'+bot.username:''}{bot.botId?' · ID '+bot.botId:''}</small></div><label className="switch"><input type="checkbox" checked={bot.enabled} disabled={busy} onChange={e=>setOrganizationBot(bot.account,e.target.checked)}/> Активен</label><button type="button" className="danger" disabled={busy} aria-label="Удалить подключение" onClick={()=>removeOrganizationBot(bot.account)}><Trash2/></button></div>)}</div>}
  </article>
 </section>
}
