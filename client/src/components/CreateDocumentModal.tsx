import React, { useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { createDocument } from '../services/index.js';
import { Modal } from './Modal.js';
import { ErrorSummary, type FieldProblem } from './ErrorSummary.js';
import {
  MAX_CONTENT_LENGTH,
  MAX_EMAIL_LENGTH,
  MAX_NAME_LENGTH,
  MAX_ROLE_LENGTH,
  MAX_TITLE_LENGTH,
} from '../../../shared/validation.js';

interface CreateDocumentModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (newDocId: string) => void;
}

const EMPTY_SIGNER = { name: '', email: '', role: '' };
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type SignerDraft = { name: string; email: string; role: string };

/** What is wrong with the form, as messages that say how to fix it. Entirely empty signer rows are ignored. */
function findProblems(title: string, content: string, signers: SignerDraft[]): FieldProblem[] {
  const problems: FieldProblem[] = [];
  if (!title.trim()) problems.push({ fieldId: 'doc-title-input', message: 'Enter a title for the agreement.' });
  if (!content.trim()) problems.push({ fieldId: 'doc-content-input', message: 'Enter the agreement text.' });

  const started = signers
    .map((signer, idx) => ({ signer, idx }))
    .filter(({ signer }) => signer.name.trim() || signer.email.trim() || signer.role.trim());
  if (started.length === 0) {
    problems.push({ fieldId: 'signer-name-0', message: 'Add at least one signer: enter a name, an email address and a role.' });
  }
  for (const { signer, idx } of started) {
    const who = `signer ${idx + 1}`;
    if (!signer.name.trim()) problems.push({ fieldId: `signer-name-${idx}`, message: `Enter a name for ${who}.` });
    const email = signer.email.trim();
    if (!email) {
      problems.push({ fieldId: `signer-email-${idx}`, message: `Enter an email address for ${who}, for example name@example.com.` });
    } else if (!EMAIL_PATTERN.test(email)) {
      problems.push({ fieldId: `signer-email-${idx}`, message: `The email address for ${who} needs an @ and a domain, for example name@example.com.` });
    }
    if (!signer.role.trim()) problems.push({ fieldId: `signer-role-${idx}`, message: `Enter a role for ${who}, for example Buyer.` });
  }
  return problems;
}

