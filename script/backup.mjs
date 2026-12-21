import Database from 'better-sqlite3'
import {chmod,mkdir,readdir,stat,unlink} from 'node:fs/promises'
import {dirname,join,resolve} from 'node:path'

const source=resolve(process.env.SLOTGO_DB||'data.db')
const directory=resolve(process.env.SLOTGO_BACKUP_DIR||join(dirname(source),'backups'))
const keep=14

const db=new Database(source,{readonly:true,fileMustExist:true})
let target=''
try{
 await mkdir(directory,{recursive:true,mode:0o700})
 await chmod(directory,0o700)
 const stamp=new Date().toISOString().replace(/[:.]/g,'-')
 target=join(directory,'slotgo-'+stamp+'.sqlite')
 await db.backup(target)
 await chmod(target,0o600)
} catch(error) {
 if(target)await unlink(target).catch(()=>{})
 throw error
} finally {
 db.close()
}

const backups=(await Promise.all((await readdir(directory))
 .filter(name=>/^slotgo-\d{4}-\d{2}-\d{2}T.*\.sqlite$/.test(name))
 .map(async name=>({name,mtime:(await stat(join(directory,name))).mtimeMs}))))
 .sort((a,b)=>b.mtime-a.mtime)

await Promise.all(backups.slice(keep).map(file=>unlink(join(directory,file.name))))
console.log('SQLite backup created:',target)
console.log('Retained backups:',Math.min(backups.length,keep))
