import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LocalSigning, type LocalSigningWorkspace } from '../local/LocalSigning.js';
import { createIdentity, keyFingerprint, parseBundle, serializeBundle, signFile, verifyFile, type SignatureBundle } from '../local/signatures.js';
import { parseKnownKeysFile, serializeKnownKeys } from '../local/knownKeys.js';
import { axe } from './axe.js';

const storage = vi.hoisted(() => {
  class WorkspaceConflictError extends Error { name = 'WorkspaceConflictError'; }
  return { load: vi.fn(), save: vi.fn(), download: vi.fn(), ConflictError: WorkspaceConflictError };
});
vi.mock('../local/workspace.js', () => ({ loadWorkspaceSnapshot: storage.load, saveWorkspace: storage.save, WorkspaceConflictError: storage.ConflictError }));
vi.mock('../local/files.js', () => ({ downloadFile: storage.download }));

function binaryFile(name = 'contract.bin', bytes = new Uint8Array([0, 255, 10, 128])): File {
  return new File([bytes], name, { type: 'application/octet-stream' });
}

function jsonFile(text: string, name = 'contract.signatures.json'): File {
  const file = new File([text], name, { type: 'application/json' });
  Object.defineProperty(file, 'text', { configurable: true, value: async () => text });
  return file;
}

async function fixture(): Promise<{ file: File; bundle: SignatureBundle }> {
  const file = binaryFile();
  return { file, bundle: await signFile(file, await createIdentity('Alice')) };
}

async function openWorkspace(data: LocalSigningWorkspace | null = null, revision = 0) {
  storage.load.mockResolvedValue({ data, revision });
  const view = render(<main><LocalSigning /></main>);
  await waitFor(() => expect(screen.queryByText('Loading your saved workspace.')).not.toBeInTheDocument());
  return view;
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  storage.load.mockReset(); storage.save.mockReset(); storage.download.mockReset();
  storage.save.mockImplementation((_data: unknown, options: { expectedRevision: number }) => Promise.resolve(options.expectedRevision + 1));
  sessionStorage.clear();
});

afterEach(() => {
  cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'storage');
});

function stubStorageManager(persisted: boolean, persist: boolean) {
  const manager = { persist: vi.fn().mockResolvedValue(persist), persisted: vi.fn().mockResolvedValue(persisted) };
  Object.defineProperty(navigator, 'storage', { configurable: true, value: manager });
  return manager;
}

