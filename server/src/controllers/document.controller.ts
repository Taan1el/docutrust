import { Request, Response } from 'express';
import { SigningService } from '../services/signing.service.js';
import { CryptoService } from '../services/crypto.service.js';
import { isDocuTrustError } from '../../../shared/errors.js';
import {
  parseCreatorName,
  parseKeypairQuery,
  parseSignPayload,
  parseTamperPayload,
  rejectQuery,
} from '../../../shared/validation.js';
import type { DocumentRecord } from '../../../shared/types.js';
import { sendProblem } from '../problem.js';
import { documentEtag, ifMatchSatisfied } from '../preconditions.js';

const MAX_USER_AGENT_LENGTH = 256;

/** Control characters (including CR and LF) never belong in a stored header value. */
function cleanHeaderValue(value: string, maxLength: number): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLength);
}

export class DocumentController {
  constructor(
    private signingService: SigningService,
    private cryptoService: CryptoService
  ) {}

  /** Sends a typed DocuTrustError with its own status, or a generic 500 for anything unexpected. */
  private handleError(err: unknown, req: Request, res: Response, fallbackMessage: string): void {
    if (isDocuTrustError(err)) {
      if (err.status >= 500) req.log?.error({ err }, fallbackMessage);
      else req.log?.warn({ event: 'request_rejected', status: err.status, reason: err.message }, 'request rejected');
      sendProblem(req, res, err.status, err.message);
      return;
    }
    // Unexpected failures (database or crypto internals) are logged for
    // diagnosis but never sent to the client verbatim.
    req.log?.error({ err }, fallbackMessage);
    sendProblem(req, res, 500, fallbackMessage);
  }

  private idFrom(req: Request): string {
    return Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  }

  /** Sends a document with its strong ETag. */
  private sendDocument(res: Response, doc: DocumentRecord, status = 200): void {
    res.setHeader('ETag', documentEtag(doc));
    res.status(status).json({ success: true, data: doc });
  }

  /**
   * Honors an optional If-Match header: when it names a version of the
   * document that is no longer current, the edit is refused with 412. Calls
   * without the header go through as before. The check and the edit that
   * follows run in one synchronous turn, so nothing can change in between.
   */
  private preconditionHolds(req: Request, res: Response, id: string): boolean {
    const header = req.headers['if-match'];
    if (header === undefined) return true;
    const current = this.signingService.getDocumentById(id);
    if (!current) return true; // the edit itself answers 404
    const etag = documentEtag(current);
    if (ifMatchSatisfied(header, etag)) return true;
    req.log?.warn({ event: 'precondition_failed', documentId: id }, 'If-Match did not match');
    sendProblem(req, res, 412, 'The agreement changed since you loaded it. Load it again and retry.', { ETag: etag });
    return false;
  }

  health = (_req: Request, res: Response): void => {
    res.json({
      status: 'healthy',
      service: 'docutrust-engine',
      timestamp: new Date().toISOString(),
    });
  };

  listDocuments = (req: Request, res: Response): void => {
    try {
      rejectQuery(req.query);
      const docs = this.signingService.getAllDocuments();
      res.json({ success: true, data: docs });
    } catch (err) {
      this.handleError(err, req, res, 'Failed to list documents');
    }
  };

  getDocumentById = (req: Request, res: Response): void => {
    try {
      rejectQuery(req.query);
      const id = this.idFrom(req);
      const doc = this.signingService.getDocumentById(id);

      if (!doc) {
        sendProblem(req, res, 404, `Document not found: ${id}`);
        return;
      }

      this.sendDocument(res, doc);
    } catch (err) {
      this.handleError(err, req, res, 'Failed to get document');
    }
  };

  createDocument = (req: Request, res: Response): void => {
    try {
      rejectQuery(req.query);
      const creator = parseCreatorName(req.body) ?? 'Web User';
      const doc = this.signingService.createDocument(req.body, creator);
      req.log?.info({ event: 'document_created', documentId: doc.id, signers: doc.signers.length }, 'document created');
      this.sendDocument(res, doc, 201);
    } catch (err) {
      this.handleError(err, req, res, 'Document creation failed');
    }
  };

  signDocument = (req: Request, res: Response): void => {
    try {
      rejectQuery(req.query);
      const id = this.idFrom(req);
      const { signerId, privateKeyPem } = parseSignPayload(req.body);
      if (!this.preconditionHolds(req, res, id)) return;

      // req.ip honors the trust proxy setting; a raw X-Forwarded-For value
      // from an untrusted caller is never recorded.
      const ip = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const rawAgent = req.headers['user-agent'];
      const userAgent = rawAgent ? cleanHeaderValue(rawAgent, MAX_USER_AGENT_LENGTH) : 'DocuTrust-WebClient/1.0';

      const updated = this.signingService.signDocument(id, signerId, privateKeyPem, ip, userAgent);
      req.log?.info({ event: 'document_signed', documentId: id, signerId, status: updated.status }, 'document signed');

      this.sendDocument(res, updated);
    } catch (err) {
      this.handleError(err, req, res, 'Signing failed');
    }
  };

  verifyDocument = (req: Request, res: Response): void => {
    try {
      rejectQuery(req.query);
      const id = this.idFrom(req);
      const result = this.signingService.verifyDocument(id);
      if (result.isTampered) {
        req.log?.warn({ event: 'tamper_detected', documentId: id }, 'verification found a changed agreement');
      }
      res.json({ success: true, data: result });
    } catch (err) {
      this.handleError(err, req, res, 'Verification failed');
    }
  };

  simulateTamper = (req: Request, res: Response): void => {
    try {
      rejectQuery(req.query);
      const id = this.idFrom(req);
      const tamper = parseTamperPayload(req.body);
      if (!this.preconditionHolds(req, res, id)) return;
      const updated = this.signingService.simulateTamper(id, tamper);
      req.log?.info({ event: 'tamper_simulated', documentId: id }, 'tamper simulated');
      this.sendDocument(res, updated);
    } catch (err) {
      this.handleError(err, req, res, 'Tamper simulation failed');
    }
  };

  generateKeypair = (req: Request, res: Response): void => {
    try {
      const algorithm = parseKeypairQuery(req.query);
      const bundle = this.cryptoService.generateKeyPair(algorithm);
      res.json({ success: true, data: bundle });
    } catch (err) {
      this.handleError(err, req, res, 'Keypair generation failed');
    }
  };
}
