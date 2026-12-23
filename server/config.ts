import 'dotenv/config'
import {randomBytes,scryptSync} from 'node:crypto'
import path from 'node:path'

function integer(name:string,fallback:number,min:number,max:number){
 const n=Number(process.env[name]??fallback)
 if(!Number.isInteger(n)||n<min||n>max)throw Error(name+': ожидается целое число от '+min+' до '+max)
 return n
}
const title=(process.env.SITE_NAME??'SlotGo').trim()
if(!title||title.length>40||/[\r\n]/.test(title))throw Error('SITE_NAME: укажите от 1 до 40 символов в одной строке')
const base=process.env.SITE_URL?.trim()
function publicOrigin(){
 if(!base)return ''
 try{
 const url=new URL(base)
 if(['https:','http:'].includes(url.protocol)&&url.pathname==='/'&&!url.search&&!url.hash&&!url.username&&!url.password)return url.origin
 }catch{}
 throw Error('SITE_URL: укажите корневой адрес сайта с https:// или http://')
}
const registration=(process.env.ALLOW_REGISTRATION??'true').trim().toLowerCase()
if(!['true','false'].includes(registration))throw Error('ALLOW_REGISTRATION: укажите true или false')
export const publicSite=Object.freeze({name:title,url:publicOrigin(),registration:registration==='true'})
export const port=integer('PORT',5000,1,65535)
// Trust only a known, fixed number of reverse-proxy hops. Never enable this blindly:
// forwarded headers are client-controlled unless every trusted hop is controlled by the operator.
export const trustProxyHops=integer('TRUST_PROXY_HOPS',0,0,5)
export const sessionMs=integer('SUPERADMIN_SESSION_MINUTES',60,5,1440)*60000
function readEntry(){
 const raw=(process.env.SUPERADMIN_URL??'/control.html').trim()
 try{
 const relative=raw.startsWith('/')&&!raw.startsWith('//')
 const url=relative?new URL(raw,'https://local.invalid'):new URL(raw)
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||/[?#\\]/.test(raw))throw Error()
 const path=url.pathname.replace(/\/$/,'')
 if(!/^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*(?:\.html)?$/i.test(path)||/^\/(?:api|assets|port|index\.html)(?:\/|$)/i.test(path))throw Error()
 return {path,origin:relative?'':url.origin}
 }catch{throw Error('SUPERADMIN_URL: укажите отдельный путь, например /control.html, или полный URL без параметров и фрагмента.')}
}
export const adminEntry=readEntry()
export function isAdminEntry(entry:unknown){
 if(typeof entry!=='string')return false
 try{
 const url=new URL(entry)
 return ['http:','https:'].includes(url.protocol)&&!url.search&&!url.hash&&!url.username&&!url.password&&
 (!adminEntry.origin||url.origin===adminEntry.origin)&&url.pathname.replace(/\/$/,'')===adminEntry.path
 }catch{return false}
}

function readAdmin(){
 const email=(process.env.SUPERADMIN_LOGIN||'').trim().toLowerCase()
 const password=process.env.SUPERADMIN_PASSWORD||''
 if(!email&&!password)return null
 if(!/^[^\s]{1,200}$/.test(email)||password.trim().length<12||password.length>128||/[\r\n]/.test(password)){
 throw Error('Заполните SUPERADMIN_LOGIN и SUPERADMIN_PASSWORD вместе. Логин без пробелов, пароль от 12 до 128 символов. Для обычного режима оставьте оба поля пустыми.')
 }
 const salt=randomBytes(16).toString('hex')
 return {email,salt,pass:scryptSync(password,salt,64)}
}
export const configuredAdmin=readAdmin()

// Persistent directory for employee profile photos. Configure /data/avatars on Amvera.
export const avatarDir=path.resolve(process.env.SLOTGO_AVATAR_DIR||'data/avatars')
