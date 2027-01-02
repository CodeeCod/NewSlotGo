import type {Express} from 'express'
import type {Server} from 'node:http'
import {z} from 'zod'
import {profiles} from '../shared/model'
import {ownerRoutes} from './owners'
import {pushRoutes} from './push'
import {registerGreenSmsRoutes} from './greensms'
import {registerSmsTrafficRoutes} from './smstraffic'
import {registerMaxRoutes} from './max'
import {registerGreenSmsAdvancedAnalyticsRoutes} from './greensms-advanced-analytics'
import {registerGreenSmsFinancialRoutes} from './greensms-financial'
import {registerSmsProviderSettingsRoutes} from './sms-provider-settings'
import {audit} from './admin'
import {registerYooKassaWebhookRoutes} from './yookassa'
import {sendApiError} from './api-error'
const input=z.object({id:z.number().int().nonnegative(),biz:z.number().int().min(0).max(profiles.length-1),staff:z.number().int().min(0).max(3),service:z.number().int().min(0).max(3),start:z.number().int().min(540).max(1170).multipleOf(30),day:z.string().date(),name:z.string().trim().min(1).max(48),phone:z.string().max(22),cancel:z.boolean()})
export async function registerRoutes(server:Server,app:Express){
 app.use('/api',(_req,res,next)=>{res.set('Cache-Control','no-store');next()})
 ownerRoutes(app,input.extend({version:z.number().int().positive().optional(),detail:z.string().trim().max(160).optional(),staff:z.number().int().positive(),service:z.number().int().nonnegative(),start:z.number().int().min(540).max(1170).multipleOf(15)}))
 registerYooKassaWebhookRoutes(app)
 registerMaxRoutes(app,audit)
 registerGreenSmsRoutes(app,audit)
 registerSmsTrafficRoutes(app,audit)
 registerSmsProviderSettingsRoutes(app,audit)
 registerGreenSmsAdvancedAnalyticsRoutes(app)
 registerGreenSmsFinancialRoutes(app)
 pushRoutes(app)
 // The former demo endpoint exposed cross-organization visit data and accepted caller-controlled IDs.
 // Keep an explicit Gone response so stale clients fail closed; public booking remains available
 // through the tenant-scoped /api/book/:slug routes registered by ownerRoutes above.
 app.all('/api/visits',(_req,res)=>sendApiError(res,410,'Устаревший API записей отключён. Используйте публичную страницу онлайн-записи организации.'))
 return server
}
