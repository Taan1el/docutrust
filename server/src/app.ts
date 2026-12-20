import express, { Express, Request, Response, NextFunction } from 'express';
import { pinoHttp } from 'pino-http';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from './db/database.js';
import { initializeSchema } from './db/schema.js';
import { seedDatabase } from './db/seed.js';
import { DocumentRepository } from './repositories/document.repository.js';
import { CryptoService } from './services/crypto.service.js';
import { SigningService } from './services/signing.service.js';
import { DocumentController } from './controllers/document.controller.js';
import { createApiRouter } from './routes/api.routes.js';
import { defaultClientDir } from './config.js';
import { createLogger, serializers, type Logger } from './logger.js';
import { requestId } from './requestId.js';
import { securityHeaders, noStore } from './security.js';
import { createRateLimiters, DEFAULT_RATE_LIMITS, type RateLimitOptions } from './rateLimit.js';
import { sendProblem } from './problem.js';
import { isDocuTrustError } from '../../shared/errors.js';

// The largest legitimate body is a document: 200,000 characters of text, which
// is about 1.2 MB when every character needs a \uXXXX escape. Signing carries
// one signer id and an optional PEM key, so it gets a small limit.
export const JSON_LIMIT = '2mb';
export const SIGN_JSON_LIMIT = '16kb';

export interface AppOptions {
  logger?: Logger;
  /** Hops of proxies to trust for the client address. 0 (the default) trusts none. */
  trustProxy?: number;
  rateLimits?: Partial<RateLimitOptions>;
}

export interface AppContext {
  app: Express;
  db: DatabaseSync;
  repo: DocumentRepository;
  cryptoService: CryptoService;
  signingService: SigningService;
  controller: DocumentController;
  logger: Logger;
  /** Makes /readyz answer 503 and asks clients to close their connections. */
  markShuttingDown: () => void;
}

export function createApp(
  dbPath?: string,
  shouldSeed = true,
  clientDir: string = defaultClientDir,
  options: AppOptions = {}
): AppContext {
  const logger = options.logger ?? createLogger();
  const app = express();
  app.disable('x-powered-by');
  // Off by default: X-Forwarded-For from an untrusted caller must not choose
  // the address that is rate limited and recorded.
  if (options.trustProxy && options.trustProxy > 0) app.set('trust proxy', options.trustProxy);

  let shuttingDown = false;

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      serializers,
      genReqId: (req) => (req as Request).id,
      autoLogging: { ignore: (req) => req.url === '/livez' || req.url === '/readyz' },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
    })
  );
  app.use(securityHeaders());
  app.use((_req, res, next) => {
    if (shuttingDown) res.setHeader('Connection', 'close');
    next();
  });

  const db = createDatabase(dbPath);
  initializeSchema(db);
  if (shouldSeed) {
    seedDatabase(db, logger);
  }

  const repo = new DocumentRepository(db);
  const cryptoService = new CryptoService();
  const signingService = new SigningService(repo, cryptoService);
  const controller = new DocumentController(signingService, cryptoService);

  // /livez only proves the process answers; /readyz also needs the database
  // and turns to 503 as soon as shutdown starts. /api/health stays as it was.
  app.get('/livez', noStore, (_req: Request, res: Response) => {
    res.json({ status: 'alive' });
  });
  app.get('/readyz', noStore, (req: Request, res: Response) => {
    if (shuttingDown) {
      sendProblem(req, res, 503, 'The server is shutting down');
      return;
    }
    try {
      db.prepare('SELECT 1').get();
    } catch (err) {
      req.log.error({ err }, 'readiness check could not reach the database');
      sendProblem(req, res, 503, 'The database is not available');
      return;
    }
    res.json({ status: 'ready' });
  });

  const limiters = createRateLimiters({ ...DEFAULT_RATE_LIMITS, ...options.rateLimits });

  // There is no authentication, so a few cheap guards matter for a locally
  // run API: responses are never cached, and bodies must be JSON, which a
  // cross-site HTML form cannot send without triggering a CORS preflight.
  app.use('/api', limiters.general);
  app.use('/api', noStore);
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if ((req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') && !req.is('application/json')) {
      sendProblem(req, res, 415, 'POST requests must use Content-Type: application/json');
      return;
    }
    next();
  });
  app.use(
    '/api',
    createApiRouter(controller, {
      expensive: limiters.expensive,
      jsonLarge: express.json({ limit: JSON_LIMIT }),
      jsonSmall: express.json({ limit: SIGN_JSON_LIMIT }),
    })
  );
  app.use('/api', (req: Request, res: Response) => {
    sendProblem(req, res, 404, 'Not found');
  });

  // Serve the built client when it exists (production and Docker).
  if (fs.existsSync(path.join(clientDir, 'index.html'))) {
    app.use(express.static(clientDir));
    app.get('*', (req: Request, res: Response, next: NextFunction) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(clientDir, 'index.html'));
    });
  }

  // Global error handler. Reached by body-parser failures (malformed or
  // oversized JSON), by validation errors raised in route parameters, and as
  // a safety net for anything a controller did not catch itself. It never
  // sends a stack trace, a message from a library, SQL or a file path.
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (isDocuTrustError(err)) {
      req.log.warn({ event: 'request_rejected', status: err.status, reason: err.message }, 'request rejected');
      sendProblem(req, res, err.status, err.message);
      return;
    }
    const httpError = err as { type?: string; status?: number } | null;
    switch (httpError?.type) {
      case 'entity.parse.failed':
        sendProblem(req, res, 400, 'Request body must be valid JSON');
        return;
      case 'entity.too.large':
        sendProblem(req, res, 413, 'Request body is too large');
        return;
      case 'encoding.unsupported':
      case 'charset.unsupported':
        sendProblem(req, res, 415, 'Request body uses an unsupported encoding');
        return;
      default:
        break;
    }
    if (typeof httpError?.status === 'number' && httpError.status >= 400 && httpError.status < 500) {
      sendProblem(req, res, httpError.status, 'The request could not be processed');
      return;
    }
    // The real error goes to the log only; unexpected failures (database or
    // crypto library internals) never reach the client.
    req.log.error({ err }, 'unhandled server error');
    sendProblem(req, res, 500, 'Internal server error');
  });

  return {
    app,
    db,
    repo,
    cryptoService,
    signingService,
    controller,
    logger,
    markShuttingDown: () => {
      shuttingDown = true;
    },
  };
}
