import express from 'express'
import type { Express } from 'express'
import fs from 'node:fs'
import path from 'node:path'
import {adminEntry} from './config'
import {publicSeoSettings} from './ceo'

export function renderSeoHtml(distPath:string,pathname:string,base=false,nonce='',noIndex=false){
  const settings=publicSeoSettings()
  const isBooking=pathname.startsWith('/book/')
  const robots=!noIndex&&settings.indexingEnabled&&pathname!==adminEntry.path&&(!isBooking||settings.indexBookingPages)?'index,follow':'noindex,nofollow'
  const origin=settings.siteUrl.endsWith('/')?settings.siteUrl.slice(0,-1):settings.siteUrl
  const canonical=origin+pathname
  const escape=(value:string)=>value.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
  const tags='<title>'+escape(settings.siteTitle)+'</title><meta name="description" content="'+escape(settings.siteDescription)+'"><meta name="robots" content="'+robots+'"><link rel="canonical" href="'+escape(canonical)+'">'
  const counterId=String(settings.metrikaCounterId||'')
  const metrikaEnabled=settings.metrikaEnabled&&!pathname.startsWith(adminEntry.path)&&/^[0-9]{1,12}$/.test(counterId)
  const metrikaHead=metrikaEnabled?'<script nonce="'+escape(nonce)+'" type="text/javascript">(function(m,e,t,r,i,k,a){m[i]=m[i]||function(){(m[i].a=m[i].a||[]).push(arguments)};m[i].l=1*new Date();for(var j=0;j<document.scripts.length;j++){if(document.scripts[j].src===r)return}k=e.createElement(t);a=e.getElementsByTagName(t)[0];k.async=1;k.src=r;a.parentNode.insertBefore(k,a)})(window,document,"script","https://mc.yandex.ru/metrika/tag.js","ym");ym('+counterId+',"init",{id:'+counterId+',webvisor:'+Boolean(settings.metrikaWebvisor)+',clickmap:'+Boolean(settings.metrikaClickmap)+',trackLinks:'+Boolean(settings.metrikaTrackLinks)+',accurateTrackBounce:'+Boolean(settings.metrikaAccurateTrackBounce)+'});</script>':''
  const metrikaBody=metrikaEnabled?'<noscript><div><img src="https://mc.yandex.ru/watch/'+counterId+'" style="position:absolute;left:-9999px" alt=""></div></noscript>':''
  let html=fs.readFileSync(path.join(distPath,'index.html'),'utf8')
  const titleStart=html.indexOf('<title>')
  const titleEnd=html.indexOf('</title>',titleStart)
  if(titleStart>=0&&titleEnd>=0)html=html.slice(0,titleStart)+html.slice(titleEnd+8)
  html=html.replace('<head>','<head>'+tags+metrikaHead+(base?'<base href="/">':''))
  return metrikaBody?html.replace('<body>','<body>'+metrikaBody):html
}
export function renderNotFoundDocument(html:string):string {
  const page = `<main class="slotgo-not-found" role="main">
    <a class="slotgo-not-found__brand" href="/" aria-label="SlotGo — главная"><img src="/favicon.svg" alt=""><span class="slotgo-not-found__brand-word">Slot<span>Go</span></span></a>
    <section class="slotgo-not-found__content">
      <p class="slotgo-not-found__code">404</p>
      <h1>Страница не найдена</h1>
      <p>Возможно, адрес указан неверно или страница была перемещена.</p>
      <a class="slotgo-not-found__home" href="/">На главную</a>
    </section>
    <footer>© SlotGo</footer>
  </main>
  <style>
    .slotgo-not-found{min-height:100vh;box-sizing:border-box;display:flex;flex-direction:column;padding:28px max(24px,calc((100vw - 1120px)/2));font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:#24233a;background:#fff}
    .slotgo-not-found__brand{display:inline-flex;align-items:center;gap:9px;width:max-content;color:#24233a;text-decoration:none;font-size:24px;font-weight:750;letter-spacing:-1px}.slotgo-not-found__brand-word{display:inline;white-space:nowrap}
    .slotgo-not-found__brand img{width:30px;height:30px}
    .slotgo-not-found__brand-word{color:#24233a}\n    .slotgo-not-found__brand-word span{color:#5948e9}
    .slotgo-not-found__content{width:min(100%,560px);margin:auto;text-align:center;padding:64px 0}
    .slotgo-not-found__code{margin:0;color:#5948e9;font-size:clamp(76px,16vw,132px);font-weight:800;line-height:1;letter-spacing:-.07em}
    .slotgo-not-found h1{margin:22px 0 12px;font-size:clamp(28px,5vw,40px);letter-spacing:-.04em}
    .slotgo-not-found__content>p:not(.slotgo-not-found__code){margin:0 auto;color:#77758a;font-size:16px;line-height:1.65}
    .slotgo-not-found__home{display:inline-flex;align-items:center;justify-content:center;margin-top:28px;padding:13px 24px;border-radius:12px;background:#5948e9;color:#fff;text-decoration:none;font-weight:650;transition:background .15s}
    .slotgo-not-found__home:hover{background:#4938d4}
    .slotgo-not-found footer{padding-top:24px;border-top:1px solid #eeedf3;text-align:center;color:#9694a5;font-size:13px}
  </style>`;
  return html.replace('<div id="root"></div>', page);
}

export function serveStatic(app: Express) {
  const distPath = path.resolve(__dirname, 'public')
  if (!fs.existsSync(distPath)) {
    throw new Error(`Could not find the build directory: ${distPath}, make sure to build the client first`)
  }

  app.get('/',(req,res)=>{res.set('Cache-Control','no-cache');res.type('html').send(renderSeoHtml(distPath,'/',false,res.locals.cspNonce||''))})
  app.use(express.static(distPath))
  app.use('/book', express.static(distPath))
  app.get('/book/:slug', (req, res) => {
    res.set('Cache-Control', 'no-store')
    res.type('html').send(renderSeoHtml(distPath,'/book/'+encodeURIComponent(req.params.slug),false,res.locals.cspNonce||''))
  })
  app.get("/{*path}", (req, res) => {
    const requestPath=req.path.endsWith('/')?req.path.slice(0,-1):req.path
    if(requestPath!=='/help'&&requestPath!=='/terms'&&requestPath!==adminEntry.path){
      res.status(404).set('Cache-Control','no-store').type('html')
        .send(renderNotFoundDocument(renderSeoHtml(distPath,requestPath,false,res.locals.cspNonce||'',true)));
      return
    }
    res.set('Cache-Control','no-store')
    res.type('html').send(renderSeoHtml(distPath,requestPath,requestPath===adminEntry.path,res.locals.cspNonce||''))
  })
}
