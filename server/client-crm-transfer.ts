import type {Express} from 'express'
import { sendApiError } from './api-error'
import {Buffer} from 'node:buffer'
import {deflateRawSync,inflateRawSync} from 'node:zlib'
import {normalizePhone} from '../shared/phone'
import {sql} from './storage'
import {hasOption} from './plans'

type ImportRow={name:string,phone:string,notes:string,category:string,tags:string[],preferredTime:string,preferredDays:number[],preferredServices:string[],preferredStaff:string}
const columns=['name','phone','notes','category','tags','preferredTime','preferredDays','preferredServices','preferredStaff']
const aliases:Record<string,string>={preferredtime:'preferredTime',preferreddays:'preferredDays',preferredservices:'preferredServices',preferredstaff:'preferredStaff',имя:'name',телефон:'phone',заметки:'notes',категория:'category',метки:'tags',предпочтительноевремя:'preferredTime',дни:'preferredDays',услуги:'preferredServices',сотрудник:'preferredStaff'}
const xmlEscape=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;')
const xmlDecode=(s:string)=>s.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&')
function csvRead(s:string){
 s=s.replace(/^\uFEFF/,'');const out:string[][]=[];let row:string[]=[],v='',q=false
 for(let i=0;i<s.length;i++){const c=s[i]
  if(q){if(c==='"'&&s[i+1]==='"'){v+='"';i++}else if(c==='"')q=false;else v+=c}
  else if(c==='"'&&!v)q=true
  else if(c===','){row.push(v);v=''}
  else if(c==='\n'||c==='\r'){if(c==='\r'&&s[i+1]==='\n')i++;row.push(v);if(row.some(x=>x))out.push(row);row=[];v=''}
  else v+=c
 }
 if(v||row.length){row.push(v);if(row.some(x=>x))out.push(row)}
 return out
}
function crc32(data:Buffer){let c=0xffffffff;for(let n=0;n<data.length;n++){c^=data[n];for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0)}return(c^0xffffffff)>>>0}
function zip(files:Array<[string,string]>):Buffer{
 const locals:Buffer[]=[],central:Buffer[]=[];let offset=0
 for(const [path,source] of files){const name=Buffer.from(path),raw=Buffer.from(source),packed=deflateRawSync(raw),crc=crc32(raw),a=Buffer.alloc(30+name.length)
  a.writeUInt32LE(0x04034b50,0);a.writeUInt16LE(20,4);a.writeUInt16LE(8,8);a.writeUInt16LE(0x21,12);a.writeUInt32LE(crc,14);a.writeUInt32LE(packed.length,18);a.writeUInt32LE(raw.length,22);a.writeUInt16LE(name.length,26);name.copy(a,30);locals.push(a,packed)
  const b=Buffer.alloc(46+name.length);b.writeUInt32LE(0x02014b50,0);b.writeUInt16LE(20,4);b.writeUInt16LE(20,6);b.writeUInt16LE(8,10);b.writeUInt16LE(0x21,14);b.writeUInt32LE(crc,16);b.writeUInt32LE(packed.length,20);b.writeUInt32LE(raw.length,24);b.writeUInt16LE(name.length,28);b.writeUInt32LE(offset,42);name.copy(b,46);central.push(b);offset+=a.length+packed.length
 }
 const size=central.reduce((n,b)=>n+b.length,0),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);end.writeUInt32LE(size,12);end.writeUInt32LE(offset,16)
 return Buffer.concat([...locals,...central,end])
}
function xlsxWrite(rows:string[][]){
 const col=(n:number)=>{let s='';for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s}
 const sheet='<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'+rows.map((r,i)=>'<row r="'+(i+1)+'">'+r.map((v,j)=>'<c r="'+col(j)+(i+1)+'" t="inlineStr"><is><t xml:space="preserve">'+xmlEscape(v)+'</t></is></c>').join('')+'</row>').join('')+'</sheetData></worksheet>'
 return zip([
  ['[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
  ['_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
  ['xl/workbook.xml','<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Clients" sheetId="1" r:id="rId1"/></sheets></workbook>'],
  ['xl/_rels/workbook.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
  ['xl/worksheets/sheet1.xml',sheet]
 ])
}
function xlsxRead(base64:string){
 const b=Buffer.from(base64,'base64');if(b.length>3*1024*1024)throw Error('XLSX не должен превышать 3 МБ')
 let end=-1;for(let i=b.length-22;i>=Math.max(0,b.length-65557);i--)if(b.readUInt32LE(i)===0x06054b50){end=i;break}
 if(end<0)throw Error('Повреждённый XLSX')
 let off=b.readUInt32LE(end+16);const count=b.readUInt16LE(end+10),files=new Map<string,Buffer>();let total=0
 for(let i=0;i<count;i++){const method=b.readUInt16LE(off+10),size=b.readUInt32LE(off+20),unpacked=b.readUInt32LE(off+24),nl=b.readUInt16LE(off+28),el=b.readUInt16LE(off+30),cl=b.readUInt16LE(off+32),loc=b.readUInt32LE(off+42),name=b.toString('utf8',off+46,off+46+nl),start=loc+30+b.readUInt16LE(loc+26)+b.readUInt16LE(loc+28),packed=b.subarray(start,start+size)
  if(unpacked>15*1024*1024-total)throw Error('Распакованный XLSX слишком велик')
  if(method!==0&&method!==8)throw Error('Неподдерживаемый тип сжатия XLSX')
  const data=method===0?Buffer.from(packed):inflateRawSync(packed,{maxOutputLength:15*1024*1024-total});total+=data.length
  if(total>15*1024*1024)throw Error('Распакованный XLSX слишком велик')
  files.set(name,data);off+=46+nl+el+cl
 }
 const sheet=files.get('xl/worksheets/sheet1.xml')?.toString('utf8')||'';if(!sheet)throw Error('В XLSX не найден первый лист')
 const sharedXml=files.get('xl/sharedStrings.xml')?.toString('utf8')||'',shared=Array.from(sharedXml.matchAll(/<si[^>]*>([\s\S]*?)<\/si>/g)).map(m=>Array.from(m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)).map(x=>xmlDecode(x[1])).join(''))
 const colIndex=(s:string)=>{let n=0;for(const c of s)n=n*26+c.charCodeAt(0)-64;return n-1}
 const rows:string[][]=[]
 for(const rm of Array.from(sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g))){const row:string[]=[]
  for(const cm of Array.from(rm[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g))){const ref=cm[1].match(/r="([A-Z]+)\d+"/),type=cm[1].match(/t="([^"]+)"/)?.[1]||'',idx=ref?colIndex(ref[1]):-1;if(idx<0)continue
   const value=type==='inlineStr'?Array.from(cm[2].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)).map(x=>xmlDecode(x[1])).join(''):(cm[2].match(/<v>([\s\S]*?)<\/v>/)?.[1]||'')
   row[idx]=type==='s'?(shared[Number(value)]||''):xmlDecode(value)
  }rows.push(row.map(x=>x||''))
 }
 return rows
}
function parseGrid(format:unknown,content:unknown){
 if(typeof content!=='string'||!content||content.length>4_200_000)throw Error('Передайте файл размером до 3 МБ')
 if(format==='csv')return csvRead(content)
 if(format==='xlsx')return xlsxRead(content)
 throw Error('Поддерживаются CSV и XLSX')
}
function objects(rows:string[][]){
 if(!rows.length)throw Error('Нет строки заголовков')
 const keys=rows[0].map(x=>{const k=x.trim().toLowerCase().replace(/[\s_-]/g,'');return aliases[k]||k})
 if(!keys.includes('name')||!keys.includes('phone'))throw Error('Нужны колонки name и phone (Имя и Телефон)')
 return rows.slice(1).filter(r=>r.some(x=>x.trim())).map(r=>Object.fromEntries(keys.map((k,i)=>[k,(r[i]||'').trim().replace(/^'(?=[=+@-])/,'')])))
}
function splitList(s:string){return s.split(/[;,]/).map(x=>x.trim()).filter(Boolean)}
function validate(r:Record<string,string>):ImportRow|null{
 const name=r.name||'',phone=normalizePhone((r.phone||'').replace(/^'(?=[=+@-])/,''))
 if(!name||name.length>60||!phone)return null
 const notes=r.notes||'',category=r.category||'',tags=splitList(r.tags||''),preferredTime=r.preferredTime||'any',preferredDays=splitList(r.preferredDays||'').map(Number),preferredServices=splitList(r.preferredServices||''),preferredStaff=r.preferredStaff||''
 if(notes.length>4000||category.length>32||tags.length>10||tags.some(x=>x.length>24)||!['any','morning','afternoon','evening'].includes(preferredTime)||preferredDays.length>7||preferredDays.some(x=>!Number.isInteger(x)||x<0||x>6)||preferredServices.length>10||preferredServices.some(x=>x.length>80)||preferredStaff.length>80)return null
 return {name,phone,notes,category,tags,preferredTime,preferredDays:Array.from(new Set(preferredDays)),preferredServices:Array.from(new Set(preferredServices)),preferredStaff}
}
function analyze(account:number,rows:string[][]){
 const input=objects(rows);if(input.length>5000)throw Error('Не более 5000 строк')
 const seen=new Set<string>(),out:Array<{row:number,value:ImportRow|null,status:string,reason?:string}>=[]
 for(let i=0;i<input.length;i++){const value=validate(input[i])
  if(!value){out.push({row:i+2,value:null,status:'invalid',reason:'Проверьте имя, телефон, заметки и предпочтения'});continue}
  if(seen.has(value.phone)){out.push({row:i+2,value,status:'duplicate',reason:'Телефон повторяется в файле'});continue}
  seen.add(value.phone);const exists=sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(account,value.phone)
  out.push({row:i+2,value,status:exists?'duplicate':'new',reason:exists?'Клиент уже существует':''})
 }
 return {rows:out,total:input.length,newCount:out.filter(x=>x.status==='new').length,duplicates:out.filter(x=>x.status==='duplicate').length,invalid:out.filter(x=>x.status==='invalid').length}
}
function exportRows(account:number){
 const rows=sql.prepare("SELECT c.name,c.phone,c.notes,(SELECT x.name FROM client_category_links l JOIN client_categories x ON x.id=l.category_id AND x.account=l.account WHERE l.account=c.account AND l.client_id=c.id) category,(SELECT group_concat(t.name,'; ') FROM client_tag_links l JOIN client_tags t ON t.id=l.tag_id AND t.account=l.account WHERE l.account=c.account AND l.client_id=c.id) tags,(SELECT preferences FROM client_preferences p WHERE p.account=c.account AND p.client_id=c.id) preferences FROM clients c WHERE c.account=? ORDER BY c.name COLLATE NOCASE,c.id").all(account) as Array<{name:string,phone:string,notes:string,category:string|null,tags:string|null,preferences:string|null}>
 return [columns,...rows.map(c=>{let p:any={};try{p=JSON.parse(c.preferences||'{}')}catch{}return[c.name,c.phone,c.notes,c.category||'',c.tags||'',p.preferredTime||'any',(p.preferredDays||[]).join(';'),(p.preferredServices||[]).join(';'),p.preferredStaff||'']})]
}
function csvCell(v:string){const safe=/^[=+@-]/.test(v)?"'"+v:v;return '"'+safe.replace(/"/g,'""')+'"'}
function saveClient(account:number,v:ImportRow){
 const now=Date.now();sql.prepare('INSERT INTO clients(account,phone,name,notes,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(account,v.phone,v.name,v.notes,now,now)
 const c=sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(account,v.phone) as {id:number}
 if(v.category){sql.prepare('INSERT INTO client_categories(account,name,created_at) VALUES(?,?,?) ON CONFLICT(account,name) DO NOTHING').run(account,v.category,now);const x=sql.prepare('SELECT id FROM client_categories WHERE account=? AND name=?').get(account,v.category) as {id:number};sql.prepare('INSERT INTO client_category_links(account,client_id,category_id,created_at) VALUES(?,?,?,?)').run(account,c.id,x.id,now)}
 for(const n of v.tags){const tag=n.toLocaleLowerCase('ru-RU');sql.prepare('INSERT INTO client_tags(account,name,created_at) VALUES(?,?,?) ON CONFLICT(account,name) DO NOTHING').run(account,tag,now);const t=sql.prepare('SELECT id FROM client_tags WHERE account=? AND name=?').get(account,tag) as {id:number};sql.prepare('INSERT INTO client_tag_links(account,client_id,tag_id,created_at) VALUES(?,?,?,?)').run(account,c.id,t.id,now)}
 if(v.preferredTime!=='any'||v.preferredDays.length||v.preferredServices.length||v.preferredStaff)sql.prepare('INSERT INTO client_preferences(account,client_id,preferences,updated_at) VALUES(?,?,?,?)').run(account,c.id,JSON.stringify({preferredTime:v.preferredTime,preferredDays:v.preferredDays,preferredServices:v.preferredServices,preferredStaff:v.preferredStaff}),now)
 sql.prepare("INSERT INTO client_events(account,client_id,type,payload,created_at) VALUES(?,?,'client_imported',?,?)").run(account,c.id,JSON.stringify({source:'client_import'}),now)
}
export function registerClientCrmTransferRoutes(app:Express){
 app.get('/api/private/clients/export',(req,res)=>{
  const account=Number(res.locals.id),format=req.query.format==='xlsx'?'xlsx':'csv'
  if(!hasOption(account,'crm')){sendApiError(res,403,'Недостаточно прав.');return}
  const rows=exportRows(account),date=new Date().toISOString().slice(0,10)
  if(format==='xlsx'){res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');res.setHeader('Content-Disposition','attachment; filename="slotgo-clients-'+date+'.xlsx"');res.send(xlsxWrite(rows));return}
  res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition','attachment; filename="slotgo-clients-'+date+'.csv"');res.send('\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'))
 })
 app.post('/api/private/clients/import/preview',(req,res)=>{
  const account=Number(res.locals.id);if(!hasOption(account,'crm')){sendApiError(res,403,'Недостаточно прав.');return}
  try{const x=analyze(account,parseGrid(req.body?.format,req.body?.content));res.json({total:x.total,new:x.newCount,duplicates:x.duplicates,invalid:x.invalid,rows:x.rows.slice(0,50).map(r=>({row:r.row,name:r.value?.name||'',phone:r.value?.phone||'',status:r.status,reason:r.reason}))})}
  catch(e){sendApiError(res,400,e instanceof Error?e.message:'Ошибка чтения файла')}
 })
 app.post('/api/private/clients/import/commit',(req,res)=>{
  const account=Number(res.locals.id),policy=req.body?.duplicatePolicy
  if(!hasOption(account,'crm')){sendApiError(res,403,'Недостаточно прав.');return}
  if(req.body?.confirm!==true||!['skip','update_name'].includes(policy)){sendApiError(res,400,'Подтвердите импорт и выберите политику дубликатов');return}
  try{const x=analyze(account,parseGrid(req.body?.format,req.body?.content));let imported=0,updated=0,skipped=0
   sql.transaction(()=>{for(const r of x.rows){if(r.status==='invalid'||!r.value)continue
    const old=sql.prepare('SELECT id FROM clients WHERE account=? AND phone=?').get(account,r.value.phone) as {id:number}|undefined
    if(old){if(policy==='update_name'){sql.prepare('UPDATE clients SET name=?,updated_at=? WHERE account=? AND id=?').run(r.value.name,Date.now(),account,old.id);updated++}else skipped++;continue}
    saveClient(account,r.value);imported++
   }}).immediate()
   res.json({ok:true,imported,updated,skipped,invalid:x.invalid})
  }catch(e){sendApiError(res,400,e instanceof Error?e.message:'Ошибка импорта')}
 })
}
