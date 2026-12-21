import type { Request, Response, NextFunction } from 'express'

/**
 * Apply a restrictive baseline for the same-origin application.
 * Keep inline styles for the existing React UI, but never allow inline scripts.
 */
export function securityHeaders() {
  return (req: Request, res: Response, next: NextFunction) => {
    const development = process.env.NODE_ENV !== 'production'
    const directives = [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "script-src 'self'",
      "script-src-attr 'none'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self'" + (development ? " ws: wss:" : ""),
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
    // Only emit HSTS when Express knows this request arrived over HTTPS.
    if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    next()
  }
}
