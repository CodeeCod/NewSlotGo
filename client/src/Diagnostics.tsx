import {useEffect,useState} from 'react'
import {Activity,Plus,RefreshCw,Trash2,Globe,Clock3,ShieldCheck,AlertTriangle,Wifi} from 'lucide-react'
import {request} from './Owner'

type Target={id:number,name:string,url:string,created:number}
type TraceHop={hop:number,address:string|null,latencyMs:number|null}\ntype Result=Target&{traceStatus:'complete'|'partial'|'unavailable'|null,traceHops:TraceHop[]|string,traceError:string|null,status:'online'|'degraded'|'offline',httpStatus:number|null,latencyMs:number,dnsMs:number|null,tlsValidTo:string|null,pingStatus:'online'|'no_response'|'unavailable'|null,pingMs:number|null,pingError:string|null,error:string|null,stamp:number}
const label=(s:string)=>s==='online'?'Доступен':s==='degraded'?'Ответ с ошибкой':'Недоступен'
const stamp=(n:number)=>new Date(n).toLocaleString('ru-RU')
export function DiagnosticsPanel({token}:{token:string}){
 const [targets,T]=useState<Target[]>([]),[history,H]=useState<any[]>([]),[results,R]=useState<Result[]>([])
 const [name,N]=useState(''),[url,U]=useState(''),[busy,B]=useState(false),[error,E]=useState(''),[notice,Q]=useState(''),[last,L]=useState(0)
 async function load(){const [targets,history]=await Promise.all([request('admin/diagnostics/targets',token),request('admin/diagnostics/history',token)]);T(targets);H(history)}
 useEffect(()=>{load().catch(e=>E(e.message||'Не удалось загрузить диагностику.'))},[])
 async function run(id?:number){
  B(true);E('');Q('')
  try{const response=await request('admin/diagnostics/run',token,id?{id}:{});R(response.results);L(response.checkedAt);await load();Q('Проверка завершена.')}
  catch(e:any){E(e.message||'Не удалось выполнить проверку.')}
  finally{B(false)}
 }
 async function add(e:any){e.preventDefault();B(true);E('');Q('');try{await request('admin/diagnostics/targets',token,{name,url});N('');U('');await load();Q('Адрес добавлен.')}catch(e:any){E(e.message||'Не удалось добавить адрес.')}finally{B(false)}}
 async function remove(id:number){B(true);E('');try{await request('admin/diagnostics/targets/remove',token,{id});T(v=>v.filter(x=>x.id!==id));R(v=>v.filter(x=>x.id!==id))}catch(e:any){E(e.message||'Не удалось удалить адрес.')}finally{B(false)}}
 const shown=targets.map(t=>results.find(r=>r.id===t.id)||({...t,status:'offline' as const,httpStatus:null,latencyMs:0,dnsMs:null,tlsValidTo:null,pingStatus:null,pingMs:null,pingError:null,traceStatus:null,traceHops:[],traceError:null,error:'Проверка ещё не запускалась',stamp:0}))
 const healthy=results.filter(x=>x.status==='online').length
 return <div className="networkDiagnostics">
  <div className="diagnosticsIntro"><div><h2><Activity/>Состояние сети и внешних сервисов</h2><p>Проверки выполняются с сервера SlotGo. Проблема в этом разделе означает, что именно серверу может быть недоступен внешний ресурс.</p></div><button className="primary" disabled={busy||!targets.length} onClick={()=>run()}><RefreshCw/>{busy?'Проверяем…':'Запустить диагностику'}</button></div>
  {results.length>0&&<div className="adminStats"><div><small>Проверено адресов</small><b>{results.length}</b></div><div><small>Доступны</small><b>{healthy}</b></div><div><small>Есть проблемы</small><b>{results.length-healthy}</b></div></div>}
  {last>0&&<p className="diagnosticsLast">Последняя проверка: {stamp(last)}</p>}
  {error&&<p role="alert" className="diagnosticsError">{error}</p>}{notice&&<p role="status">{notice}</p>}
  <section className="diagnosticsTargets"><div className="row"><h2><Wifi/>Мониторинг сайтов и сервисов</h2><small>{targets.length} адресов</small></div>
   {shown.map(item=><article key={item.id} className="diagnosticItem"><div className="diagnosticStatus"><span className={'diagnosticDot '+(item.status||'')}/><div><b>{item.name}</b><small>{item.url}</small></div></div>
    <div className="diagnosticMetrics"><span><b>{item.httpStatus??'—'}</b><small>HTTP</small></span><span><b>{item.latencyMs?item.latencyMs+' мс':'—'}</b><small>Ответ</small></span><span><b>{item.dnsMs===null?'—':item.dnsMs+' мс'}</b><small>DNS</small></span><span><b>{item.pingMs===null?'—':item.pingMs+' мс'}</b><small>PING</small></span></div>
    <div className="diagnosticOutcome"><b className={item.status==='online'?'good':item.status==='degraded'?'warn':'stopped'}>{item.stamp?label(item.status):'Не проверялся'}</b>{item.traceError&&<small>Traceroute: {item.traceError}</small>}{Array.isArray(item.traceHops)&&item.traceHops.length>0&&<small>Маршрут: {item.traceHops.map((hop:TraceHop)=>`${hop.hop}. ${hop.address||'*'}${hop.latencyMs===null?'':' · '+hop.latencyMs+' мс'}`).join(' → ')}</small>}{item.pingError&&<small>PING: {item.pingStatus==='online'?'Ответ получен':item.pingStatus==='unavailable'?'Недоступен':'Нет ответа'} — {item.pingError}</small>}{item.error&&<small>{item.error}</small>}{item.tlsValidTo&&<small>SSL до: {item.tlsValidTo}</small>}</div>
    <div className="diagnosticActions"><button className="border" disabled={busy} onClick={()=>run(item.id)} title="Проверить адрес"><RefreshCw/></button><button className="border" disabled={busy} onClick={()=>remove(item.id)} title="Удалить адрес"><Trash2/></button></div>
   </article>)}
   {!targets.length&&<p>Добавьте первый адрес для мониторинга.</p>}
  </section>
  <section className="diagnosticsAdd"><h2><Plus/>Добавить сайт или сервис</h2><form onSubmit={add}><label>Название<input value={name} onChange={e=>N(e.target.value)} required maxLength={80} placeholder="Например, API платёжного сервиса"/></label><label>URL для проверки<input type="url" value={url} onChange={e=>U(e.target.value)} required maxLength={2048} placeholder="https://example.com/health"/></label><button className="primary" disabled={busy||!name.trim()||!url.trim()}><Plus/>Добавить</button></form><small>Разрешены публичные HTTP/HTTPS-адреса. Локальные сети и служебные IP-адреса блокируются для защиты сервера.</small></section>
  <section className="diagnosticsHistory"><h2><Clock3/>История проверок</h2>{history.length?<div className="tableWrap"><table><thead><tr><th>Время</th><th>Сервис</th><th>Результат</th><th>HTTP</th><th>Ответ</th><th>PING</th><th>Traceroute</th><th>Ошибка</th></tr></thead><tbody>{history.map(row=><tr key={row.id}><td>{stamp(row.stamp)}</td><td>{row.name}</td><td>{label(row.status)}</td><td>{row.httpStatus??'—'}</td><td>{row.latencyMs} мс</td><td>{row.pingStatus==='online'?`Ответ${row.pingMs===null?'':' · '+row.pingMs+' мс'}`:row.pingStatus==='unavailable'?'Недоступен':'Нет ответа'}</td><td>{row.traceStatus==='unavailable'?'Недоступен':row.traceStatus==='partial'?'Частично':row.traceStatus==='complete'?'Узлов: '+(Array.isArray(row.traceHops)?row.traceHops.length:JSON.parse(row.traceHops||'[]').length):'—'}</td><td>{[row.error,row.pingError,row.traceError].filter(Boolean).join(' · ')||'—'}</td></tr>)}</tbody></table></div>:<p>История появится после первого запуска диагностики.</p>}</section>
  <p className="diagnosticsNote"><ShieldCheck/>Проверки не отправляют авторизационные данные сторонним сервисам. Перенаправления не выполняются, история хранит последние 500 результатов.</p>
 </div>
}
