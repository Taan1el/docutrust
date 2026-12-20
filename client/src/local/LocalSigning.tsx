import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent, type RefObject } from 'react';
import { BadgeCheck, Check, Copy, Download, FileCheck2, FileUp, KeyRound, PenLine, ShieldCheck, Trash2, Upload, X } from 'lucide-react';
import { formatTimestamp } from '../utils/format.js';
import { downloadFile } from './files.js';
import { readDurability, requestDurability, saveFailureMessage, type StorageDurability } from './durability.js';
import { ErrorSummary, type FieldProblem } from '../components/ErrorSummary.js';
import { loadWorkspaceSnapshot, saveWorkspace, WorkspaceConflictError } from './workspace.js';
import { checkFileSize, createIdentity, describeFile, formatFingerprint, keyFingerprint, MAX_BUNDLE_BYTES, MAX_FILE_BYTES, parseBundle, serializeBundle, signFile, validatePublicKeyJwk, verifyFacts, verifyFile, verifySignatures, type SignatureBundle, type SignatureCheck, type SigningIdentity } from './signatures.js';
import { addKnownKey, findKnownKey, MAX_KNOWN_KEY_NAME, MAX_KNOWN_KEYS_BYTES, mergeKnownKeys, parseKnownKey, parseKnownKeysFile, planKnownKeysImport, removeKnownKey, renameKnownKey, serializeKnownKeys, type KnownKeyConflict, type KnownKey } from './knownKeys.js';
import './signing.css';

export interface LocalSigningWorkspace {
  version: 1;
  identity?: SigningIdentity;
  bundles: SignatureBundle[];
  /** Fingerprints the user compared with their owner and saved under a name. Missing in workspaces saved before known keys. */
  knownKeys?: KnownKey[];
}

type FileVerification = Awaited<ReturnType<typeof verifyFile>>;
const emptyWorkspace: LocalSigningWorkspace = { version: 1, bundles: [] };
const backupSessionKey = 'docutrust-backup-reminder';

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : 'The operation could not finish. Try again.';
}

function backupSeen(): boolean {
  try { return sessionStorage.getItem(backupSessionKey) === 'seen'; }
  catch { return false; }
}

function markBackupSeen(): void {
  try { sessionStorage.setItem(backupSessionKey, 'seen'); }
  catch { /* The signing workspace can still work when session storage is unavailable. */ }
}

function restoreWorkspace(value: unknown): { workspace: LocalSigningWorkspace; warnings: string[] } {
  if (value === null) return { workspace: emptyWorkspace, warnings: [] };
  const warnings: string[] = [];
  const saved = value && typeof value === 'object' ? value as Partial<LocalSigningWorkspace> : {};
  if (saved.version !== 1) warnings.push('Saved signing data has an unsupported version.');
  let identity: SigningIdentity | undefined;
  if (saved.identity !== undefined) {
    try {
      const candidate = saved.identity;
      const key = candidate?.privateKey;
      if (typeof candidate?.name !== 'string' || !candidate.name.trim()
        || key?.type !== 'private' || key.extractable !== false || key.algorithm?.name !== 'ECDSA'
        || (key.algorithm as EcKeyAlgorithm).namedCurve !== 'P-256' || !key.usages?.includes('sign')
        || typeof candidate.createdAt !== 'string' || !Number.isFinite(Date.parse(candidate.createdAt))) {
        throw new Error('The saved signing key could not be read.');
      }
      identity = { ...candidate, publicKeyJwk: validatePublicKeyJwk(candidate.publicKeyJwk, 'Saved signing identity') };
    } catch (reason) { warnings.push(errorMessage(reason)); }
  }
  const bundles: SignatureBundle[] = [];
  if (!Array.isArray(saved.bundles)) warnings.push('Saved signature bundles could not be read.');
  else saved.bundles.forEach((bundle, index) => {
    try { bundles.push(parseBundle(JSON.stringify(bundle), `Saved bundle ${index + 1}`)); }
    catch (reason) { warnings.push(errorMessage(reason)); }
  });
  const knownKeys: KnownKey[] = [];
  if (saved.knownKeys !== undefined) {
    if (!Array.isArray(saved.knownKeys)) warnings.push('Saved known keys could not be read.');
    else saved.knownKeys.forEach((entry, index) => {
      try {
        const key = parseKnownKey(entry, `Saved known key ${index + 1}`);
        if (knownKeys.some((item) => item.fingerprint === key.fingerprint)) throw new Error(`Saved known key ${index + 1}: this fingerprint is already in the list.`);
        knownKeys.push(key);
      } catch (reason) { warnings.push(errorMessage(reason)); }
    });
  }
  return { workspace: { version: 1, ...(identity ? { identity } : {}), bundles, ...(knownKeys.length ? { knownKeys } : {}) }, warnings };
}

function bundleKey(bundle: SignatureBundle): string {
  return `${bundle.file.sha256}:${bundle.file.size}:${bundle.file.name}`;
}

function signatureKey(record: SignatureBundle['signatures'][number]): string {
  return JSON.stringify([record.signer, record.signedAt, record.signature, Object.entries(record.publicKeyJwk).sort(([left], [right]) => left.localeCompare(right))]);
}

function mergeBundle(existing: SignatureBundle | undefined, incoming: SignatureBundle, filename: string): SignatureBundle {
  const signatures = existing ? [...existing.signatures] : [];
  const records = new Set(signatures.map(signatureKey));
  for (const record of incoming.signatures) {
    if (!records.has(signatureKey(record))) { signatures.push(record); records.add(signatureKey(record)); }
  }
  return parseBundle(JSON.stringify({ ...incoming, signatures }), filename);
}

function byteLabel(size: number): string {
  return `${size.toLocaleString('en-US')} ${size === 1 ? 'byte' : 'bytes'}`;
}

const FILE_LIMIT_LABEL = `${MAX_FILE_BYTES / (1024 * 1024)} MiB`;

