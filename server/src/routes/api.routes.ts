import { Router, type RequestHandler } from 'express';
import { DocumentController } from '../controllers/document.controller.js';
import { badRequest } from '../../../shared/errors.js';
import { isValidDocumentId } from '../../../shared/validation.js';

export interface ApiRouterOptions {
  /** Limiter for routes that sign, verify, edit or generate keys. */
  expensive: RequestHandler;
  /** JSON body parsers sized to the largest legitimate request of each kind. */
  jsonLarge: RequestHandler;
  jsonSmall: RequestHandler;
}

export function createApiRouter(controller: DocumentController, { expensive, jsonLarge, jsonSmall }: ApiRouterOptions): Router {
  const router = Router();

  // Every :id in a path is checked once, before any handler runs.
  router.param('id', (_req, _res, next, id: string) => {
    if (!isValidDocumentId(id)) {
      next(badRequest('Document id must use letters, digits, underscores and hyphens only, up to 128 characters'));
      return;
    }
    next();
  });

  router.get('/health', controller.health);
  router.get('/documents', controller.listDocuments);
  router.post('/documents', jsonLarge, controller.createDocument);
  router.get('/documents/:id', controller.getDocumentById);
  // Signing, verification, tampering and key generation do the costly work
  // (hashing, signatures, key generation) or write to the audit trail. The
  // limiter runs before the body is read.
  router.post('/documents/:id/sign', expensive, jsonSmall, controller.signDocument);
  router.get('/documents/:id/verify', expensive, controller.verifyDocument);
  router.post('/documents/:id/tamper', expensive, jsonLarge, controller.simulateTamper);
  router.get('/crypto/keypair', expensive, controller.generateKeypair);

  return router;
}
