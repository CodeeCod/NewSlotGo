import test from 'node:test'
import assert from 'node:assert/strict'
import {pingDiagnosticAddress} from '../server/diagnostics-ping'

test('PING refuses invalid addresses without executing a system command',async()=>{
 assert.deepEqual(await pingDiagnosticAddress('not-an-ip'),{
  pingStatus:'unavailable',pingMs:null,pingError:'Для PING не получен корректный IP-адрес.'
 })
})
