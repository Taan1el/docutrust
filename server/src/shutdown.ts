import type { Logger } from './logger.js';

/** The part of http.Server that shutdown uses. */
export interface ClosableServer {
  close(callback?: (err?: Error) => void): unknown;
  closeIdleConnections?(): void;
  closeAllConnections?(): void;
}

export interface ShutdownOptions {
  server: ClosableServer;
  logger: Logger;
  /** Makes /readyz answer 503. */
  markNotReady: () => void;
  closeDatabase: () => void;
  timeoutMs?: number;
  exit?: (code: number) => void;
}

/**
 * Builds the handler for SIGTERM and SIGINT. It fails readiness first so a
 * balancer stops sending traffic, stops accepting connections, closes idle
 * keep-alive connections, lets running requests finish, closes the database,
 * and exits. If that takes longer than the timeout it drops the remaining
 * connections and exits with code 1. Calling it again changes nothing.
 */
export function createShutdown(options: ShutdownOptions): (signal: string) => Promise<void> {
  const { server, logger, markNotReady, closeDatabase, timeoutMs = 10_000, exit = (code) => process.exit(code) } = options;
  let running: Promise<void> | null = null;

  return (signal: string) => {
    if (running) return running;
    logger.info({ event: 'shutdown_started', signal }, 'shutting down');
    markNotReady();

    running = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        logger.error({ event: 'shutdown_forced', timeoutMs }, 'shutdown timed out, dropping open connections');
        server.closeAllConnections?.();
        try {
          closeDatabase();
        } catch {
          // The process is leaving; nothing else can be done about it.
        }
        exit(1);
        resolve();
      }, timeoutMs);
      timer.unref();

      server.close((err) => {
        clearTimeout(timer);
        try {
          closeDatabase();
        } catch (dbErr) {
          logger.error({ err: dbErr }, 'database did not close cleanly');
        }
        if (err) logger.error({ err }, 'server close reported an error');
        logger.info({ event: 'shutdown_complete' }, 'shutdown complete');
        exit(err ? 1 : 0);
        resolve();
      });
      server.closeIdleConnections?.();
    });
    return running;
  };
}
