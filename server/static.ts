import express from 'express'
import type { Express } from 'express'
import fs from 'node:fs'
import path from 'node:path'
import {adminEntry} from './config'
import {publicSeoSettings} from './ceo'

function renderSeo(distPath:string,pathname:string,base=false){
  const settings=publicSeoSettings()
  const isBooking=pathname.startsWith('/book/')
  const robots=settings.indexingEnabled&&pathname!==adminEntry.path&&(!isBooking||settings.indexBookingPages)?'index,follow':'noindex,nofollow'
  const canonical=settings.siteUrl.replace(/\\/$/,'')+pathname
  const escape=(value:string)=>value.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
  const tags='<title>'+escape(settings.siteTitle)+'</title><meta name="description" content="'+escape(settings.siteDescription)+'"><meta name="robots" content="'+robots+'"><link rel="canonical" href="'+escape(canonical)+'">'
  let html=fs.readFileSync(path.join(distPath,'index.html'),'utf8')
  html=html.replace(/<title>[\\s\\S]*?<\\/title>/i,'').replace('<head>','<head>'+tags+(base?'<base href="/">':''))
  return html
}
export function serveStatic(app: Express) {
  const distPath = path.resolve(__dirname, 'public')
  if (!fs.existsSync(distPath)) {
    throw new Error(`Could not find the build directory: ${distPath}, make sure to build the client first`)
  }

  app.get('/',(_req,res)=>{res.set('Cache-Control','no-cache');res.type('html').send(renderSeo(distPath,'/'))})
  app.use(express.static(distPath))

  // Vite builds with base "./", so assets referenced by /book/:slug resolve
  // beneath /book/. Serve the same build directory at that prefix as well,
  // preserving Express' MIME type handling for CSS, JS, fonts, and images.
  app.use('/book', express.static(distPath))

  app.get('/book/:slug', (req, res) => {
    res.set('Cache-Control', 'no-store')
    res.type('html').send(renderSeo(distPath,'/book/'+encodeURIComponent(req.params.slug)))
  })

  app.get("/{*path}", (req, res) => {
    if(req.path.replace(/\\/$/,'')!==adminEntry.path){res.sendStatus(404);return}
    res.set('Cache-Control','no-store')
    res.type('html').send(renderSeo(distPath,adminEntry.path,true))
  })
}
