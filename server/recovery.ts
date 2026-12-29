import type {Express,Request} from 'express'
import { sendApiError } from './api-error'
import {randomBytes,createHash,scrypt} from 'node:crypto'
import {promisify} from 'node:util'
import {z} from 'zod'
import {sql} from './storage'
import {sendRecoveryMail} from './mail'
import {publicSite} from './config'

const derive=promisify(scrypt)
const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
sql.exec(`CREATE TABLE IF NOT EXISTS password_resets(token TEXT PRIMARY KEY,kind TEXT NOT NULL,account INTEGER NOT NULL,staff INTEGER,expires INTEGER NOT NULL)`)
const emailSchema=z.string().trim().toLowerCase().email().max(200)
const passwordSchema=z.string().min(8).max(128)

// Never derive a password-reset destination from Host, Origin, or Referer:
// those request headers can be supplied by an attacker.
function origin(_req:Request){
 return publicSite.url
}
export async function requestRecovery(req:Request,email:string,kind:'owner'|'staff',account:number,staff:number|null){
 const token=randomBytes(32).toString('hex')
 sql.prepare('DELETE FROM password_resets WHERE expires<=?').run(Date.now())
 sql.prepare('INSERT INTO password_resets VALUES(?,?,?,?,?)').run(hash(token),kind,account,staff,Date.now()+30*60*1000)
 const base=origin(req)
 if(!base){sql.prepare('DELETE FROM password_resets WHERE token=?').run(hash(token));return}
 try{
  await sendRecoveryMail(email,base+'/?recover='+kind+'&token='+encodeURIComponent(token))
 }catch{
  sql.prepare('DELETE FROM password_resets WHERE token=?').run(hash(token))
 }
}
export async function resetPassword(req:Request,res:any,kind:'owner'|'staff'){
 const parsed=z.object({token:z.string().min(32).max(128),password:passwordSchema}).safeParse(req.body)
 if(!parsed.success){sendApiError(res,400,'Ссылка недействительна или срок её действия истёк.');return}
 const key=hash(parsed.data.token),row=sql.prepare('SELECT * FROM password_resets WHERE token=? AND kind=? AND expires>?').get(key,kind,Date.now()) as {account:number,staff:number|null}|undefined
 if(!row){sendApiError(res,400,'Ссылка недействительна или срок её действия истёк.');return}
 const salt=randomBytes(16).toString('hex')
 const pass=await derive(parsed.data.password,salt,64) as Buffer
 const changed=sql.transaction(()=>{
  const current=sql.prepare('SELECT 1 FROM password_resets WHERE token=? AND kind=? AND expires>?').get(key,kind,Date.now())
  if(!current)return false
  if(kind==='owner'){
   const result=sql.prepare('UPDATE owners SET salt=?,pass=? WHERE id=?').run(salt,pass,row.account)
   if(!result.changes)return false
   sql.prepare('DELETE FROM sessions WHERE account=?').run(row.account)
   sql.prepare('DELETE FROM password_resets WHERE kind=? AND account=?').run(kind,row.account)
  }else{
   if(row.staff===null)return false
   const result=sql.prepare('UPDATE staff_login SET salt=?,pass=?,invite=NULL,until=NULL,email_verified=1 WHERE account=? AND staff=?').run(salt,pass,row.account,row.staff)
   if(!result.changes)return false
   sql.prepare('DELETE FROM staff_session WHERE account=? AND staff=?').run(row.account,row.staff)
   sql.prepare('DELETE FROM password_resets WHERE kind=? AND account=? AND staff=?').run(kind,row.account,row.staff)
  }
  return true
 }).immediate()
 if(!changed){sendApiError(res,400,'Ссылка недействительна или срок её действия истёк.');return}
 res.json({ok:true})
}
