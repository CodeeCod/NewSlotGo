import {useEffect,useState,type FormEvent} from 'react'
import {CreditCard,ExternalLink,RefreshCw} from 'lucide-react'
import {API_BASE} from './lib/queryClient'

type Props={token:string}
export function YooKassaTopup({token}:Props){
 const [enabled,E]=useState(false),[amount,A]=useState('500'),[payments,P]=useState<any[]>([]),[busy,B]=useState(false),[error,X]=useState(''),[notice,N]=useState('')
 async function api(path:string,body?:unknown){const r=await fetch(API_BASE+'/api/'+path,{method:body?'POST':'GET',headers:{...(body?{'Content-Type':'application/json'}:{}),'X-Slot':token},body:body?JSON.stringify(body):undefined});if(!r.ok){const raw=await r.text();let detail:any;try{detail=JSON.parse(raw)}catch{}throw new Error(detail?.error||detail?.message||raw||'Ошибка запроса')}return r.json()}
 async function load(){const [cfg,history]=await Promise.all([api('private/yookassa/status'),api('private/yookassa/payments')]);E(!!cfg.enabled&&!!cfg.configured);P(history.payments||[])}
 useEffect(()=>{let active=true;Promise.all([api('private/yookassa/status'),api('private/yookassa/payments')]).then(([cfg,history])=>{if(active){E(!!cfg.enabled&&!!cfg.configured);P(history.payments||[])}}).catch(()=>{});return()=>{active=false}},[token])
 async function pay(event:FormEvent){event.preventDefault();B(true);X('');N('');try{const result=await api('private/yookassa/payments',{amount:Number(amount)});if(!result.confirmationUrl)throw new Error('Ссылка на оплату не получена.');window.location.assign(result.confirmationUrl)}catch(e:any){X(e.message||'Не удалось создать платёж.');try{await load()}catch{}}finally{B(false)}}
 if(!enabled)return null
 return <div className="divider yookassaTopup"><small>ПОПОЛНЕНИЕ ЧЕРЕЗ YOOKASSA</small><form onSubmit={pay}><label>Сумма, ₽<input type="number" min="1" max="1000000" step="0.01" required value={amount} onChange={e=>A(e.target.value)}/></label><button className="primary wide" disabled={busy||!Number.isFinite(Number(amount))||Number(amount)<1}><CreditCard/>{busy?'Создаём платёж…':'Пополнить баланс'}</button></form>{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}<details><summary>Платежи YooKassa{payments.length?' · '+payments.length:''}</summary><button type="button" className="link" onClick={()=>{B(true);load().catch(e=>X(e.message)).finally(()=>B(false))}}><RefreshCw/>Обновить</button>{payments.length?payments.slice(0,5).map(p=><p key={p.id}>{new Date(p.createdAt).toLocaleDateString('ru-RU')} · {(p.amountKop/100).toLocaleString('ru-RU',{minimumFractionDigits:2})} ₽ · {p.status}{p.status==='pending'&&p.confirmationUrl&&<a href={p.confirmationUrl} target="_blank" rel="noreferrer"><ExternalLink/>Оплатить</a>}</p>):<p>Платежей пока нет.</p>}</details></div>
}
