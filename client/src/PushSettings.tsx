import {useEffect,useState} from 'react'
import {API_BASE} from './lib/queryClient'
type Props={token:string}
function keyBytes(v:string){const s=v.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-v.length%4)%4),raw=atob(s),a=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)a[i]=raw.charCodeAt(i);return a}
function keyText(v:ArrayBuffer|null){return v?Array.from(new Uint8Array(v),b=>b.toString(16).padStart(2,'0')).join(''):''}
export function isPushApplicationServerKeyCurrent(subscriptionKey:ArrayBuffer|null,publicKey:string){return !!subscriptionKey&&keyText(subscriptionKey)===keyText(keyBytes(publicKey).buffer)}
async function call(path:string,token:string,method='GET',body?:unknown){const r=await fetch(API_BASE+'/api/'+path,{method,headers:{'X-Slot':token,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});if(!r.ok){const raw=await r.text();let message=raw;try{message=JSON.parse(raw).message||raw}catch{}throw Error(message||'Не удалось выполнить операцию.')}return r.json()}
export function PushSettings({token}:Props){
 const [supported,S]=useState(false),[enabled,E]=useState(false),[busy,B]=useState(false),[error,F]=useState(''),[notice,N]=useState(''),[permission,P]=useState<NotificationPermission>('default')
 useEffect(()=>{let live=true;const ok='serviceWorker'in navigator&&'PushManager'in window&&'Notification'in window;S(ok);if(!ok)return;P(Notification.permission);call('push/subscription',token).then(r=>{if(live)E(r.subscriptions.length>0)}).catch(e=>{if(live)F(e.message)});return()=>{live=false}},[token])
 async function currentSubscription(){
  if(!window.isSecureContext)throw Error('Для Push нужен защищённый HTTPS-сайт.')
  const reg=await navigator.serviceWorker.register('/sw.js',{scope:'/'})
  await reg.update()
  await navigator.serviceWorker.ready
  const cfg=await call('push/key',token)
  if(!cfg.enabled||!cfg.publicKey)throw Error('Push ещё не настроен на сервере. Обратитесь к администратору.')
  let sub=await reg.pushManager.getSubscription()
  if(sub&&!isPushApplicationServerKeyCurrent(sub.options.applicationServerKey,cfg.publicKey)){
   await call('push/subscription',token,'DELETE',{endpoint:sub.endpoint})
   await sub.unsubscribe()
   sub=null
  }
  if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(cfg.publicKey)})
  await call('push/subscription',token,'POST',{subscription:sub.toJSON()})
  return sub
 }
 async function enable(){B(true);F('');N('');try{const p=Notification.permission==='granted'?'granted':await Notification.requestPermission();P(p);if(p!=='granted')throw Error(p==='denied'?'Уведомления заблокированы браузером. Разрешите их в настройках сайта и попробуйте снова.':'Вы не разрешили уведомления. Нажмите кнопку ещё раз и выберите «Разрешить».');await currentSubscription();E(true);N('Уведомления разрешены и включены на этом устройстве.')}catch(e){F(e instanceof Error?e.message:'Не удалось включить уведомления.')}finally{B(false)}}
 async function testPush(){B(true);F('');N('');try{if(Notification.permission!=='granted')throw Error('Браузер не разрешил показывать уведомления. Разрешите уведомления для SlotGo и повторите попытку.');const sub=await currentSubscription();const result=await call('push/test',token,'POST',{endpoint:sub.endpoint});if(!result.sent)throw Error(result.message||'Push-провайдер не подтвердил отправку.');E(true);N('Тестовое уведомление отправлено на это устройство. Если оно не появилось, проверьте системные уведомления браузера.')}catch(e){F(e instanceof Error?e.message:'Не удалось отправить тестовое уведомление.')}finally{B(false)}}
 async function disable(){B(true);F('');N('');try{const reg=await navigator.serviceWorker.ready,sub=await reg.pushManager.getSubscription();if(sub){await call('push/subscription',token,'DELETE',{endpoint:sub.endpoint});await sub.unsubscribe()}E(false)}catch(e){F(e instanceof Error?e.message:'Не удалось отключить уведомления.')}finally{B(false)}}
 if(!supported)return <div className="settingsCard"><b>Push-уведомления</b><p>Браузер не поддерживает Web Push. На iPhone установите SlotGo на экран «Домой» и используйте поддерживаемую версию iOS.</p></div>
 return <div className="settingsCard"><div className="settingsHeading"><div><h2>Уведомления о новых записях</h2><p>Получайте push-уведомления в браузере и установленном PWA, даже когда вкладка закрыта.</p></div></div><p>{enabled?'Уведомления включены на этом устройстве.':permission==='denied'?'Разрешение заблокировано. Измените разрешения для сайта в настройках браузера, затем обновите страницу.':'Уведомления отключены на этом устройстве.'}</p>{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}<button type="button" className={enabled?'border':'primary'} disabled={busy} onClick={enabled?disable:enable}>{busy?'Подождите…':enabled?'Отключить на этом устройстве':permission==='granted'?'Включить уведомления':'Разрешить и включить уведомления'}</button>{enabled&&<button type="button" className="border" disabled={busy} onClick={testPush}>{busy?'Отправляем тест…':'Отправить тестовое уведомление'}</button>}</div>
}