export const CreateDocumentModal: React.FC<CreateDocumentModalProps> = ({ isOpen, onClose, onCreated }) => {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [signers, setSigners] = useState<Array<{ name: string; email: string; role: string }>>([{ ...EMPTY_SIGNER }]);
  const [loading, setLoading] = useState(false);
  const [problems, setProblems] = useState<FieldProblem[]>([]);
  const problemFor = (fieldId: string) => problems.find((problem) => problem.fieldId === fieldId);
  const fieldProps = (fieldId: string) => {
    const problem = problemFor(fieldId);
    return problem ? { 'aria-invalid': true as const, 'aria-describedby': `${fieldId}-error` } : {};
  };
  const fieldError = (fieldId: string) => {
    const problem = problemFor(fieldId);
    return problem ? <p id={`${fieldId}-error`} className="field-error">{problem.message}</p> : null;
  };

  const handleAddSigner = () => setSigners([...signers, { ...EMPTY_SIGNER }]);

  /** Index of the signer row that should take focus once a removed row is gone. */
  const focusAfterRemove = useRef<number | null>(null);
  useEffect(() => {
    if (focusAfterRemove.current === null) return;
    document.getElementById(`signer-name-${focusAfterRemove.current}`)?.focus();
    focusAfterRemove.current = null;
  }, [signers]);

  const handleRemoveSigner = (idx: number) => {
    if (signers.length <= 1) return;
    focusAfterRemove.current = Math.min(idx, signers.length - 2);
    setSigners(signers.filter((_, i) => i !== idx));
    setProblems([]);
  };

  const handleSignerChange = (idx: number, field: 'name' | 'email' | 'role', val: string) => {
    const updated = [...signers];
    updated[idx] = { ...updated[idx], [field]: val };
    setSigners(updated);
  };

  const handleSubmit = async () => {
    const found = findProblems(title, content, signers);
    if (found.length > 0) {
      setProblems(found);
      return;
    }

    const filledSigners = signers
      .filter((s) => s.name.trim() || s.email.trim() || s.role.trim())
      .map((s) => ({ name: s.name.trim(), email: s.email.trim(), role: s.role.trim() }));

    try {
      setLoading(true);
      setProblems([]);
      const newDoc = await createDocument({ title, content, signers: filledSigners });
      setTitle('');
      setContent('');
      setSigners([{ ...EMPTY_SIGNER }]);
      onCreated(newDoc.id);
      onClose();
    } catch (err) {
      setProblems([{ message: err instanceof Error ? err.message : 'The agreement could not be created. Try again.' }]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} titleId="create-document-title">
      <div className="modal-header">
        <h2 id="create-document-title" className="modal-title">New agreement</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
          <X size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="modal-body" role="region" tabIndex={0} aria-label="Agreement details">
        <ErrorSummary id="create-document-errors" problems={problems} />
        <div className="field">
          <label className="field-label" htmlFor="doc-title-input">Title</label>
          <input
            id="doc-title-input"
            type="text"
            value={title}
            maxLength={MAX_TITLE_LENGTH}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Master services agreement"
            {...fieldProps('doc-title-input')}
          />
          {fieldError('doc-title-input')}
        </div>

        <div className="field">
          <label className="field-label" htmlFor="doc-content-input">Agreement text</label>
          <textarea
            id="doc-content-input"
            rows={6}
            value={content}
            maxLength={MAX_CONTENT_LENGTH}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Type or paste the terms here"
            {...fieldProps('doc-content-input')}
          />
          {fieldError('doc-content-input')}
        </div>

        <fieldset className="signer-fieldset">
          <legend className="field-label">Signers</legend>
          {signers.map((s, idx) => (
            <div key={idx} className="signer-group">
              <div className="signer-row">
                <label className="visually-hidden" htmlFor={`signer-name-${idx}`}>
                  Signer {idx + 1} full name
                </label>
                <input
                  id={`signer-name-${idx}`}
                  type="text"
                  placeholder="Full name"
                  value={s.name}
                  maxLength={MAX_NAME_LENGTH}
                  onChange={(e) => handleSignerChange(idx, 'name', e.target.value)}
                  {...fieldProps(`signer-name-${idx}`)}
                />
                <label className="visually-hidden" htmlFor={`signer-email-${idx}`}>
                  Signer {idx + 1} email address
                </label>
                <input
                  id={`signer-email-${idx}`}
                  type="email"
                  placeholder="Email address"
                  value={s.email}
                  maxLength={MAX_EMAIL_LENGTH}
                  onChange={(e) => handleSignerChange(idx, 'email', e.target.value)}
                  {...fieldProps(`signer-email-${idx}`)}
                />
                <label className="visually-hidden" htmlFor={`signer-role-${idx}`}>
                  Signer {idx + 1} role
                </label>
                <input
                  id={`signer-role-${idx}`}
                  type="text"
                  placeholder="Role"
                  value={s.role}
                  maxLength={MAX_ROLE_LENGTH}
                  onChange={(e) => handleSignerChange(idx, 'role', e.target.value)}
                  {...fieldProps(`signer-role-${idx}`)}
                />
                {signers.length > 1 && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => handleRemoveSigner(idx)}
                    aria-label={`Remove signer ${idx + 1}`}
                  >
                    <X size={18} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                )}
              </div>
              {(['name', 'email', 'role'] as const).map((field) => fieldError(`signer-${field}-${idx}`))}
            </div>
          ))}
          <button type="button" className="btn btn-secondary" onClick={handleAddSigner}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            Add signer
          </button>
        </fieldset>

      </div>

      <div className="modal-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={loading}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" onClick={handleSubmit} disabled={loading}>
          {loading ? 'Hashing' : 'Create and hash agreement'}
        </button>
      </div>
    </Modal>
  );
};
