import pino, { type DestinationStream, type Logger } from 'pino';

export type { Logger };

// Headers and fields that must never reach a log line. Request bodies are
// never logged at all; these paths are a second guard for anything that is.
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  'password',
  'token',
  'secret',
  'authorization',
  'cookie',
  'privateKeyPem',
  'privateKey',
  '*.password',
  '*.token',
  '*.secret',
  '*.authorization',
  '*.cookie',
  '*.privateKeyPem',
  '*.privateKey',
];

const MAX_FIELD_LENGTH = 200;

function clip(value: unknown): unknown {
  return typeof value === 'string' && value.length > MAX_FIELD_LENGTH ? `${value.slice(0, MAX_FIELD_LENGTH)}...` : value;
}

// Only what helps find a request again. No headers, query string or body.
export const serializers = {
  err: pino.stdSerializers.err,
  req: (req: { id?: unknown; method?: string; url?: string; remoteAddress?: string }) => ({
    id: req.id,
    method: req.method,
    url: clip(typeof req.url === 'string' ? req.url.split('?')[0] : req.url),
    remoteAddress: req.remoteAddress,
  }),
  res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
};

/** JSON lines on stdout. Silent under test unless a level is set. */
export function createLogger(level?: string, destination?: DestinationStream): Logger {
  const resolved = level || process.env.LOG_LEVEL || (process.env.NODE_ENV === 'test' ? 'silent' : 'info');
  const options: pino.LoggerOptions = {
    level: resolved,
    base: { service: 'docutrust-engine' },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
    serializers,
  };
  return destination ? pino(options, destination) : pino(options);
}
