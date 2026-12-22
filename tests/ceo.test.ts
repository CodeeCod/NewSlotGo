import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import express from 'express'
import {createServer} from 'node:http'

const directory=await mkdtemp(join(tmpdir(),'slotgo-ceo-test-'))
process.env.SLOTGO_DB=join(directory,'ceo.sqlite')
process.env.SLOTGO_KEY_FILE=join(directory,'.key')
process.env.SUPERADMIN_LOGIN='ceo-test@example.test'
process.env.SUPERADMIN_PASSWORD='CEO-integration-password-2026'
process.env.NODE_ENV='test'
const originalFetch=globalThis.fetch
const {registerRoutes}=await import('../server/routes')
const {sql}=await import('../server/storage')
const app=express();app.use(express.json())
const server=createServer(app);await registerRoutes(server,app)
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
const address=server.address();assert.ok(address&&typeof address!=='string')
const base='http://127.0.0.1:'+address.port
async function api(path:string,body?:unknown,auth=''){
 return originalFetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(auth?{'X-Slot':auth}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})})
}
let auth=''
test('CEO endpoints are protected by the superadministrator session',async()=>{
 assert.equal((await api('/api/admin/ceo')).status,401)
 const login=await api('/api/platform/access',{email:'ceo-test@example.test',password:'CEO-integration-password-2026',entry:'http://127.0.0.1/control.html'})
 assert.equal(login.status,200);auth=(await login.json() as any).token
 const response=await api('/api/admin/ceo',undefined,auth);assert.equal(response.status,200)
 const data=await response.json() as any;assert.equal(data.webmaster.connected,false);assert.equal(data.stats.organizations,0);assert.equal(JSON.stringify(data).includes('y0_'),false)
})
test('SEO settings validate HTTPS and publish robots and sitemap',async()=>{
 const invalid=await api('/api/admin/ceo/settings',{siteUrl:'http://slotgo.example',siteTitle:'SlotGo Platform',siteDescription:'SEO',indexingEnabled:true,indexBookingPages:true,sitemapEnabled:true},auth)
 assert.equal(invalid.status,400)
 const saved=await api('/api/admin/ceo/settings',{siteUrl:'https://slotgo.example',siteTitle:'SlotGo Platform',siteDescription:'Платформа онлайн-записи',indexingEnabled:false,indexBookingPages:true,sitemapEnabled:true},auth)
 assert.equal(saved.status,200)
 const robots=await (await api('/robots.txt')).text();assert.match(robots,/Disallow: \/\n/);assert.match(robots,/Sitemap: https:\/\/slotgo\.example\/sitemap\.xml/)
 assert.match(await (await api('/sitemap.xml')).text(),/<urlset/)
})
test('Yandex Webmaster validates OAuth, encrypts credentials and loads site metrics',async()=>{
 globalThis.fetch=async(input:any,init?:any)=>{
  const url=String(input)
  if(!url.startsWith('https://api.webmaster.yandex.net/v4/'))return originalFetch(input,init)
  assert.equal(init?.headers?.Authorization,'OAuth y0_test_webmaster_token_123456789')
  if(url.endsWith('/user'))return new Response(JSON.stringify({user_id:77}),{status:200})
  if(url.endsWith('/hosts'))return new Response(JSON.stringify({hosts:[{host_id:'https:slotgo.example:443',ascii_host_url:'https://slotgo.example/'},{host_id:'https:other.example:443',ascii_host_url:'https://other.example/'}]}),{status:200})
  if(url.endsWith('/summary'))return new Response(JSON.stringify({indexed_pages:12}),{status:200})
  if(url.includes('/search-queries/popular'))return new Response(JSON.stringify({queries:[{query_text:'онлайн запись',shows:20}]}),{status:200})
  return new Response('{}',{status:404})
 }
 const connected=await api('/api/admin/ceo/webmaster/connect',{token:'y0_test_webmaster_token_123456789'},auth)
 assert.equal(connected.status,200);const info=await connected.json() as any
 assert.equal(info.userId,'77');assert.equal(info.hostId,'')
 const wrongHost=await api('/api/admin/ceo/webmaster/select',{hostId:'https:unowned.example:443'},auth);assert.equal(wrongHost.status,400)
 const selected=await api('/api/admin/ceo/webmaster/select',{hostId:'https:slotgo.example:443'},auth);assert.equal(selected.status,200)
 const stored=sql.prepare('SELECT webmaster_secret FROM ceo_settings WHERE id=1').get() as any
 assert.ok(stored.webmaster_secret);assert.ok(!stored.webmaster_secret.includes('y0_test_webmaster_token_123456789'))
 const report=await api('/api/admin/ceo/webmaster/data',undefined,auth);assert.equal(report.status,200)
 const result=await report.json() as any;assert.equal(result.summary.indexed_pages,12);assert.equal(result.queries.queries[0].query_text,'онлайн запись')
 assert.equal((await api('/api/admin/ceo/webmaster/disconnect',{},auth)).status,200)
 assert.equal((await api('/api/admin/ceo/webmaster/data',undefined,auth)).status,409)
})
test('invalid Yandex OAuth is not persisted',async()=>{
 globalThis.fetch=async(input:any,init?:any)=>String(input).startsWith('https://api.webmaster.yandex.net/v4/')?new Response(JSON.stringify({error_code:'INVALID_OAUTH_TOKEN'}),{status:401}):originalFetch(input,init)
 const response=await api('/api/admin/ceo/webmaster/connect',{token:'y0_invalid_webmaster_token_123456789'},auth)
 assert.equal(response.status,401)
 const data=await (await api('/api/admin/ceo',undefined,auth)).json() as any;assert.equal(data.webmaster.connected,false)
})
after(async()=>{globalThis.fetch=originalFetch;await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));sql.close();await rm(directory,{recursive:true,force:true})})
