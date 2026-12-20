import helmet from 'helmet';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { APP_CSP } from '../../shared/csp.js';

// The client policy is the Pages one. The header form can also carry the two
// directives a meta tag cannot, and the sheet needs no plugins or framing.
export const HTML_CSP = `${APP_CSP}; object-src 'none'; frame-ancestors 'none'`;
// JSON responses load nothing.
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";

export const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=()';

/** Security headers for every response. Helmet sets HSTS, nosniff, COOP, CORP and friends. */
export function securityHeaders(): RequestHandler[] {
  return [
    helmet({
      // Set below: one policy for HTML, another for the API.
      contentSecurityPolicy: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      crossOriginOpenerPolicy: { policy: 'same-origin' },
      hsts: { maxAge: 31_536_000, includeSubDomains: true },
    }),
    (req: Request, res: Response, next: NextFunction): void => {
      res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
      res.setHeader('Content-Security-Policy', (req.path === '/api' || req.path.startsWith('/api/')) ? API_CSP : HTML_CSP);
      next();
    },
  ];
}

/** Never cache API responses: they hold agreement text and signatures. */
export function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Cache-Control', 'no-store');
  next();
}
