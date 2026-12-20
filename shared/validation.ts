// Request payload validation shared by the Express API (server/src/routes)
// and the in-browser demo (client/src/services/demoApi.ts), so a malformed
// request is rejected the same way and with the same message on both.
import { badRequest } from './errors.js';
import type { CreateDocumentPayload } from './types.js';

export const MAX_TITLE_LENGTH = 300;
export const MAX_CONTENT_LENGTH = 200_000;
export const MAX_SIGNERS = 20;
export const MAX_NAME_LENGTH = 200;
export const MAX_EMAIL_LENGTH = 320;
export const MAX_ROLE_LENGTH = 200;
export const MAX_CREATOR_NAME_LENGTH = 200;
export const MAX_ID_LENGTH = 128;
export const MAX_PRIVATE_KEY_LENGTH = 8192;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const PRIVATE_KEY_PEM_PATTERN = /^-----BEGIN [A-Z ]*PRIVATE KEY-----[A-Za-z0-9+/=\s]+-----END [A-Z ]*PRIVATE KEY-----$/;

export const SIGNATURE_ALGORITHMS = ['ECDSA_P256_SHA256', 'RSA_PSS_SHA256'] as const;

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asObject(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw badRequest('Request body must be a JSON object');
  }
  return payload as Record<string, unknown>;
}

/** Rejects a request that carries a field the route does not take. */
function rejectUnknownKeys(body: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      const known = allowed.length > 0 ? ` Allowed: ${allowed.join(', ')}.` : ' None are accepted here.';
      throw badRequest(`${where} has an unknown field "${key.slice(0, 40)}".${known}`);
    }
  }
}

/** A document id from a URL path: letters, digits, underscore and hyphen only. */
export function isValidDocumentId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LENGTH && ID_PATTERN.test(id);
}

/** The optional creatorName of a create request, trimmed. Blank means the caller falls back to a default. */
export function parseCreatorName(payload: unknown): string | undefined {
  const body = asObject(payload);
  if (body.creatorName === undefined) return undefined;
  if (typeof body.creatorName !== 'string') throw badRequest('creatorName must be a string');
  const name = body.creatorName.trim();
  if (name.length > MAX_CREATOR_NAME_LENGTH) {
    throw badRequest(`creatorName must be ${MAX_CREATOR_NAME_LENGTH} characters or fewer`);
  }
  return name || undefined;
}

export function parseCreateDocumentPayload(payload: unknown): CreateDocumentPayload {
  const body = asObject(payload);
  rejectUnknownKeys(body, ['title', 'content', 'signers', 'creatorName'], 'The request');

  const title = asString(body.title)?.trim();
  if (!title) throw badRequest('title is required and must be a non-empty string');
  if (title.length > MAX_TITLE_LENGTH) {
    throw badRequest(`title must be ${MAX_TITLE_LENGTH} characters or fewer`);
  }

  const content = asString(body.content)?.trim();
  if (!content) throw badRequest('content is required and must be a non-empty string');
  if (content.length > MAX_CONTENT_LENGTH) {
    throw badRequest(`content must be ${MAX_CONTENT_LENGTH} characters or fewer`);
  }

  const signers = body.signers;
  if (!Array.isArray(signers) || signers.length === 0) {
    throw badRequest('At least one signer is required');
  }
  if (signers.length > MAX_SIGNERS) {
    throw badRequest(`No more than ${MAX_SIGNERS} signers are supported`);
  }

  const parsedSigners = signers.map((raw, idx) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw badRequest(`Signer ${idx + 1} must be an object with name, email and role`);
    }
    rejectUnknownKeys(raw as Record<string, unknown>, ['name', 'email', 'role'], `Signer ${idx + 1}`);
    const { name, email, role } = raw as Record<string, unknown>;

    const trimmedName = asString(name)?.trim();
    if (!trimmedName) throw badRequest(`Signer ${idx + 1} is missing a name`);
    if (trimmedName.length > MAX_NAME_LENGTH) {
      throw badRequest(`Signer ${idx + 1}'s name must be ${MAX_NAME_LENGTH} characters or fewer`);
    }

    const trimmedEmail = asString(email)?.trim();
    if (!trimmedEmail || trimmedEmail.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(trimmedEmail)) {
      throw badRequest(`Signer ${idx + 1} needs a valid email address`);
    }

    const trimmedRole = asString(role)?.trim();
    if (!trimmedRole) throw badRequest(`Signer ${idx + 1} is missing a role`);
    if (trimmedRole.length > MAX_ROLE_LENGTH) {
      throw badRequest(`Signer ${idx + 1}'s role must be ${MAX_ROLE_LENGTH} characters or fewer`);
    }

    return { name: trimmedName, email: trimmedEmail, role: trimmedRole };
  });

  return { title, content, signers: parsedSigners };
}

