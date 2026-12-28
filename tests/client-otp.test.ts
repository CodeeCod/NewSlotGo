import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const directory=await mkdtemp(join(tmpdir(),'slotgo-client-otp-'))
const previousDb=process.env.SLOTGO_DB
const previousNodeEnv=process.env.NODE_ENV
process.env.SLOTGO_DB=join(directory,'otp.sqlite')
process.env.NODE_ENV='test'
const {sql}=await import('../server/storage')
const provider=await import('../server/sms-provider')
const otp=await import('../server/client-otp')
let lastMessage=''\nlet providerMessageNumber=0
provider.registerSmsProvider({
 id:'otp-test-provider',
 name:'OTP test provider',
 async send(input){
  lastMessage=input.message
  providerMessageNumber+=1\n  return {providerId:'otp-test-provider',providerMessageId:'provider-message-'+providerMessageNumber,status:'accepted'}
 },
})
sql.prepare("UPDATE sms_provider_settings SET provider_id='otp-test-provider' WHERE id=1").run()

after(async()=>{
 sql.close()
 if(previousDb===undefined)delete process.env.SLOTGO_DB
 else process.env.SLOTGO_DB=previousDb
 if(previousNodeEnv===undefined)delete process.env.NODE_ENV
 else process.env.NODE_ENV=previousNodeEnv
 await rm(directory,{recursive:true,force:true})
})

function codeFromMessage(){
 const match=lastMessage.match(/(\d{6})/)
 assert.ok(match,'SMS should contain a six-digit code')
 return match[1]
}

test('CRM phone verification is disabled by default and can be enabled per organization',()=>{
 assert.equal(otp.getClientCrmSettings(77).smsVerificationEnabled,false)
 assert.equal(otp.setClientSmsVerification(77,true).smsVerificationEnabled,true)
 assert.equal(otp.getClientCrmSettings(78).smsVerificationEnabled,false)
})

test('booking OTP is tenant- and purpose-bound, expires, limits attempts and is one-time',async()=>{
 const issued=await otp.requestClientOtp(77,'8 (999) 123-45-67','booking')
 const code=codeFromMessage()
 assert.ok(issued.challengeId)
 assert.match(lastMessage,/Никому не сообщайте/)\n const timeline=sql.prepare('SELECT channel,direction,status,summary,metadata FROM client_interactions WHERE account=77 AND client_id=1').get() as {channel:string;direction:string;status:string;summary:string;metadata:string}\n assert.equal(timeline.channel,'sms');assert.equal(timeline.direction,'outbound');assert.equal(timeline.status,'accepted');assert.match(timeline.summary,/SMS-код/);assert.equal(timeline.metadata,'{}');assert.equal(JSON.stringify(timeline).includes(code),false)
 assert.throws(()=>otp.verifyClientOtp(78,'+79991234567','booking',issued.challengeId,code),/недействителен|истёк/)
 const wrong=code==='000000'?'000001':'000000'
 assert.throws(()=>otp.verifyClientOtp(77,'+79991234567','booking',issued.challengeId,wrong),/Неверный код/)
 const verified=otp.verifyClientOtp(77,'+79991234567','booking',issued.challengeId,code) as {ok:boolean;verificationToken:string}
 assert.equal(verified.ok,true)
 assert.equal(otp.consumeClientPhoneVerification(78,'+79991234567',verified.verificationToken),false)
 assert.equal(otp.consumeClientPhoneVerification(77,'+79990000000',verified.verificationToken),false)
 assert.equal(otp.consumeClientPhoneVerification(77,'+79991234567',verified.verificationToken),true)
 assert.equal(otp.consumeClientPhoneVerification(77,'+79991234567',verified.verificationToken),false)
 assert.throws(()=>otp.verifyClientOtp(77,'+79991234567','booking',issued.challengeId,code),/недействителен|истёк/)
})

test('OTP resend is rate-limited and client history gets a separate scoped session',async()=>{
 const issued=await otp.requestClientOtp(77,'+79991234567','client_history')
 await assert.rejects(otp.requestClientOtp(77,'+79991234567','client_history'),(error:Error&{httpStatus?:number})=>error.httpStatus===429)
 const verified=otp.verifyClientOtp(77,'+79991234567','client_history',issued.challengeId,codeFromMessage()) as {ok:boolean;sessionToken:string}
 assert.equal(otp.getClientHistorySession(77,verified.sessionToken),'+79991234567')
 assert.equal(otp.getClientHistorySession(78,verified.sessionToken),null)
})