function sameFileBytes(bundle: SignatureBundle, facts: { size: number; sha256?: string | undefined }): boolean {
  return bundle.file.size === facts.size && bundle.file.sha256 === facts.sha256;
}

interface KeyFingerprintProps {
  jwk?: JsonWebKey;
  /** Use when the fingerprint is already known, for example from a verification result. */
  fingerprint?: string | undefined;
  label: string;
  onCopy?: (fingerprint: string) => void;
}

/** RFC 7638 thumbprint of a public key, grouped in fours. Compare it with the signer through another channel. */
function KeyFingerprint({ jwk, fingerprint, label, onCopy }: KeyFingerprintProps) {
  const [computed, setComputed] = useState<string | null>(null);
  useEffect(() => {
    if (fingerprint !== undefined || !jwk) return;
    let active = true;
    setComputed(null);
    keyFingerprint(jwk).then((value) => { if (active) setComputed(value); }).catch(() => { if (active) setComputed(''); });
    return () => { active = false; };
  }, [jwk, fingerprint]);
  const value = fingerprint ?? (jwk ? computed : '');
  return <div className="local-fingerprint">
    <p className="local-fingerprint-label">Key fingerprint</p>
    {value === null ? <p className="local-fingerprint-label">Calculating</p>
      : value ? <p className="mono local-fingerprint-value">{formatFingerprint(value)}</p>
      : <p className="local-fingerprint-label">Not available for this key.</p>}
    {onCopy && value && <button type="button" className="btn btn-secondary local-copy" aria-label={`Copy key fingerprint for ${label}`} onClick={() => onCopy(value)}><Copy size={16} strokeWidth={1.75} aria-hidden="true" />Copy</button>}
  </div>;
}

interface KeyStatusProps {
  fingerprint: string | undefined;
  signer: string;
  knownKeys: readonly KnownKey[];
  ownFingerprint: string | null;
}

function countKeys(count: number): string {
  return `${count} known ${count === 1 ? 'key' : 'keys'}`;
}

/** Names that stayed as the user saved them although the imported file names the key differently. */
function keptNames(conflicts: readonly KnownKeyConflict[]): string {
  if (!conflicts.length) return '';
  const list = conflicts.map((conflict) => `${conflict.savedName} (the file says ${conflict.fileName})`).join(', ');
  return ` Saved names are kept for ${list}. To use a name from the file, rename the saved key.`;
}

/** Says whether a signature's key is the user's own, a known key, or unknown. Signer names in a bundle are chosen by the signer. */
function KeyStatus({ fingerprint, signer, knownKeys, ownFingerprint }: KeyStatusProps) {
  if (!fingerprint) return null;
  if (fingerprint === ownFingerprint) return <p className="local-key-status local-ok">Your signing key</p>;
  const known = findKnownKey(knownKeys, fingerprint);
  if (!known) return <p className="local-key-status local-warn">Unknown key</p>;
  return <p className="local-key-status local-ok">Known key: {known.name}
    {known.name !== signer && <span className="cell-sub local-key-alias">The bundle names this signer {signer}.</span>}
  </p>;
}

interface ImportDialogProps {
  onClose: () => void;
  onImport: (file: File) => Promise<void>;
  returnFocus: RefObject<HTMLButtonElement | null>;
}

function ImportDialog({ onClose, onImport, returnFocus }: ImportDialogProps) {
  const id = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<FieldProblem[]>([]);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.focus();
    const keepFocusInDialog = (event: FocusEvent) => {
      if (event.target instanceof Node && dialog && !dialog.contains(event.target)) dialog.focus();
    };
    document.addEventListener('focusin', keepFocusInDialog);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('focusin', keepFocusInDialog);
      document.body.style.overflow = previousOverflow;
      returnFocus.current?.focus();
    };
  }, [returnFocus]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus();
  }, [busy]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file) { setProblems([{ fieldId: `${id}-file`, message: 'Choose a signature bundle JSON file, up to 2 MiB, then select Import bundle.' }]); return; }
    setBusy(true); setProblems([]);
    try { await onImport(file); onClose(); }
    catch (reason) { setProblems([{ fieldId: `${id}-file`, message: errorMessage(reason) }]); }
    finally { setBusy(false); }
  }

  return <div className="modal-backdrop local-import-backdrop" onClick={() => { if (!busy) onClose(); }}>
    <div ref={dialogRef} className="modal-card" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} tabIndex={-1}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) { event.preventDefault(); onClose(); }
        if (event.key !== 'Tab') return;
        const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href], [tabindex="0"]') ?? []);
        const first = controls[0]; const last = controls[controls.length - 1];
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) { event.preventDefault(); first.focus(); }
      }}>
      <form onSubmit={(event) => void submit(event)}>
        <header className="modal-header">
          <h2 id={`${id}-title`} className="modal-title">Import signature bundle</h2>
          <button type="button" className="icon-btn" aria-label="Close import dialog" disabled={busy} onClick={onClose}><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
        </header>
        <div className="modal-body" role="region" tabIndex={0} aria-label="Signature bundle import">
          <p id={`${id}-description`}>Choose a JSON signature bundle up to 2 MiB. It contains file details, public keys, and signatures. Existing signatures for the same file are kept. You will also need the original file to verify it.</p>
          <ErrorSummary id={`${id}-errors`} problems={problems} />
          <label className="field local-file-field"><span className="field-label">Signature bundle JSON file</span>
            <input id={`${id}-file`} type="file" accept=".json,application/json" disabled={busy} aria-invalid={problems.length ? true : undefined} onChange={(event) => { setFile(event.target.files?.[0] ?? null); setProblems([]); }} />
          </label>
          {file && <p className="mono local-wrap">{file.name}</p>}
        </div>
        <footer className="modal-footer">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}><Upload size={16} strokeWidth={1.75} aria-hidden="true" />{busy ? 'Importing bundle' : 'Import bundle'}</button>
        </footer>
      </form>
    </div>
  </div>;
}

