export type Branch={id:number,name:string,address:string,active:boolean}
export type WeeklyShift={day:number,from:number,to:number}\nexport type Employee={id:number,name:string,role:string,days:number[],from:number,to:number,active:boolean,branch?:number,avatar?:string|null,schedule?:WeeklyShift[]}
export type BillingSummary={balanceKop:number,debtKop:number,nextChargeAt:number,periodStartedAt:number,trialEndsAt:number|null,trialActive:boolean,pendingPlan:{id:string,name:string,price:number}|null,pendingPlanAt:number|null,overdue:boolean,currency:'RUB'}
export type Account={token:string,billing?:BillingSummary,company:string,email:string,owner:string,biz:number,team:Employee[],branches:Branch[],catalog:import('./model').Service[],plan:import('./plans').Plan,yandex_login?:string|null,yandex_first_name?:string|null,yandex_last_name?:string|null,yandex_sex?:string|null,yandex_phone?:string|null,yandex_avatar?:string|null,yandex_email?:string|null}
export type LoadRow={staff:number,branch:number,name:string,count:number,minutes:number,capacity:number,amount:number}
export function working(e:Employee|undefined,day:string,t:number,length:number){
 return !!e?.active && e.days.includes((new Date(day).getUTCDay()+6)%7)&&t>=e.from&&t+length<=e.to
}
