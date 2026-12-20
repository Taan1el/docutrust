import { STATUS_CODES } from 'node:http';
import type { Request, Response } from 'express';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json; charset=utf-8';

/**
 * Sends an RFC 9457 problem response. `success` and `error` stay in the body
 * because the client and existing callers read them; `error` repeats `detail`.
 */
export function sendProblem(
  req: Request,
  res: Response,
  status: number,
  detail: string,
  headers: Record<string, string> = {}
): void {
  const body: Record<string, unknown> = {
    type: 'about:blank',
    title: STATUS_CODES[status] ?? 'Error',
    status,
    detail,
    success: false,
    error: detail,
  };
  if (req.id) body.instance = `urn:docutrust:request:${req.id}`;
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.status(status).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(body));
}
