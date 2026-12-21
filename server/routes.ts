import type {Express} from 'express'
import type {Server} from 'node:http'
import {z} from 'zod'
import {profiles} from '../shared/model'
import {all,save} from './storage'
import {ownerRoutes} from './owners'
const input=z.object({id:z.number().int().nonnegative(),biz:z.number().int().min(0).max(profiles.length-1),staff:z.number().int().min(0).max(3),service:z.number().int().min(0).max(3),start:z.number().int().min(540).max(1170).multipleOf(30),day:z.string().date(),name:z.string().trim().min(1).max(48),phone:z.string().max(22),cancel:z.boolean()})
export async function registerRoutes(server:Server,app:Express){
 app.use('/api',(req,res,next)=>{res.set('Access-Control-Allow-Origin','*');res.set('Access-Control-Allow-Headers','Content-Type, X-Slot, Authorization');res.set('Access-Control-Allow-Methods','GET, POST, PUT, DELETE, OPTIONS, HEAD');res.set('Cache-Control','no-store');if(req.method==='OPTIONS'){res.sendStatus(204);return}next()})
 ownerRoutes(app,input.extend({detail:z.string().trim().max(160).optional(),staff:z.number().int().positive(),service:z.number().int().nonnegative(),start:z.number().int().min(540).max(1170).multipleOf(15)}))
 app.get('/api/visits',(_,res)=>res.json(all()))
 app.post('/api/visits',(req,res)=>{
 const p=input.safeParse(req.body)
 if(!p.success){res.sendStatus(400);return}
 const {cancel,...u}=p.data
 if(!cancel&&(!/^\+?[0-9 ()-]+$/.test(u.phone)||!/^\d{10,15}$/.test(u.phone.replace(/\D/g,'')))){res.sendStatus(400);return}
 const result=save.immediate(u,cancel)
 if(!result){res.sendStatus(409);return}
 res.json(result)
 })
 return server
}
