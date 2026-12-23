import type { Request, Response, NextFunction } from 'express'
import { randomBytes } from 'node:crypto'

/**
 * Apply a restrictive same-origin baseline. A per-response nonce permits only
 * the trusted, server-generated Yandex Metrica bootstrap when it is enabled.
 */
export function securityHeaders() {
  return (req: Request, res: Response, next: NextFunction) => {
    const development = process.env.NODE_ENV !== 'production'
    const nonce = randomBytes(18).toString('base64')
    res.locals.cspNonce = nonce
    const directives = [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "frame-src 'self' https://mc.yandex.ru",
      `script-src 'self' 'nonce-${nonce}' https://mc.yandex.ru`,
      "script-src-attr 'none'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self' https://mc.yandex.ru https://mc.yandex.com wss://mc.yandex.ru" + (development ? " ws: wss:" : ""),
      "manifest-src 'self'",
      "worker-src 'self' blob:",
    ]
    res.setHeader('Content-Security-Policy', directives.join('; '))
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.removeHeader('X-Powered-By')
    if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    next()
  }
}
