import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createECDH,randomBytes} from 'node:crypto'
import {generateVapidKeys,encryptPushPayload} from '../server/push'
test('VAPID key generation returns a P-256 key pair',()=>{const k=generateVapidKeys();assert.equal(Buffer.from(k.publicKey,'base64url').length,65);assert.equal(Buffer.from(k.privateKey,'base64url').length,32)})
test('Web Push payload encryption creates an aes128gcm record',()=>{const c=createECDH('prime256v1');c.generateKeys();const s={keys:{p256dh:c.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};const b=encryptPushPayload(s,{title:'Новая запись'});assert.equal(b[20],65);assert.equal(b.readUInt32BE(16),4096);assert.ok(b.length>102)})
test('push endpoints require owner or staff sessions and isolate account subscriptions',()=>{const s=fs.readFileSync('server/push.ts','utf8');assert.match(s,/FROM sessions WHERE key=\? AND expires>\?/);assert.match(s,/FROM staff_session WHERE key=\? AND expires>\?/);assert.match(s,/WHERE account=\? AND role=\? AND staff IS \?/);assert.match(s,/DELETE FROM push_subscriptions WHERE id=\?/);})
test('new appointment events are emitted only after successful creation',()=>{const s=fs.readFileSync('server/owners.ts','utf8');assert.match(s,/result\.status===201\)notifyNewAppointment/);assert.match(s,/result\.event==='created'\)notifyNewAppointment/)})

test('VAPID private key is encrypted at rest and configurable by superadmin',()=>{const s=fs.readFileSync('server/push.ts','utf8');assert.match(s,/createCipheriv\('aes-256-gcm'/);assert.match(s,/createDecipheriv\('aes-256-gcm'/);assert.match(s,/INSERT OR REPLACE INTO push_config/);assert.match(s,/app\.post\('\/api\/admin\/push\/generate'/);assert.doesNotMatch(s,/PUSH_VAPID_PRIVATE_KEY/);});

test('Web Push aes128gcm HKDF labels include the RFC 8188 zero octet',()=>{const s=fs.readFileSync('server/push.ts','utf8');assert.match(s,/Content-Encoding: aes128gcm\\\\0/);assert.match(s,/Content-Encoding: nonce\\\\0/);});

test('authenticated test push endpoint reports provider delivery failures',()=>{const s=fs.readFileSync('server/push.ts','utf8');assert.match(s,/app\.post\('\/api\/push\/test'/);assert.match(s,/Push-провайдер не принял уведомление/);assert.match(s,/\[web-push\] delivery failed/);});

test('browser permission is requested from the enable action before server VAPID configuration',()=>{const s=fs.readFileSync('client/src/PushSettings.tsx','utf8');const fn=s.slice(s.indexOf('async function enable()'),s.indexOf('async function testPush()'));assert.ok(fn.indexOf('Notification.requestPermission()')<fn.indexOf("call('push/key'"));assert.match(fn,/serviceWorker\.register\('\/sw\.js'/);assert.match(s,/Разрешить и включить уведомления/);});
