import test from 'node:test'
import assert from 'node:assert/strict'
import {traceDiagnosticAddress} from '../server/diagnostics-traceroute'

test('Traceroute refuses invalid addresses without executing a system command',async()=>{
 assert.deepEqual(await traceDiagnosticAddress('not-an-ip'),{
  traceStatus:'unavailable',traceHops:[],traceError:'Для трассировки не получен корректный IP-адрес.'
 })
})
