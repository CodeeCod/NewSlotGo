import {useEffect,useState} from 'react'
import {Phone,UsersRound} from 'lucide-react'
import {API_BASE} from './lib/queryClient'

async function api<T>(path:string,token:string,body?:unknown,method?:'GET'|'POST'|'PUT'):Promise<T>{
 const response=await fetch(API_BASE+'/api/private/'+path,{method:method||(body?'PUT':'GET'),headers:{...(body?{'Content-Type':'application/json'}:{}),'X-Slot':token},body:body?JSON.stringify(body):undefined})
 if(!response.ok)throw new Error(await response.text()||'Не удалось выполнить операцию.')
 return response.json()
}
type ImportPreview={total:number,new:number,duplicates:number,invalid:number,rows:Array<{row:number,name:string,phone:string,status:string,reason?:string}>}
type ImportResult={imported:number,updated:number,skipped:number,invalid:number}
export function ClientSettings({token}:{token:string}){
 const [smsVerificationEnabled,setSmsVerificationEnabled]=useState(false),[settingsBusy,setSettingsBusy]=useState(false)
 const [smsProviders,setSmsProviders]=useState<any>({providers:[],providerId:'greensms',override:null}),[providerOverride,setProviderOverride]=useState('')
 const [transferFile,setTransferFile]=useState<File|null>(null),[transferPreview,setTransferPreview]=useState<ImportPreview|null>(null),[transferResult,setTransferResult]=useState<ImportResult|null>(null),[duplicatePolicy,setDuplicatePolicy]=useState<'skip'|'update_name'>('skip')
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
 useEffect(()=>{let active=true;Promise.all([api<{smsVerificationEnabled:boolean}>('clients/settings',token),api<any>('sms/provider',token)]).then(([settings,providers])=>{if(!active)return;setSmsVerificationEnabled(settings.smsVerificationEnabled);setSmsProviders(providers);setProviderOverride(providers.override||'')}).catch((e:any)=>{if(active)setError(e.message)});return()=>{active=false}},[token])
 async function saveSmsVerification(next:boolean){setSettingsBusy(true);setError('');setNotice('');try{await api('clients/settings',token,{smsVerificationEnabled:next});setSmsVerificationEnabled(next);setNotice('Настройка подтверждения телефона сохранена.')}catch(e:any){setError(e.message)}finally{setSettingsBusy(false)}}
 async function saveSmsProvider(){setSettingsBusy(true);setError('');setNotice('');try{const result=await api<any>('sms/provider',token,{providerId:providerOverride||null});setSmsProviders((old:any)=>({...old,...result}));setProviderOverride(result.override||'');setNotice('SMS-провайдер сохранён.')}catch(e:any){setError(e.message)}finally{setSettingsBusy(false)}}
 async function transferPayload(){if(!transferFile)throw new Error('Выберите файл CSV или XLSX.');if(transferFile.size>3*1024*1024)throw new Error('Размер файла не должен превышать 3 МБ.');const format=transferFile.name.toLowerCase().endsWith('.xlsx')?'xlsx':'csv';if(format==='csv')return {format,content:await transferFile.text()};const bytes=new Uint8Array(await transferFile.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...Array.from(bytes.subarray(i,i+0x8000)));return {format,content:btoa(binary)}}
 async function previewImport(){setBusy(true);setError('');setNotice('');setTransferResult(null);try{const payload=await transferPayload();setTransferPreview(await api<ImportPreview>('clients/import/preview',token,payload,'POST'))}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function commitImport(){if(!transferPreview)return;setBusy(true);setError('');setNotice('');try{const payload=await transferPayload();const result=await api<ImportResult>('clients/import/commit',token,{...payload,confirm:true,duplicatePolicy},'POST');setTransferResult(result);setTransferPreview(null);setTransferFile(null);setNotice('Импорт клиентской базы завершён.')}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 async function exportClients(format:'csv'|'xlsx'){setBusy(true);setError('');setNotice('');try{const response=await fetch(API_BASE+'/api/private/clients/export?format='+format,{headers:{'X-Slot':token}});if(!response.ok)throw new Error(await response.text()||'Не удалось экспортировать клиентов.');const blob=await response.blob(),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='slotgo-clients.'+format;document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);setNotice('Экспорт клиентской базы подготовлен.')}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 return <div className="ownerSettings">
  <article className="settingsCard">
   <div className="settingsHeading"><Phone/><div><h2>Подтверждение телефона при записи</h2><p>Если включить, клиент должен подтвердить номер одноразовым SMS-кодом до создания записи. По умолчанию настройка выключена.</p></div></div>
   <label><input type="checkbox" checked={smsVerificationEnabled} disabled={settingsBusy} onChange={event=>saveSmsVerification(event.target.checked)}/> Требовать SMS-подтверждение телефона</label>
   <small>Для отправки используется выбранный SMS-провайдер. OTP отправляется только по SMS, без Viber и WhatsApp.</small>
   <label>SMS-провайдер для этой организации<select value={providerOverride} disabled={settingsBusy} onChange={event=>setProviderOverride(event.target.value)}>
    <option value="">Платформенный по умолчанию ({smsProviders.providerId})</option>
    {(smsProviders.providers||[]).map((provider:any)=><option key={provider.id} value={provider.id}>{provider.name}</option>)}
   </select></label>
   <button type="button" className="border" disabled={settingsBusy} onClick={saveSmsProvider}>Сохранить SMS-провайдера</button>
  </article>
  <article className="settingsCard">
   <div className="settingsHeading"><UsersRound/><div><h2>Импорт и экспорт клиентской базы</h2><p>Управляйте переносом клиентских данных в CSV или XLSX. Email клиента не требуется.</p></div></div>
   <div className="row" style={{gap:8,flexWrap:'wrap'}}>
    <button type="button" className="border" disabled={busy} onClick={()=>exportClients('csv')}>Экспорт CSV</button>
    <button type="button" className="border" disabled={busy} onClick={()=>exportClients('xlsx')}>Экспорт XLSX</button>
    <label>Файл для импорта<input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={e=>{setTransferFile(e.target.files?.[0]||null);setTransferPreview(null);setTransferResult(null);setNotice('')}}/></label>
    <button type="button" className="border" disabled={busy||!transferFile} onClick={previewImport}>Проверить файл</button>
   </div>
   {transferPreview&&<div className="settingsCard">
    <b>Предварительный просмотр</b>
    <p>Всего строк: {transferPreview.total} · Новых: {transferPreview.new} · Дубликатов: {transferPreview.duplicates} · Ошибок: {transferPreview.invalid}</p>
    <label>Что делать с дубликатами<select value={duplicatePolicy} onChange={e=>setDuplicatePolicy(e.target.value as 'skip'|'update_name')}><option value="skip">Пропустить, не менять существующие карточки</option><option value="update_name">Обновить только имя существующего клиента</option></select></label>
    <div>{transferPreview.rows.slice(0,10).map(row=><p key={row.row}><b>Строка {row.row} · {row.status==='new'?'Новая':row.status==='duplicate'?'Дубликат':'Ошибка'}</b> — {row.name} {row.phone} {row.reason||''}</p>)}</div>
    <button type="button" className="primary" disabled={busy||transferPreview.new+transferPreview.duplicates===0} onClick={commitImport}>Подтвердить импорт</button>
   </div>}
   {transferResult&&<p>Импорт завершён: добавлено {transferResult.imported}, обновлено имён {transferResult.updated}, пропущено {transferResult.skipped}, ошибок {transferResult.invalid}.</p>}
  </article>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </div>
}
