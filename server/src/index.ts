import { createApp } from './app.js';
import { loadRuntimeConfig } from './config.js';
import { createLogger } from './logger.js';
import { createShutdown } from './shutdown.js';

const logger = createLogger(process.env.LOG_LEVEL);

let config;
try {
  config = loadRuntimeConfig();
} catch (err) {
  logger.fatal({ err }, 'invalid configuration');
  process.exit(1);
}

const ctx = createApp(config.dbPath, true, undefined, {
  logger,
  trustProxy: config.trustProxy,
  rateLimits: {
    windowMs: config.rateLimitWindowMs,
    max: config.rateLimitMax,
    expensiveMax: config.rateLimitExpensiveMax,
  },
});

const server = ctx.app.listen(config.port, config.host, () => {
  logger.info(
    { event: 'server_started', host: config.host, port: config.port, trustProxy: config.trustProxy, nodeEnv: process.env.NODE_ENV ?? null },
    'DocuTrust API listening'
  );
});

const shutdown = createShutdown({
  server,
  logger,
  markNotReady: ctx.markShuttingDown,
  closeDatabase: () => ctx.db.close(),
  timeoutMs: config.shutdownTimeoutMs,
});

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  void shutdown('uncaughtException');
});
process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'unhandled promise rejection');
});
