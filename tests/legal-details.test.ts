import assert from 'node:assert/strict'
import {test} from 'node:test'
import {legalDetailsSchema} from '../shared/legal'
test('accepts complete LLC details',()=>{const r=legalDetailsSchema.safeParse({legalType:'ooo',legalName:'ООО Пример',inn:'1234567890',kpp:'123456789',ogrn:'1234567890123',bik:'123456789',bankAccount:'12345678901234567890',correspondentAccount:'12345678901234567890'});assert.equal(r.success,true)})
test('requires name and INN for self-employed',()=>{assert.equal(legalDetailsSchema.safeParse({legalType:'self_employed',fullName:'Иванов Иван Иванович',inn:'123456789012'}).success,true);assert.equal(legalDetailsSchema.safeParse({legalType:'self_employed',fullName:'',inn:''}).success,false)})
test('rejects malformed banking values and incompatible LLC fields',()=>{assert.equal(legalDetailsSchema.safeParse({legalType:'ooo',legalName:'ООО Пример',inn:'123',kpp:'1',ogrnip:'123456789012345',bik:'12',bankAccount:'123'}).success,false)})
