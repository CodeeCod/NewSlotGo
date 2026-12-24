import test from 'node:test'
import assert from 'node:assert/strict'
import {createPinnedDiagnosticLookup,isPublicDiagnosticAddress,validateDiagnosticUrl} from '../server/diagnostics-security'

test('diagnostics only allow public unicast IP addresses',()=>{
 assert.equal(isPublicDiagnosticAddress('8.8.8.8'),true)
 assert.equal(isPublicDiagnosticAddress('127.0.0.1'),false)
 assert.equal(isPublicDiagnosticAddress('10.0.0.1'),false)
 assert.equal(isPublicDiagnosticAddress('192.168.1.1'),false)
 assert.equal(isPublicDiagnosticAddress('::1'),false)
 assert.equal(isPublicDiagnosticAddress('fc00::1'),false)
 assert.equal(isPublicDiagnosticAddress(undefined as any),false)
 assert.equal(isPublicDiagnosticAddress(''),false)
})

test('diagnostic URL validation accepts public HTTP and HTTPS',()=>{
 assert.equal(validateDiagnosticUrl('https://example.com/health').hostname,'example.com')
 assert.equal(validateDiagnosticUrl('http://8.8.8.8/').protocol,'http:')
})

test('diagnostic URL validation rejects local and unsafe destinations',()=>{
 for(const value of ['file:///etc/passwd','ftp://example.com','http://localhost','http://127.0.0.1','http://192.168.0.2','http://service.local','http://[::1]','http://[fc00::1]','https://user:pass@example.com']){
  assert.throws(()=>validateDiagnosticUrl(value),undefined,value)
 }
})

test('pinned DNS lookup returns a valid single address to Node HTTP clients',()=>{
 const lookup=createPinnedDiagnosticLookup([{address:'8.8.8.8',family:4}])
 let result:any
 lookup('example.com',{},(...args:any[])=>{result=args})
 assert.deepEqual(result,[null,'8.8.8.8',4])
})

test('pinned DNS lookup supports all:true and IPv6 records',()=>{
 const records=[{address:'8.8.8.8',family:4 as const},{address:'2001:4860:4860::8888',family:6 as const}]
 const lookup=createPinnedDiagnosticLookup(records)
 let result:any
 lookup('example.com',{all:true},(...args:any[])=>{result=args})
 assert.deepEqual(result,[null,records])
})

test('pinned DNS lookup rejects missing or malformed IP addresses safely',()=>{
 assert.throws(()=>createPinnedDiagnosticLookup([]),/DNS не вернул IP-адрес/)
 assert.throws(()=>createPinnedDiagnosticLookup([{address:undefined as any,family:4 as any}]),/недопустимый IP-адрес/)
})