describe('local signing workspace', () => {
  it('starts empty, identifies the storage boundary, and needs no sample data', async () => {
    await openWorkspace();
    expect(screen.getByText('Your data stays in this browser.')).toBeInTheDocument();
    expect(screen.getByText('0 saved bundles')).toBeInTheDocument();
    expect(screen.getByText(/Signatures prove a file matches what a key signed\. They do not prove who owns the key\. Compare the key fingerprint with the signer through another channel/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign file' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Verify file' })).toBeDisabled();
    expect(storage.save).not.toHaveBeenCalled();
  });

  it('creates a non-extractable identity, signs binary bytes, and exports a public bundle', async () => {
    const user = userEvent.setup();
    await openWorkspace();
    await user.type(screen.getByLabelText('Name for this signing key'), 'Alice');
    await user.click(screen.getByRole('button', { name: 'Create identity' }));
    await screen.findByText('Signing identity created and saved in this browser.');
    expect(storage.save.mock.calls[0][0].identity.privateKey.extractable).toBe(false);
    expect(storage.save.mock.calls[0][1]).toEqual({ expectedRevision: 0 });
    expect(screen.getByText(/Changes saved/)).toBeInTheDocument();
    const file = binaryFile();
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Sign file' }));
    await screen.findByText('File and signatures verified');
    expect(screen.getByText('Signature valid')).toBeInTheDocument();
    const saved: LocalSigningWorkspace = storage.save.mock.calls.at(-1)?.[0];
    expect(storage.save.mock.calls.at(-1)?.[1]).toEqual({ expectedRevision: 1 });
    expect(saved.bundles).toHaveLength(1);
    expect(saved.bundles[0].file).toMatchObject({ name: file.name, size: file.size });
    expect(saved).not.toHaveProperty('file');
    expect(JSON.stringify(saved.bundles)).not.toContain('privateKey');
    await user.click(screen.getByRole('button', { name: 'Export bundle' }));
    const [filename, content, type] = storage.download.mock.calls[0];
    expect(filename).toBe('contract.bin.signatures.json');
    expect(type).toBe('application/json');
    expect((await verifyFile(file, parseBundle(content, filename))).matchesFile).toBe(true);
    expect(screen.queryByText('Keep a backup outside this browser')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Export public key' }));
    expect(JSON.parse(storage.download.mock.calls[1][1])).not.toHaveProperty('d');
    expect(screen.queryByRole('button', { name: /Export private/ })).not.toBeInTheDocument();
  });

  it('imports a bundle and verifies an original file without a signing identity', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    await openWorkspace();
    await user.click(screen.getByRole('button', { name: 'Import bundle' }));
    const dialog = screen.getByRole('dialog', { name: 'Import signature bundle' });
    await user.upload(within(dialog).getByLabelText('Signature bundle JSON file'), jsonFile(serializeBundle(bundle)));
    await user.click(within(dialog).getByRole('button', { name: 'Import bundle' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Add signature' })).toBeDisabled();
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('File and signatures verified');
    expect(screen.getByText('Signature valid')).toBeInTheDocument();
    expect(storage.save.mock.calls[0][0]).not.toHaveProperty('identity');
  });

  it('keeps prior bundles when an import is malformed and reports its filename and field', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    await openWorkspace({ version: 1, bundles: [bundle] });
    await user.click(screen.getByRole('button', { name: 'Import bundle' }));
    const dialog = screen.getByRole('dialog');
    await user.upload(within(dialog).getByLabelText('Signature bundle JSON file'), jsonFile('{"version":2}', 'broken.json'));
    await user.click(within(dialog).getByRole('button', { name: 'Import bundle' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('broken.json: version');
    expect(storage.save).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: bundle.file.name })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('1 saved bundle')).toBeInTheDocument();
  });

  it('traps import-dialog focus, closes with Escape, and restores the opener', async () => {
    const user = userEvent.setup();
    await openWorkspace();
    const opener = screen.getByRole('button', { name: 'Import bundle' });
    await user.click(opener);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveFocus();
    await user.tab({ shift: true });
    expect(within(dialog).getByRole('button', { name: 'Import bundle' })).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Close import dialog' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(within(dialog).getByRole('button', { name: 'Import bundle' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('keeps the next Tab inside the import dialog after an invalid submission loses button focus', async () => {
    const user = userEvent.setup();
    await openWorkspace();
    const opener = screen.getByRole('button', { name: 'Import bundle' });
    await user.click(opener);
    const dialog = screen.getByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'Import bundle' });
    const invalidFile = jsonFile('invalid json', 'invalid.json');
    let rejectRead: (reason: Error) => void = () => {};
    Object.defineProperty(invalidFile, 'text', { configurable: true, value: () => new Promise<string>((_resolve, reject) => { rejectRead = reject; }) });
    await user.upload(within(dialog).getByLabelText('Signature bundle JSON file'), invalidFile);
    await user.click(submit);
    expect(within(dialog).getByRole('button', { name: 'Importing bundle' })).toBeDisabled();
    // Model native focus loss when the clicked submit button becomes disabled.
    submit.blur();
    rejectRead(new Error('invalid.json: JSON is invalid.'));
    await within(dialog).findByRole('alert');
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    opener.focus();
    expect(dialog).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(opener).toHaveFocus();
  });

  it('accepts a dropped binary file and detects changed bytes through the verifier', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const identity = await createIdentity('Bob');
    const { container } = await openWorkspace({ version: 1, identity, bundles: [bundle] });
    fireEvent.drop(container.querySelector('.local-dropzone')!, { dataTransfer: { files: [file] } });
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('File and signatures verified');
    await user.click(screen.getByRole('button', { name: 'Test changed bytes' }));
    await screen.findByText('Changed bytes do not match the bundle.');
    expect(screen.getByText('Signature valid for the recorded hash')).toBeInTheDocument();
    expect(storage.save).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await waitFor(() => expect(screen.queryByText('Changed bytes do not match the bundle.')).not.toBeInTheDocument());
    expect(screen.getByText('File and signatures verified')).toBeInTheDocument();
  });

  it('appends another party signature while retaining the original signed record', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const identity = await createIdentity('Bob');
    await openWorkspace({ version: 1, identity, bundles: [bundle] });
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Add signature' }));
    await screen.findByText('Signature added and saved.');
    expect(screen.getAllByText('Signature valid')).toHaveLength(2);
    const saved: LocalSigningWorkspace = storage.save.mock.calls[0][0];
    expect(saved.bundles[0].signatures).toHaveLength(2);
    expect(saved.bundles[0].signatures[0]).toEqual(bundle.signatures[0]);
    expect(saved.bundles[0].signatures[1].signer).toBe('Bob');
  });

  it('requires selecting the original file again after returning to a stored bundle', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    await openWorkspace({ version: 1, bundles: [bundle] });
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('File and signatures verified');
    await user.click(screen.getByRole('button', { name: bundle.file.name }));
    expect(screen.getByRole('button', { name: 'Verify file' })).toBeDisabled();
    expect(screen.getByLabelText('Choose file')).toHaveValue('');
    expect(screen.queryByText('File and signatures verified')).not.toBeInTheDocument();
  });

  it('keeps a signed session bundle exportable if browser storage rejects the write', async () => {
    const user = userEvent.setup();
    const identity = await createIdentity('Alice');
    await openWorkspace({ version: 1, identity, bundles: [] });
    storage.save.mockRejectedValue(new Error('Storage quota exceeded.'));
    await user.upload(screen.getByLabelText('Choose file'), binaryFile());
    await user.click(screen.getByRole('button', { name: 'Sign file' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Browser storage could not save this change.');
    expect(screen.getByText('1 session bundle')).toBeInTheDocument();
    expect(screen.getByText('Signature added for this session. Export the bundle to keep it.')).toBeInTheDocument();
    expect(screen.queryByText(/Changes saved/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Export bundle' }));
    expect(storage.download).toHaveBeenCalledOnce();
  });

  it('blocks writes to unknown saved data while allowing session import and export', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    storage.load.mockRejectedValue(new Error('Storage permission denied.'));
    render(<main><LocalSigning /></main>);
    expect(await screen.findByRole('alert')).toHaveTextContent('Browser storage could not load your workspace.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create identity' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Import bundle' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Import bundle' }));
    const dialog = screen.getByRole('dialog');
    await user.upload(within(dialog).getByLabelText('Signature bundle JSON file'), jsonFile(serializeBundle(bundle)));
    await user.click(within(dialog).getByRole('button', { name: 'Import bundle' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(storage.save).not.toHaveBeenCalled();
    expect(screen.getByText('1 session bundle')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Export bundle' }));
    expect(storage.download).toHaveBeenCalledOnce();
  });

  it('recovers a readable private key and valid bundles without overwriting a damaged record', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const identity = await createIdentity('Bob');
    const broken = structuredClone(bundle);
    broken.file.sha256 = 'invalid';
    await openWorkspace({ version: 1, identity, bundles: [bundle, broken] });
    expect(screen.getByRole('alert')).toHaveTextContent('Browser storage changes are blocked to protect the saved signing key.');
    expect(screen.getByRole('button', { name: 'Create another identity' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Export public key' })).toBeEnabled();
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Add signature' }));
    await screen.findByText('Signature added for this session. Export the bundle to keep it.');
    expect(screen.getAllByText('Signature valid')).toHaveLength(2);
    expect(storage.save).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Export bundle' }));
    const exported = parseBundle(storage.download.mock.calls[0][1]);
    expect(exported.signatures[1].publicKeyJwk).toEqual(identity.publicKeyJwk);
    expect(identity.privateKey.extractable).toBe(false);
  });

  it('retries a failed read without losing an imported session bundle or creating a key', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    const identity = await createIdentity('Saved signer');
    storage.load.mockRejectedValueOnce(new Error('Storage temporarily unavailable.')).mockResolvedValueOnce({ data: { version: 1, identity, bundles: [] }, revision: 4 });
    render(<main><LocalSigning /></main>);
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Import bundle' }));
    const dialog = screen.getByRole('dialog');
    await user.upload(within(dialog).getByLabelText('Signature bundle JSON file'), jsonFile(serializeBundle(bundle)));
    await user.click(within(dialog).getByRole('button', { name: 'Import bundle' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Retry reading saved workspace' }));
    await screen.findByText('Saved browser workspace loaded. Storage changes are available again.');
    expect(screen.getByText('Saved signer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create another identity' })).toBeEnabled();
    expect(screen.getByRole('button', { name: bundle.file.name })).toBeInTheDocument();
    expect(screen.getByText('1 session bundle')).toBeInTheDocument();
    expect(storage.save).not.toHaveBeenCalled();
  });

  it('blocks stale writes after a cross-tab conflict, exports the session, and retries with the current saved key', async () => {
    const user = userEvent.setup();
    await openWorkspace();
    await user.type(screen.getByLabelText('Name for this signing key'), 'Original signer');
    await user.click(screen.getByRole('button', { name: 'Create identity' }));
    await screen.findByText('Signing identity created and saved in this browser.');
    const file = binaryFile();
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Sign file' }));
    await screen.findByText('Signature added and saved.');
    const firstSaved: LocalSigningWorkspace = storage.save.mock.calls.at(-1)?.[0];
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Create another identity' }));
    await user.type(screen.getByLabelText('Name for this signing key'), 'Second signer');
    await user.click(screen.getByRole('button', { name: 'Create identity' }));
    await screen.findByText('Signing identity created and saved in this browser.');
    const currentIdentity = await createIdentity('Current saved signer');
    storage.save.mockRejectedValueOnce(new storage.ConflictError());
    storage.load.mockResolvedValueOnce({ data: { ...firstSaved, identity: currentIdentity }, revision: 3 });
    await user.click(screen.getByRole('button', { name: 'Add signature' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Another tab changed the saved signing workspace.');
    expect(storage.save.mock.calls.at(-1)?.[1]).toEqual({ expectedRevision: 3 });
    expect(screen.getByRole('button', { name: 'Create another identity' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Clear workspace' })).toBeDisabled();
    expect(screen.queryByText(/Changes saved/)).not.toBeInTheDocument();
    expect(screen.getByText('1 session bundle')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Export bundle' }));
    const sessionBundle = parseBundle(storage.download.mock.calls[0][1]);
    expect(sessionBundle.signatures).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Retry reading saved workspace' }));
    await screen.findByText('Saved browser workspace loaded. Storage changes are available again.');
    expect(screen.getByText('Current saved signer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create another identity' })).toBeEnabled();
    expect(screen.getByText('2 signatures · 4 bytes')).toBeInTheDocument();
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Add signature' }));
    await screen.findByText('Signature added and saved.');
    const finalSaved: LocalSigningWorkspace = storage.save.mock.calls.at(-1)?.[0];
    expect(storage.save.mock.calls.at(-1)?.[1]).toEqual({ expectedRevision: 3 });
    expect(finalSaved.identity?.privateKey).toBe(currentIdentity.privateKey);
    expect(finalSaved.bundles[0].signatures).toHaveLength(3);
    expect(finalSaved.bundles[0].signatures[2].signer).toBe('Current saved signer');
    expect(screen.getAllByText('Signature valid')).toHaveLength(3);
  });

  it('preserves every saved signature when an older bundle for the same file is imported', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const both = await signFile(file, await createIdentity('Bob'), bundle);
    await openWorkspace({ version: 1, bundles: [both] });
    await user.click(screen.getByRole('button', { name: 'Import bundle' }));
    const dialog = screen.getByRole('dialog');
    await user.upload(within(dialog).getByLabelText('Signature bundle JSON file'), jsonFile(serializeBundle(bundle)));
    await user.click(within(dialog).getByRole('button', { name: 'Import bundle' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(storage.save.mock.calls[0][0].bundles[0].signatures).toEqual(both.signatures);
    expect(screen.getByText('2 signatures · 4 bytes')).toBeInTheDocument();
  });

  it('keeps the valid saved record when an imported signature has tampered signer metadata', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const forged = structuredClone(bundle);
    forged.signatures[0].signer = 'Forged signer';
    await openWorkspace({ version: 1, bundles: [bundle] });
    await user.click(screen.getByRole('button', { name: 'Import bundle' }));
    const dialog = screen.getByRole('dialog');
    await user.upload(within(dialog).getByLabelText('Signature bundle JSON file'), jsonFile(serializeBundle(forged)));
    await user.click(within(dialog).getByRole('button', { name: 'Import bundle' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const saved: LocalSigningWorkspace = storage.save.mock.calls[0][0];
    expect(saved.bundles[0].signatures[0]).toEqual(bundle.signatures[0]);
    expect(saved.bundles[0].signatures).toHaveLength(2);
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('Verification failed');
    expect(screen.getByText('Signature valid')).toBeInTheDocument();
    expect(screen.getByText('Signature fails')).toBeInTheDocument();
  });

  it('rejects an oversized signature bundle before reading its contents', async () => {
    const user = userEvent.setup();
    await openWorkspace();
    await user.click(screen.getByRole('button', { name: 'Import bundle' }));
    const dialog = screen.getByRole('dialog');
    const oversized = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'oversized.json', { type: 'application/json' });
    const read = vi.fn();
    Object.defineProperty(oversized, 'text', { value: read });
    await user.upload(within(dialog).getByLabelText('Signature bundle JSON file'), oversized);
    await user.click(within(dialog).getByRole('button', { name: 'Import bundle' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('oversized.json: signature bundle must be at most 2 MiB.');
    expect(read).not.toHaveBeenCalled();
    expect(storage.save).not.toHaveBeenCalled();
  });

  it('confirms clearing bundles and preserves the non-extractable signing key', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    const identity = await createIdentity('Bob');
    await openWorkspace({ version: 1, identity, bundles: [bundle] });
    const confirmation = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await user.click(screen.getByRole('button', { name: 'Clear workspace' }));
    expect(storage.save).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Clear workspace' }));
    await screen.findByText('Signature bundles cleared. Your signing identity and known keys were kept.');
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('Export the bundles you need first.'));
    expect(storage.save.mock.calls[0][0]).toEqual({ version: 1, identity, bundles: [] });
    expect(screen.getByText('0 saved bundles')).toBeInTheDocument();
  });

  it('does not replace a private signing key when the replacement is cancelled', async () => {
    const user = userEvent.setup();
    const identity = await createIdentity('Alice');
    await openWorkspace({ version: 1, identity, bundles: [] });
    const confirmation = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await user.click(screen.getByRole('button', { name: 'Create another identity' }));
    await user.type(screen.getByLabelText('Name for this signing key'), 'Bob');
    await user.click(screen.getByRole('button', { name: 'Create identity' }));
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('cannot be recovered'));
    expect(storage.save).not.toHaveBeenCalled();
    expect(screen.getByText('Alice')).toBeInTheDocument();
  });

  it('verifies a renamed copy by its bytes and shows the name difference as a separate notice', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    await openWorkspace({ version: 1, bundles: [bundle] });
    await user.upload(screen.getByLabelText('Choose file'), binaryFile('renamed-copy.bin'));
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('File and signatures verified');
    expect(screen.getByText('File size and bytes match the bundle.')).toBeInTheDocument();
    expect(screen.getByText('File name differs from the signed name: contract.bin')).toBeInTheDocument();
  });

  it('says whether the size or the content differs when verification fails', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    await openWorkspace({ version: 1, bundles: [bundle] });
    await user.upload(screen.getByLabelText('Choose file'), binaryFile('contract.bin', new Uint8Array([1, 2, 3])));
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('Verification failed');
    expect(screen.getByText('File size differs: the selected file is 3 bytes and the bundle expects 4 bytes.')).toBeInTheDocument();
    await user.upload(screen.getByLabelText('Choose file'), binaryFile('contract.bin', new Uint8Array([9, 9, 9, 9])));
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('File content differs: the SHA-256 hash of the selected file does not match the bundle.');
    expect(screen.queryByText(/File name differs/)).not.toBeInTheDocument();
  });

  it('starts a new bundle when the chosen file does not match the auto-selected saved bundle', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    const identity = await createIdentity('Bob');
    await openWorkspace({ version: 1, identity, bundles: [bundle] });
    expect(screen.getByRole('button', { name: 'Add signature' })).toBeDisabled();
    await user.upload(screen.getByLabelText('Choose file'), binaryFile('another.bin', new Uint8Array([7, 7, 7])));
    await user.click(screen.getByRole('button', { name: 'Add signature' }));
    await screen.findByText(/This file does not match the selected bundle, so a new bundle was started for it\./);
    const saved: LocalSigningWorkspace = storage.save.mock.calls[0][0];
    expect(saved.bundles).toHaveLength(2);
    expect(saved.bundles[0].file).toMatchObject({ name: 'another.bin', size: 3 });
    expect(saved.bundles[0].signatures).toHaveLength(1);
    expect(saved.bundles[1]).toEqual(bundle);
    expect(screen.getByRole('heading', { name: 'another.bin' })).toBeInTheDocument();
    expect(screen.getByText(/another\.bin/, { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('File and signatures verified')).toBeInTheDocument();
  });

  it('adds the signature to the saved bundle whose hash matches the chosen file', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    const otherFile = binaryFile('other.bin', new Uint8Array([5, 5]));
    const other = await signFile(otherFile, await createIdentity('Alice'));
    const identity = await createIdentity('Bob');
    await openWorkspace({ version: 1, identity, bundles: [bundle, other] });
    await user.upload(screen.getByLabelText('Choose file'), binaryFile('other-renamed.bin', new Uint8Array([5, 5])));
    await user.click(screen.getByRole('button', { name: 'Add signature' }));
    await screen.findByText(/This file matches the saved bundle for other\.bin, so the signature was added there\./);
    const saved: LocalSigningWorkspace = storage.save.mock.calls[0][0];
    expect(saved.bundles).toHaveLength(2);
    expect(saved.bundles[0].file.name).toBe('other.bin');
    expect(saved.bundles[0].signatures).toHaveLength(2);
    expect(saved.bundles[1]).toEqual(bundle);
    expect(screen.getByText(/The file name differs from the signed name/)).toBeInTheDocument();
  });

  it('signs a file that already has a saved bundle without losing its signatures when no bundle is selected', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const identity = await createIdentity('Bob');
    await openWorkspace({ version: 1, identity, bundles: [bundle] });
    await user.click(screen.getByRole('button', { name: 'Start another file' }));
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Sign file' }));
    await screen.findByText(/This file matches the saved bundle for contract\.bin/);
    const saved: LocalSigningWorkspace = storage.save.mock.calls[0][0];
    expect(saved.bundles).toHaveLength(1);
    expect(saved.bundles[0].signatures).toHaveLength(2);
    expect(saved.bundles[0].signatures[0]).toEqual(bundle.signatures[0]);
  });

  it('shows the key fingerprint for the identity, every signature and the verification result', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const identity = await createIdentity('Bob');
    await openWorkspace({ version: 1, identity, bundles: [bundle] });
    const aliceKey = await keyFingerprint(bundle.signatures[0].publicKeyJwk);
    const bobKey = await keyFingerprint(identity.publicKeyJwk);
    const grouped = (value: string) => value.match(/.{1,4}/g)!.join(' ');
    expect(await screen.findAllByText(grouped(aliceKey))).toHaveLength(1);
    expect(await screen.findByText(grouped(bobKey))).toHaveClass('mono');
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('File and signatures verified');
    expect(await screen.findAllByText(grouped(aliceKey))).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Copy key fingerprint for Alice' }));
    expect(await navigator.clipboard.readText()).toBe(aliceKey);
    await screen.findByText('Key fingerprint copied.');
    await user.click(screen.getByRole('button', { name: 'Copy key fingerprint for Bob' }));
    expect(await navigator.clipboard.readText()).toBe(bobKey);
  });

  it('refuses a second signature by the same key with a clear message', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const alice = await createIdentity('Alice');
    const signed = await signFile(file, alice);
    await openWorkspace({ version: 1, identity: alice, bundles: [signed] });
    expect(bundle.signatures).toHaveLength(1);
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Add signature' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This signing key has already signed this file.');
    expect(storage.save).not.toHaveBeenCalled();
    expect(screen.getByText('1 signature · 4 bytes')).toBeInTheDocument();
  });

  it('rejects a file over the limit with a specific message and keeps no file selected', async () => {
    const user = userEvent.setup();
    const identity = await createIdentity('Alice');
    await openWorkspace({ version: 1, identity, bundles: [] });
    expect(screen.getByText(/Files up to 128 MiB\./)).toBeInTheDocument();
    const big = binaryFile('huge.iso');
    Object.defineProperty(big, 'size', { value: 128 * 1024 * 1024 + 1 });
    const read = vi.fn();
    Object.defineProperty(big, 'arrayBuffer', { value: read });
    await user.upload(screen.getByLabelText('Choose file'), big);
    expect(await screen.findByRole('alert')).toHaveTextContent('huge.iso is 128.1 MiB. Files can be at most 128 MiB');
    expect(screen.getByRole('button', { name: 'Sign file' })).toBeDisabled();
    expect(screen.queryByText(/selected in memory/)).not.toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
  });

  it('shows a busy state while hashing and reads the file once to sign it', async () => {
    const user = userEvent.setup();
    const identity = await createIdentity('Alice');
    await openWorkspace({ version: 1, identity, bundles: [] });
    const file = binaryFile();
    let release: (bytes: ArrayBuffer) => void = () => undefined;
    const read = vi.fn(() => new Promise<ArrayBuffer>((resolve) => { release = resolve; }));
    Object.defineProperty(file, 'arrayBuffer', { value: read });
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Sign file' }));
    expect(await screen.findByText('Reading and hashing the file in this browser.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Working' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Verify file' })).toBeDisabled();
    release(new Uint8Array([0, 255, 10, 128]).buffer);
    await screen.findByText('Signature added and saved.');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('asks the browser to keep storage when an identity is created and says what it answered', async () => {
    const user = userEvent.setup();
    const manager = stubStorageManager(false, false);
    await openWorkspace();
    await user.type(screen.getByLabelText('Name for this signing key'), 'Alice');
    await user.click(screen.getByRole('button', { name: 'Create identity' }));
    await screen.findByText('Signing identity created and saved in this browser.');
    expect(manager.persist).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/This browser may clear the key under storage pressure\./)).toBeInTheDocument();
    expect(screen.queryByText(/Storage is marked persistent/)).not.toBeInTheDocument();
  });

  it('reports persistent storage when the browser grants it', async () => {
    const user = userEvent.setup();
    const manager = stubStorageManager(true, true);
    await openWorkspace();
    await user.type(screen.getByLabelText('Name for this signing key'), 'Alice');
    await user.click(screen.getByRole('button', { name: 'Create identity' }));
    expect(await screen.findByText('Storage is marked persistent for this site.')).toBeInTheDocument();
    expect(manager.persist).toHaveBeenCalledTimes(1);
  });

  it('reads the persistence state for a saved identity without asking again', async () => {
    const manager = stubStorageManager(true, true);
    await openWorkspace({ version: 1, identity: await createIdentity('Alice'), bundles: [] });
    expect(await screen.findByText('Storage is marked persistent for this site.')).toBeInTheDocument();
    expect(manager.persist).not.toHaveBeenCalled();
  });

  it('works and says so when the browser cannot report persistence', async () => {
    const user = userEvent.setup();
    await openWorkspace();
    await user.type(screen.getByLabelText('Name for this signing key'), 'Alice');
    await user.click(screen.getByRole('button', { name: 'Create identity' }));
    expect(await screen.findByText(/does not report whether storage is persistent/)).toBeInTheDocument();
    expect(storage.save).toHaveBeenCalled();
  });

  it('deletes one saved bundle after confirmation and keeps the others and the identity', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    const other = await signFile(binaryFile('other.bin', new Uint8Array([5, 5])), await createIdentity('Carol'));
    const identity = await createIdentity('Bob');
    await openWorkspace({ version: 1, identity, bundles: [bundle, other] });
    const confirmation = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await user.click(screen.getByRole('button', { name: 'Delete bundle' }));
    expect(storage.save).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Delete bundle' }));
    await screen.findByText('Bundle deleted. Your signing identity was kept.');
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('contract.bin'));
    expect(storage.save.mock.calls[0][0]).toEqual({ version: 1, identity, bundles: [other] });
    expect(screen.getByText('1 saved bundle')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete bundle' })).toBeDisabled();
  });

  it('shows an invalid imported signature as invalid, still signs, and lets the user remove it', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const forged = structuredClone(bundle);
    forged.signatures[0].signer = 'Forged signer';
    const identity = await createIdentity('Bob');
    await openWorkspace({ version: 1, identity, bundles: [forged] });
    expect(await screen.findByText('Invalid signature. It does not authenticate this file.')).toBeInTheDocument();
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Add signature' }));
    await screen.findByText('Signature added and saved.');
    expect(storage.save.mock.calls[0][0].bundles[0].signatures).toHaveLength(2);
    const confirmation = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(await screen.findByRole('button', { name: 'Remove invalid signature by Forged signer' }));
    await screen.findByText('Invalid signature removed.');
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('Forged signer'));
    const saved: LocalSigningWorkspace = storage.save.mock.calls.at(-1)?.[0];
    expect(saved.bundles[0].signatures).toHaveLength(1);
    expect(saved.bundles[0].signatures[0].signer).toBe('Bob');
    expect(screen.queryByRole('button', { name: /Remove invalid signature/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('File and signatures verified');
  });

  it('removes a bundle whose only signature is invalid', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    const forged = structuredClone(bundle);
    forged.signatures[0].signer = 'Forged signer';
    await openWorkspace({ version: 1, bundles: [forged] });
    const confirmation = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(await screen.findByRole('button', { name: 'Remove invalid signature by Forged signer' }));
    await screen.findByText('Invalid signature removed with its empty bundle.');
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('would be empty'));
    expect(storage.save.mock.calls[0][0].bundles).toEqual([]);
    expect(screen.getByText('0 saved bundles')).toBeInTheDocument();
  });

  it('has no axe violations with fingerprints, an invalid signature, a name notice and a size message', async () => {
    const user = userEvent.setup();
    stubStorageManager(false, false);
    const { bundle } = await fixture();
    const forged = structuredClone(bundle);
    forged.signatures[0].signer = 'Forged signer';
    const identity = await createIdentity('Bob');
    const view = await openWorkspace({ version: 1, identity, bundles: [forged] });
    await screen.findByText('Invalid signature. It does not authenticate this file.');
    await screen.findAllByText(/This browser may clear the key/);
    await user.upload(screen.getByLabelText('Choose file'), binaryFile('renamed.bin'));
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText(/File name differs from the signed name/);
    expect(await axe(view.container)).toHaveNoViolations();
    await user.upload(screen.getByLabelText('Choose file'), binaryFile('short.bin', new Uint8Array([1])));
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText(/File size differs/);
    expect(await axe(view.container)).toHaveNoViolations();
  });

  it('has no axe violations in the empty workspace, signed result, and import dialog', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const { container, unmount } = await openWorkspace();
    expect(await axe(container)).toHaveNoViolations();
    unmount();
    const signed = await openWorkspace({ version: 1, bundles: [bundle] });
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('File and signatures verified');
    expect(await axe(signed.container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Import bundle' }));
    expect(await axe(signed.container)).toHaveNoViolations();
    for (const region of signed.container.querySelectorAll('.local-bundle-scroll, .modal-body')) {
      expect(region).toHaveAttribute('role', 'region');
      expect(region).toHaveAttribute('tabindex', '0');
      expect(region.getAttribute('aria-label')).toBeTruthy();
    }
  });
});

describe('known keys', () => {
  const grouped = (value: string) => value.match(/.{1,4}/g)!.join(' ');

  it('saves a signer key after the comparison is confirmed and names it in signatures and the verification result', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const identity = await createIdentity('Bob');
    const aliceKey = await keyFingerprint(bundle.signatures[0].publicKeyJwk);
    await openWorkspace({ version: 1, identity, bundles: [bundle] });
    expect(await screen.findByText('Unknown key')).toBeInTheDocument();
    expect(screen.getByText('0 known keys')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export known keys' })).toBeDisabled();
    const confirmation = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Save the key of Alice as a known key' }));
    await screen.findByText('Key saved as Alice.');
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining(`comparing the fingerprint ${grouped(aliceKey)} with Alice`));
    const saved: LocalSigningWorkspace = storage.save.mock.calls[0][0];
    expect(saved.knownKeys).toEqual([{ name: 'Alice', fingerprint: aliceKey, addedAt: expect.any(String) }]);
    expect(saved.identity?.privateKey).toBe(identity.privateKey);
    expect(saved.bundles).toEqual([bundle]);
    expect(screen.getByText('1 known key')).toBeInTheDocument();
    expect(screen.getByText('Known key: Alice')).toBeInTheDocument();
    expect(screen.queryByText('Unknown key')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /as a known key/ })).not.toBeInTheDocument();
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('File and signatures verified');
    expect(screen.getAllByText('Known key: Alice')).toHaveLength(2);
  });

  it('saves nothing when the comparison is cancelled', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    await openWorkspace({ version: 1, bundles: [bundle] });
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    await user.click(await screen.findByRole('button', { name: 'Save the key of Alice as a known key' }));
    expect(storage.save).not.toHaveBeenCalled();
    expect(screen.getByText('Unknown key')).toBeInTheDocument();
  });

  it('shows the saved name when a bundle names the signer differently, and forgets a removed key', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    const aliceKey = await keyFingerprint(bundle.signatures[0].publicKeyJwk);
    await openWorkspace({ version: 1, bundles: [bundle], knownKeys: [{ name: 'Alice Lind', fingerprint: aliceKey, addedAt: '2026-12-01T10:00:00.000Z' }] });
    expect(await screen.findByText('Known key: Alice Lind')).toBeInTheDocument();
    expect(screen.getByText('The bundle names this signer Alice.')).toBeInTheDocument();
    expect(screen.getByText(grouped(aliceKey), { selector: '.local-known-key .mono' })).toBeInTheDocument();
    const confirmation = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Remove known key Alice Lind' }));
    await screen.findByText('Known key Alice Lind removed.');
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('will show as unknown again'));
    expect(storage.save.mock.calls[0][0].knownKeys).toEqual([]);
    expect(screen.getByText('Unknown key')).toBeInTheDocument();
    expect(screen.getByText('0 known keys')).toBeInTheDocument();
  });

  it('renames a known key in place and shows the new name on its signatures', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    const aliceKey = await keyFingerprint(bundle.signatures[0].publicKeyJwk);
    const bob = await keyFingerprint((await createIdentity('Bob')).publicKeyJwk);
    await openWorkspace({ version: 1, bundles: [bundle], knownKeys: [
      { name: 'Bob', fingerprint: bob, addedAt: '2026-12-02T10:00:00.000Z' },
      { name: 'Alice', fingerprint: aliceKey, addedAt: '2026-12-01T10:00:00.000Z' },
    ] });
    expect(await screen.findByText('Known key: Alice')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Rename known key Alice' }));
    const field = screen.getByLabelText('New name for Alice');
    expect(field).toHaveFocus();
    expect(field).toHaveValue('Alice');
    expect(screen.getByRole('button', { name: 'Rename known key Bob' })).toBeDisabled();
    await user.clear(field);
    await user.type(field, '  Alice Lind ');
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    await screen.findByText('Known key Alice renamed to Alice Lind.');
    expect(storage.save).toHaveBeenCalledTimes(1);
    expect(storage.save.mock.calls[0][0].knownKeys).toEqual([
      { name: 'Bob', fingerprint: bob, addedAt: '2026-12-02T10:00:00.000Z' },
      { name: 'Alice Lind', fingerprint: aliceKey, addedAt: '2026-12-01T10:00:00.000Z' },
    ]);
    expect(screen.getByText('Known key: Alice Lind')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^New name for/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename known key Alice Lind' })).toHaveFocus());
  });

  it('asks for a name, and closes without saving on cancel, Escape or an unchanged name', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    const aliceKey = await keyFingerprint(bundle.signatures[0].publicKeyJwk);
    await openWorkspace({ version: 1, bundles: [bundle], knownKeys: [{ name: 'Alice', fingerprint: aliceKey, addedAt: '2026-12-01T10:00:00.000Z' }] });
    const rename = await screen.findByRole('button', { name: 'Rename known key Alice' });
    await user.click(rename);
    const field = screen.getByLabelText('New name for Alice');
    await user.clear(field);
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    expect(screen.getByText('Enter a name for this key.')).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription('Enter a name for this key.');
    expect(field).toHaveFocus();
    await user.type(field, 'A');
    expect(screen.queryByText('Enter a name for this key.')).not.toBeInTheDocument();
    expect(field).not.toHaveAttribute('aria-invalid');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('New name for Alice')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename known key Alice' })).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'Rename known key Alice' }));
    await user.type(screen.getByLabelText('New name for Alice'), ' Lind');
    await user.keyboard('{Escape}');
    expect(screen.queryByLabelText('New name for Alice')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename known key Alice' })).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'Rename known key Alice' }));
    expect(screen.getByLabelText('New name for Alice')).toHaveValue('Alice');
    await user.keyboard('{Enter}');
    expect(screen.queryByLabelText('New name for Alice')).not.toBeInTheDocument();
    expect(storage.save).not.toHaveBeenCalled();
    expect(screen.getByText('Known key: Alice')).toBeInTheDocument();
  });

  it('labels signatures by the user\'s own key and offers no save for them', async () => {
    const user = userEvent.setup();
    const alice = await createIdentity('Alice');
    const file = binaryFile();
    await openWorkspace({ version: 1, identity: alice, bundles: [await signFile(file, alice)] });
    expect(await screen.findByText('Your signing key')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /as a known key/ })).not.toBeInTheDocument();
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('File and signatures verified');
    expect(screen.getAllByText('Your signing key')).toHaveLength(2);
  });

  it('offers no save for the key of an invalid signature', async () => {
    const { bundle } = await fixture();
    const forged = structuredClone(bundle);
    forged.signatures[0].signer = 'Forged signer';
    await openWorkspace({ version: 1, bundles: [forged] });
    await screen.findByText('Invalid signature. It does not authenticate this file.');
    expect(screen.queryByRole('button', { name: /as a known key/ })).not.toBeInTheDocument();
  });

  it('exports known keys in the file format the command line verifier reads', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    const aliceKey = await keyFingerprint(bundle.signatures[0].publicKeyJwk);
    const knownKeys = [{ name: 'Alice', fingerprint: aliceKey, addedAt: '2026-12-01T10:00:00.000Z' }];
    await openWorkspace({ version: 1, bundles: [bundle], knownKeys });
    await user.click(await screen.findByRole('button', { name: 'Export known keys' }));
    const [filename, content, type] = storage.download.mock.calls[0];
    expect(filename).toBe('docutrust-known-keys.json');
    expect(type).toBe('application/json');
    expect(parseKnownKeysFile(content, filename)).toEqual(knownKeys);
    await screen.findByText(/command line verifier reads this file with --known-keys/);
  });

  it('keeps readable known keys and blocks storage when a saved key cannot be read', async () => {
    const { bundle } = await fixture();
    const aliceKey = await keyFingerprint(bundle.signatures[0].publicKeyJwk);
    await openWorkspace({ version: 1, bundles: [bundle], knownKeys: [
      { name: 'Alice', fingerprint: aliceKey, addedAt: '2026-12-01T10:00:00.000Z' },
      { name: '', fingerprint: aliceKey, addedAt: '2026-12-01T10:00:00.000Z' },
      { name: 'Alice again', fingerprint: aliceKey, addedAt: '2026-12-01T10:00:00.000Z' },
    ] as LocalSigningWorkspace['knownKeys'] });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Saved known key 2: name must be a non-empty string.');
    expect(alert).toHaveTextContent('Saved known key 3: this fingerprint is already in the list.');
    expect(await screen.findByText('Known key: Alice')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove known key Alice' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Rename known key Alice' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Import known keys' })).toBeDisabled();
  });

  const keysFile = (keys: Parameters<typeof serializeKnownKeys>[0], name = 'team-keys.json') => jsonFile(serializeKnownKeys(keys), name);
  const chooseKnownKeys = (container: HTMLElement, file: File) => fireEvent.change(knownKeysInput(container), { target: { files: [file] } });
  const knownKeysInput = (container: HTMLElement) => container.querySelector<HTMLInputElement>('input[name="known-keys-file"]')!;

  it('imports a known keys file after confirmation and keeps saved names on conflicts', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    const aliceKey = await keyFingerprint(bundle.signatures[0].publicKeyJwk);
    const bob = await keyFingerprint((await createIdentity('Bob')).publicKeyJwk);
    const carol = await keyFingerprint((await createIdentity('Carol')).publicKeyJwk);
    const view = await openWorkspace({ version: 1, bundles: [bundle], knownKeys: [
      { name: 'Alice Lind', fingerprint: aliceKey, addedAt: '2026-12-01T10:00:00.000Z' },
      { name: 'Bob', fingerprint: bob, addedAt: '2026-12-01T10:00:00.000Z' },
    ] });
    await screen.findByText('Known key: Alice Lind');
    const click = vi.spyOn(knownKeysInput(view.container), 'click');
    await user.click(screen.getByRole('button', { name: 'Import known keys' }));
    expect(click).toHaveBeenCalled();
    const confirmation = vi.spyOn(window, 'confirm').mockReturnValue(true);
    chooseKnownKeys(view.container, keysFile([
      { name: 'Alice', fingerprint: aliceKey, addedAt: '2026-12-05T10:00:00.000Z' },
      { name: 'Bob', fingerprint: bob, addedAt: '2026-12-05T10:00:00.000Z' },
      { name: 'Carol', fingerprint: carol, addedAt: '2026-12-05T10:00:00.000Z' },
    ]));
    const status = await screen.findByText(/^Imported 1 known key from team-keys.json\./);
    expect(status).toHaveTextContent('Saved names are kept for Alice Lind (the file says Alice).');
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('Import 1 known key from team-keys.json? Import only a file you trust'));
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('1 known key is already saved under the same name.'));
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('To use a name from the file, rename the saved key.'));
    expect(storage.save.mock.calls[0][0].knownKeys.map((key: { name: string }) => key.name)).toEqual(['Carol', 'Alice Lind', 'Bob']);
    expect(screen.getByText('3 known keys')).toBeInTheDocument();
    expect(screen.getByText('Known key: Alice Lind')).toBeInTheDocument();
    expect(knownKeysInput(view.container).value).toBe('');
  });

  it('saves nothing when the import is cancelled, and says when a file has no new keys', async () => {
    const { bundle } = await fixture();
    const aliceKey = await keyFingerprint(bundle.signatures[0].publicKeyJwk);
    const view = await openWorkspace({ version: 1, bundles: [bundle] });
    await screen.findByText('Unknown key');
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const alice = { name: 'Alice', fingerprint: aliceKey, addedAt: '2026-12-05T10:00:00.000Z' };
    chooseKnownKeys(view.container, keysFile([alice]));
    await waitFor(() => expect(window.confirm).toHaveBeenCalled());
    expect(storage.save).not.toHaveBeenCalled();
    expect(screen.getByText('Unknown key')).toBeInTheDocument();

    vi.mocked(window.confirm).mockReturnValue(true);
    chooseKnownKeys(view.container, keysFile([alice]));
    await screen.findByText('Known key: Alice');
    vi.mocked(window.confirm).mockClear();
    chooseKnownKeys(view.container, keysFile([alice], 'again.json'));
    await screen.findByText('again.json has no new keys. 1 known key is already saved under the same name.');
    expect(window.confirm).not.toHaveBeenCalled();
    expect(storage.save).toHaveBeenCalledTimes(1);
  });

  it('reports an unreadable known keys file and changes nothing', async () => {
    const { bundle } = await fixture();
    const view = await openWorkspace({ version: 1, bundles: [bundle] });
    await screen.findByText('Unknown key');
    const confirmation = vi.spyOn(window, 'confirm');
    chooseKnownKeys(view.container, jsonFile('{"format":"docutrust-bundle","version":1}', 'wrong.json'));
    expect(await screen.findByRole('alert')).toHaveTextContent('wrong.json: format must be "docutrust-known-keys".');
    expect(confirmation).not.toHaveBeenCalled();
    expect(storage.save).not.toHaveBeenCalled();
    expect(screen.getByText('0 known keys')).toBeInTheDocument();
  });

  it('reads a workspace saved before known keys as an empty list', async () => {
    const { bundle } = await fixture();
    await openWorkspace({ version: 1, bundles: [bundle] });
    expect(await screen.findByText('Unknown key')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('has no axe violations with known, unknown and own keys', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const bob = await createIdentity('Bob');
    const carol = await createIdentity('Carol');
    const withBob = await signFile(file, bob, bundle);
    const signed = await signFile(file, carol, withBob);
    const aliceKey = await keyFingerprint(bundle.signatures[0].publicKeyJwk);
    const view = await openWorkspace({ version: 1, identity: bob, bundles: [signed], knownKeys: [{ name: 'Alice Lind', fingerprint: aliceKey, addedAt: '2026-12-01T10:00:00.000Z' }] });
    await screen.findByText('Known key: Alice Lind');
    await screen.findByText('Your signing key');
    await screen.findByText('Unknown key');
    await user.upload(screen.getByLabelText('Choose file'), file);
    await user.click(screen.getByRole('button', { name: 'Verify file' }));
    await screen.findByText('File and signatures verified');
    expect(await axe(view.container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Rename known key Alice Lind' }));
    await user.clear(screen.getByLabelText('New name for Alice Lind'));
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    await screen.findByText('Enter a name for this key.');
    expect(await axe(view.container)).toHaveNoViolations();
  });
});

describe('focus, storage failures and form errors in the signing workspace', () => {
  it('moves focus to the next bundle after a delete and to the list heading when none are left', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    const other = await signFile(binaryFile('other.bin', new Uint8Array([5, 5])), await createIdentity('Carol'));
    await openWorkspace({ version: 1, bundles: [bundle, other] });
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    await user.click(screen.getByRole('button', { name: 'contract.bin' }));
    await user.click(screen.getByRole('button', { name: 'Delete bundle' }));
    await screen.findByText('Bundle deleted. Your signing identity was kept.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'other.bin' })).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'other.bin' }));
    await user.click(screen.getByRole('button', { name: 'Delete bundle' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Signature bundles' })).toHaveFocus());
    expect(document.body).not.toHaveFocus();
  });

  it('moves focus to the list heading after clearing the workspace', async () => {
    const user = userEvent.setup();
    const { bundle } = await fixture();
    await openWorkspace({ version: 1, bundles: [bundle] });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Clear workspace' }));
    await screen.findByText('Signature bundles cleared. Your signing identity and known keys were kept.');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Signature bundles' })).toHaveFocus());
  });

  it('moves focus to the next known key after a removal and to the heading after the last one', async () => {
    const user = userEvent.setup();
    const alice = await keyFingerprint((await createIdentity('Alice')).publicKeyJwk);
    const bob = await keyFingerprint((await createIdentity('Bob')).publicKeyJwk);
    await openWorkspace({ version: 1, bundles: [], knownKeys: [
      { name: 'Alice', fingerprint: alice, addedAt: '2026-12-01T10:00:00.000Z' },
      { name: 'Bob', fingerprint: bob, addedAt: '2026-12-01T10:00:00.000Z' },
    ] });
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    await user.click(screen.getByRole('button', { name: 'Remove known key Alice' }));
    await screen.findByText('Known key Alice removed.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename known key Bob' })).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'Remove known key Bob' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Known keys' })).toHaveFocus());
  });

  it('moves focus to the signature list after removing an invalid signature', async () => {
    const user = userEvent.setup();
    const { file, bundle } = await fixture();
    const second = await signFile(file, await createIdentity('Bob'), bundle);
    const forged = structuredClone(second);
    forged.signatures[1].signer = 'Forged signer';
    await openWorkspace({ version: 1, bundles: [forged] });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(await screen.findByRole('button', { name: 'Remove invalid signature by Forged signer' }));
    await screen.findByText('Invalid signature removed.');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Signatures' })).toHaveFocus());
  });

  it('tells the person the storage is full, to export a backup and to free space, and keeps the session', async () => {
    const user = userEvent.setup();
    const identity = await createIdentity('Alice');
    await openWorkspace({ version: 1, identity, bundles: [] });
    storage.save.mockRejectedValue(new DOMException('The quota has been exceeded.', 'QuotaExceededError'));
    await user.upload(screen.getByLabelText('Choose file'), binaryFile());
    await user.click(screen.getByRole('button', { name: 'Sign file' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Browser storage is full, so this change was not saved.');
    expect(alert).toHaveTextContent('Export your signature bundles now as a backup');
    expect(alert).toHaveTextContent('free up space in your browser');
    expect(screen.getByText('1 session bundle')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Export bundle' }));
    expect(storage.download).toHaveBeenCalledOnce();
  });

  it('gives any other write failure the same two instructions', async () => {
    const user = userEvent.setup();
    const identity = await createIdentity('Alice');
    await openWorkspace({ version: 1, identity, bundles: [] });
    storage.save.mockRejectedValue(new Error('Disk error.'));
    await user.upload(screen.getByLabelText('Choose file'), binaryFile());
    await user.click(screen.getByRole('button', { name: 'Sign file' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Browser storage could not save this change.');
    expect(alert).toHaveTextContent('export any signature bundle you need as a backup');
    expect(alert).toHaveTextContent('free up space in your browser');
    expect(alert).toHaveTextContent('Disk error.');
  });

  it('shows an error summary for an empty identity name, focuses it and links to the field', async () => {
    const user = userEvent.setup();
    await openWorkspace();
    await user.click(screen.getByRole('button', { name: 'Create identity' }));
    const summary = screen.getByRole('alert');
    expect(summary).toHaveFocus();
    expect(summary).toHaveTextContent('There is a problem');
    const link = within(summary).getByRole('link', { name: 'Enter a name for this signing key, for example your own name.' });
    const field = screen.getByLabelText('Name for this signing key');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await user.click(link);
    expect(field).toHaveFocus();
    await user.type(field, 'Alice');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(field).toHaveValue('Alice');
  });

  it('shows the import error in a summary that links to the file field', async () => {
    const user = userEvent.setup();
    await openWorkspace();
    await user.click(screen.getByRole('button', { name: 'Import bundle' }));
    const dialog = screen.getByRole('dialog', { name: 'Import signature bundle' });
    await user.click(within(dialog).getByRole('button', { name: 'Import bundle' }));
    const summary = within(dialog).getByRole('alert');
    expect(summary).toHaveFocus();
    await user.click(within(summary).getByRole('link', { name: /Choose a signature bundle JSON file/ }));
    expect(within(dialog).getByLabelText('Signature bundle JSON file')).toHaveFocus();
  });
});
