import {createECDH} from 'node:crypto'
const e=createECDH('prime256v1')
e.generateKeys()
console.log('PUSH_VAPID_PUBLIC_KEY='+e.getPublicKey().toString('base64url'))
console.log('PUSH_VAPID_PRIVATE_KEY='+e.getPrivateKey().toString('base64url'))
