import Database from 'better-sqlite3'
import {drizzle} from 'drizzle-orm/better-sqlite3'
import {eq} from 'drizzle-orm'
import {visits,type Visit} from '../shared/schema'
import {today,shift,end,minute,profiles} from '../shared/model'
import {normalizePhone} from '../shared/phone'
export const sql=new Database(process.env.SLOTGO_DB||'data.db')
const db=drizzle(sql)
sql.exec('CREATE TABLE IF NOT EXISTS visits(id INTEGER PRIMARY KEY AUTOINCREMENT,biz INTEGER, day TEXT, staff INTEGER, service INTEGER,start INTEGER,name TEXT,phone TEXT); CREATE TABLE IF NOT EXISTS demo(day TEXT PRIMARY KEY)')
for (const row of sql.prepare('SELECT id,phone FROM visits').all() as {id:number,phone:string}[]) {
 const normalized=normalizePhone(row.phone)
 if(normalized&&normalized!==row.phone)sql.prepare('UPDATE visits SET phone=? WHERE id=?').run(normalized,row.id)
}
const clients=['Михаил Ершов','Игорь Петров','Андрей Белов','Сергей Новиков','Павел Зайцев','Денис Лебедев','Артём Васильев','Роман Кузнецов','Олег Попов','Максим Фролов','Никита Морозов','Даниил Смирнов','Антон Крылов','Дмитрий Лукин','Егор Соловьёв','Виктор Ковалёв','Илья Павлов','Ян Котов','Лев Титов','Константин Зуев']
export const all=()=>db.select().from(visits).all()
const seed=sql.transaction(()=>{
 for(let n=-1;n<4;n++){
 const day=shift(today(),n)
 // Первые два профиля используют общий маркер из исходной версии базы.
 const mark=sql.prepare('INSERT OR IGNORE INTO demo VALUES (?)')
 const original=mark.run(day).changes
 for(let biz=0;biz<profiles.length;biz++){
 if(!(biz<2?original:mark.run(day+':'+biz).changes))continue
 const existing=all().filter(v=>v.day===day&&v.biz===biz)
 let k=0
 ;[[[9,0],[11,1],[13.5,0],[16,2],[18.5,0]],[[9.5,1],[12,0],[14.5,1],[17,0]],[[9,2],[10.5,0],[12.5,1],[15.5,0],[18,1]],[[10,0],[11.5,2],[13.5,1],[16.5,0],[19,2]]].forEach((group,i)=>group.forEach(([hour,service])=>{
 const staff=(i+n+4)%4,name=clients[k++]
 const item={staff,service:biz===4?staff:service,start:hour*60,name,phone:'+7 000 000-00-00',day,biz}
 if((n!==0&&k%3===0)||end(item)>1200||existing.some(r=>r.staff===staff&&r.start<end(item)&&end(r)>item.start))return
 existing.push(db.insert(visits).values(item).returning().get())
 }))
 }
 }
})
seed()
export const save=sql.transaction((u:Visit,cancel:boolean)=>{
 const rows=all()
 if(u.id&&!rows.some(r=>r.id===u.id))return null
 if(cancel&&u.id)return db.delete(visits).where(eq(visits.id,u.id)).returning().get()
 if(u.day<today()||u.day===today()&&u.start<=minute()||end(u)>1200||rows.some(r=>r.id!==u.id&&r.biz===u.biz&&r.staff===u.staff&&r.day===u.day&&r.start<end(u)&&end(r)>u.start))return null
 const {id,...data}=u
 return id?db.update(visits).set(data).where(eq(visits.id,id)).returning().get():db.insert(visits).values(data).returning().get()
})
