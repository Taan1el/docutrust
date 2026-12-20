export type StorageDurability = 'persistent' | 'not-persistent' | 'unknown';

/** Asks the browser to keep this site's storage. Returns what the browser decided. */
export async function requestDurability(): Promise<StorageDurability> {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.storage?.persist !== 'function') return 'unknown';
    return (await navigator.storage.persist()) ? 'persistent' : 'not-persistent';
  } catch {
    return 'unknown';
  }
}

/** Reads the current state without asking for anything. */
export async function readDurability(): Promise<StorageDurability> {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.storage?.persisted !== 'function') return 'unknown';
    return (await navigator.storage.persisted()) ? 'persistent' : 'not-persistent';
  } catch {
    return 'unknown';
  }
}

/** True for the error browsers raise when the storage quota is used up. */
export function isQuotaError(reason: unknown): boolean {
  const error = reason as { name?: unknown; code?: unknown } | null;
  return error?.name === 'QuotaExceededError' || error?.name === 'NS_ERROR_DOM_QUOTA_REACHED' || error?.code === 22 || error?.code === 1014;
}

/**
 * What to tell someone when a write to browser storage failed: say whether
 * the storage is full, and always how to keep their work (export a backup)
 * and how to make room. `detail` is the browser's own message, if any.
 */
export function saveFailureMessage(reason: unknown, detail: string): string {
  if (isQuotaError(reason)) {
    return 'Browser storage is full, so this change was not saved. Export your signature bundles now as a backup, then free up space in your browser, for example by clearing data for other sites, and try again. This page keeps your changes until you close it.';
  }
  return `Browser storage could not save this change. Keep this page open, export any signature bundle you need as a backup, and free up space in your browser if it is nearly full. ${detail}`.trim();
}
