// Индекс профиля хранится в SQLite. Новые направления добавляем только в конец.
export const profiles=[
 {label:'Парикмахерская / барбершоп',demo:'Барбершоп «Форма»',roles:['Топ-барбер','Барбер','Барбер','Топ-барбер'],role:'Барбер',
  items:[['Мужская стрижка',1800,60],['Стрижка и борода',2600,90],['Стрижка машинкой',1200,60],['Оформление бороды',1100,30]]},
 {label:'СТО / автосервис',demo:'СТО «Мотор»',roles:['Механик','Автомеханик','Автомеханик','Механик'],role:'Механик',
  items:[['Замена масла',1500,60],['Диагностика',3000,90],['Шиномонтаж',2400,60],['Замена фильтров',1000,30]]},
 {label:'Шиномонтаж',demo:'Шиномонтаж «Вираж»',roles:['Шиномонтажник','Мастер','Шиномонтажник','Мастер'],role:'Шиномонтажник',post:true,
  detail:'Автомобиль и размер колёс',example:'Kia Rio, 195/55 R16',
  items:[['Сезонная смена шин',2800,60],['Замена колёс в сборе',1400,30],['Балансировка четырёх колёс',1200,60],['Ремонт прокола',700,30]]},
 {label:'Автомойка',demo:'Автомойка «Капля»',roles:['Мойщик','Мойщик','Детейлер','Мойщик'],role:'Мойщик',post:true,
  detail:'Модель и тип кузова',example:'Toyota RAV4, кроссовер',
  items:[['Мойка кузова',700,30],['Комплексная мойка',1500,60],['Уборка салона',900,60],['Мойка с воском',1100,60]]},
 {label:'Салон красоты',demo:'Салон красоты «Лилия»',roles:['Мастер маникюра','Стилист','Бровист','Визажист'],role:'Мастер маникюра',
  detail:'Пожелания к услуге',example:'Нужно снять старое покрытие',
  items:[['Маникюр с покрытием',2200,90],['Укладка волос',1600,60],['Коррекция бровей',900,30],['Вечерний макияж',3000,90]]}
] satisfies {label:string,demo:string,roles:string[],role:string,post?:boolean,detail?:string,example?:string,items:[string,number,number][]}[]
export const businesses=profiles.map(p=>p.demo)
export const names=['Алексей Волков','Анна Соколова','Иван Орлов','Мария Белова']
export const photos=[11,47,12,32]
export const roles=profiles.map(p=>p.roles)
export type Service={id:number,name:string,price:number,minutes:number,active:boolean,retired?:boolean,staffIds?:number[],branchIds?:number[],family?:number}
export type PriceUpdate={prices:Pick<Service,'id'|'price'|'minutes'>[]}
export const serviceOrder=(a:Service,b:Service)=>(a.family??a.id)-(b.family??b.id)
export const offered=(s:Service,branch:number)=>s.branchIds===undefined||s.branchIds.includes(branch)
export const assigned=(s:Service,staff:number,branch:number)=>offered(s,branch)&&(s.staffIds===undefined||s.staffIds.includes(staff))
export const initialCatalog=(biz:number):Service[]=>profiles[biz].items.map(([name,price,minutes],id)=>({id,name,price,minutes,active:true}))
export const now=()=>new Date(Date.now()+10800000)
export const iso=(d:Date)=>d.toISOString().slice(0,10)
export const today=()=>iso(now())
export const minute=()=>now().getUTCHours()*60+now().getUTCMinutes()
export const shift=(d:string,n:number)=>iso(new Date(Date.parse(d)+86400000*n))
export const time=(t:number)=>String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0')
export const end=(v:{biz:number,start:number,service:number})=>v.start+profiles[v.biz].items[v.service][2]
