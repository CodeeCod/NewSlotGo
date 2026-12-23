import {z} from 'zod'
import {normalizePhone} from './phone'
const field=z.string().trim().max(180).default('')
export const legalDetailsSchema=z.object({
 legalType:z.enum(['ooo','ip','self_employed']),
 legalName:field,
 fullName:field,
 inn:z.string().trim().regex(/^(|\d{10}|\d{12})$/,'ИНН должен содержать 10 или 12 цифр.').default(''),
 kpp:z.string().trim().regex(/^(|\d{9})$/,'КПП должен содержать 9 цифр.').default(''),
 ogrn:z.string().trim().regex(/^(|\d{13})$/,'ОГРН должен содержать 13 цифр.').default(''),
 ogrnip:z.string().trim().regex(/^(|\d{15})$/,'ОГРНИП должен содержать 15 цифр.').default(''),
 legalAddress:field,
 bankName:field,
 bik:z.string().trim().regex(/^(|\d{9})$/,'БИК должен содержать 9 цифр.').default(''),
 bankAccount:z.string().trim().regex(/^(|\d{20})$/,'Расчётный счёт должен содержать 20 цифр.').default(''),
 correspondentAccount:z.string().trim().regex(/^(|\d{20})$/,'Корреспондентский счёт должен содержать 20 цифр.').default(''),
 contactPhone:z.string().trim().max(30).default('').transform(v=>{if(!v)return '';const normalized=normalizePhone(v);if(!normalized)throw new Error('Укажите корректный контактный телефон.');return normalized}),
 contactEmail:z.string().trim().max(200).default('').refine(v=>!v||z.string().email().safeParse(v).success,'Укажите корректную контактную почту.')
}).superRefine((v,ctx)=>{
 for(const key of (v.legalType==='ooo'?['legalName','inn']:['fullName','inn']))if(!v[key as keyof typeof v])ctx.addIssue({code:'custom',path:[key],message:key==='inn'?'Укажите ИНН.':'Заполните обязательное поле.'})
 if(v.legalType==='ooo'&&v.ogrnip)ctx.addIssue({code:'custom',path:['ogrnip'],message:'Для ООО указывается ОГРН, а не ОГРНИП.'})
 if(v.legalType==='ip'&&v.ogrn)ctx.addIssue({code:'custom',path:['ogrn'],message:'Для ИП указывается ОГРНИП.'})
 if(v.legalType!=='ooo'&&v.kpp)ctx.addIssue({code:'custom',path:['kpp'],message:'КПП указывается только для ООО.'})
 if(v.legalType!=='ooo'&&v.legalName)ctx.addIssue({code:'custom',path:['legalName'],message:'Полное наименование юрлица указывается для ООО.'})
})
export type LegalDetails=z.infer<typeof legalDetailsSchema>
