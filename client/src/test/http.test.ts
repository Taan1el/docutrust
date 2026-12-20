import { describe, it, expect } from 'vitest';
import { isJsonContentType, readApiData } from '../services/http.js';

function reply(status: number, body: unknown, headers: Record<string, string>): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

describe('isJsonContentType', () => {
  it('accepts json and +json types and refuses the rest', () => {
    expect(isJsonContentType('application/json')).toBe(true);
    expect(isJsonContentType('application/json; charset=utf-8')).toBe(true);
    expect(isJsonContentType('application/problem+json; charset=utf-8')).toBe(true);
    expect(isJsonContentType('text/html')).toBe(false);
    expect(isJsonContentType(null)).toBe(false);
  });
});

describe('readApiData', () => {
  it('returns data from a plain JSON success', async () => {
    const res = reply(200, { success: true, data: { id: 'doc_1' } }, { 'content-type': 'application/json' });
    expect(await readApiData<{ id: string }>(res, 'Failed')).toEqual({ id: 'doc_1' });
  });

  it('reads an application/problem+json error and uses its detail', async () => {
    const res = reply(
      400,
      { type: 'about:blank', title: 'Bad Request', status: 400, detail: 'title is required', success: false, error: 'title is required' },
      { 'content-type': 'application/problem+json; charset=utf-8' }
    );
    await expect(readApiData(res, 'Document creation failed')).rejects.toThrow('title is required');
  });

  it('falls back to the older error field when there is no detail', async () => {
    const res = reply(404, { success: false, error: 'Document not found: doc_9' }, { 'content-type': 'application/json' });
    await expect(readApiData(res, 'Failed')).rejects.toThrow('Document not found: doc_9');
  });

  it('says when to try again after a 429', async () => {
    const res = reply(
      429,
      { status: 429, detail: 'Too many requests. Wait a moment and try again.', success: false, error: 'Too many requests. Wait a moment and try again.' },
      { 'content-type': 'application/problem+json', 'retry-after': '12' }
    );
    await expect(readApiData(res, 'Signing failed')).rejects.toThrow(/try again in 12 seconds/);
  });

  it('does not choke on a reply that is not JSON', async () => {
    const res = reply(502, '<html>Bad gateway</html>', { 'content-type': 'text/html' });
    await expect(readApiData(res, 'Failed to fetch documents')).rejects.toThrow('Failed to fetch documents (the server answered 502).');
  });

  it('uses the fallback when a JSON reply has no data and no message', async () => {
    const res = reply(200, { success: true }, { 'content-type': 'application/json' });
    await expect(readApiData(res, 'Verification failed')).rejects.toThrow('Verification failed');
  });
});
