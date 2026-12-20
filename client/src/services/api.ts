import type {
  DocumentRecord,
  CreateDocumentPayload,
  VerificationResult,
} from '../../../shared/types.js';
import type { TamperPayload } from '../../../shared/validation.js';
import { readApiData } from './http.js';

const API_BASE = '/api';

export async function fetchHealth(): Promise<{ status: string; service: string }> {
  const res = await fetch(`${API_BASE}/health`);
  return res.json();
}

export async function fetchDocuments(): Promise<DocumentRecord[]> {
  const res = await fetch(`${API_BASE}/documents`);
  return readApiData<DocumentRecord[]>(res, 'Failed to fetch documents');
}

export async function fetchDocumentById(id: string): Promise<DocumentRecord> {
  const res = await fetch(`${API_BASE}/documents/${id}`);
  return readApiData<DocumentRecord>(res, 'Failed to fetch document');
}

export async function createDocument(payload: CreateDocumentPayload): Promise<DocumentRecord> {
  const res = await fetch(`${API_BASE}/documents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return readApiData<DocumentRecord>(res, 'Document creation failed');
}

export async function signDocument(
  documentId: string,
  signerId: string,
  privateKeyPem?: string
): Promise<DocumentRecord> {
  const res = await fetch(`${API_BASE}/documents/${documentId}/sign`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ signerId, privateKeyPem }),
  });
  return readApiData<DocumentRecord>(res, 'Signing failed');
}

export async function verifyDocument(documentId: string): Promise<VerificationResult> {
  const res = await fetch(`${API_BASE}/documents/${documentId}/verify`);
  return readApiData<VerificationResult>(res, 'Verification failed');
}

export async function simulateTamper(documentId: string, tamper: TamperPayload): Promise<DocumentRecord> {
  const res = await fetch(`${API_BASE}/documents/${documentId}/tamper`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tamper),
  });
  return readApiData<DocumentRecord>(res, 'Tamper simulation failed');
}
