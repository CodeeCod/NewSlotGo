import { port } from './config'
import express, { Response, NextFunction } from 'express'
import type { Request } from 'express'
import { registerRoutes } from './routes'
import { serveStatic } from './static'
import { createServer } from 'node:http'
import { securityHeaders } from './middleware/security'
import { structuredLogging, setServerStartTime, uptime } from './middleware/logging'
import { rateLimit } from './middleware/rateLimit'
import { sql } from './storage'
import { avatarDir } from './config'
import fs from 'node:fs'
import { sendApiError, sendValidationError } from './api-error'
import { ZodError } from 'zod'

const app = express()
app.disable('x-powered-by')
app.set('trust proxy', 1)
// Amvera terminates HTTPS at its reverse proxy; trust the single platform proxy hop
// so webhook IP validation uses the originating YooKassa address rather than the proxy.
const httpServer = createServer(app)

declare module 'http' {
  interface IncomingMessage {
    rawBody: unknown
  }
}

// Security headers are applied before any route or static response.
app.use(securityHeaders())

app.use(express.json({
  limit: '4.5mb',
  verify: (req, _res, buf) => {
    req.rawBody = buf
  },
}))
app.use(express.urlencoded({ extended: false, limit: '100kb' }))
app.use(structuredLogging())

// Public read access to profile images; uploads remain behind authenticated API routes.
fs.mkdirSync(avatarDir,{recursive:true})
app.use('/avatars',express.static(avatarDir,{fallthrough:false,maxAge:'1d',immutable:true}))

// Support clients that send the session token as a Bearer credential.
app.use('/api', (req, _res, next) => {
  const auth = req.get('Authorization')
  if (auth && /^Bearer\s+/i.test(auth)) {
    req.headers['x-slot'] = auth.slice(7)
  }
  next()
})

// Lightweight health probe, including a real database connectivity check.
app.get('/api/health', (_req, res) => {
  try {
    sql.prepare('SELECT 1').get()
    res.json({ status: 'ok', uptime: uptime(), timestamp: new Date().toISOString(), version: '1.0.0' })
  } catch {
    res.status(503).json({ status: 'degraded', uptime: uptime(), timestamp: new Date().toISOString(), version: '1.0.0' })
  }
})

// Apply limits only to externally callable endpoints; authenticated owner routes
// and static assets retain their existing behavior.
app.use('/api/visits', rateLimit({ windowMs: 60_000, max: 30 }))
app.use('/api/account', rateLimit({ windowMs: 60_000, max: 10 }))
app.use('/api/account', rateLimit({ windowMs: 60_000, max: 5, key: req => `${req.ip}:${String(req.body?.email || '').trim().toLowerCase()}` }))
app.use('/api/account/password', rateLimit({ windowMs: 60_000, max: 5 }))
app.use('/api/auth/yandex', rateLimit({ windowMs: 60_000, max: 10 }))
app.use('/api/platform/access', rateLimit({ windowMs: 60_000, max: 5 }))
app.use('/api/staff/login', rateLimit({ windowMs: 60_000, max: 10 }))
app.use('/api/staff/login', rateLimit({ windowMs: 60_000, max: 5, key: req => `${req.ip}:${String(req.body?.email || '').trim().toLowerCase()}` }))
app.use('/api/staff/password', rateLimit({ windowMs: 60_000, max: 5 }))
app.use('/api/book', rateLimit({ windowMs: 60_000, max: 30 }))

;(async () => {
  await registerRoutes(httpServer, app)
  app.use('/api', (_req, res) => sendApiError(res, 404, 'API-маршрут не найден.'))

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err)
    const rawStatus = Number(err?.status || err?.statusCode || 500)
    const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500
    if (status >= 500) console.error('Internal Server Error:', err)
    if (err instanceof ZodError) return sendValidationError(res, err)
    if (err?.type === 'entity.parse.failed') return sendApiError(res, 400, 'Некорректный JSON в теле запроса.', undefined, 'INVALID_JSON')
    if (err?.type === 'entity.too.large') return sendApiError(res, 413, 'Размер тела запроса превышает допустимый предел.')
    const message = status >= 500
      ? 'Внутренняя ошибка сервера.'
      : (typeof err?.message === 'string' && err.message.trim() ? err.message : 'Не удалось обработать запрос.')
    return sendApiError(res, status, message)
  })

  if (process.env.NODE_ENV === 'production') {
    serveStatic(app)
  } else {
    const { setupVite } = await import('./vite')
    await setupVite(httpServer, app)
  }

  setServerStartTime()
  httpServer.listen({ port, host: '0.0.0.0' }, () => {
    console.log(`SlotGo server running on http://0.0.0.0:${port}`)
  })
})()
