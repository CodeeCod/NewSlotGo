import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Buffer} from 'node:buffer'
import express from 'express'
import {createServer} from 'node:http'

const directory=await mkdtemp(join(tmpdir(),'newslotgo-client-transfer-'))
process.env.SLOTGO_DB=join(directory,'clients.sqlite')
process.env.NODE_ENV='test'
const {registerRoutes}=await import('../server/routes')
const {sql}=await import('../server/storage')
const {recordClientInteraction}=await import('../server/client-interactions')
import {registerVerifiedOwner} from './verified-owner'
const app=express();app.use(express.json({limit:'4.5mb'}))
const server=createServer(app);await registerRoutes(server,app)
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
const address=server.address();assert.ok(address&&typeof address!=='string')
const base='http://127.0.0.1:'+address.port
async function api(path:string,method='GET',body?:unknown,token?:string){return fetch(base+path,{method,headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{'X-Slot':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})})}
after(async()=>{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));sql.close();await rm(directory,{recursive:true,force:true})})

test('CSV import previews duplicates and invalid rows, then commits only confirmed tenant records',async()=>{
 const owner=await registerVerifiedOwner(base,'transfer@example.test','Client-transfer-password-2026','Владелец','Организация')
 const other=await registerVerifiedOwner(base,'transfer-other@example.test','Client-transfer-password-2026','Другой','Другая организация')
 const account=(sql.prepare('SELECT id FROM owners WHERE email=?').get('transfer@example.test') as {id:number}).id
 const otherAccount=(sql.prepare('SELECT id FROM owners WHERE email=?').get('transfer-other@example.test') as {id:number}).id
 for(const id of [account,otherAccount])sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,'professional')").run(id)
 const pricingRow=sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}
 const pricing=JSON.parse(pricingRow.document);const option=pricing.options.find((item:{id:string})=>item.id==='crm');assert.ok(option);option.enabled=false
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing));assert.equal((await api('/api/private/clients/export?format=csv','GET',undefined,owner.token)).status,403);assert.equal((await api('/api/private/clients/import/preview','POST',{format:'csv',content:'name,phone\\nA,+79990000001'},owner.token)).status,403);option.enabled=true
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing))
 const now=Date.now()
 sql.prepare('INSERT INTO clients(account,phone,name,notes,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(account,'+79990000001','Существующий','Не перезаписывать',now,now)
 sql.prepare('INSERT INTO clients(account,phone,name,notes,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(otherAccount,'+79990000009','Чужой клиент','',now,now)
 const csv='name,phone,notes,category,tags,preferredTime,preferredDays,preferredServices,preferredStaff\n"Новый, клиент",+79990000002,"Заметка, с запятой",VIP,"vip;regular",morning,"1;3","Стрижка;Окрашивание",Мастер А\nДубликат,+79990000001,Новые заметки,,,,,,,\nБез телефона,,Некорректная строка,,,,,,,'
 const preview=await api('/api/private/clients/import/preview','POST',{format:'csv',content:csv},owner.token)
 assert.equal(preview.status,200)
 const summary=await preview.json() as any
 assert.deepEqual({total:summary.total,new:summary.new,duplicates:summary.duplicates,invalid:summary.invalid},{total:3,new:1,duplicates:1,invalid:1})
 assert.equal((await api('/api/private/clients/import/commit','POST',{format:'csv',content:csv,confirm:false,duplicatePolicy:'skip'},owner.token)).status,400)
 const committed=await api('/api/private/clients/import/commit','POST',{format:'csv',content:csv,confirm:true,duplicatePolicy:'skip'},owner.token)
 assert.equal(committed.status,200);assert.deepEqual(await committed.json(),{ok:true,imported:1,updated:0,skipped:1,invalid:1})
 const newClient=sql.prepare('SELECT id,name,notes FROM clients WHERE account=? AND phone=?').get(account,'+79990000002') as {id:number,name:string,notes:string}
 assert.equal(newClient.name,'Новый, клиент');assert.equal(newClient.notes,'Заметка, с запятой')
 assert.equal((sql.prepare('SELECT notes FROM clients WHERE account=? AND phone=?').get(account,'+79990000001') as {notes:string}).notes,'Не перезаписывать')
 assert.equal((sql.prepare('SELECT COUNT(*) AS n FROM clients WHERE account=?').get(otherAccount) as {n:number}).n,1)
 const tags=sql.prepare('SELECT COUNT(*) AS n FROM client_tag_links WHERE account=? AND client_id=?').get(account,newClient.id) as {n:number};assert.equal(tags.n,2)
 const prefs=JSON.parse((sql.prepare('SELECT preferences FROM client_preferences WHERE account=? AND client_id=?').get(account,newClient.id) as {preferences:string}).preferences)
 assert.equal(prefs.preferredTime,'morning');assert.deepEqual(prefs.preferredDays,[1,3])
 const update=await api('/api/private/clients/import/commit','POST',{format:'csv',content:'name,phone\nОбновлённое имя,+79990000001',confirm:true,duplicatePolicy:'update_name'},owner.token)
 assert.equal((await update.json() as any).updated,1)
 assert.equal((sql.prepare('SELECT name FROM clients WHERE account=? AND phone=?').get(account,'+79990000001') as {name:string}).name,'Обновлённое имя')
 const exportCsv=await api('/api/private/clients/export?format=csv','GET',undefined,owner.token)
 assert.equal(exportCsv.status,200);const csvOut=await exportCsv.text()
 assert.ok(csvOut.includes('Новый, клиент'));assert.ok(csvOut.includes('preferredServices'))
 assert.equal(csvOut.includes('Чужой клиент'),false)
 recordClientInteraction({account,phone:'+79990000002',eventType:'payment_recorded',channel:'payment',direction:'internal',status:'completed',summary:'Платёж клиента'})
 const exportAfterPayment=await api('/api/private/clients/export?format=csv','GET',undefined,owner.token)
 assert.equal((await exportAfterPayment.text()).includes('Платёж клиента'),false)
})

