import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The compiled server lives in server/dist/server/src because the build also
// picks up ../shared (see server/tsconfig.json), so its own directory is not
// a reliable anchor for other paths, and process.cwd() is not either: it is
// the server/ folder under `npm run dev` (npm sets cwd per workspace) but the
// repo root inside the Docker image (`node server/dist/server/src/index.js`
// run from /app). Instead, walk up from this file to the server package's
// own package.json and resolve every other path from there.
function findServerRoot(startDir: string): string {
  let dir = startDir;
  for (;;) {
    const manifest = path.join(dir, 'package.json');
    if (fs.existsSync(manifest)) {
      try {
        const { name } = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { name?: string };
        if (name === '@docutrust/server') return dir;
      } catch {
        // Unreadable manifest: keep walking up.
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return process.cwd();
    dir = parent;
  }
}

export const serverRoot = findServerRoot(path.dirname(fileURLToPath(import.meta.url)));
export const repoRoot = path.resolve(serverRoot, '..');
export const defaultDbPath = path.join(serverRoot, 'data', 'docutrust.db');
export const defaultClientDir = path.join(repoRoot, 'client', 'dist');

export interface RuntimeConfig {
  port: number;
  host: string;
  dbPath?: string;
  /** Number of proxies in front of the server that set X-Forwarded-For; 0 means none are trusted. */
  trustProxy: number;
  logLevel?: string;
  rateLimitWindowMs: number;
  rateLimitMax: number;
  rateLimitExpensiveMax: number;
  shutdownTimeoutMs: number;
}

function intFrom(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];

/** Reads and checks the environment once at startup, so a bad value stops the server before it listens. */
export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const logLevel = env.LOG_LEVEL?.trim().toLowerCase() || undefined;
  if (logLevel && !LOG_LEVELS.includes(logLevel)) {
    throw new Error(`LOG_LEVEL must be one of: ${LOG_LEVELS.join(', ')}`);
  }
  return {
    port: intFrom(env, 'PORT', 4000, 0, 65535),
    // The API has no authentication, so it listens on loopback unless HOST says otherwise.
    host: env.HOST?.trim() || '127.0.0.1',
    dbPath: env.DOCUTRUST_DB_PATH?.trim() || undefined,
    trustProxy: intFrom(env, 'TRUST_PROXY', 0, 0, 10),
    logLevel,
    rateLimitWindowMs: intFrom(env, 'RATE_LIMIT_WINDOW_MS', 60_000, 1000, 3_600_000),
    rateLimitMax: intFrom(env, 'RATE_LIMIT_MAX', 300, 1, 1_000_000),
    rateLimitExpensiveMax: intFrom(env, 'RATE_LIMIT_EXPENSIVE_MAX', 30, 1, 1_000_000),
    shutdownTimeoutMs: intFrom(env, 'SHUTDOWN_TIMEOUT_MS', 10_000, 1000, 120_000),
  };
}
