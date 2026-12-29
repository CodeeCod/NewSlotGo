import {useEffect,useState,type FormEvent} from 'react'
import {API_BASE} from './lib/queryClient'
type VkSettingsState={configured:boolean;enabled:boolean;groupId:string;linked:boolean;notifyCreated:boolean;notifyChanged:boolean;notifyCancelled:boolean;callbackUrl:string;confirmationCode:string;callbackSecret:string}
async function api(token:string,body?:unknown){
 const response=await fetch(API_BASE+'/api/private/vk',{method:body===undefined?'GET':'POST',headers:{...(token?{'X-Slot':token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)})
 if(!response.ok){const raw=await response.text();let message=raw;try{const value=JSON.parse(raw);message=value.error?.message||value.error||value.message||raw}catch{};throw Object.assign(new Error(message),{status:response.status})}
 return response.json()
}
export function VkSettings({token}:{token:string}){
 const [settings,setSettings]=useState<VkSettingsState|null>(null),[accessToken,setAccessToken]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState(''),[linkCode,setLinkCode]=useState(''),[unavailable,setUnavailable]=useState(false)
 useEffect(()=>{let active=true;const load=()=>api(token).then(value=>{if(active){setSettings(value);setUnavailable(false);setError('')}}).catch(e=>{if(active&&e.status===403){setUnavailable(true);setSettings(null)}else if(active)setError(e.message||'Не удалось загрузить настройки VK.')});load();const timer=window.setInterval(load,30000);window.addEventListener('focus',load);return()=>{active=false;window.clearInterval(timer);window.removeEventListener('focus',load)}},[token])
 async function run(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action()}catch(e:any){setError(e.message||'Не удалось выполнить операцию.')}finally{setBusy(false)}}
 async function save(event:FormEvent){event.preventDefault();if(!settings)return;await run(async()=>{const value=await api(token,{groupId:settings.groupId,accessToken,enabled:settings.enabled,notifyCreated:settings.notifyCreated,notifyChanged:settings.notifyChanged,notifyCancelled:settings.notifyCancelled});setSettings(value);setAccessToken('');setNotice('Настройки VK сохранены.')})}
 async function connect(){await run(async()=>{const response=await fetch(API_BASE+'/api/private/vk/link',{method:'POST',headers:{'X-Slot':token,'Content-Type':'application/json'},body:'{}'});const value=await response.json();if(!response.ok)throw new Error(value.error?.message||'Не удалось создать код привязки.');setLinkCode(value.code);setNotice('Отправьте этот код сообщению вашего сообщества VK.')})}
 async function verify(){await run(async()=>{const response=await fetch(API_BASE+'/api/private/vk/test',{method:'POST',headers:{'X-Slot':token,'Content-Type':'application/json'},body:'{}'});const value=await response.json();if(!response.ok)throw new Error(value.error?.message||'VK не подтвердил подключение.');setNotice('Сообщество VK подключено: '+(value.name||value.groupId))})}
 if(unavailable)return null
 if(!settings)return <article className="settingsCard"><h2>Уведомления через VK</h2><p>{error||'Загрузка настроек…'}</p></article>
 const callbackUrl=window.location.origin+settings.callbackUrl
 return <article className="settingsCard">
  <h2>Уведомления через VK</h2><p>Сообщения будут приходить владельцу в диалог с подключённым сообществом VK. Включите сообщения сообщества и настройте Callback API.</p>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  <form onSubmit={save}>
   <label>ID сообщества VK<input inputMode="numeric" pattern="[0-9]+" value={settings.groupId} onChange={e=>setSettings({...settings,groupId:e.target.value})} placeholder="Например, 123456789" required/></label>
   <label>Ключ доступа сообщества<input type="password" autoComplete="new-password" value={accessToken} onChange={e=>setAccessToken(e.target.value)} placeholder={settings.configured?'Оставьте пустым, чтобы не менять ключ':'Вставьте ключ доступа сообщества'} maxLength={4096}/></label>
   <label><input type="checkbox" checked={settings.enabled} onChange={e=>setSettings({...settings,enabled:e.target.checked})}/> Включить уведомления VK</label>
   <label><input type="checkbox" checked={settings.notifyCreated} onChange={e=>setSettings({...settings,notifyCreated:e.target.checked})}/> Новые записи</label>
   <label><input type="checkbox" checked={settings.notifyChanged} onChange={e=>setSettings({...settings,notifyChanged:e.target.checked})}/> Переносы и изменения записей</label>
   <label><input type="checkbox" checked={settings.notifyCancelled} onChange={e=>setSettings({...settings,notifyCancelled:e.target.checked})}/> Отмены записей</label>
   <div className="row" style={{gap:8,flexWrap:'wrap'}}><button className="primary" disabled={busy}>{busy?'Сохранение…':'Сохранить настройки'}</button><button type="button" className="border" disabled={busy||!settings.configured} onClick={verify}>Проверить подключение</button></div>
  </form>
  {settings.configured&&<div className="divider"><h3>Настройка Callback API в VK</h3><p>Укажите адрес сервера и параметры ниже в настройках Callback API вашего сообщества. Включите событие «Входящее сообщение» (message_new).</p><label>Адрес Callback API<input readOnly value={callbackUrl}/></label><label>Строка подтверждения<input readOnly value={settings.confirmationCode}/></label><label>Секретный ключ<input readOnly value={settings.callbackSecret}/></label><button type="button" className="border" disabled={busy} onClick={connect}>Создать код привязки владельца</button>{linkCode&&<p role="status">Отправьте в сообщения сообщества: <strong>{linkCode}</strong>. Код действует 15 минут.</p>}<p>{settings.linked?'Аккаунт VK владельца привязан.':'Аккаунт владельца ещё не привязан.'}</p></div>}
  <small>Ключ доступа хранится на сервере в зашифрованном виде и не возвращается в браузер. Без привязки аккаунта VK уведомления не отправляются.</small>
 </article>
}
