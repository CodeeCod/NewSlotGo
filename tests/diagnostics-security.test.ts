import test from 'node:test'
import assert from 'node:assert/strict'
import {isPublicDiagnosticAddress,validateDiagnosticUrl} from '../server/diagnostics-security'

test('diagnostics only allow public unicast IP addresses',()=>{
 assert.equal(isPublicDiagnosticAddress('8.8.8.8'),true)
 assert.equal(isPublicDiagnosticAddress('127.0.0.1'),false)
 assert.equal(isPublicDiagnosticAddress('10.0.0.1'),false)
 assert.equal(isPublicDiagnosticAddress('192.168.1.1'),false)
 assert.equal(isPublicDiagnosticAddress('::1'),false)
 assert.equal(isPublicDiagnosticAddress('fc00::1'),false)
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
