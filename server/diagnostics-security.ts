import {isIP} from 'node:net'
import ipaddr from 'ipaddr.js'

export function isPublicDiagnosticAddress(address:string){
 try{return ipaddr.parse(address).range()==='unicast'}catch{return false}
}
export function validateDiagnosticUrl(raw:string){
 const url=new URL(raw)
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('Разрешены только публичные HTTP/HTTPS-адреса.')
 if(!url.hostname||url.hostname==='localhost'||url.hostname.endsWith('.local'))throw new Error('Локальные адреса запрещены.')
 const hostname=(url.hostname.startsWith('[')&&url.hostname.endsWith(']')?url.hostname.slice(1,-1):url.hostname)
 if(isIP(hostname)&&!isPublicDiagnosticAddress(hostname))throw new Error('Частные и служебные IP-адреса запрещены.')
 return url
}
