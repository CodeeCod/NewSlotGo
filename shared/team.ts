export type Branch={id:number,name:string,address:string,active:boolean}
export type WeeklyShift={day:number,from:number,to:number}
export type Employee={id:number,name:string,role:string,days:number[],from:number,to:number,active:boolean,branch?:number,avatar?:string|null,version?:number,schedule?:WeeklyShift[]}
export type BillingSummary={balanceKop:number,debtKop:number,nextChargeAt:number,periodStartedAt:number,periodPlanId?:string|null,periodPlanPriceKop?:number|null,periodPriceFixedAt?:number|null,periodPriceSource?:string,currentCatalogPriceKop?:number,nextRenewalPriceKop?:number,priceChanged?:boolean,trialEndsAt:number|null,trialActive:boolean,pendingPlan:{id:string,name:string,price:number}|null,pendingPlanAt:number|null,overdue:boolean,currency:'RUB'}
export type Account={token:string,billing?:BillingSummary,company:string,email:string,owner:string,biz:number,team:Employee[],branches:Branch[],catalog:import('./model').Service[],plan:import('./plans').Plan,yandex_login?:string|null,yandex_first_name?:string|null,yandex_last_name?:string|null,yandex_sex?:string|null,yandex_phone?:string|null,yandex_avatar?:string|null,yandex_email?:string|null}
export type LoadRow={staff:number,branch:number,name:string,count:number,minutes:number,capacity:number,amount:number}
export function weeklyShifts(e:Employee|undefined):WeeklyShift[]{
 if(!e)return []
 if(Array.isArray(e.schedule))return e.schedule
 return e.days.map(day=>({day,from:e.from,to:e.to}))
}
export function working(e:Employee|undefined,day:string,t:number,length:number){
 if(!e?.active)return false
 const weekday=(new Date(day+'T00:00:00Z').getUTCDay()+6)%7
 return weeklyShifts(e).some(shift=>shift.day===weekday&&t>=shift.from&&t+length<=shift.to)
}
export function weeklyCapacity(e:Employee,dayCounts:number[]){
 return weeklyShifts(e).reduce((total,shift)=>total+(dayCounts[shift.day]||0)*(shift.to-shift.from),0)
}
