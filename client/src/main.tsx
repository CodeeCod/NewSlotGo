import { createRoot } from "react-dom/client";

// Register the PWA worker only in secure production contexts.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((error) => {
      console.warn("SlotGo service worker registration failed", error);
    });
  });
}
import App from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import "./index.css";
import "./owner.css";
import "./booking.css";
import {Booking} from './Booking'
import {request} from './Owner'
import './admin.css'
import {loadSite,site} from './Site'
import {Help} from './Help'
import {Terms} from './Terms'


const legacySlug=new URLSearchParams(location.search).get('book')
const routeSlug=location.pathname.match(/^\/book\/([^/]+)\/?$/)?.[1]
const bookingSlug=routeSlug?decodeURIComponent(routeSlug):legacySlug
const root=createRoot(document.getElementById('root')!)
const preview=document.querySelector<HTMLMetaElement>('meta[name="slotgo-entry"]')?.content
const path=preview||((location.pathname.endsWith('/index.html')||location.pathname.endsWith('/')&&location.pathname.includes('/proxy/'))?'/':location.pathname)
function calendar(){
 document.title=site.name+' · Онлайн-запись для бизнеса'
 root.render(<ErrorBoundary><App/></ErrorBoundary>)
}
function start(){
 loadSite().then(async()=>{
 if(path==='/help'||path==='/help/'){document.title=site.name+' · Руководство пользователя';root.render(<ErrorBoundary><Help/></ErrorBoundary>)}else if(path==='/terms'||path==='/terms/'){document.title=site.name+' · Пользовательское соглашение';root.render(<ErrorBoundary><Terms/></ErrorBoundary>)}else if(path!=='/'&&!routeSlug){
 const entry=location.origin+path
 const status=await request('platform/status','',{entry})
 const {Admin}=await import('./Admin')
 document.title=site.name+' · Суперадминистратор'
 root.render(<ErrorBoundary><Admin entry={entry} initialReady={status.ready} back={()=>preview?calendar():location.assign('/')}/></ErrorBoundary>)
 }else if(bookingSlug!==null){
 document.title=site.name+' · Онлайн-запись'
 root.render(<ErrorBoundary><Booking slug={bookingSlug}/></ErrorBoundary>)
 }else calendar()
 }).catch(e=>root.render(e.status===404?<p>Страница не найдена.</p>:<button className="wide" onClick={start}>Не удалось загрузить параметры сайта. Повторить</button>))
}
start()
