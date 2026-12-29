export type Plan={id:string,name:string,price:number,description:string,status:'active'|'soon'|'hidden',limit:number,online:boolean,options:string[],optionLimits?:{branches?:number}}
export type Pricing={revision:number,plans:Plan[],options:{id:string,name:string,enabled?:boolean}[]}
export const initialPricing:Pricing={revision:1,options:[
 {id:'calendar',name:'Общий календарь и расписания'},
 {id:'services',name:'Каталог услуг с ценами'},
 {id:'branches',name:'Управление несколькими филиалами'},
 {id:'reports',name:'Отчёты по загрузке команды'},
 {id:'push',name:'Push-уведомления'},
 {id:'telegram',name:'Telegram-бот SlotGo'},
 {id:'vk',name:'Уведомления через VK'},
 {id:'sms',name:'SMS через GreenSMS'},
 {id:'crm',name:'CRM и история клиентов',enabled:true}
],plans:[
 {id:'start',name:'Старт',price:0,description:'Для салонов, барбершопов и автосервисов.',status:'active',limit:0,online:true,options:['calendar','services']},
 {id:'business',name:'Бизнес',price:990,description:'Для растущей команды и нескольких филиалов.',status:'active',limit:0,online:true,options:['calendar','services','branches','reports']},
 {id:'professional',name:'Профессиональный',price:1990,description:'Полный набор возможностей SlotGo для профессиональной работы.',status:'active',limit:0,online:true,options:['calendar','services','branches','reports','push','telegram','vk','crm']}
]}
