import type { ApiResponse } from '../../../shared/types.js';

/** True for application/json and any +json type, such as application/problem+json. */
export function isJsonContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const type = contentType.split(';')[0].trim().toLowerCase();
  return type === 'application/json' || type.endsWith('+json');
}

interface ProblemBody extends Partial<ApiResponse<unknown>> {
  detail?: string;
}

/**
 * Reads an API response and returns its data, or throws an Error whose message
 * says what went wrong. Error bodies may be application/problem+json; `detail`
 * and the older `error` field carry the same text. A reply that is not JSON at
 * all (a proxy page, for example) gets the fallback message with the status.
 */
export async function readApiData<T>(res: Response, fallback: string): Promise<T> {
  if (!isJsonContentType(res.headers.get('content-type'))) {
    throw new Error(`${fallback} (the server answered ${res.status}).`);
  }
  let body: ProblemBody;
  try {
    body = (await res.json()) as ProblemBody;
  } catch {
    throw new Error(`${fallback} (the server answered ${res.status}).`);
  }
  if (!res.ok || !body.success || body.data === undefined || body.data === null) {
    let message = body.detail || body.error || fallback;
    const retryAfter = Number(res.headers.get('retry-after'));
    if (res.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0) {
      message = `${message} You can try again in ${retryAfter} ${retryAfter === 1 ? 'second' : 'seconds'}.`;
    }
    throw new Error(message);
  }
  return body.data as T;
}
