import type { Request, Response, NextFunction } from 'express'

let startedAt = Date.now()

export function setServerStartTime() {
  startedAt = Date.now()
}

export function uptime() {
  return Math.floor((Date.now() - startedAt) / 1000)
}

/** Structured API request logging; avoids recording request bodies or credentials. */
export function structuredLogging() {
  return (req: Request, res: Response, next: NextFunction) => {
    const start = Date.now()
    const { method, path } = req

    res.once('finish', () => {
      if (!path.startsWith('/api')) return
      const entry = {
        timestamp: new Date().toISOString(),
        level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
        method,
        path,
        status: res.statusCode,
        duration: Date.now() - start,
        ip: req.ip || req.socket.remoteAddress,
      }
      const line = process.env.NODE_ENV === 'production'
        ? JSON.stringify(entry)
        : `[${entry.timestamp}] ${method} ${path} ${res.statusCode} ${entry.duration}ms`
      if (res.statusCode >= 500) console.error(line)
      else if (res.statusCode >= 400) console.warn(line)
      else console.log(line)
    })

    next()
  }
}
