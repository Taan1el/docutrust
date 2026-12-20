import crypto from 'node:crypto';
import type { DocumentRecord } from '../../shared/types.js';

/**
 * A strong ETag for a document: a digest of the whole record as the API sends
 * it, so any change to the text, a signature, the status or the audit trail
 * gives a new tag.
 */
export function documentEtag(doc: DocumentRecord): string {
  const digest = crypto.createHash('sha256').update(JSON.stringify(doc)).digest('base64url');
  return `"${digest.slice(0, 32)}"`;
}

/**
 * If-Match uses strong comparison: `*` matches any current document, and a
 * weak tag (W/"...") never matches. Returns true when the request may go on.
 */
export function ifMatchSatisfied(header: string | undefined, currentEtag: string): boolean {
  if (header === undefined) return true;
  const value = header.trim();
  if (value === '*') return true;
  return value
    .split(',')
    .map((tag) => tag.trim())
    .some((tag) => tag === currentEtag);
}
