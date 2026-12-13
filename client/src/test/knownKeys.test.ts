import { describe, expect, it } from 'vitest';
import { addKnownKey, findKnownKey, MAX_KNOWN_KEYS, mergeKnownKeys, parseKnownKey, parseKnownKeysFile, removeKnownKey, serializeKnownKeys, type KnownKey } from '../local/knownKeys.js';

const printA = 'A'.repeat(42) + 'g';
const printB = 'b_-' + '9'.repeat(40);
const at = '2026-12-01T10:00:00.000Z';
const alice: KnownKey = { name: 'Alice', fingerprint: printA, addedAt: at };

describe('known keys', () => {
  it('round-trips through the exported file', () => {
    const keys = [alice, { name: 'Bob', fingerprint: printB, addedAt: at }];
    const text = serializeKnownKeys(keys);
    expect(JSON.parse(text)).toEqual({ format: 'docutrust-known-keys', version: 1, keys });
    expect(parseKnownKeysFile(text)).toEqual(keys);
  });

  it('names the field that is wrong in a key', () => {
    expect(() => parseKnownKey({ name: ' ', fingerprint: printA, addedAt: at }, 'Key 1')).toThrow('Key 1: name must be a non-empty string.');
    expect(() => parseKnownKey({ name: 'A'.repeat(201), fingerprint: printA, addedAt: at })).toThrow('name must be at most 200 characters.');
    expect(() => parseKnownKey({ name: 'Alice', fingerprint: printA.slice(1), addedAt: at })).toThrow('fingerprint must be a 43-character base64url');
    expect(() => parseKnownKey({ name: 'Alice', fingerprint: `${printA.slice(1)}=`, addedAt: at })).toThrow('fingerprint must be');
    expect(() => parseKnownKey({ name: 'Alice', fingerprint: printA, addedAt: 'yesterday' })).toThrow('addedAt must be a date and time.');
    expect(() => parseKnownKey([], 'Key 1')).toThrow('Key 1 must be an object.');
    expect(parseKnownKey({ name: '  Alice  ', fingerprint: printA, addedAt: at, note: 'extra' })).toEqual(alice);
  });

  it('rejects files that are not known keys files', () => {
    expect(() => parseKnownKeysFile('{', 'keys.json')).toThrow('keys.json: not valid JSON.');
    expect(() => parseKnownKeysFile('[]', 'keys.json')).toThrow('keys.json: must be a JSON object.');
    expect(() => parseKnownKeysFile('{"format":"other","version":1,"keys":[]}')).toThrow('format must be "docutrust-known-keys"');
    expect(() => parseKnownKeysFile('{"format":"docutrust-known-keys","version":2,"keys":[]}')).toThrow('version must be 1.');
    expect(() => parseKnownKeysFile('{"format":"docutrust-known-keys","version":1}')).toThrow('must be a list.');
    expect(() => parseKnownKeysFile(serializeKnownKeys([alice, { ...alice, name: 'Other' }]), 'keys.json')).toThrow('keys.json 2: this fingerprint is already in the list.');
    expect(() => parseKnownKeysFile(' '.repeat(256 * 1024 + 1))).toThrow('at most 256 KiB');
  });

  it('adds, renames and removes keys, newest first', () => {
    const now = new Date(at);
    const one = addKnownKey([], 'Alice', printA, now);
    expect(one).toEqual([alice]);
    const two = addKnownKey(one, 'Bob', printB, now);
    expect(two.map((key) => key.name)).toEqual(['Bob', 'Alice']);
    const renamed = addKnownKey(two, 'Alice Lind', printA, now);
    expect(renamed.map((key) => key.name)).toEqual(['Alice Lind', 'Bob']);
    expect(findKnownKey(renamed, printB)?.name).toBe('Bob');
    expect(findKnownKey(renamed, undefined)).toBeUndefined();
    expect(removeKnownKey(renamed, printB)).toEqual([{ ...alice, name: 'Alice Lind' }]);
    expect(() => addKnownKey([], 'Alice', 'short')).toThrow('fingerprint must be');
    expect(() => addKnownKey([], ' ', printA)).toThrow('name must be a non-empty string.');
  });

  it('refuses a key past the limit but still renames a known one', () => {
    const full = Array.from({ length: MAX_KNOWN_KEYS }, (_, index) => ({ name: `Key ${index}`, fingerprint: index.toString().padStart(43, 'x'), addedAt: at }));
    expect(() => addKnownKey(full, 'Alice', printA)).toThrow(`At most ${MAX_KNOWN_KEYS} known keys can be saved.`);
    expect(addKnownKey(full, 'Renamed', full[3].fingerprint)[0].name).toBe('Renamed');
  });

  it('keeps names chosen in this session when merging with saved keys', () => {
    const saved = [alice, { name: 'Bob', fingerprint: printB, addedAt: at }];
    const session = [{ ...alice, name: 'Alice Lind' }];
    expect(mergeKnownKeys(saved, session).map((key) => key.name)).toEqual(['Alice Lind', 'Bob']);
  });
});
