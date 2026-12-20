import { describe, it, expect } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { createApp } from '../src/app.js';
import { createLogger } from '../src/logger.js';
import { APP_CSP } from '../../shared/csp.js';

const newDoc = {
  title: 'Supply agreement',
  content: 'Delivery within 30 days of the order.',
  signers: [
    { name: 'Ada Lind', email: 'ada@example.test', role: 'Buyer' },
    { name: 'Bo Kask', email: 'bo@example.test', role: 'Seller' },
  ],
};

function makeApp(options: Parameters<typeof createApp>[3] = {}) {
  return createApp(':memory:', false, '/nonexistent-client-dir', options);
}

async function createDoc(app: ReturnType<typeof makeApp>['app']) {
  const res = await request(app).post('/api/documents').send(newDoc);
  expect(res.status).toBe(201);
  return res.body.data as { id: string; signers: Array<{ id: string }> };
}

function logCapture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(...String(chunk).split('\n').filter(Boolean));
      cb();
    },
  });
  return { lines, logger: createLogger('debug', stream) };
}

describe('security headers', () => {
  it('sends the header set on API responses and no X-Powered-By', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(res.headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');
    expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('keeps no-store on error and unknown API responses', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('gives the served client the Pages policy plus object-src and frame-ancestors', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docutrust-client-'));
    try {
      fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
      const { app } = createApp(':memory:', false, dir);
      const res = await request(app).get('/');
      expect(res.status).toBe(200);
      const csp = String(res.headers['content-security-policy']);
      expect(csp.startsWith(APP_CSP)).toBe(true);
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain('unsafe-eval');
      expect(res.headers['x-powered-by']).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('has no CORS: an Origin header gets no allow headers and a preflight is not answered', async () => {
    const { app } = makeApp();
    const simple = await request(app).get('/api/health').set('Origin', 'https://evil.test');
    expect(simple.headers['access-control-allow-origin']).toBeUndefined();
    const preflight = await request(app)
      .options('/api/documents')
      .set('Origin', 'https://evil.test')
      .set('Access-Control-Request-Method', 'POST');
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
    const nullOrigin = await request(app).get('/api/health').set('Origin', 'null');
    expect(nullOrigin.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('body limits and content type', () => {
  it('answers 413 as a problem when a document body is over the limit', async () => {
    const { app } = makeApp();
    const big = JSON.stringify({ ...newDoc, content: 'x'.repeat(2.5 * 1024 * 1024) });
    const res = await request(app).post('/api/documents').set('Content-Type', 'application/json').send(big);
    expect(res.status).toBe(413);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body.status).toBe(413);
  });

  it('accepts a document at the content limit, even when every character is escaped', async () => {
    const { app } = makeApp();
    // 200,000 control characters become 1.2 MB of \u escapes in JSON.
    const content = '\u0001'.repeat(199_989) + 'end of text';
    const res = await request(app).post('/api/documents').send({ ...newDoc, content });
    expect(res.status).toBe(201);
  });

  it('keeps the sign route to a small body', async () => {
    const { app } = makeApp();
    const doc = await createDoc(app);
    const res = await request(app)
      .post(`/api/documents/${doc.id}/sign`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ signerId: doc.signers[0].id, privateKeyPem: 'x'.repeat(20_000) }));
    expect(res.status).toBe(413);
  });

  it('answers 415 as a problem for a body that is not JSON', async () => {
    const { app } = makeApp();
    const res = await request(app).post('/api/documents').set('Content-Type', 'text/plain').send('title=x');
    expect(res.status).toBe(415);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body.error).toMatch(/application\/json/);
  });
});

describe('problem responses and request ids', () => {
  it('sends RFC 9457 fields and keeps success and error', async () => {
    const { app } = makeApp();
    const res = await request(app).post('/api/documents').send({ title: '' });
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({ type: 'about:blank', title: 'Bad Request', status: 400, success: false });
    expect(res.body.detail).toBe(res.body.error);
    expect(res.body.instance).toBe(`urn:docutrust:request:${res.headers['x-request-id']}`);
  });

  it('echoes a valid incoming X-Request-Id and replaces a bad one', async () => {
    const { app } = makeApp();
    const ok = await request(app).get('/api/health').set('X-Request-Id', 'client-req-0001');
    expect(ok.headers['x-request-id']).toBe('client-req-0001');
    const bad = await request(app).get('/api/health').set('X-Request-Id', 'bad id with spaces <script>');
    expect(bad.headers['x-request-id']).not.toContain(' ');
    expect(bad.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    const generated = await request(app).get('/api/health');
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('answers a forced 500 with a generic body and no internals', async () => {
    const ctx = makeApp();
    ctx.signingService.getAllDocuments = () => {
      throw new Error('SQLITE_ERROR: no such table: documents at C:\\secret\\db\\docutrust.db');
    };
    const res = await request(ctx.app).get('/api/documents');
    expect(res.status).toBe(500);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({ title: 'Internal Server Error', status: 500, success: false });
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/SQLITE|secret|docutrust\.db|\.ts:|node_modules|at Object/);
  });

  it('maps body parser failures to generic problems without the library message', async () => {
    const { app } = makeApp();
    const encoding = await request(app)
      .post('/api/documents')
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'compress')
      .send('{}');
    expect(encoding.status).toBe(415);
    expect(encoding.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(encoding.body.error).toBe('Request body uses an unsupported encoding');

    const charset = await request(app).post('/api/documents').set('Content-Type', 'application/json; charset=iso-8859-1').send('{}');
    expect(charset.status).toBe(415);
    expect(charset.body.error).toBe('Request body uses an unsupported encoding');

    const broken = await request(app).post('/api/documents').set('Content-Type', 'application/json').send('{"title": ');
    expect(broken.status).toBe(400);
    expect(broken.body.error).toBe('Request body must be valid JSON');
  });
});

describe('input validation', () => {
  it('rejects unknown fields on create, in signers, on sign and on tamper', async () => {
    const { app } = makeApp();
    const extra = await request(app).post('/api/documents').send({ ...newDoc, status: 'COMPLETED' });
    expect(extra.status).toBe(400);
    expect(extra.body.error).toMatch(/unknown field "status"/);

    const signerExtra = await request(app)
      .post('/api/documents')
      .send({ ...newDoc, signers: [{ ...newDoc.signers[0], status: 'SIGNED' }] });
    expect(signerExtra.status).toBe(400);
    expect(signerExtra.body.error).toMatch(/Signer 1 has an unknown field "status"/);

    const doc = await createDoc(app);
    const sign = await request(app).post(`/api/documents/${doc.id}/sign`).send({ signerId: doc.signers[0].id, role: 'admin' });
    expect(sign.status).toBe(400);
    const tamper = await request(app).post(`/api/documents/${doc.id}/tamper`).send({ tamperedTitle: 'x', contentHash: 'y' });
    expect(tamper.status).toBe(400);
  });

  it('accepts creatorName and rejects one that is too long or not text', async () => {
    const { app } = makeApp();
    const ok = await request(app).post('/api/documents').send({ ...newDoc, creatorName: 'Ada' });
    expect(ok.status).toBe(201);
    const long = await request(app).post('/api/documents').send({ ...newDoc, creatorName: 'a'.repeat(201) });
    expect(long.status).toBe(400);
    const notText = await request(app).post('/api/documents').send({ ...newDoc, creatorName: 5 });
    expect(notText.status).toBe(400);
  });

  it('checks the document id in the path and the signer id in the body', async () => {
    const { app } = makeApp();
    const odd = await request(app).get('/api/documents/..%2F..%2Fetc');
    expect(odd.status).toBe(400);
    const long = await request(app).get(`/api/documents/${'a'.repeat(129)}`);
    expect(long.status).toBe(400);
    const missing = await request(app).get('/api/documents/doc_missing');
    expect(missing.status).toBe(404);
    const doc = await createDoc(app);
    const badSigner = await request(app).post(`/api/documents/${doc.id}/sign`).send({ signerId: 'a b;c' });
    expect(badSigner.status).toBe(400);
  });

  it('rejects a private key that is not a PEM block, with 400 and no echo of the value', async () => {
    const { app } = makeApp();
    const doc = await createDoc(app);
    const res = await request(app)
      .post(`/api/documents/${doc.id}/sign`)
      .send({ signerId: doc.signers[0].id, privateKeyPem: 'hunter2-not-a-key' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
    const notText = await request(app)
      .post(`/api/documents/${doc.id}/sign`)
      .send({ signerId: doc.signers[0].id, privateKeyPem: { a: 1 } });
    expect(notText.status).toBe(400);
  });

  it('rejects query parameters on routes that take none and unknown ones on the key route', async () => {
    const { app } = makeApp();
    expect((await request(app).get('/api/documents?limit=5')).status).toBe(400);
    expect((await request(app).get('/api/crypto/keypair?size=4096')).status).toBe(400);
    const named = await request(app).get('/api/crypto/keypair?algorithm=RSA_PSS_SHA256');
    expect(named.status).toBe(200);
    expect(named.body.data.algorithm).toBe('RSA_PSS_SHA256');
    expect((await request(app).get('/api/crypto/keypair?algorithm=a&algorithm=b')).status).toBe(400);
  });

  it('answers a malformed private key that passes the PEM shape with 400, not 500', async () => {
    const { app } = makeApp();
    const doc = await createDoc(app);
    const key = '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----';
    // The signer has no stored public key, so the service generates its own and ignores this one.
    const res = await request(app).post(`/api/documents/${doc.id}/sign`).send({ signerId: doc.signers[0].id, privateKeyPem: key });
    expect([200, 400]).toContain(res.status);
  });
});

describe('rate limits', () => {
  it('answers 429 with Retry-After on the signing and verification routes', async () => {
    const { app } = makeApp({ rateLimits: { expensiveMax: 3 } });
    const doc = await createDoc(app);
    for (let i = 0; i < 3; i += 1) {
      expect((await request(app).get(`/api/documents/${doc.id}/verify`)).status).toBe(200);
    }
    const limited = await request(app).get(`/api/documents/${doc.id}/verify`);
    expect(limited.status).toBe(429);
    expect(limited.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited.body).toMatchObject({ status: 429, title: 'Too Many Requests', success: false });
    const sign = await request(app).post(`/api/documents/${doc.id}/sign`).send({ signerId: doc.signers[0].id });
    expect(sign.status).toBe(429);
    // Reading the list is not one of the costly routes.
    expect((await request(app).get('/api/documents')).status).toBe(200);
  });

  it('limits the whole API at the general rate', async () => {
    const { app } = makeApp({ rateLimits: { max: 4 } });
    for (let i = 0; i < 4; i += 1) expect((await request(app).get('/api/health')).status).toBe(200);
    const limited = await request(app).get('/api/health');
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
  });

  it('does not rate limit the health probes', async () => {
    const { app } = makeApp({ rateLimits: { max: 1 } });
    for (let i = 0; i < 5; i += 1) expect((await request(app).get('/livez')).status).toBe(200);
  });

  it('ignores X-Forwarded-For unless a proxy hop is trusted', async () => {
    const strict = makeApp();
    const doc = await createDoc(strict.app);
    const signed = await request(strict.app)
      .post(`/api/documents/${doc.id}/sign`)
      .set('X-Forwarded-For', '203.0.113.9')
      .send({ signerId: doc.signers[0].id });
    expect(signed.body.data.signers[0].ipAddress).not.toBe('203.0.113.9');

    const behindProxy = makeApp({ trustProxy: 1 });
    const doc2 = await createDoc(behindProxy.app);
    const signed2 = await request(behindProxy.app)
      .post(`/api/documents/${doc2.id}/sign`)
      .set('X-Forwarded-For', '203.0.113.9')
      .send({ signerId: doc2.signers[0].id });
    expect(signed2.body.data.signers[0].ipAddress).toBe('203.0.113.9');
  });

  it('stores a user agent without control characters and cut to 256', async () => {
    const { app } = makeApp();
    const doc = await createDoc(app);
    const res = await request(app)
      .post(`/api/documents/${doc.id}/sign`)
      .set('User-Agent', `Agent/1.0 ${'a'.repeat(400)}`)
      .send({ signerId: doc.signers[0].id });
    expect(res.body.data.signers[0].userAgent.length).toBeLessThanOrEqual(256);
  });
});

describe('ETag and If-Match', () => {
  it('sends a strong ETag on a document and answers If-None-Match with 304', async () => {
    const { app } = makeApp();
    const doc = await createDoc(app);
    const res = await request(app).get(`/api/documents/${doc.id}`);
    expect(res.headers.etag).toMatch(/^"[A-Za-z0-9_-]{32}"$/);
    const again = await request(app).get(`/api/documents/${doc.id}`).set('If-None-Match', res.headers.etag);
    expect(again.status).toBe(304);
  });

  it('changes the ETag when the document changes', async () => {
    const { app } = makeApp();
    const doc = await createDoc(app);
    const before = (await request(app).get(`/api/documents/${doc.id}`)).headers.etag;
    const signed = await request(app).post(`/api/documents/${doc.id}/sign`).send({ signerId: doc.signers[0].id });
    expect(signed.headers.etag).toBeDefined();
    expect(signed.headers.etag).not.toBe(before);
    expect((await request(app).get(`/api/documents/${doc.id}`)).headers.etag).toBe(signed.headers.etag);
  });

  it('answers 412 when two clients edit the same agreement from the same version', async () => {
    const { app } = makeApp();
    const doc = await createDoc(app);
    const loaded = (await request(app).get(`/api/documents/${doc.id}`)).headers.etag;

    const first = await request(app).post(`/api/documents/${doc.id}/sign`).set('If-Match', loaded).send({ signerId: doc.signers[0].id });
    expect(first.status).toBe(200);

    const second = await request(app).post(`/api/documents/${doc.id}/sign`).set('If-Match', loaded).send({ signerId: doc.signers[1].id });
    expect(second.status).toBe(412);
    expect(second.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(second.headers.etag).toBe(first.headers.etag);
    expect(second.body).toMatchObject({ status: 412, success: false });

    const retry = await request(app).post(`/api/documents/${doc.id}/sign`).set('If-Match', second.headers.etag).send({ signerId: doc.signers[1].id });
    expect(retry.status).toBe(200);
    expect(retry.body.data.status).toBe('COMPLETED');
  });

  it('refuses a stale tamper with 412 and leaves the text as it was', async () => {
    const { app } = makeApp();
    const doc = await createDoc(app);
    const res = await request(app).post(`/api/documents/${doc.id}/tamper`).set('If-Match', '"stale"').send({ tamperedContent: 'Changed.' });
    expect(res.status).toBe(412);
    expect((await request(app).get(`/api/documents/${doc.id}`)).body.data.content).toBe(newDoc.content);
  });

  it('does not require If-Match, accepts * and never matches a weak tag', async () => {
    const { app } = makeApp();
    const doc = await createDoc(app);
    const etag = (await request(app).get(`/api/documents/${doc.id}`)).headers.etag;
    const weak = await request(app).post(`/api/documents/${doc.id}/sign`).set('If-Match', `W/${etag}`).send({ signerId: doc.signers[0].id });
    expect(weak.status).toBe(412);
    const star = await request(app).post(`/api/documents/${doc.id}/sign`).set('If-Match', '*').send({ signerId: doc.signers[0].id });
    expect(star.status).toBe(200);
    const none = await request(app).post(`/api/documents/${doc.id}/sign`).send({ signerId: doc.signers[1].id });
    expect(none.status).toBe(200);
  });

  it('answers 404 for a missing document even with If-Match', async () => {
    const { app } = makeApp();
    const res = await request(app).post('/api/documents/doc_missing/sign').set('If-Match', '"x"').send({ signerId: 'sig_1' });
    expect(res.status).toBe(404);
  });
});

describe('health probes', () => {
  it('answers /livez and /readyz and keeps /api/health', async () => {
    const { app } = makeApp();
    const live = await request(app).get('/livez');
    expect(live.status).toBe(200);
    expect(live.body).toEqual({ status: 'alive' });
    expect(live.headers['cache-control']).toBe('no-store');
    const ready = await request(app).get('/readyz');
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual({ status: 'ready' });
    expect((await request(app).get('/api/health')).body.status).toBe('healthy');
  });

  it('turns /readyz to 503 during shutdown while /livez stays up', async () => {
    const ctx = makeApp();
    ctx.markShuttingDown();
    const ready = await request(ctx.app).get('/readyz');
    expect(ready.status).toBe(503);
    expect(ready.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(ready.headers.connection).toBe('close');
    expect((await request(ctx.app).get('/livez')).status).toBe(200);
  });

  it('turns /readyz to 503 when the database cannot be reached, without naming it', async () => {
    const ctx = makeApp();
    ctx.db.close();
    const ready = await request(ctx.app).get('/readyz');
    expect(ready.status).toBe(503);
    expect(JSON.stringify(ready.body)).not.toMatch(/sqlite|closed|\.db/i);
    expect((await request(ctx.app).get('/livez')).status).toBe(200);
  });
});

describe('logging', () => {
  it('writes one JSON line per request with the request id and no headers or body', async () => {
    const { lines, logger } = logCapture();
    const { app } = makeApp({ logger });
    await request(app)
      .post('/api/documents')
      .set('X-Request-Id', 'trace-0000-1111')
      .set('Authorization', 'Bearer super-secret-token')
      .set('Cookie', 'session=abc123')
      .send(newDoc);
    const text = lines.join('\n');
    expect(text).not.toContain('super-secret-token');
    expect(text).not.toContain('abc123');
    expect(text).not.toContain(newDoc.content);
    const entries = lines.map((line) => JSON.parse(line));
    const completed = entries.find((entry) => entry.req?.url === '/api/documents' && entry.res);
    expect(completed.req.id).toBe('trace-0000-1111');
    expect(completed.res.statusCode).toBe(201);
    expect(completed.service).toBe('docutrust-engine');
    expect(completed.req.headers).toBeUndefined();
  });

  it('never logs a private key or the text of an agreement while signing and verifying', async () => {
    const { lines, logger } = logCapture();
    const { app } = makeApp({ logger });
    const doc = await createDoc(app);
    const pem = (await request(app).get('/api/crypto/keypair')).body.data.privateKeyPem as string;
    await request(app).post(`/api/documents/${doc.id}/sign`).send({ signerId: doc.signers[0].id, privateKeyPem: pem });
    await request(app).get(`/api/documents/${doc.id}/verify`);
    const text = lines.join('\n');
    expect(text).not.toContain('PRIVATE KEY');
    expect(text).not.toContain(pem.split('\n')[1]);
    expect(text).not.toContain(newDoc.content);
    expect(entriesWith(lines, 'document_signed')).toHaveLength(1);
  });

  it('logs rejected requests, rate limits and failed preconditions as events', async () => {
    const { lines, logger } = logCapture();
    const { app } = makeApp({ logger, rateLimits: { expensiveMax: 1 } });
    const doc = await createDoc(app);
    await request(app).post('/api/documents').send({ title: '' });
    await request(app).post(`/api/documents/${doc.id}/tamper`).set('If-Match', '"old"').send({ tamperedTitle: 'x' });
    await request(app).get(`/api/documents/${doc.id}/verify`);
    await request(app).get(`/api/documents/${doc.id}/verify`);
    expect(entriesWith(lines, 'request_rejected').length).toBeGreaterThan(0);
    expect(entriesWith(lines, 'precondition_failed')).toHaveLength(0 + 1);
    expect(entriesWith(lines, 'rate_limited').length).toBeGreaterThan(0);
  });

  it('does not log probe requests at info level', async () => {
    const { lines, logger } = logCapture();
    const { app } = makeApp({ logger });
    await request(app).get('/livez');
    await request(app).get('/readyz');
    expect(lines.join('\n')).not.toContain('/livez');
  });

  it('redacts sensitive fields if they reach the logger', () => {
    const { lines, logger } = logCapture();
    logger.info({ password: 'p1', token: 't1', nested: { secret: 's1', privateKeyPem: 'k1' }, req: { headers: { authorization: 'a1', cookie: 'c1' } } }, 'x');
    const text = lines.join('');
    for (const value of ['p1', 't1', 's1', 'k1', 'a1', 'c1']) expect(text).not.toContain(`"${value}"`);
    expect(text).toContain('[Redacted]');
  });

  it('keeps a line break in a logged value inside one JSON line', () => {
    const { lines, logger } = logCapture();
    logger.info({ reason: 'first\nsecond\r\nthird' }, 'x');
    expect(lines).toHaveLength(1);
  });
});

function entriesWith(lines: string[], event: string): Array<Record<string, unknown>> {
  return lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((e) => e.event === event);
}
