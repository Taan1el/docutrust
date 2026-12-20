import React, { useEffect, useRef } from 'react';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** id of the element (usually the heading) that names this dialog for assistive tech. */
  titleId: string;
  children: React.ReactNode;
}

/**
 * Shared dialog chrome for the app's three modals: backdrop, Escape-to-close,
 * initial focus on open, and the aria-labelledby/role wiring assistive tech
 * needs to announce it as a dialog rather than page content.
 */
export const Modal: React.FC<ModalProps> = ({ isOpen, onClose, titleId, children }) => {
  const cardRef = useRef<HTMLDivElement>(null);

  // Focus goes into the dialog when it opens and back to the control that
  // opened it when it closes. If that control is gone (a Sign button that
  // disappears once the signature exists), the main region takes focus, so
  // keyboard users never end up at the top of the page.
  useEffect(() => {
    if (!isOpen) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cardRef.current?.focus();
    return () => {
      if (opener && opener.isConnected && opener !== document.body) {
        opener.focus();
        return;
      }
      const main = document.querySelector<HTMLElement>('main');
      if (main) {
        if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
        main.focus();
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={cardRef}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
};
