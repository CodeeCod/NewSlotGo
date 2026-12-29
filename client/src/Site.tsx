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
 return <div className={'brand'+(site.name==='SlotGo'?'':' customBrand')} title={site.name} style={{display:'flex',alignItems:'center',gap:8}}>{site.name==='SlotGo'?<><img src="/favicon.svg" alt="" style={{width:'1.1em',height:'1.1em',borderRadius:'0.28em',objectFit:'contain'}}/><span style={{color:'var(--ink)'}}>Slot<span style={{color:'#5948e9'}}>Go</span></span></>:site.name}</div>
}
