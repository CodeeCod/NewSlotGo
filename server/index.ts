import { port, trustProxyHops } from './config'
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

const app = express()
app.disable('x-powered-by')
// Only trust the explicitly configured number of reverse-proxy hops.
// Keep the default at 0; set TRUST_PROXY_HOPS only for a known hosting ingress.
app.set('trust proxy', trustProxyHops)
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

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    const status = err.status || err.statusCode || 500
    console.error('Internal Server Error:', err)
    if (res.headersSent) return next(err)
    const message = process.env.NODE_ENV === 'production'
      ? 'Внутренняя ошибка сервера.'
      : err.message || 'Internal Server Error'
    return res.status(status).json({ message })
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
