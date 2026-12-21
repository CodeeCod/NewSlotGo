import {API_BASE} from './lib/queryClient'
export const site={name:'SlotGo',url:'',registration:true,pricing:{revision:0,plans:[],options:[]} as import('@shared/plans').Pricing}
export async function loadSite(){
 const response=await fetch(API_BASE+'/api/site',{cache:'no-store'})
 if(!response.ok)throw Error('site')
 const rates=await fetch(API_BASE+'/api/plans',{cache:'no-store'})
 if(!rates.ok)throw Error('plans')
 site.pricing=await rates.json()
 const data=await response.json()
 site.name=data.name
 site.url=data.url
 site.registration=data.registration
}
export function Brand(){
 return <div className={'brand'+(site.name==='SlotGo'?'':' customBrand')} title={site.name}>{site.name==='SlotGo'?<>Slot<span>Go</span></>:site.name}</div>
}
