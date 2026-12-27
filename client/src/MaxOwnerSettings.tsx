import {useEffect,useState,type FormEvent} from 'react'
import {API_BASE} from './lib/queryClient'
async function api(path:string,token:string,body?:unknown){
 const response=await fetch(API_BASE+'/api/'+path,{method:body?'POST':'GET',headers:{...(body?{'Content-Type':'application/json'}:{}),...(token?{'X-Slot':token}:{})},body:JSON.stringify(body)})
 if(!response.ok){const raw=await response.text();let message=raw;try{const value=JSON.parse(raw);message=value.error||value.message||raw}catch{};throw Object.assign(new Error(message),{status:response.status})}
 return response.json()
}
import {Bot,CheckCircle2,AlertCircle,Power,Trash2} from 'lucide-react'
type BotInfo={configured:boolean,enabled:boolean,label:string,botId:string,username:string}
export function MaxOwnerSettings({token}:{token:string}){
 const [moduleEnabled,setModuleEnabled]=useState<boolean|null>(null),[bot,setBot]=useState<BotInfo|null>(null)
 const [secret,setSecret]=useState(''),[label,setLabel]=useState(''),[enabled,setEnabled]=useState(true)
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState(''),[checked,setChecked]=useState<{botId:string,username:string,name:string}|null>(null)
 async function reload(){const value=await api('private/max',token);setModuleEnabled(value.moduleEnabled);setBot(value.bot);setEnabled(value.bot?!!value.bot.enabled:true);setLabel(value.bot?.label||'')}
 useEffect(()=>{let active=true;api('private/max',token).then(value=>{if(!active)return;setModuleEnabled(value.moduleEnabled);setBot(value.bot);setEnabled(value.bot?!!value.bot.enabled:true);setLabel(value.bot?.label||'')}).catch(e=>{if(active)setError(e.message||'Не удалось загрузить настройки MAX.')});return()=>{active=false}},[token])
 async function action(fn:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await fn()}catch(e:any){setError(e.message||'Не удалось выполнить операцию.')}finally{setBusy(false)}}
 async function testToken(){if(!secret.trim()){setError('Введите токен вашего MAX-бота.');return}await action(async()=>{const value=await api('private/max/test',token,{token:secret.trim()});setChecked(value);setNotice('MAX подтвердил подключение бота.')})}
 async function save(e:FormEvent){e.preventDefault();await action(async()=>{await api('private/max',token,{enabled,token:secret.trim(),label});setSecret('');setChecked(null);await reload();setNotice('Настройки MAX сохранены.')})}
 async function remove(){if(!window.confirm('Удалить токен и отключить собственного MAX-бота организации?'))return;await action(async()=>{await api('private/max/remove',token,{});await reload();setSecret('');setNotice('Подключение MAX удалено.')})}
 return <article className="settingsCard maxOwnerCard">
  <div className="settingsHeading"><Bot/><div><h2>Уведомления через MAX</h2><p>Подключите собственного бота организации. Он будет использоваться независимо от Telegram, GreenSMS и Email.</p></div></div>
  {moduleEnabled===false&&<p role="status" className="maxWarning"><AlertCircle/> Модуль MAX временно отключён суперадминистратором. Подключение можно сохранить, но отправка пока недоступна.</p>}
  {error&&<p role="alert" className="maxError">{error}</p>}{notice&&<p role="status" className="maxNotice">{notice}</p>}
  {bot?.configured&&<div className="maxStatus"><CheckCircle2/> Бот подключён{bot.username?' · @'+bot.username:''}{bot.botId?' · ID '+bot.botId:''}</div>}
  <form onSubmit={save}>
   <label>Название подключения<input value={label} onChange={e=>setLabel(e.target.value)} maxLength={100} placeholder="Например, Бот салона"/></label>
   <label>{bot?.configured?'Новый токен (оставьте пустым, чтобы не менять)':'Токен собственного бота MAX'}<input type="password" autoComplete="new-password" value={secret} onChange={e=>{setSecret(e.target.value);setChecked(null)}} maxLength={512} placeholder="Вставьте токен, полученный при создании бота"/></label>
   <label className="switch"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> Использовать собственного бота организации</label>
   {checked&&<p role="status">Проверен: {checked.name||'MAX-бот'} · ID {checked.botId}{checked.username?' · @'+checked.username:''}</p>}
   <div className="maxActions"><button type="button" className="border" disabled={busy||!secret.trim()} onClick={testToken}><CheckCircle2/>Проверить токен</button><button className="primary" disabled={busy||(!secret.trim()&&!bot?.configured&&enabled)}>{busy?'Сохранение…':'Сохранить'}</button>{bot?.configured&&<button type="button" className="danger" disabled={busy} onClick={remove}><Trash2/>Удалить</button>}</div>
  </form>
  <small className="maxFootnote">Токен передаётся только серверу и хранится зашифрованным. Сейчас доступны подключение и проверка; приём событий и отправка уведомлений будут включены на следующих этапах.</small>
 </article>
}
