import {execFile} from 'node:child_process'
import {isIP} from 'node:net'

export type TraceHop={hop:number,address:string|null,latencyMs:number|null}
export type DiagnosticTraceResult={traceStatus:'complete'|'partial'|'unavailable',traceHops:TraceHop[],traceError:string|null}

/** Trace only to a validated, resolved public IP; never accepts a hostname or shell input. */
export function traceDiagnosticAddress(address:string):Promise<DiagnosticTraceResult>{
 if(!isIP(address))return Promise.resolve({traceStatus:'unavailable',traceHops:[],traceError:'Для трассировки не получен корректный IP-адрес.'})
 const run=(command:string,args:string[])=>new Promise<{output:string,error:NodeJS.ErrnoException|null}>((resolve)=>{
  execFile(command,args,{timeout:14000,encoding:'utf8',windowsHide:true,maxBuffer:64*1024},(error,stdout,stderr)=>{
   resolve({output:[stdout,stderr].filter(Boolean).join('\n'),error:error as NodeJS.ErrnoException|null})
  })
 })
 return (async()=>{
  const commands:[string,string[]][]=[
   ['traceroute',[...(isIP(address)===6?['-6']:[]),'-n','-m','8','-w','1','-q','1',address]],
   ['tracepath',[...(isIP(address)===6?['-6']:[]),'-n','-m','8',address]]
  ]
  let lastError:NodeJS.ErrnoException|null=null
  for(const [command,args] of commands){
   const result=await run(command,args)
   if(result.error?.code==='ENOENT'){lastError=result.error;continue}
   const hops:TraceHop[]=[]
   for(const line of result.output.split(/\r?\n/)){
    const match=line.match(/^\s*(\d+)\s+(.*)$/)
    if(!match)continue
    const hop=Number(match[1]),body=match[2]
    const ip=body.match(/(?:\d{1,3}\.){3}\d{1,3}|[0-9a-f:]{2,}(%[\w.-]+)?/i)?.[0]||null
    const latency=body.match(/<?([0-9.]+)\s*ms/i)
    hops.push({hop,address:ip,latencyMs:latency?Number(latency[1]):null})
   }
   if(hops.length)return {traceStatus:result.error?'partial' as const:'complete' as const,traceHops:hops,traceError:result.error?'Трассировка завершилась по тайм-ауту или с ошибкой.':null}
   if(!result.error)return {traceStatus:'partial' as const,traceHops:[],traceError:'Утилита трассировки не вернула промежуточные узлы. Возможно, ICMP/UDP блокируется сетью.'}
   lastError=result.error
  }
  return {traceStatus:'unavailable' as const,traceHops:[],traceError:lastError?.code==='ENOENT'?'На сервере не установлены traceroute и tracepath.':'Не удалось выполнить трассировку.'}
 })()
}
