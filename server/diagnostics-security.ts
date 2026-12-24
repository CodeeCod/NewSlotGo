import {isIP} from 'node:net'
import ipaddr from 'ipaddr.js'

export type DiagnosticAddress={address:string,family:4|6}

export function isPublicDiagnosticAddress(address:string){
 if(typeof address!=='string'||!address.trim())return false
 try{return ipaddr.parse(address).range()==='unicast'}catch{return false}
}

export function createPinnedDiagnosticLookup(records:DiagnosticAddress[]){
 if(!Array.isArray(records)||records.length===0)throw new Error('DNS не вернул IP-адрес для проверки.')
 const safe=records.map(record=>{
  const address=record?.address
  const family=typeof address==='string'?isIP(address):0
  if(!family||!isPublicDiagnosticAddress(address))throw new Error('DNS вернул недопустимый IP-адрес; проверка заблокирована.')
  return {address,family:family as 4|6}
 })
 return (_hostname:string,options:any,callback:any)=>{
  if(typeof callback!=='function')throw new Error('Некорректный DNS callback.')
  if(options?.all)callback(null,safe)
  else callback(null,safe[0].address,safe[0].family)
 }
}

export function validateDiagnosticUrl(raw:string){
 const url=new URL(raw)
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('Разрешены только публичные HTTP/HTTPS-адреса.')
 if(!url.hostname||url.hostname==='localhost'||url.hostname.endsWith('.local'))throw new Error('Локальные адреса запрещены.')
 const hostname=(url.hostname.startsWith('[')&&url.hostname.endsWith(']')?url.hostname.slice(1,-1):url.hostname)
 if(isIP(hostname)&&!isPublicDiagnosticAddress(hostname))throw new Error('Частные и служебные IP-адреса запрещены.')
 return url
}
