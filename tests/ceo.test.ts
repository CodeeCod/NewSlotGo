import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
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
const {renderSeoHtml}=await import('../server/static')
const {adminEntry}=await import('../server/config')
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
 const invalid=await api('/api/admin/ceo/settings',{siteUrl:'http://slotgo.example',siteTitle:'SlotGo Platform',siteDescription:'SEO',indexingEnabled:true,indexBookingPages:true,sitemapEnabled:true,metrikaEnabled:false,metrikaCounterId:'',metrikaWebvisor:true,metrikaClickmap:true,metrikaTrackLinks:true,metrikaAccurateTrackBounce:true},auth)
 assert.equal(invalid.status,400)
 const saved=await api('/api/admin/ceo/settings',{siteUrl:'https://slotgo.example',siteTitle:'SlotGo Platform',siteDescription:'Платформа онлайн-записи',indexingEnabled:false,indexBookingPages:true,sitemapEnabled:true,metrikaEnabled:false,metrikaCounterId:'',metrikaWebvisor:true,metrikaClickmap:true,metrikaTrackLinks:true,metrikaAccurateTrackBounce:true},auth)
 assert.equal(saved.status,200)
 const robots=await (await api('/robots.txt')).text();assert.match(robots,/Disallow: \/\n/);assert.match(robots,/Sitemap: https:\/\/slotgo\.example\/sitemap\.xml/)
 assert.match(await (await api('/sitemap.xml')).text(),/<urlset/)
})
test('Yandex Metrika validates counter ID and injects configured tracking only on public pages',async()=>{
 const invalid=await api('/api/admin/ceo/settings',{siteUrl:'https://slotgo.example',siteTitle:'SlotGo Platform',siteDescription:'SEO',indexingEnabled:true,indexBookingPages:true,sitemapEnabled:true,metrikaEnabled:true,metrikaCounterId:'abc123',metrikaWebvisor:true,metrikaClickmap:true,metrikaTrackLinks:true,metrikaAccurateTrackBounce:true},auth)
 assert.equal(invalid.status,400)
 const missingId=await api('/api/admin/ceo/settings',{siteUrl:'https://slotgo.example',siteTitle:'SlotGo Platform',siteDescription:'SEO',indexingEnabled:true,indexBookingPages:true,sitemapEnabled:true,metrikaEnabled:true,metrikaCounterId:'',metrikaWebvisor:true,metrikaClickmap:true,metrikaTrackLinks:true,metrikaAccurateTrackBounce:true},auth)
 assert.equal(missingId.status,400)
 await writeFile(join(directory,'index.html'),'<!doctype html><html><head><title>SlotGo</title></head><body><div id="root"></div></body></html>')
 const saved=await api('/api/admin/ceo/settings',{siteUrl:'https://slotgo.example',siteTitle:'SlotGo Platform',siteDescription:'SEO',indexingEnabled:true,indexBookingPages:true,sitemapEnabled:true,metrikaEnabled:true,metrikaCounterId:'12345678',metrikaWebvisor:true,metrikaClickmap:true,metrikaTrackLinks:false,metrikaAccurateTrackBounce:true},auth)
 assert.equal(saved.status,200)
 const homepage=renderSeoHtml(directory,'/')
 assert.match(homepage,/https:\/\/mc\.yandex\.ru\/metrika\/tag\.js/)
 assert.match(homepage,/ym\(12345678,"init"/)
 assert.match(homepage,/webvisor:true/)
 assert.match(homepage,/clickmap:true/)
 assert.match(homepage,/trackLinks:false/)
 assert.match(homepage,/accurateTrackBounce:true/)
 assert.match(homepage,/https:\/\/mc\.yandex\.ru\/watch\/12345678/)
 const booking=renderSeoHtml(directory,'/book/newtest')
 assert.match(booking,/ym\(12345678,"init"/)
 const admin=renderSeoHtml(directory,adminEntry.path,true)
 assert.doesNotMatch(admin,/mc\.yandex\.ru/)
 const disabled=await api('/api/admin/ceo/settings',{siteUrl:'https://slotgo.example',siteTitle:'SlotGo Platform',siteDescription:'SEO',indexingEnabled:true,indexBookingPages:true,sitemapEnabled:true,metrikaEnabled:false,metrikaCounterId:'12345678',metrikaWebvisor:true,metrikaClickmap:true,metrikaTrackLinks:true,metrikaAccurateTrackBounce:true},auth)
 assert.equal(disabled.status,200)
 assert.doesNotMatch(renderSeoHtml(directory,'/'),/mc\.yandex\.ru/)
})
test('Yandex Webmaster validates OAuth, encrypts credentials and loads site metrics',async()=>{
 globalThis.fetch=async(input:any,init?:any)=>{
  const url=String(input)
  if(!url.startsWith('https://api.webmaster.yandex.net/v4/'))return originalFetch(input,init)
  assert.equal(init?.headers?.Authorization,'OAuth y0_test_webmaster_token_123456789')
  if(url.endsWith('/user'))return new Response(JSON.stringify({user_id:77}),{status:200})
  if(url.endsWith('/hosts'))return new Response(JSON.stringify({hosts:[{host_id:'https:slotgo.example:443',ascii_host_url:'https://slotgo.example/'},{host_id:'https:other.example:443',ascii_host_url:'https://other.example/'}]}),{status:200})
  if(url.endsWith('/summary'))return new Response(JSON.stringify({sqi:1650,excluded_pages_count:11,searchable_pages_count:1128,site_problems:{FATAL:0,CRITICAL:0,POSSIBLE_PROBLEM:0,RECOMMENDATION:0}}),{status:200})
  if(url.includes('/search-queries/popular')){assert.match(url,/date_from=2026-12-16/);assert.match(url,/date_to=2026-12-22/);assert.match(url,/query_indicator=TOTAL_CLICKS/);return new Response(JSON.stringify({count:1,date_from:'2026-12-16',date_to:'2026-12-22',queries:[{query_id:'q1',query_text:'онлайн запись',indicators:{TOTAL_SHOWS:20,TOTAL_CLICKS:3,AVG_SHOW_POSITION:4.5}}]}),{status:200})}
  if(url.includes('/search-urls/events/samples'))return new Response(JSON.stringify({count:1,samples:[{url:'https://slotgo.example/old',event:'REMOVED_FROM_SEARCH',excluded_url_status:'HTTP_ERROR',bad_http_status:404,event_date:'2026-12-20T00:00:00+0300'}]}),{status:200})
  return new Response('{}',{status:404})
 }
 const connected=await api('/api/admin/ceo/webmaster/connect',{token:'y0_test_webmaster_token_123456789'},auth)
 assert.equal(connected.status,200);const info=await connected.json() as any
 assert.equal(info.userId,'77');assert.equal(info.hostId,'')
 const wrongHost=await api('/api/admin/ceo/webmaster/select',{hostId:'https:unowned.example:443'},auth);assert.equal(wrongHost.status,400)
 const selected=await api('/api/admin/ceo/webmaster/select',{hostId:'https:slotgo.example:443'},auth);assert.equal(selected.status,200)
 const stored=sql.prepare('SELECT webmaster_secret FROM ceo_settings WHERE id=1').get() as any
 assert.ok(stored.webmaster_secret);assert.ok(!stored.webmaster_secret.includes('y0_test_webmaster_token_123456789'))
 const report=await api('/api/admin/ceo/webmaster/data?dateFrom=2026-12-16&dateTo=2026-12-22',undefined,auth);assert.equal(report.status,200)
 const result=await report.json() as any;assert.equal(result.summary.sqi,1650);assert.equal(result.summary.excluded_pages_count,11);assert.equal(result.queries.queries[0].query_text,'онлайн запись');assert.equal(result.queries.queries[0].indicators.TOTAL_CLICKS,3);assert.equal(result.excludedSamples.samples[0].excluded_url_status,'HTTP_ERROR');assert.equal(result.dateFrom,'2026-12-16');assert.ok(result.fetchedAt)
 assert.equal((await api('/api/admin/ceo/webmaster/data?dateFrom=bad&dateTo=2026-12-22',undefined,auth)).status,400)
 assert.equal((await api('/api/admin/ceo/webmaster/data?dateFrom=2025-01-01&dateTo=2026-12-22',undefined,auth)).status,400)
 assert.equal((await api('/api/admin/ceo/webmaster/data?dateFrom=2026-12-23&dateTo=2026-12-22',undefined,auth)).status,400)
 assert.equal((await api('/api/admin/ceo/webmaster/disconnect',{},auth)).status,200)
 assert.equal((await api('/api/admin/ceo/webmaster/data?dateFrom=2026-12-16&dateTo=2026-12-22',undefined,auth)).status,409)
})
test('invalid Yandex OAuth is not persisted',async()=>{
 globalThis.fetch=async(input:any,init?:any)=>String(input).startsWith('https://api.webmaster.yandex.net/v4/')?new Response(JSON.stringify({error_code:'INVALID_OAUTH_TOKEN'}),{status:401}):originalFetch(input,init)
 const response=await api('/api/admin/ceo/webmaster/connect',{token:'y0_invalid_webmaster_token_123456789'},auth)
 assert.equal(response.status,401)
 const data=await (await api('/api/admin/ceo',undefined,auth)).json() as any;assert.equal(data.webmaster.connected,false)
})
test('Webmaster OAuth credentials are managed in SEO settings and never exposed',async()=>{
 const saved=await api('/api/admin/ceo/webmaster/settings',{clientId:'seo-ui-client-id',clientSecret:'seo-ui-client-secret',redirectUri:'https://oauth.yandex.ru/verification_code'},auth)
 assert.equal(saved.status,200)
 const panel=await (await api('/api/admin/ceo',undefined,auth)).json() as any
 assert.equal(panel.webmaster.clientId,'seo-ui-client-id')
 assert.equal(panel.webmaster.redirectUri,'https://oauth.yandex.ru/verification_code')
 assert.equal(panel.webmaster.secretConfigured,true)
 assert.equal(JSON.stringify(panel).includes('seo-ui-client-secret'),false)
 const stored=sql.prepare('SELECT webmaster_client_secret FROM ceo_settings WHERE id=1').get() as any
 assert.ok(stored.webmaster_client_secret)
 assert.ok(!stored.webmaster_client_secret.includes('seo-ui-client-secret'))
})
test('Webmaster authorization-code OAuth is isolated from Yandex ID',async()=>{
 const authResponse=await api('/api/admin/ceo/webmaster/authorize',undefined,auth)
 assert.equal(authResponse.status,200)
 const authInfo=await authResponse.json() as any
 const link=new URL(authInfo.authorizeUrl)
 assert.equal(link.origin,'https://oauth.yandex.ru')
 assert.equal(link.pathname,'/authorize')
 assert.equal(link.searchParams.get('response_type'),'code')
 assert.equal(link.searchParams.get('client_id'),'seo-ui-client-id')
 assert.equal(link.searchParams.get('redirect_uri'),'https://oauth.yandex.ru/verification_code')
 assert.match(link.searchParams.get('scope')||'',/webmaster:hostinfo/)
 assert.match(link.searchParams.get('scope')||'',/webmaster:verify/)
 assert.equal((await api('/api/admin/ceo/webmaster/authorize')).status,401)
 let sent=''
 globalThis.fetch=async(input:any,init?:any)=>{
  const url=String(input)
  if(url==='https://oauth.yandex.ru/token'){
   sent=String(init?.body||'')
   return new Response(JSON.stringify({access_token:'y0_oauth_fixture_access_token_123456'}),{status:200})
  }
  if(url.startsWith('https://api.webmaster.yandex.net/v4/')){
   assert.equal(init?.headers?.Authorization,'OAuth y0_oauth_fixture_access_token_123456')
   if(url.endsWith('/user'))return new Response(JSON.stringify({user_id:91}),{status:200})
   if(url.endsWith('/hosts'))return new Response(JSON.stringify({hosts:[{host_id:'https:slotgo.example:443',ascii_host_url:'https://slotgo.example/'}]}),{status:200})
  }
  return originalFetch(input,init)
 }
 const connected=await api('/api/admin/ceo/webmaster/connect-code',{code:'1234567'},auth)
 assert.equal(connected.status,200)
 const params=new URLSearchParams(sent)
 assert.equal(params.get('grant_type'),'authorization_code')
 assert.equal(params.get('code'),'1234567')
 assert.equal(params.get('client_id'),'seo-ui-client-id')
 assert.equal(params.get('client_secret'),'seo-ui-client-secret')
 const saved=sql.prepare('SELECT webmaster_secret FROM ceo_settings WHERE id=1').get() as any
 assert.ok(saved.webmaster_secret)
 assert.ok(!saved.webmaster_secret.includes('y0_oauth_fixture_access_token_123456'))
 assert.equal((await api('/api/admin/ceo/webmaster/disconnect',{},auth)).status,200)
})
after(async()=>{globalThis.fetch=originalFetch;await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));sql.close();await rm(directory,{recursive:true,force:true})})
