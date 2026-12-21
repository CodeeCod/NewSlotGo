export type Branch={id:number,name:string,address:string,active:boolean}
export type Employee={id:number,name:string,role:string,days:number[],from:number,to:number,active:boolean,branch?:number,avatar?:string|null}
export type Account={token:string,company:string,email:string,owner:string,biz:number,team:Employee[],branches:Branch[],catalog:import('./model').Service[],plan:import('./plans').Plan}
export type LoadRow={staff:number,branch:number,name:string,count:number,minutes:number,capacity:number,amount:number}
export function working(e:Employee|undefined,day:string,t:number,length:number){
 return !!e?.active && e.days.includes((new Date(day).getUTCDay()+6)%7)&&t>=e.from&&t+length<=e.to
}
