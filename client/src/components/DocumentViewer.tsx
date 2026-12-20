import React from 'react';
import { ShieldCheck } from 'lucide-react';
import type { DocumentRecord, VerificationResult as VerificationData } from '../../../shared/types.js';
import { formatTimestamp, truncateMiddle } from '../utils/format.js';
import { statusOf } from './DocumentList.js';
import { TamperTester, VerificationResult } from './IntegrityPanel.js';

interface DocumentViewerProps {
  document: DocumentRecord | null;
  verification: VerificationData | null;
  onVerify: () => void;
  onOpenSignModal: (signerId: string) => void;
  onTampered: () => void;
  verifying: boolean;
}

export const DocumentViewer: React.FC<DocumentViewerProps> = ({
  document,
  verification,
  onVerify,
  onOpenSignModal,
  onTampered,
  verifying,
}) => {
  if (!document) {
    return <p className="empty-note">Select an agreement in the list to open it.</p>;
  }

  const status = statusOf(document);
  const fingerprints = new Map(
    (verification?.signerVerifications ?? []).map((v) => [v.signerId, v.keyFingerprint])
  );
  const audit = document.auditTrail ?? [];

  return (
    <section className="desk" aria-labelledby="detail-title">
      <div className="sheet-col">
        <article className="sheet">
          <header className="sheet-head">
            <h2 id="detail-title" className="sheet-title" tabIndex={-1}>{document.title}</h2>
            <p className="detail-meta">
              <span className="status">
                <span className={`status-dot ${status.tone}`} aria-hidden="true" />
                {status.label}
              </span>
              <span className="mono" title={document.contentHash}>
                SHA-256 {truncateMiddle(document.contentHash, 12, 8)}
              </span>
              <span className="mono">{document.id}</span>
            </p>
          </header>
          <div className="sheet-text" tabIndex={0} role="region" aria-label="Agreement text">
            {document.content}
          </div>
        </article>

        <TamperTester
          key={[document.id, document.title, document.content].join(' ')}
          document={document}
          onTampered={onTampered}
        />

        <section className="audit" aria-labelledby="audit-title">
          <h3 id="audit-title" className="panel-heading">Audit trail</h3>
          {audit.length === 0 ? (
            <p className="empty-note">No audit events recorded.</p>
          ) : (
            <ol className="dense-list audit-list">
              {audit.map((ev) => (
                <li key={ev.id} className="audit-row">
                  <span className="mono audit-time">{formatTimestamp(ev.timestamp)}</span>
                  <span className="mono audit-action">{ev.action}</span>
                  <span className="audit-actor">{ev.actorName}</span>
                  <span className="mono audit-details">
                    {Object.entries(ev.details ?? {}).map(([key, value]) => {
                      const text = String(value);
                      return (
                        <span key={key} className="audit-kv" title={text}>
                          {key}={truncateMiddle(text, 14, 6)}
                        </span>
                      );
                    })}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <aside className="margin" aria-label="Signatures and verification">
        <button type="button" className="btn btn-secondary margin-verify" onClick={onVerify} disabled={verifying}>
          <ShieldCheck size={16} strokeWidth={1.75} aria-hidden="true" />
          {verifying ? 'Verifying' : 'Verify signatures'}
        </button>

        <h3 className="panel-heading">Signatures</h3>
        <ul className="dense-list">
          {document.signers.map((signer) => {
            const signed = signer.status === 'SIGNED';
            const fingerprint = fingerprints.get(signer.id);
            return (
              <li key={signer.id} className="sig-block">
                {signed ? (
                  <p className="sig-ink" aria-hidden="true">{signer.name}</p>
                ) : (
                  <button type="button" className="btn btn-secondary btn-sign" onClick={() => onOpenSignModal(signer.id)}>
                    Sign as {signer.name}
                  </button>
                )}
                <div className="sig-line">
                  <span className="dense-name">{signer.name}</span>
                  <span className="status">
                    <span className={`status-dot ${signed ? 'ok' : 'warn'}`} aria-hidden="true" />
                    {signed ? 'Signed' : 'Pending'}
                  </span>
                </div>
                <p className="cell-sub">
                  {signer.role}, {signer.email}
                </p>
                {signed && (
                  <dl className="kv">
                    <dt>Key fingerprint</dt>
                    <dd className="mono" title={fingerprint}>
                      {fingerprint ? truncateMiddle(fingerprint, 12, 6) : 'not yet verified'}
                    </dd>
                    <dt>Signature</dt>
                    <dd className="mono" title={signer.signatureHex}>
                      {signer.signatureHex ? truncateMiddle(signer.signatureHex, 12, 6) : 'none'}
                    </dd>
                    <dt>Signed at</dt>
                    <dd className="mono">{formatTimestamp(signer.signedAt)}</dd>
                    {signer.ipAddress && (
                      <>
                        <dt>Client IP</dt>
                        <dd className="mono">{signer.ipAddress}</dd>
                      </>
                    )}
                  </dl>
                )}
              </li>
            );
          })}
        </ul>

        <VerificationResult verification={verification} />
      </aside>
    </section>
  );
};
