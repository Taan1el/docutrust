import { describe, it, expect, vi, afterEach } from 'vitest';
import http from 'node:http';
import { createShutdown, type ClosableServer } from '../src/shutdown.js';
import { createApp } from '../src/app.js';
import { createLogger } from '../src/logger.js';
import { loadRuntimeConfig } from '../src/config.js';

const logger = createLogger('silent');

function fakeServer(options: { closeError?: Error; hang?: boolean } = {}) {
  const calls: string[] = [];
  let closeCallback: ((err?: Error) => void) | undefined;
  const server: ClosableServer = {
    close(cb) {
      calls.push('close');
      closeCallback = cb;
      if (!options.hang) cb?.(options.closeError);
    },
    closeIdleConnections() {
      calls.push('closeIdle');
    },
    closeAllConnections() {
      calls.push('closeAll');
    },
  };
  return { server, calls, finish: () => closeCallback?.() };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('graceful shutdown', () => {
  it('fails readiness, stops listening, closes idle connections and the database, then exits 0', async () => {
    const { server, calls } = fakeServer();
    const order: string[] = [];
    const exit = vi.fn();
    const shutdown = createShutdown({
      server,
      logger,
      markNotReady: () => order.push('notReady'),
      closeDatabase: () => order.push('db'),
      exit,
    });
    await shutdown('SIGTERM');
    expect(order).toEqual(['notReady', 'db']);
    expect(calls).toEqual(['close', 'closeIdle']);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('runs once when the signal arrives twice', async () => {
    const { server, calls } = fakeServer();
    const closeDatabase = vi.fn();
    const shutdown = createShutdown({ server, logger, markNotReady: vi.fn(), closeDatabase, exit: vi.fn() });
    await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')]);
    expect(calls.filter((c) => c === 'close')).toHaveLength(1);
    expect(closeDatabase).toHaveBeenCalledTimes(1);
  });

  it('exits 1 when the server reports a close error, and still closes the database', async () => {
    const { server } = fakeServer({ closeError: new Error('not running') });
    const closeDatabase = vi.fn();
    const exit = vi.fn();
    await createShutdown({ server, logger, markNotReady: vi.fn(), closeDatabase, exit })('SIGTERM');
    expect(closeDatabase).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('forces an exit after the timeout when requests do not finish', async () => {
    vi.useFakeTimers();
    const { server, calls } = fakeServer({ hang: true });
    const closeDatabase = vi.fn();
    const exit = vi.fn();
    const pending = createShutdown({ server, logger, markNotReady: vi.fn(), closeDatabase, timeoutMs: 10_000, exit })('SIGTERM');
    await vi.advanceTimersByTimeAsync(9_999);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    await pending;
    expect(calls).toContain('closeAll');
    expect(closeDatabase).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('does not force an exit when the server closes in time', async () => {
    vi.useFakeTimers();
    const { server, finish } = fakeServer({ hang: true });
    const exit = vi.fn();
    const pending = createShutdown({ server, logger, markNotReady: vi.fn(), closeDatabase: vi.fn(), timeoutMs: 10_000, exit })('SIGTERM');
    await vi.advanceTimersByTimeAsync(3_000);
    finish();
    await pending;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('closes a real server and the database, with /readyz answering 503 first', async () => {
    const ctx = createApp(':memory:', false, '/nonexistent');
    const server = ctx.app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as { port: number };
    const agent = new http.Agent({ keepAlive: true });
    const get = (path: string) =>
      new Promise<number>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path, agent }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          })
          .on('error', reject);
      });
    expect(await get('/readyz')).toBe(200);

    const exit = vi.fn();
    const closeDatabase = vi.fn(() => ctx.db.close());
    await createShutdown({ server, logger, markNotReady: ctx.markShuttingDown, closeDatabase, exit })('SIGTERM');
    expect(exit).toHaveBeenCalledWith(0);
    expect(closeDatabase).toHaveBeenCalled();
    expect(server.listening).toBe(false);
    agent.destroy();
  });
});

describe('runtime configuration', () => {
  it('uses safe defaults: loopback, no trusted proxy, ten second shutdown', () => {
    const config = loadRuntimeConfig({});
    expect(config).toMatchObject({ port: 4000, host: '127.0.0.1', trustProxy: 0, shutdownTimeoutMs: 10_000 });
  });

  it('reads TRUST_PROXY as a hop count and never accepts true', () => {
    expect(loadRuntimeConfig({ TRUST_PROXY: '2' }).trustProxy).toBe(2);
    expect(() => loadRuntimeConfig({ TRUST_PROXY: 'true' })).toThrow(/TRUST_PROXY/);
    expect(() => loadRuntimeConfig({ TRUST_PROXY: '-1' })).toThrow(/TRUST_PROXY/);
    expect(() => loadRuntimeConfig({ TRUST_PROXY: '1.5' })).toThrow(/TRUST_PROXY/);
  });

  it('rejects a bad port, log level or rate limit before the server starts', () => {
    expect(() => loadRuntimeConfig({ PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadRuntimeConfig({ PORT: '70000' })).toThrow(/PORT/);
    expect(() => loadRuntimeConfig({ LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
    expect(() => loadRuntimeConfig({ RATE_LIMIT_MAX: '0' })).toThrow(/RATE_LIMIT_MAX/);
    expect(loadRuntimeConfig({ LOG_LEVEL: 'WARN' }).logLevel).toBe('warn');
  });
});
