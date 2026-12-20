import { rateLimit } from 'express-rate-limit';
import type { Request, Response, RequestHandler } from 'express';
import { sendProblem } from './problem.js';

export interface RateLimitOptions {
  windowMs: number;
  /** Requests per window for any API route. */
  max: number;
  /** Requests per window for routes that sign, verify, generate keys or edit a document. */
  expensiveMax: number;
}

export const DEFAULT_RATE_LIMITS: RateLimitOptions = { windowMs: 60_000, max: 300, expensiveMax: 30 };

function limiter(windowMs: number, limit: number, scope: string): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req: Request, res: Response) => {
      const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
      const seconds = resetTime ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000)) : Math.ceil(windowMs / 1000);
      req.log?.warn({ event: 'rate_limited', scope, route: req.path }, 'rate limit exceeded');
      sendProblem(req, res, 429, 'Too many requests. Wait a moment and try again.', { 'Retry-After': String(seconds) });
    },
  });
}

export function createRateLimiters(options: RateLimitOptions) {
  return {
    general: limiter(options.windowMs, options.max, 'api'),
    expensive: limiter(options.windowMs, options.expensiveMax, 'expensive'),
  };
}
