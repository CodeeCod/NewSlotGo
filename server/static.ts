import express from 'express'
import type { Express } from 'express'
import fs from 'node:fs'
import path from 'node:path'
import {adminEntry} from './config'
import {publicSeoSettings} from './ceo'

export function renderSeoHtml(distPath:string,pathname:string,nonce:string,base=false){
  const settings=publicSeoSettings()
  const isBooking=pathname.startsWith('/book/')
  const robots=settings.indexingEnabled&&pathname!==adminEntry.path&&(!isBooking||settings.indexBookingPages)?'index,follow':'noindex,nofollow'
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
export function serveStatic(app: Express) {
  const distPath = path.resolve(__dirname, 'public')
  if (!fs.existsSync(distPath)) {
    throw new Error(`Could not find the build directory: ${distPath}, make sure to build the client first`)
  }

  app.get('/',(_req,res)=>{res.set('Cache-Control','no-cache');res.type('html').send(renderSeoHtml(distPath,'/',res.locals.cspNonce))})
  app.use(express.static(distPath))

  // Vite builds with base "./", so assets referenced by /book/:slug resolve
  // beneath /book/. Serve the same build directory at that prefix as well,
  // preserving Express' MIME type handling for CSS, JS, fonts, and images.
  app.use('/book', express.static(distPath))

  app.get('/book/:slug', (req, res) => {
    res.set('Cache-Control', 'no-store')
    res.type('html').send(renderSeoHtml(distPath,'/book/'+encodeURIComponent(req.params.slug),res.locals.cspNonce))
  })

  app.get("/{*path}", (req, res) => {
    const requestPath=req.path.endsWith('/')?req.path.slice(0,-1):req.path
    if(requestPath!==adminEntry.path){res.sendStatus(404);return}
    res.set('Cache-Control','no-store')
    res.type('html').send(renderSeoHtml(distPath,adminEntry.path,res.locals.cspNonce,true))
  })
}
