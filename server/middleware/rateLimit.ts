import type { Request, Response, NextFunction } from 'express'

interface Entry { count: number; resetAt: number }
const stores = new Map<string, Entry>()

/** Small in-memory limiter. Use behind a trusted proxy only when Express trust proxy is configured. */
export function rateLimit(options: {
  windowMs?: number
  max?: number
  key?: (req: Request) => string
} = {}) {
  const windowMs = options.windowMs ?? 60_000
  const max = options.max ?? 100
  const keyFn = options.key ?? ((req: Request) => req.ip || req.socket.remoteAddress || 'unknown')

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now()
    const key = keyFn(req)
    let entry = stores.get(key)

    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs }
      stores.set(key, entry)
    }

    if (entry.count >= max) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))))
      res.status(429).json({ message: 'Слишком много запросов. Повторите попытку позже.' })
      return
    }

    entry.count += 1
    next()
  }
}

/** Remove expired keys; callable from tests or a scheduled cleanup. */
export function clearRateLimits() {
  const now = Date.now()
  for (const [key, entry] of stores) {
    if (now >= entry.resetAt) stores.delete(key)
  }
}