export function LocalSigning() {
  const id = useId();
  const [workspace, setWorkspace] = useState<LocalSigningWorkspace>(emptyWorkspace);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [verification, setVerification] = useState<FileVerification | null>(null);
  const [tamperResult, setTamperResult] = useState<FileVerification | null>(null);
  const [identityName, setIdentityName] = useState('');
  const [newIdentity, setNewIdentity] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [error, setError] = useState('');
  const [storageError, setStorageError] = useState('');
  const [storageReadBlocked, setStorageReadBlocked] = useState(false);
  const [unsavedChange, setUnsavedChange] = useState(false);
  const [status, setStatus] = useState('');
  const [storedChange, setStoredChange] = useState(false);
  const [nudged, setNudged] = useState(backupSeen);
  const [dragging, setDragging] = useState(false);
  const [durability, setDurability] = useState<StorageDurability | null>(null);
  const [identityProblems, setIdentityProblems] = useState<FieldProblem[]>([]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  /** Id of the element that takes focus once the workspace is idle again, after something it held was removed. */
  const pendingFocusRef = useRef<string | null>(null);
  /** The fingerprint whose Rename button gets focus once the rename form closes and the workspace is idle. */
  const renameReturnRef = useRef<string | null>(null);
  const [checks, setChecks] = useState<{ bundle: SignatureBundle; results: SignatureCheck[] } | null>(null);
  const [ownFingerprint, setOwnFingerprint] = useState<string | null>(null);
  const importButtonRef = useRef<HTMLButtonElement>(null);
  const exportButtonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const knownKeysInputRef = useRef<HTMLInputElement>(null);
  const workspaceRevisionRef = useRef(0);
  const selectedBundle = workspace.bundles.find((bundle) => bundleKey(bundle) === selectedKey) ?? null;
  const identity = workspace.identity;
  const disabled = loading || busy;
  const signatureChecks = checks && checks.bundle === selectedBundle ? checks.results : null;
  const knownKeys = workspace.knownKeys ?? [];

  useEffect(() => {
    setOwnFingerprint(null);
    if (!identity) return;
    let active = true;
    keyFingerprint(identity.publicKeyJwk).then((value) => { if (active) setOwnFingerprint(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [identity]);

  useEffect(() => {
    if (renaming) { renameInputRef.current?.focus(); return; }
    const fingerprint = renameReturnRef.current;
    if (!fingerprint || busy) return;
    renameReturnRef.current = null;
    document.getElementById(`${id}-rename-${fingerprint}`)?.focus();
  }, [renaming, busy, id]);

  useEffect(() => {
    if (busy || !pendingFocusRef.current) return;
    const target = document.getElementById(pendingFocusRef.current);
    pendingFocusRef.current = null;
    target?.focus();
  }, [busy, workspace]);

  useEffect(() => {
    if (!identity) { setDurability(null); return; }
    let active = true;
    void readDurability().then((value) => { if (active) setDurability(value); });
    return () => { active = false; };
  }, [identity]);

  useEffect(() => {
    if (!selectedBundle) { setChecks(null); return; }
    let active = true;
    void verifySignatures(selectedBundle).then((results) => { if (active) setChecks({ bundle: selectedBundle, results }); }).catch(() => { if (active) setChecks(null); });
    return () => { active = false; };
  }, [selectedBundle]);

  useEffect(() => {
    let active = true;
    void loadWorkspaceSnapshot<LocalSigningWorkspace>().then((saved) => {
      if (!active) return;
      const restored = restoreWorkspace(saved.data);
      workspaceRevisionRef.current = saved.revision;
      setWorkspace(restored.workspace);
      setSelectedKey(restored.workspace.bundles[0] ? bundleKey(restored.workspace.bundles[0]) : null);
      if (restored.warnings.length) {
        setStorageReadBlocked(true);
        setStorageError(`Some saved data could not be read. Browser storage changes are blocked to protect the saved signing key. Readable keys and bundles were kept. Import and export work for this session. ${restored.warnings.join(' ')}`);
      }
    }).catch((reason) => {
      if (active) {
        setStorageReadBlocked(true);
        setStorageError(`Browser storage could not load your workspace. Storage changes and identity creation are blocked to protect any saved signing key. Import and export work for this session. ${errorMessage(reason)}`);
      }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function store(next: LocalSigningWorkspace): Promise<boolean> {
    setWorkspace(next);
    setUnsavedChange(true);
    if (storageReadBlocked) return false;
    try {
      const revision = await saveWorkspace(next, { expectedRevision: workspaceRevisionRef.current });
      workspaceRevisionRef.current = revision;
      setStorageError(''); setStoredChange(true); setUnsavedChange(false);
      return true;
    } catch (reason) {
      if (reason instanceof WorkspaceConflictError) {
        setStorageReadBlocked(true); setStoredChange(false);
        setStorageError('Another tab changed the saved signing workspace. Storage changes and identity creation are blocked to protect its signing key. Keep this page open and export any session bundles you need, then retry reading the saved workspace.');
        return false;
      }
      setStorageError(saveFailureMessage(reason, errorMessage(reason)));
      return false;
    }
  }

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(''); setStatus('');
    try { await action(); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  function chooseFile(next: File | null) {
    setVerification(null); setTamperResult(null); setError(''); setStatus('');
    if (next) {
      try { checkFileSize(next); }
      catch (reason) {
        setFile(null); setError(errorMessage(reason));
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }
    }
    setFile(next);
  }

  function chooseBundle(bundle: SignatureBundle | null) {
    setSelectedKey(bundle ? bundleKey(bundle) : null);
    chooseFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function importBundle(imported: File) {
    if (imported.size > MAX_BUNDLE_BYTES) throw new Error(`${imported.name}: signature bundle must be at most 2 MiB.`);
    const incoming = parseBundle(await imported.text(), imported.name);
    const key = bundleKey(incoming);
    const existing = workspace.bundles.find((item) => bundleKey(item) === key);
    const bundle = mergeBundle(existing, incoming, imported.name);
    const next: LocalSigningWorkspace = { ...workspace, bundles: [bundle, ...workspace.bundles.filter((item) => bundleKey(item) !== key)] };
    const saved = await store(next);
    setSelectedKey(key); chooseFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setStatus(saved ? 'Signature bundle imported and saved. Choose the original file to verify it.' : 'Signature bundle imported for this session. Choose the original file to verify it.');
  }

  function exportBundle() {
    if (!selectedBundle) return;
    try {
      downloadFile(`${selectedBundle.file.name}.signatures.json`, serializeBundle(selectedBundle), 'application/json');
      setNudged(true); markBackupSeen(); setStatus('Signature bundle exported. Keep it alongside the original file.');
    } catch (reason) { setError(errorMessage(reason)); }
  }

  async function createSigningIdentity(event: FormEvent) {
    event.preventDefault();
    if (storageReadBlocked) { setError('Read the saved workspace successfully before creating or replacing a signing identity.'); return; }
    if (!identityName.trim()) { setIdentityProblems([{ fieldId: `${id}-identity-name`, message: 'Enter a name for this signing key, for example your own name.' }]); return; }
    setIdentityProblems([]);
    if (identity && !window.confirm('Replace the saved signing identity? Its private key will be permanently removed from this browser and cannot be recovered. Existing signatures remain verifiable.')) return;
    await run(async () => {
      const created = await createIdentity(identityName.trim());
      setDurability(await requestDurability());
      const saved = await store({ ...workspace, identity: created });
      setIdentityName(''); setNewIdentity(false);
      setStatus(saved ? 'Signing identity created and saved in this browser.' : 'Signing identity created for this session.');
    });
  }

  async function signSelectedFile() {
    if (!file || !identity) return;
    await run(async () => {
      setStatus('Reading and hashing the file in this browser.');
      const facts = await describeFile(file);
      // Sign into the selected bundle only when it describes these bytes. Otherwise use the saved
      // bundle for this file, or start a new one, so a returning user can sign a different file.
      let target = selectedBundle && sameFileBytes(selectedBundle, facts) ? selectedBundle : null;
      let note = '';
      if (!target) {
        target = workspace.bundles.find((item) => sameFileBytes(item, facts)) ?? null;
        if (target) note = `This file matches the saved bundle for ${target.file.name}, so the signature was added there.`;
        else if (selectedBundle) note = 'This file does not match the selected bundle, so a new bundle was started for it.';
      }
      const bundle = await signFile(file, identity, target ?? undefined, facts);
      const key = bundleKey(bundle);
      const checked = await verifyFacts(facts, bundle);
      const saved = await store({ ...workspace, bundles: [bundle, ...workspace.bundles.filter((item) => bundleKey(item) !== key)] });
      setSelectedKey(key); setVerification(checked); setTamperResult(null);
      const messages = [saved ? 'Signature added and saved.' : 'Signature added for this session. Export the bundle to keep it.'];
      if (note) messages.push(note);
      if (!checked.nameMatches) messages.push(`The file name differs from the signed name, so the bundle keeps ${bundle.file.name}.`);
      setStatus(messages.join(' '));
    });
  }

  async function verifySelectedFile() {
    if (!file || !selectedBundle) return;
    await run(async () => {
      setStatus('Reading and hashing the file in this browser.');
      setVerification(await verifyFile(file, selectedBundle)); setTamperResult(null); setStatus('');
    });
  }

  function deleteBundle(bundle: SignatureBundle, question: string, message: string) {
    if (!window.confirm(question)) return;
    void run(async () => {
      const key = bundleKey(bundle);
      const position = workspace.bundles.findIndex((item) => bundleKey(item) === key);
      const remaining = workspace.bundles.length - 1;
      // Focus goes to the bundle that takes the deleted one's place, or the list heading when none is left.
      pendingFocusRef.current = remaining > 0 ? `${id}-bundle-${Math.min(position, remaining - 1)}` : `${id}-bundles-title`;
      const saved = await store({ ...workspace, bundles: workspace.bundles.filter((item) => bundleKey(item) !== key) });
      chooseBundle(null);
      setStatus(saved ? message : `${message} The change is only in this session.`);
    });
  }

  function deleteSelectedBundle() {
    if (!selectedBundle) return;
    const count = selectedBundle.signatures.length;
    deleteBundle(selectedBundle,
      `Delete the saved bundle for ${selectedBundle.file.name}? It holds ${count} ${count === 1 ? 'signature' : 'signatures'}. Export it first if you need it. Your signing identity is kept.`,
      'Bundle deleted. Your signing identity was kept.');
  }

  function removeSignature(index: number) {
    if (!selectedBundle) return;
    const record = selectedBundle.signatures[index];
    if (selectedBundle.signatures.length === 1) {
      deleteBundle(selectedBundle,
        `Delete the saved bundle for ${selectedBundle.file.name}? Its only signature, by ${record.signer}, is invalid, so the bundle would be empty. Your signing identity is kept.`,
        'Invalid signature removed with its empty bundle.');
      return;
    }
    if (!window.confirm(`Remove the invalid signature by ${record.signer}? It does not authenticate this file. The other signatures are kept.`)) return;
    void run(async () => {
      const key = bundleKey(selectedBundle);
      const trimmed = parseBundle(JSON.stringify({ ...selectedBundle, signatures: selectedBundle.signatures.filter((_, position) => position !== index) }), 'Saved bundle');
      pendingFocusRef.current = `${id}-signatures-title`;
      const saved = await store({ ...workspace, bundles: workspace.bundles.map((item) => bundleKey(item) === key ? trimmed : item) });
      setVerification(null); setTamperResult(null);
      setStatus(saved ? 'Invalid signature removed.' : 'Invalid signature removed for this session.');
    });
  }

  function saveKnownKey(signer: string, fingerprint: string) {
    if (!window.confirm(`Save this key as ${signer}? Do this only after comparing the fingerprint ${formatFingerprint(fingerprint)} with ${signer} through another channel, such as a call or a message you already trust.`)) return;
    void run(async () => {
      const saved = await store({ ...workspace, knownKeys: addKnownKey(knownKeys, signer, fingerprint) });
      setStatus(saved ? `Key saved as ${signer}.` : `Key saved as ${signer} for this session.`);
    });
  }

  function forgetKnownKey(key: KnownKey) {
    if (!window.confirm(`Remove the known key ${key.name}? Its signatures stay valid, but the key will show as unknown again.`)) return;
    void run(async () => {
      const position = knownKeys.findIndex((item) => item.fingerprint === key.fingerprint);
      const left = knownKeys.filter((item) => item.fingerprint !== key.fingerprint);
      // The next key's Rename button takes focus, or the list heading when the list is now empty.
      pendingFocusRef.current = left.length > 0 ? `${id}-rename-${left[Math.min(position, left.length - 1)].fingerprint}` : `${id}-known-title`;
      const saved = await store({ ...workspace, knownKeys: removeKnownKey(knownKeys, key.fingerprint) });
      setStatus(saved ? `Known key ${key.name} removed.` : `Known key ${key.name} removed for this session.`);
    });
  }

  function startRename(key: KnownKey) {
    setRenaming(key.fingerprint); setRenameValue(key.name); setRenameError(''); setError(''); setStatus('');
  }

  function closeRename() {
    renameReturnRef.current = renaming;
    setRenaming(null); setRenameError('');
  }

  function submitRename(event: FormEvent, key: KnownKey) {
    event.preventDefault();
    const name = renameValue.trim();
    if (!name) { setRenameError('Enter a name for this key.'); renameInputRef.current?.focus(); return; }
    if (name === key.name) { closeRename(); return; }
    void run(async () => {
      const saved = await store({ ...workspace, knownKeys: renameKnownKey(knownKeys, key.fingerprint, name) });
      closeRename();
      setStatus(`Known key ${key.name} renamed to ${name}${saved ? '' : ' for this session'}.`);
    });
  }

  function importKnownKeys(chosen: File | null) {
    if (knownKeysInputRef.current) knownKeysInputRef.current.value = '';
    if (!chosen) return;
    void run(async () => {
      if (chosen.size > MAX_KNOWN_KEYS_BYTES) throw new Error(`${chosen.name}: known keys file must be at most 256 KiB.`);
      const plan = planKnownKeysImport(knownKeys, parseKnownKeysFile(await chosen.text(), chosen.name));
      const kept = keptNames(plan.conflicts);
      const unchanged = plan.unchanged ? ` ${countKeys(plan.unchanged)} ${plan.unchanged === 1 ? 'is' : 'are'} already saved under the same name.` : '';
      if (!plan.added.length) { setStatus(`${chosen.name} has no new keys.${unchanged}${kept}`); return; }
      if (!window.confirm(`Import ${countKeys(plan.added.length)} from ${chosen.name}? Import only a file you trust, such as your own export from another browser. Signatures by these keys will show the names in the file.${unchanged}${kept}`)) return;
      const saved = await store({ ...workspace, knownKeys: plan.result });
      setStatus(`Imported ${countKeys(plan.added.length)} from ${chosen.name}${saved ? '' : ' for this session'}.${kept}`);
    });
  }

  function exportKnownKeys() {
    try {
      downloadFile('docutrust-known-keys.json', serializeKnownKeys(knownKeys), 'application/json');
      setStatus('Known keys exported. The command line verifier reads this file with --known-keys.');
    } catch (reason) { setError(errorMessage(reason)); }
  }

  async function copyFingerprint(fingerprint: string) {
    try { await navigator.clipboard.writeText(fingerprint); setError(''); setStatus('Key fingerprint copied.'); }
    catch { setError('This browser did not allow copying. Select the fingerprint text and copy it.'); }
  }

  async function testChangedBytes() {
    if (!file || !selectedBundle) return;
    await run(async () => {
      const changedFile = new File([file, new Uint8Array([0])], file.name, { type: file.type });
      setTamperResult(await verifyFile(changedFile, selectedBundle));
    });
  }

  function dropFile(event: DragEvent) {
    event.preventDefault(); setDragging(false);
    if (disabled) return;
    if (event.dataTransfer.files.length !== 1) { setError('Choose one file at a time.'); return; }
    chooseFile(event.dataTransfer.files[0]);
  }

  const verified = verification?.matchesFile && verification.signatures.length > 0 && verification.signatures.every((signature) => signature.valid);

  return <section className="local-signing" aria-labelledby={`${id}-workspace-title`}>
    <div className="local-workspace-bar">
      <div>
        <h2 id={`${id}-workspace-title`} className="panel-heading">Your signing workspace</h2>
        <p className="local-privacy">Your data stays in this browser.</p>
        <p className="form-note">No requests to other hosts.</p>
        <p className="form-note">Files stay in memory. This browser saves the signing key, file details, and signature bundles.</p>
      </div>
      <div className="form-actions">
        <button ref={importButtonRef} type="button" className="btn btn-secondary" disabled={disabled} onClick={() => { setError(''); setDialog(true); }}><Upload size={16} strokeWidth={1.75} aria-hidden="true" />Import bundle</button>
        <button ref={exportButtonRef} id={`${id}-export`} type="button" className="btn btn-secondary" disabled={disabled || !selectedBundle} onClick={exportBundle}><Download size={16} strokeWidth={1.75} aria-hidden="true" />Export bundle</button>
        <button type="button" className="btn btn-secondary" disabled={disabled || storageReadBlocked || !selectedBundle} onClick={deleteSelectedBundle}><Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />Delete bundle</button>
        {workspace.bundles.length > 0 && <button type="button" className="btn btn-secondary" disabled={disabled || storageReadBlocked} onClick={() => {
          if (!window.confirm('Clear all signature bundles from this browser? Export the bundles you need first. Your signing identity and known keys will be kept.')) return;
          void run(async () => {
            pendingFocusRef.current = `${id}-bundles-title`;
            const saved = await store({ ...workspace, bundles: [] });
            chooseBundle(null);
            setStatus(saved ? 'Signature bundles cleared. Your signing identity and known keys were kept.' : 'Signature bundles cleared for this session. Your signing identity and known keys were kept.');
          });
        }}><Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />Clear workspace</button>}
      </div>
      {!nudged && <p className="local-backup-note">{storedChange && 'Changes saved. '}<a href={`#${id}-export`} onClick={(event) => { event.preventDefault(); exportButtonRef.current?.focus(); }}>Keep a backup outside this browser</a>. Export the bundle after signing and keep the original file.</p>}
    </div>

    {loading && <p role="status" className="form-note">Loading your saved workspace.</p>}
    {storageError && <p role="alert" className="form-error">{storageError}</p>}
    {storageReadBlocked && <button type="button" className="btn btn-secondary local-retry-storage" disabled={disabled} onClick={() => void run(async () => {
      const snapshot = await loadWorkspaceSnapshot<LocalSigningWorkspace>();
      const saved = restoreWorkspace(snapshot.data);
      if (saved.warnings.length) throw new Error(`Saved browser data still could not be read. ${saved.warnings.join(' ')}`);
      const bundles = [...saved.workspace.bundles];
      for (const sessionBundle of workspace.bundles) {
        const index = bundles.findIndex((bundle) => bundleKey(bundle) === bundleKey(sessionBundle));
        const merged = mergeBundle(index >= 0 ? bundles[index] : undefined, sessionBundle, 'Session signature bundle');
        if (index >= 0) bundles[index] = merged; else bundles.push(merged);
      }
      const mergedKeys = mergeKnownKeys(saved.workspace.knownKeys ?? [], knownKeys);
      setWorkspace({ ...saved.workspace, bundles, ...(mergedKeys.length ? { knownKeys: mergedKeys } : {}) }); chooseBundle(bundles[0] ?? null);
      workspaceRevisionRef.current = snapshot.revision;
      setStorageReadBlocked(false); setStorageError('');
      setStatus('Saved browser workspace loaded. Storage changes are available again.');
    })}>Retry reading saved workspace</button>}
    {error && <p role="alert" className="form-error">{error}</p>}
    <p className="local-operation-status" role="status" aria-live="polite">{status}</p>

    <div className="local-workspace-layout" inert={dialog ? true : undefined}>
      <aside className="local-shelf" aria-labelledby={`${id}-bundles-title`}>
        <h3 id={`${id}-bundles-title`} className="panel-heading" tabIndex={-1}>Signature bundles</h3>
        <p className="tally">{workspace.bundles.length} {unsavedChange ? 'session' : 'saved'} {workspace.bundles.length === 1 ? 'bundle' : 'bundles'}</p>
        <button type="button" className="btn btn-secondary local-new-file" disabled={disabled} onClick={() => chooseBundle(null)}><FileUp size={16} strokeWidth={1.75} aria-hidden="true" />Start another file</button>
        {workspace.bundles.length === 0 ? <p className="form-note">Sign a file or import a bundle to begin.</p> :
          <div className="local-bundle-scroll" role="region" tabIndex={0} aria-label="Saved signature bundles">
            <ul className="doc-list">{workspace.bundles.map((bundle, position) => <li key={bundleKey(bundle)} className={`doc-item ${bundleKey(bundle) === selectedKey ? 'is-selected' : ''}`}>
              <button id={`${id}-bundle-${position}`} type="button" className="row-btn local-wrap" aria-pressed={bundleKey(bundle) === selectedKey} disabled={disabled} onClick={() => chooseBundle(bundle)}>{bundle.file.name}</button>
              <p className="cell-sub">{bundle.signatures.length} {bundle.signatures.length === 1 ? 'signature' : 'signatures'} · {byteLabel(bundle.file.size)}</p>
            </li>)}</ul>
          </div>}
      </aside>

      <div className="local-desk">
        <div className="local-sheet-column">
          <article className="sheet local-signing-sheet" aria-labelledby={`${id}-file-title`}>
            <header className="sheet-head">
              <p className="local-eyebrow">File signature record</p>
              <h3 id={`${id}-file-title`} className="sheet-title local-wrap">{selectedBundle?.file.name ?? file?.name ?? 'Choose your file'}</h3>
              <p className="form-note">Sign any file, then share its signature bundle with the original file. Another person can verify the bytes or add their signature.</p>
            </header>
            <div className={`local-dropzone ${dragging ? 'is-dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); if (!disabled) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={dropFile}>
              <FileUp size={24} strokeWidth={1.5} aria-hidden="true" />
              <p className="local-file-prompt">{selectedBundle ? 'Choose the original file to verify or sign' : 'Drop one file here, or choose a file'}</p>
              <p className="form-note">Files up to {FILE_LIMIT_LABEL}. The browser reads the whole file into memory to hash it.</p>
              <label className="field local-file-field"><span className="field-label">Choose file</span><input ref={fileInputRef} type="file" disabled={disabled} onChange={(event) => chooseFile(event.target.files?.[0] ?? null)} /></label>
            </div>
            {file && <p className="local-selected-file"><Check size={16} aria-hidden="true" /><span><strong className="local-wrap">{file.name}</strong><br /><span className="mono cell-sub">{byteLabel(file.size)} selected in memory</span></span></p>}
            {selectedBundle && <dl className="kv kv-wide local-file-details"><dt>Expected file</dt><dd className="mono local-wrap">{selectedBundle.file.name} · {byteLabel(selectedBundle.file.size)}</dd><dt>SHA-256</dt><dd className="mono hash-full">{selectedBundle.file.sha256}</dd><dt>Signature method</dt><dd className="mono">ECDSA P-256 / SHA-256</dd></dl>}
            {!selectedBundle && <p className="form-note local-file-details">The signature bundle records the file name, size, and SHA-256 hash. Your file is not stored in browser storage.</p>}
          </article>

          <section className="tester local-tester" aria-labelledby={`${id}-tamper-title`}>
            <h3 id={`${id}-tamper-title`} className="panel-heading">Tamper tester</h3>
            <p className="form-note">Append one byte to a temporary copy and check it with the same verifier. Your selected file and saved bundle stay unchanged.</p>
            <button type="button" className="btn btn-secondary" disabled={disabled || !file || !selectedBundle} onClick={() => void testChangedBytes()}><FileCheck2 size={16} strokeWidth={1.75} aria-hidden="true" />Test changed bytes</button>
            {tamperResult && <div className="local-tamper-result" role="status">
              <p className={`local-result-line ${tamperResult.matchesFile ? 'local-warn' : 'local-bad'}`}>{tamperResult.matchesFile ? 'Changed bytes matched the bundle.' : 'Changed bytes do not match the bundle.'}</p>
              <p className="form-note">The extra byte changes the file hash. Each signature is also checked against the bundle.</p>
              <ul className="dense-list">{tamperResult.signatures.map((signature, index) => <li key={index} className="verify-row"><span className="dense-name">{signature.signer}</span><span className="cell-sub">{signature.valid ? 'Signature valid for the recorded hash' : 'Signature fails'}{signature.error ? `: ${signature.error}` : ''}</span></li>)}</ul>
            </div>}
          </section>
        </div>

        <aside className="margin local-signing-margin" aria-label="Signing identity and verification">
          <section aria-labelledby={`${id}-identity-title`}>
            <h3 id={`${id}-identity-title`} className="panel-heading">Signing identity</h3>
            {identity && <div className="local-identity-summary"><p className="sig-ink">{identity.name}</p><p className="cell-sub">Created {formatTimestamp(identity.createdAt)}</p>
              <KeyFingerprint jwk={identity.publicKeyJwk} label={identity.name} onCopy={(value) => void copyFingerprint(value)} />
              {durability && <p className="form-note local-durability">{durability === 'persistent' ? 'Storage is marked persistent for this site.' : durability === 'not-persistent' ? 'This browser may clear the key under storage pressure. If it does, create a new identity; earlier signatures stay verifiable.' : 'This browser does not report whether storage is persistent, so it may clear the key under storage pressure.'}</p>}
              <button type="button" className="btn btn-secondary local-full-width" disabled={disabled} onClick={() => {
                try { downloadFile(`${identity.name}.public-key.json`, JSON.stringify(identity.publicKeyJwk, null, 2), 'application/json'); setStatus('Public key exported.'); }
                catch (reason) { setError(errorMessage(reason)); }
              }}><Download size={16} strokeWidth={1.75} aria-hidden="true" />Export public key</button>
              {!newIdentity && <button type="button" className="link-btn" disabled={disabled || storageReadBlocked} onClick={() => setNewIdentity(true)}>Create another identity</button>}
            </div>}
            {(!identity || newIdentity) && <form className="local-identity-form" onSubmit={(event) => void createSigningIdentity(event)}>
              <ErrorSummary id={`${id}-identity-errors`} problems={identityProblems} level={4} />
              <div className="field"><label className="field-label" htmlFor={`${id}-identity-name`}>Name for this signing key</label><input id={`${id}-identity-name`} type="text" value={identityName} maxLength={120} autoComplete="name" disabled={disabled || storageReadBlocked} aria-invalid={identityProblems.length ? true : undefined} aria-describedby={identityProblems.length ? `${id}-identity-name-error` : undefined} onChange={(event) => { setIdentityName(event.target.value); if (identityProblems.length) setIdentityProblems([]); }} />{identityProblems.length > 0 && <span id={`${id}-identity-name-error`} className="local-field-error">{identityProblems[0].message}</span>}</div>
              {identity && <p className="form-note">Creating another identity replaces the saved signing key. Existing signatures remain verifiable.</p>}
              <button type="submit" className="btn btn-secondary" disabled={disabled || storageReadBlocked}><KeyRound size={16} strokeWidth={1.75} aria-hidden="true" />Create identity</button>
              {identity && <button type="button" className="link-btn" disabled={disabled} onClick={() => setNewIdentity(false)}>Keep current identity</button>}
            </form>}
            <p className="form-note local-key-note">The private signing key stays in this browser and cannot be exported. Verification needs no signing identity.</p>
          </section>

          <div className="local-signing-actions">
            <button type="button" className="btn btn-primary local-full-width" disabled={disabled || !file || !identity} onClick={() => void signSelectedFile()}><PenLine size={16} strokeWidth={1.75} aria-hidden="true" />{busy ? 'Working' : selectedBundle ? 'Add signature' : 'Sign file'}</button>
            <button type="button" className="btn btn-secondary local-full-width" disabled={disabled || !file || !selectedBundle} onClick={() => void verifySelectedFile()}><ShieldCheck size={16} strokeWidth={1.75} aria-hidden="true" />Verify file</button>
          </div>

          <section aria-labelledby={`${id}-signatures-title`}>
            <h3 id={`${id}-signatures-title`} className="panel-heading" tabIndex={-1}>Signatures</h3>
            {!selectedBundle ? <p className="form-note">No signatures yet.</p> : <ul className="dense-list">{selectedBundle.signatures.map((signature, index) => {
              const check = signatureChecks?.[index];
              const invalid = check && !check.valid;
              const savable = check?.valid && check.fingerprint && check.fingerprint !== ownFingerprint && !findKnownKey(knownKeys, check.fingerprint) ? check.fingerprint : null;
              return <li key={`${signature.signature}:${index}`} className="sig-block"><p className="sig-ink">{signature.signer}</p><p className="cell-sub mono">{formatTimestamp(signature.signedAt)}</p>
                <KeyFingerprint jwk={signature.publicKeyJwk} label={signature.signer} onCopy={(value) => void copyFingerprint(value)} />
                <KeyStatus fingerprint={check?.fingerprint} signer={signature.signer} knownKeys={knownKeys} ownFingerprint={ownFingerprint} />
                {savable && <button type="button" className="btn btn-secondary local-full-width" disabled={disabled || storageReadBlocked} aria-label={`Save the key of ${signature.signer} as a known key`} onClick={() => saveKnownKey(signature.signer, savable)}><BadgeCheck size={16} strokeWidth={1.75} aria-hidden="true" />Save as known key</button>}
                {invalid && <><p className="local-bad local-invalid-note">Invalid signature. It does not authenticate this file.</p>
                  <button type="button" className="btn btn-secondary local-full-width" disabled={disabled || storageReadBlocked} aria-label={`Remove invalid signature by ${signature.signer}`} onClick={() => removeSignature(index)}><Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />Remove</button></>}
              </li>;
            })}</ul>}
          </section>

          <section className="local-verification" aria-labelledby={`${id}-verify-title`}>
            <h3 id={`${id}-verify-title`} className="panel-heading">Verification result</h3>
            {!verification ? <p className="form-note">Choose a bundle and its original file, then verify the file.</p> : <div className="result" role="status">
              <p className={`local-result-line ${verified ? 'local-ok' : 'local-bad'}`}><span className={`status-dot ${verified ? 'ok' : 'bad'}`} aria-hidden="true" />{verified ? 'File and signatures verified' : 'Verification failed'}</p>
              <p className="form-note">{verification.matchesFile ? 'File size and bytes match the bundle.' : !verification.sizeMatches ? `File size differs: the selected file is ${file ? byteLabel(file.size) : 'a different size'} and the bundle expects ${byteLabel(selectedBundle?.file.size ?? 0)}.` : 'File content differs: the SHA-256 hash of the selected file does not match the bundle.'}</p>
              {!verification.nameMatches && selectedBundle && <p className="form-note local-warn">File name differs from the signed name: {selectedBundle.file.name}</p>}
              <ul className="dense-list">{verification.signatures.map((signature, index) => <li key={index} className="verify-row"><p className="dense-name local-wrap">{signature.signer}</p><p className={signature.valid ? 'local-ok' : 'local-bad'}>{signature.valid ? 'Signature valid' : 'Signature fails'}</p>{signature.error && <p className="cell-sub">{signature.error}</p>}<KeyFingerprint fingerprint={signature.fingerprint} label={signature.signer} /><KeyStatus fingerprint={signature.fingerprint} signer={signature.signer} knownKeys={knownKeys} ownFingerprint={ownFingerprint} /></li>)}</ul>
            </div>}
          </section>

          <section className="local-known-keys" aria-labelledby={`${id}-known-title`}>
            <h3 id={`${id}-known-title`} className="panel-heading" tabIndex={-1}>Known keys</h3>
            <p className="tally">{knownKeys.length} known {knownKeys.length === 1 ? 'key' : 'keys'}</p>
            {knownKeys.length === 0 ? <p className="form-note">After comparing a signer's fingerprint with them, save their key from the signature list. Their signatures then show the name you saved.</p>
              : <ul className="dense-list">{knownKeys.map((key) => <li key={key.fingerprint} className="local-known-key">
                <p className="dense-name local-wrap">{key.name}</p>
                <p className="mono local-fingerprint-value">{formatFingerprint(key.fingerprint)}</p>
                <p className="cell-sub">Saved {formatTimestamp(key.addedAt)}</p>
                {renaming === key.fingerprint ? <form className="local-rename" noValidate onSubmit={(event) => submitRename(event, key)}>
                  <label className="field"><span className="field-label">New name for {key.name}</span>
                    <input ref={renameInputRef} type="text" value={renameValue} maxLength={MAX_KNOWN_KEY_NAME} autoComplete="off" disabled={disabled}
                      aria-invalid={renameError ? true : undefined} aria-describedby={renameError ? `${id}-rename-error` : undefined}
                      onChange={(event) => { setRenameValue(event.target.value); if (renameError) setRenameError(''); }}
                      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); closeRename(); } }} /></label>
                  {renameError && <p id={`${id}-rename-error`} className="local-field-error">{renameError}</p>}
                  <div className="local-key-actions">
                    <button type="submit" className="btn btn-primary local-copy" disabled={disabled}><Check size={16} strokeWidth={1.75} aria-hidden="true" />Save name</button>
                    <button type="button" className="btn btn-secondary local-copy" disabled={disabled} onClick={closeRename}><X size={16} strokeWidth={1.75} aria-hidden="true" />Cancel</button>
                  </div>
                </form> : <div className="local-key-actions">
                  <button id={`${id}-rename-${key.fingerprint}`} type="button" className="btn btn-secondary local-copy" disabled={disabled || storageReadBlocked || renaming !== null} aria-label={`Rename known key ${key.name}`} onClick={() => startRename(key)}><PenLine size={16} strokeWidth={1.75} aria-hidden="true" />Rename</button>
                  <button type="button" className="btn btn-secondary local-copy" disabled={disabled || storageReadBlocked} aria-label={`Remove known key ${key.name}`} onClick={() => forgetKnownKey(key)}><Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />Remove</button>
                </div>}
              </li>)}</ul>}
            <input ref={knownKeysInputRef} type="file" name="known-keys-file" accept=".json,application/json" hidden onChange={(event) => importKnownKeys(event.target.files?.[0] ?? null)} />
            <button type="button" className="btn btn-secondary local-full-width" disabled={disabled || storageReadBlocked} onClick={() => knownKeysInputRef.current?.click()}><Upload size={16} strokeWidth={1.75} aria-hidden="true" />Import known keys</button>
            <button type="button" className="btn btn-secondary local-full-width" disabled={disabled || knownKeys.length === 0} onClick={exportKnownKeys}><Download size={16} strokeWidth={1.75} aria-hidden="true" />Export known keys</button>
          </section>
          <p className="local-key-boundary">Signatures prove a file matches what a key signed. They do not prove who owns the key. Compare the key fingerprint with the signer through another channel, such as a call or a message you already trust.</p>
        </aside>
      </div>
    </div>
    {dialog && <ImportDialog returnFocus={importButtonRef} onClose={() => setDialog(false)} onImport={importBundle} />}
  </section>;
}