test('XLSX export can be previewed and imported back without requiring email',async()=>{
 const owner=await registerVerifiedOwner(base,'xlsx-transfer@example.test','Client-transfer-password-2026','Владелец','Организация')
 const account=(sql.prepare('SELECT id FROM owners WHERE email=?').get('xlsx-transfer@example.test') as {id:number}).id
 sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,'professional')").run(account)
 const pricingRow=sql.prepare('SELECT document FROM pricing WHERE id=1').get() as {document:string}
 const pricing=JSON.parse(pricingRow.document);const option=pricing.options.find((item:{id:string})=>item.id==='crm');assert.ok(option);option.enabled=true
 sql.prepare('UPDATE pricing SET document=? WHERE id=1').run(JSON.stringify(pricing))
 const now=Date.now();sql.prepare('INSERT INTO clients(account,phone,name,notes,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(account,'+79990000003','XLSX клиент','',now,now)
 const sourceClient=(sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(account,'+79990000003') as {id:number}).id
 sql.prepare('INSERT INTO client_preferences(account,client_id,preferences,updated_at) VALUES(?,?,?,?)').run(account,sourceClient,JSON.stringify({preferredTime:'evening',preferredDays:[2,4],preferredServices:['Окрашивание'],preferredStaff:'Мастер Б'}),now)
 sql.prepare('INSERT INTO client_categories(account,name,created_at) VALUES(?,?,?)').run(account,'VIP',now)
 const categoryId=(sql.prepare('SELECT id FROM client_categories WHERE account=? AND name=?').get(account,'VIP') as {id:number}).id
 sql.prepare('INSERT INTO client_category_links(account,client_id,category_id,created_at) VALUES(?,?,?,?)').run(account,sourceClient,categoryId,now)
 sql.prepare('INSERT INTO client_tags(account,name,created_at) VALUES(?,?,?)').run(account,'vip',now)
 const tagId=(sql.prepare('SELECT id FROM client_tags WHERE account=? AND name=?').get(account,'vip') as {id:number}).id
 sql.prepare('INSERT INTO client_tag_links(account,client_id,tag_id,created_at) VALUES(?,?,?,?)').run(account,sourceClient,tagId,now)
 const other=await registerVerifiedOwner(base,'xlsx-import-target@example.test','Client-transfer-password-2026','Получатель','Другая организация')
 const otherAccount=(sql.prepare('SELECT id FROM owners WHERE email=?').get('xlsx-import-target@example.test') as {id:number}).id
 sql.prepare("INSERT OR REPLACE INTO subscriptions(account,plan) VALUES(?,'professional')").run(otherAccount)
 const exportXlsx=await api('/api/private/clients/export?format=xlsx','GET',undefined,owner.token)
 assert.equal(exportXlsx.status,200);assert.match(exportXlsx.headers.get('content-type')||'',/spreadsheetml/)
 const base64=Buffer.from(await exportXlsx.arrayBuffer()).toString('base64')
 const preview=await api('/api/private/clients/import/preview','POST',{format:'xlsx',content:base64},other.token)
 assert.equal(preview.status,200);const summary=await preview.json() as any
 assert.equal(summary.total,1);assert.equal(summary.new,1);assert.equal(summary.invalid,0)
 const imported=await api('/api/private/clients/import/commit','POST',{format:'xlsx',content:base64,confirm:true,duplicatePolicy:'skip'},other.token)
 assert.equal(imported.status,200);assert.equal((await imported.json() as any).imported,1)
 const importedClient=(sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(otherAccount,'+79990000003') as {id:number}).id
 const preferences=JSON.parse((sql.prepare('SELECT preferences FROM client_preferences WHERE account=? AND client_id=?').get(otherAccount,importedClient) as {preferences:string}).preferences)
 assert.equal(preferences.preferredTime,'evening');assert.deepEqual(preferences.preferredDays,[2,4])
 assert.equal((sql.prepare('SELECT COUNT(*) AS n FROM client_tag_links WHERE account=? AND client_id=?').get(otherAccount,importedClient) as {n:number}).n,1)
 assert.equal((sql.prepare('SELECT COUNT(*) AS n FROM client_category_links WHERE account=? AND client_id=?').get(otherAccount,importedClient) as {n:number}).n,1)
})
