// Separate private preview entry. Only the route, never credentials, is copied.
import {cp,readFile,writeFile, mkdir} from 'node:fs/promises'
import {adminEntry} from '../server/config'
await mkdir('dist/admin',{recursive:true})
await cp('dist/public/assets','dist/admin/assets',{recursive:true})
const template=await readFile('dist/public/index.html','utf8')
await writeFile('dist/admin/index.html',template.replace('<head>','<head><meta name="slotgo-entry" content="'+adminEntry.path+'">'))