export interface SignPayload {
  signerId: string;
  privateKeyPem?: string;
}

export function parseSignPayload(payload: unknown): SignPayload {
  const body = asObject(payload);
  rejectUnknownKeys(body, ['signerId', 'privateKeyPem'], 'The request');

  const signerId = asString(body.signerId)?.trim();
  if (!signerId) throw badRequest('signerId is required in request body');
  if (signerId.length > MAX_ID_LENGTH || !ID_PATTERN.test(signerId)) {
    throw badRequest('signerId must use letters, digits, underscores and hyphens only');
  }

  if (body.privateKeyPem !== undefined && typeof body.privateKeyPem !== 'string') {
    throw badRequest('privateKeyPem must be a string');
  }
  const privateKeyPem = asString(body.privateKeyPem)?.trim();
  if (privateKeyPem) {
    if (privateKeyPem.length > MAX_PRIVATE_KEY_LENGTH) {
      throw badRequest(`privateKeyPem must be ${MAX_PRIVATE_KEY_LENGTH} characters or fewer`);
    }
    if (!PRIVATE_KEY_PEM_PATTERN.test(privateKeyPem)) {
      throw badRequest('privateKeyPem must be a PEM encoded private key');
    }
  }
  return privateKeyPem ? { signerId, privateKeyPem } : { signerId };
}

export interface TamperPayload {
  tamperedTitle?: string;
  tamperedContent?: string;
}

export function parseTamperPayload(payload: unknown): TamperPayload {
  const body = asObject(payload);
  rejectUnknownKeys(body, ['tamperedTitle', 'tamperedContent'], 'The request');

  const rawTitle = asString(body.tamperedTitle);
  const rawContent = asString(body.tamperedContent);
  const tamperedTitle = rawTitle !== undefined ? rawTitle.trim() : undefined;
  const tamperedContent = rawContent !== undefined ? rawContent.trim() : undefined;

  if (!tamperedTitle && !tamperedContent) {
    throw badRequest('Provide tamperedTitle and/or tamperedContent to simulate tampering');
  }
  if (tamperedTitle && tamperedTitle.length > MAX_TITLE_LENGTH) {
    throw badRequest(`tamperedTitle must be ${MAX_TITLE_LENGTH} characters or fewer`);
  }
  if (tamperedContent && tamperedContent.length > MAX_CONTENT_LENGTH) {
    throw badRequest(`tamperedContent must be ${MAX_CONTENT_LENGTH} characters or fewer`);
  }

  return {
    ...(tamperedTitle ? { tamperedTitle } : {}),
    ...(tamperedContent ? { tamperedContent } : {}),
  };
}

/** The key pair route takes one optional algorithm, as ?algorithm= (documented) or ?algo= (older name). */
export function parseKeypairQuery(query: unknown): (typeof SIGNATURE_ALGORITHMS)[number] {
  const q = (query && typeof query === 'object' ? query : {}) as Record<string, unknown>;
  rejectUnknownKeys(q, ['algorithm', 'algo'], 'The query');
  const value = q.algorithm ?? q.algo;
  if (value === undefined) return 'ECDSA_P256_SHA256';
  const match = SIGNATURE_ALGORITHMS.find((a) => a === value);
  if (!match) throw badRequest(`algorithm must be one of: ${SIGNATURE_ALGORITHMS.join(', ')}`);
  return match;
}

/** Routes that read no query string reject any that is sent. */
export function rejectQuery(query: unknown): void {
  rejectUnknownKeys((query && typeof query === 'object' ? query : {}) as Record<string, unknown>, [], 'The query');
}
