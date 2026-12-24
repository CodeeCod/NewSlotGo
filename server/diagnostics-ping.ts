import {execFile} from 'node:child_process'
import {isIP} from 'node:net'

export type DiagnosticPingResult={pingStatus:'online'|'no_response'|'unavailable',pingMs:number|null,pingError:string|null}

/** Sends one ICMP echo to an already-resolved, validated public IP (never to a hostname). */
export function pingDiagnosticAddress(address:string):Promise<DiagnosticPingResult>{
 const family=isIP(address)
 if(!family)return Promise.resolve({pingStatus:'unavailable',pingMs:null,pingError:'Для PING не получен корректный IP-адрес.'})
 const args=[...(family===6?['-6']:[]),'-n','-c','1','-W','3',address]
 return new Promise(resolve=>{
  execFile('ping',args,{timeout:4500,encoding:'utf8',windowsHide:true},(error,stdout,stderr)=>{
   const output=[stdout,stderr,error?.message||''].filter(Boolean).join('\n')
   const match=output.match(/time[=<]([0-9.]+)\s*ms/i)
   if(!error&&match){
    resolve({pingStatus:'online',pingMs:Number(match[1]),pingError:null})
    return
   }
   if(error&&((error as NodeJS.ErrnoException).code==='ENOENT')){
    resolve({pingStatus:'unavailable',pingMs:null,pingError:'Утилита ping не установлена на сервере.'})
    return
   }
   resolve({pingStatus:'no_response',pingMs:null,pingError:output.includes('Operation not permitted')||output.includes('Permission denied')?'ICMP недоступен из-за ограничений прав или сети.':'Нет ответа по ICMP (PING); HTTP-проверка выполняется отдельно.'})
  })
 })
}
