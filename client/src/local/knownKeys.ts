/**
 * Known keys: public key fingerprints the user has compared with their owner
 * through another channel and saved under a name. A signature only proves that
 * a key signed the file; a known key says whose key the user decided it is.
 */

export const KNOWN_KEYS_FORMAT = 'docutrust-known-keys' as const;
export const MAX_KNOWN_KEYS = 500;
export const MAX_KNOWN_KEY_NAME = 200;
export const MAX_KNOWN_KEYS_BYTES = 256 * 1024;

export interface KnownKey {
  name: string;
  /** RFC 7638 SHA-256 thumbprint of the public key, base64url without padding (43 characters). */
  fingerprint: string;
  addedAt: string;
}

export interface KnownKeysFile {
  format: typeof KNOWN_KEYS_FORMAT;
  version: 1;
  keys: KnownKey[];
}

const FINGERPRINT = /^[A-Za-z0-9_-]{43}$/;

export function isFingerprint(value: unknown): value is string {
  return typeof value === 'string' && FINGERPRINT.test(value);
}

export function cleanKnownKeyName(value: unknown, source = 'Known key'): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${source}: name must be a non-empty string.`);
  const name = value.trim();
  if (name.length > MAX_KNOWN_KEY_NAME) throw new Error(`${source}: name must be at most ${MAX_KNOWN_KEY_NAME} characters.`);
  return name;
}

export function parseKnownKey(value: unknown, source = 'Known key'): KnownKey {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${source} must be an object.`);
  const raw = value as Record<string, unknown>;
  const name = cleanKnownKeyName(raw.name, source);
  if (!isFingerprint(raw.fingerprint)) throw new Error(`${source}: fingerprint must be a 43-character base64url SHA-256 key thumbprint.`);
  if (typeof raw.addedAt !== 'string' || !Number.isFinite(Date.parse(raw.addedAt))) throw new Error(`${source}: addedAt must be a date and time.`);
  return { name, fingerprint: raw.fingerprint, addedAt: raw.addedAt };
}

/** Reads a list, rejecting a repeated fingerprint so one key never has two names. */
export function parseKnownKeyList(value: unknown, source = 'Known keys'): KnownKey[] {
  if (!Array.isArray(value)) throw new Error(`${source} must be a list.`);
  if (value.length > MAX_KNOWN_KEYS) throw new Error(`${source}: at most ${MAX_KNOWN_KEYS} keys.`);
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const key = parseKnownKey(entry, `${source} ${index + 1}`);
    if (seen.has(key.fingerprint)) throw new Error(`${source} ${index + 1}: this fingerprint is already in the list.`);
    seen.add(key.fingerprint);
    return key;
  });
}

export function parseKnownKeysFile(text: string, filename = 'known-keys.json'): KnownKey[] {
  if (new TextEncoder().encode(text).length > MAX_KNOWN_KEYS_BYTES) throw new Error(`${filename}: known keys file must be at most 256 KiB.`);
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw new Error(`${filename}: not valid JSON.`); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${filename}: must be a JSON object.`);
  const raw = value as Record<string, unknown>;
  if (raw.format !== KNOWN_KEYS_FORMAT) throw new Error(`${filename}: format must be "${KNOWN_KEYS_FORMAT}".`);
  if (raw.version !== 1) throw new Error(`${filename}: version must be 1.`);
  return parseKnownKeyList(raw.keys, filename);
}

export function serializeKnownKeys(keys: KnownKey[]): string {
  const file: KnownKeysFile = { format: KNOWN_KEYS_FORMAT, version: 1, keys: keys.map(({ name, fingerprint, addedAt }) => ({ name, fingerprint, addedAt })) };
  return `${JSON.stringify(file, null, 2)}\n`;
}

export function findKnownKey(keys: readonly KnownKey[], fingerprint: string | undefined): KnownKey | undefined {
  return fingerprint ? keys.find((key) => key.fingerprint === fingerprint) : undefined;
}

/** Adds a key, or renames it when the fingerprint is already known. The newest entry comes first. */
export function addKnownKey(keys: readonly KnownKey[], name: string, fingerprint: string, now = new Date()): KnownKey[] {
  if (!isFingerprint(fingerprint)) throw new Error('Known key: fingerprint must be a 43-character base64url SHA-256 key thumbprint.');
  const entry: KnownKey = { name: cleanKnownKeyName(name), fingerprint, addedAt: now.toISOString() };
  const rest = keys.filter((key) => key.fingerprint !== fingerprint);
  if (rest.length >= MAX_KNOWN_KEYS) throw new Error(`At most ${MAX_KNOWN_KEYS} known keys can be saved. Remove one first.`);
  return [entry, ...rest];
}

/**
 * Gives a saved key a new name. The fingerprint, the date it was saved and its
 * place in the list stay the same, because renaming does not mean the key was compared again.
 */
export function renameKnownKey(keys: readonly KnownKey[], fingerprint: string, name: string): KnownKey[] {
  const cleaned = cleanKnownKeyName(name);
  if (!findKnownKey(keys, fingerprint)) throw new Error('Known key: this fingerprint is not in the list.');
  return keys.map((key) => key.fingerprint === fingerprint ? { ...key, name: cleaned } : key);
}

export function removeKnownKey(keys: readonly KnownKey[], fingerprint: string): KnownKey[] {
  return keys.filter((key) => key.fingerprint !== fingerprint);
}

/** Session keys win over saved ones with the same fingerprint, so a name chosen in this tab is kept. */
export function mergeKnownKeys(saved: readonly KnownKey[], session: readonly KnownKey[]): KnownKey[] {
  const sessionPrints = new Set(session.map((key) => key.fingerprint));
  return [...session, ...saved.filter((key) => !sessionPrints.has(key.fingerprint))].slice(0, MAX_KNOWN_KEYS);
}

export interface KnownKeyConflict {
  fingerprint: string;
  savedName: string;
  fileName: string;
}

export interface KnownKeysImportPlan {
  /** Keys whose fingerprint is not saved yet, in file order. */
  added: KnownKey[];
  /** Keys already saved under the same name. */
  unchanged: number;
  /** Keys already saved under another name. The saved name is kept. */
  conflicts: KnownKeyConflict[];
  /** The list after the import: new keys first, then the saved keys as they were. */
  result: KnownKey[];
}

/**
 * Merges a known keys file into the saved list by fingerprint. A name the user
 * already chose is never replaced by a name from a file; conflicts are reported
 * instead, so the user can rename the saved key if the name in the file is the right one.
 */
export function planKnownKeysImport(saved: readonly KnownKey[], incoming: readonly KnownKey[]): KnownKeysImportPlan {
  const added: KnownKey[] = [];
  const conflicts: KnownKeyConflict[] = [];
  let unchanged = 0;
  for (const key of incoming) {
    const existing = findKnownKey(saved, key.fingerprint);
    if (!existing) added.push({ name: key.name, fingerprint: key.fingerprint, addedAt: key.addedAt });
    else if (existing.name === key.name) unchanged += 1;
    else conflicts.push({ fingerprint: key.fingerprint, savedName: existing.name, fileName: key.name });
  }
  const total = saved.length + added.length;
  if (total > MAX_KNOWN_KEYS) {
    throw new Error(`Importing would make ${total} known keys. At most ${MAX_KNOWN_KEYS} can be saved, so remove ${total - MAX_KNOWN_KEYS} first.`);
  }
  return { added, unchanged, conflicts, result: [...added, ...saved] };
}
