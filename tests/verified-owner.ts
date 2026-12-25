export async function registerVerifiedOwner(baseUrl:string,email:string,password:string,owner:string,company:string,biz=0):Promise<{token:string;[key:string]:unknown}>{
 const send=async(path:string,body:unknown)=>fetch(baseUrl+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
 const registered=await send('/api/account/register',{email,password,owner,company,biz})
 if(registered.status!==200)throw Error('Owner registration failed: HTTP '+registered.status+' '+await registered.text())
 const result=await registered.json() as {verificationRequired?:boolean;token?:string}
 if(result.verificationRequired){
  const mail=await import('../server/mail')
  const link=mail.getLastVerificationLinkForTests()
  if(!link)throw Error('Test email verification link was not captured')
  const parsed=new URL(link)
  const verified=await fetch(baseUrl+parsed.pathname+parsed.search)
  if(verified.status!==200)throw Error('Owner email verification failed: HTTP '+verified.status)
  const login=await send('/api/account/login',{email,password})
  if(login.status!==200)throw Error('Verified owner login failed: HTTP '+login.status+' '+await login.text())
  return await login.json() as {token:string;[key:string]:unknown}
 }
 if(result.token)return result as {token:string;[key:string]:unknown}
 throw Error('Owner registration returned neither a verification challenge nor a session')
}
