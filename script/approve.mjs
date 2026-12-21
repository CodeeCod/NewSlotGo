import 'dotenv/config'
import Database from 'better-sqlite3'
if(process.env.SUPERADMIN_LOGIN||process.env.SUPERADMIN_PASSWORD)throw Error('Используется вход через конфигурацию. Подтверждение заявок отключено.')
const db=new Database(process.env.SLOTGO_DB||'data.db',{fileMustExist:true})
const code=process.argv[2]?.toUpperCase()
if(!code||!/^[A-F0-9]{16}$/.test(code))throw Error('Укажите идентификатор своей заявки из формы «Суперадминистратор».')
db.transaction(()=>{
 if(db.prepare('SELECT 1 FROM platform_admin').get())throw Error('Администратор уже настроен.')
 const request=db.prepare('SELECT * FROM admin_requests WHERE code=? AND expires>?').get(code,Date.now())
 if(!request)throw Error('Заявка не найдена или срок истёк.')
 db.prepare('INSERT INTO platform_admin(id,email,salt,pass) VALUES(1,?,?,?)').run(request.email,request.salt,request.pass)
 db.prepare('DELETE FROM admin_requests').run()
}).immediate()
console.log('Учётная запись суперадминистратора активирована.')
