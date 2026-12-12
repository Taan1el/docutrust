#!/usr/bin/env node
// Verifies a DocuTrust signature bundle (version 1, ECDSA-P256-SHA256) against a file,
// outside the browser. Needs Node.js 20 or newer and nothing else, so this one file can be
// copied and run on its own:
//
//   node verify-bundle.mjs <bundle.json> [file] [--json]
//
// Exit codes: 0 the file matches and every signature is valid (or, without a file, every
// signature is valid), 1 verification failed, 2 wrong usage or an unreadable or invalid bundle.
// The checks follow the bundle format described in the README and the browser verifier in
// client/src/local/signatures.ts.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SIGNATURE_ALGORITHM = 'ECDSA-P256-SHA256';
export const MAX_BUNDLE_BYTES = 2 * 1024 * 1024;
export const MAX_SIGNATURES = 1000;

/** A bundle that cannot be checked at all: bad JSON, a wrong header or a file that cannot be read. */
export class BundleError extends Error {}

function fail(source, field, message) {
  throw new BundleError(`${source}: ${field} ${message}`);
}

function object(value, source, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(source, field, 'must be an object.');
  return value;
}

function fields(value, allowed, source, field) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(source, `${field}.${key}`, 'is not supported.');
  }
}

function label(value, source, field, limit) {
  // eslint-disable-next-line no-control-regex
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) {
    fail(source, field, `must be a non-empty string of at most ${limit} characters without control characters.`);
  }
}

function timestamp(value, source, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    fail(source, field, 'must be a UTC timestamp in YYYY-MM-DDTHH:mm:ss.sssZ format.');
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1970 || date.toISOString() !== value) {
    fail(source, field, 'must be a valid UTC timestamp from 1970 onward.');
  }
}

function base64Bytes(value, source, field) {
  if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    fail(source, field, 'must be canonical base64.');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) fail(source, field, 'must be canonical base64.');
  return bytes;
}

function coordinate(value, source, field) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value) || Buffer.from(value, 'base64url').byteLength !== 32) {
    fail(source, field, 'must be a 32-byte base64url coordinate.');
  }
}

function validatePublicKeyJwk(value, source, field) {
  const key = object(value, source, field);
  if ('d' in key) fail(source, `${field}.d`, 'must not contain private key material.');
  fields(key, ['kty', 'crv', 'x', 'y', 'ext', 'key_ops', 'alg', 'use', 'kid'], source, field);
  if (key.kty !== 'EC') fail(source, `${field}.kty`, 'must be EC.');
  if (key.crv !== 'P-256') fail(source, `${field}.crv`, 'must be P-256.');
  coordinate(key.x, source, `${field}.x`);
  coordinate(key.y, source, `${field}.y`);
  if ('ext' in key && typeof key.ext !== 'boolean') fail(source, `${field}.ext`, 'must be a boolean.');
  if ('key_ops' in key && (!Array.isArray(key.key_ops) || key.key_ops.length !== 1 || key.key_ops[0] !== 'verify')) {
    fail(source, `${field}.key_ops`, 'must contain only verify.');
  }
  if ('alg' in key && key.alg !== 'ES256') fail(source, `${field}.alg`, 'must be ES256.');
  if ('use' in key && key.use !== 'sig') fail(source, `${field}.use`, 'must be sig.');
  if ('kid' in key) label(key.kid, source, `${field}.kid`, 200);
  return key;
}

function validateRecord(value, source, field) {
  const record = object(value, source, field);
  fields(record, ['signer', 'signedAt', 'publicKeyJwk', 'signature'], source, field);
  label(record.signer, source, `${field}.signer`, 200);
  timestamp(record.signedAt, source, `${field}.signedAt`);
  const publicKeyJwk = validatePublicKeyJwk(record.publicKeyJwk, source, `${field}.publicKeyJwk`);
  const signature = base64Bytes(record.signature, source, `${field}.signature`);
  if (signature.byteLength !== 64) fail(source, `${field}.signature`, 'must decode to a 64-byte ECDSA signature.');
  return { signer: record.signer, signedAt: record.signedAt, publicKeyJwk, signature };
}

/**
 * Reads the bundle header strictly. Signature records are left unchecked here: one bad record
 * is reported as an invalid signature instead of making the whole bundle unreadable.
 */
export function parseBundle(text, source = 'signature-bundle.json') {
  if (Buffer.byteLength(text, 'utf8') > MAX_BUNDLE_BYTES) fail(source, 'JSON', 'must be no larger than 2 MiB.');
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail(source, 'JSON', 'is invalid.');
  }
  const bundle = object(value, source, 'bundle');
  fields(bundle, ['version', 'algorithm', 'file', 'signatures'], source, 'bundle');
  if (bundle.version !== 1) fail(source, 'version', 'must be 1.');
  if (bundle.algorithm !== SIGNATURE_ALGORITHM) fail(source, 'algorithm', `must be ${SIGNATURE_ALGORITHM}.`);
  const file = object(bundle.file, source, 'file');
  fields(file, ['name', 'size', 'sha256'], source, 'file');
  label(file.name, source, 'file.name', 1024);
  if (typeof file.size !== 'number' || !Number.isSafeInteger(file.size) || file.size < 0) {
    fail(source, 'file.size', 'must be a non-negative safe integer.');
  }
  if (typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) {
    fail(source, 'file.sha256', 'must be a lowercase 64-character SHA-256 hex digest.');
  }
  if (!Array.isArray(bundle.signatures) || bundle.signatures.length === 0 || bundle.signatures.length > MAX_SIGNATURES) {
    fail(source, 'signatures', `must be an array containing 1 to ${MAX_SIGNATURES} signatures.`);
  }
  return {
    version: 1,
    algorithm: SIGNATURE_ALGORITHM,
    file: { name: file.name, size: file.size, sha256: file.sha256 },
    signatures: bundle.signatures,
  };
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

/** The bytes each signature covers: SHA-256 of the canonical JSON of the file details and the signer record. */
function signingDigest(bundle, record) {
  return createHash('sha256').update(canonical({
    version: bundle.version,
    algorithm: bundle.algorithm,
    file: bundle.file,
    signer: record.signer,
    signedAt: record.signedAt,
    publicKeyJwk: record.publicKeyJwk,
  }), 'utf8').digest();
}

/** RFC 7638 JWK thumbprint (SHA-256, base64url): the fingerprint the app shows for a key. */
export function keyFingerprint(publicKeyJwk) {
  const members = `{"crv":"P-256","kty":"EC","x":${JSON.stringify(publicKeyJwk.x)},"y":${JSON.stringify(publicKeyJwk.y)}}`;
  return createHash('sha256').update(members, 'utf8').digest('base64url');
}

/** Groups a fingerprint in fours, as the app does, so it can be read aloud and compared. */
export function formatFingerprint(fingerprint) {
  return fingerprint.match(/.{1,4}/g)?.join(' ') ?? fingerprint;
}

/** Checks every signature record against the bundle's own file details. */
export function checkSignatures(bundle) {
  return bundle.signatures.map((value, index) => {
    const raw = value && typeof value === 'object' ? value : {};
    const signer = typeof raw.signer === 'string' ? raw.signer : 'Unknown signer';
    const signedAt = typeof raw.signedAt === 'string' ? raw.signedAt : '';
    let record;
    try {
      record = validateRecord(value, 'Signature bundle', `signatures[${index}]`);
    } catch (error) {
      return { index, signer, signedAt, valid: false, error: error.message };
    }
    const fingerprint = keyFingerprint(record.publicKeyJwk);
    let key;
    try {
      const { kty, crv, x, y } = record.publicKeyJwk;
      key = createPublicKey({ key: { kty, crv, x, y }, format: 'jwk' });
    } catch {
      return { index, signer, signedAt, fingerprint, valid: false, error: 'The public key is not a valid P-256 point.' };
    }
    let valid = false;
    try {
      valid = verify('sha256', signingDigest(bundle, record), { key, dsaEncoding: 'ieee-p1363' }, record.signature);
    } catch {
      return { index, signer, signedAt, fingerprint, valid: false, error: 'The signature could not be verified.' };
    }
    return valid
      ? { index, signer, signedAt, fingerprint, valid: true }
      : { index, signer, signedAt, fingerprint, valid: false, error: 'The signature does not authenticate this file metadata and signer record.' };
  });
}

/** Size and SHA-256 of a file on disk. The file is streamed, so its size is not limited by memory. */
export async function describeFile(path) {
  const info = await stat(path);
  if (!info.isFile()) throw new BundleError(`${path}: is not a file.`);
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    size += chunk.byteLength;
    hash.update(chunk);
  }
  return { name: basename(path), size, sha256: hash.digest('hex') };
}

/**
 * Verifies a bundle and, when given, the facts of a file ({ name, size, sha256 }). A different
 * size means different bytes, so sha256 may be left out then. The file name is a notice only.
 */
export function verifyBundle(bundle, file) {
  const signatures = checkSignatures(bundle);
  const signaturesValid = signatures.every((check) => check.valid);
  if (!file) return { bundle: bundle.file, file: null, signatures, signaturesValid, verified: signaturesValid };
  const sizeMatches = file.size === bundle.file.size;
  const contentMatches = sizeMatches && file.sha256 === bundle.file.sha256;
  const nameMatches = file.name === undefined || file.name === bundle.file.name;
  return {
    bundle: bundle.file,
    file: { name: file.name ?? null, size: file.size, sha256: file.sha256 ?? null, sizeMatches, contentMatches, nameMatches },
    signatures,
    signaturesValid,
    verified: contentMatches && signaturesValid,
  };
}

const USAGE = `Usage: node verify-bundle.mjs <bundle.json> [file] [--json]

Checks a DocuTrust signature bundle. With a file, also checks that the file has the
size and SHA-256 the bundle records. Prints each signer's key fingerprint.

  --json   print the result as JSON
  --help   show this text

Exit codes: 0 verified, 1 verification failed, 2 wrong usage or unreadable bundle.`;

function bytes(size) {
  return `${size.toLocaleString('en-US')} byte${size === 1 ? '' : 's'}`;
}

function report(result, bundleName) {
  const lines = [`Bundle: ${bundleName}`, `Signed file: ${result.bundle.name}, ${bytes(result.bundle.size)}, SHA-256 ${result.bundle.sha256}`];
  if (result.file) {
    const file = result.file;
    lines.push(`File: ${file.name}, ${bytes(file.size)}`);
    if (!file.sizeMatches) lines.push(`  Size differs: the bundle records ${bytes(result.bundle.size)}.`);
    else if (!file.contentMatches) lines.push(`  Content differs: same size, but the SHA-256 is ${file.sha256}.`);
    else lines.push('  Size and SHA-256 match.');
    if (!file.nameMatches) lines.push(`  Notice: the bundle names the file "${result.bundle.name}". A different name does not fail verification.`);
  }
  const valid = result.signatures.filter((check) => check.valid).length;
  lines.push(`Signatures: ${valid} of ${result.signatures.length} valid`);
  for (const check of result.signatures) {
    const when = check.signedAt ? `, signed ${check.signedAt}` : '';
    lines.push(`  ${check.index + 1}. ${check.valid ? 'valid' : 'INVALID'}: ${check.signer}${when}`);
    if (check.fingerprint) lines.push(`     key ${formatFingerprint(check.fingerprint)}`);
    if (check.error) lines.push(`     ${check.error}`);
  }
  if (result.verified) {
    lines.push(result.file
      ? 'Result: verified. The file matches the bundle and every signature is valid.'
      : 'Result: every signature is valid. No file was given, so the file itself was not checked.');
  } else {
    const reasons = [];
    if (result.file && !result.file.contentMatches) reasons.push('the file does not match the bundle');
    const invalid = result.signatures.length - valid;
    if (invalid > 0) reasons.push(`${invalid} of ${result.signatures.length} signature${result.signatures.length === 1 ? ' is' : 's are'} invalid`);
    lines.push(`Result: not verified: ${reasons.join(', and ')}.`);
  }
  lines.push('Compare each key fingerprint with its signer through another channel: the bundle cannot say who owns a key.');
  return lines.join('\n') + '\n';
}

/** Runs the command line. Returns the exit code instead of exiting, so it can be tested. */
export async function main(argv, output = { stdout: process.stdout, stderr: process.stderr }) {
  const args = argv.filter((arg) => arg !== '--');
  if (args.includes('--help') || args.includes('-h')) {
    output.stdout.write(USAGE + '\n');
    return 0;
  }
  const json = args.includes('--json');
  const unknown = args.find((arg) => arg.startsWith('-') && arg !== '--json');
  const paths = args.filter((arg) => !arg.startsWith('-'));
  if (unknown || paths.length < 1 || paths.length > 2) {
    output.stderr.write((unknown ? `Unknown option ${unknown}.\n\n` : '') + USAGE + '\n');
    return 2;
  }
  const [bundlePath, filePath] = paths;
  const bundleName = basename(bundlePath);
  try {
    const info = await stat(bundlePath).catch(() => { throw new BundleError(`${bundleName}: cannot be read.`); });
    if (info.size > MAX_BUNDLE_BYTES) throw new BundleError(`${bundleName}: JSON must be no larger than 2 MiB.`);
    const bundle = parseBundle(await readFile(bundlePath, 'utf8'), bundleName);
    const file = filePath ? await describeFile(filePath).catch((error) => {
      throw error instanceof BundleError ? error : new BundleError(`${basename(filePath)}: cannot be read.`);
    }) : undefined;
    const result = verifyBundle(bundle, file);
    output.stdout.write(json ? JSON.stringify(result, null, 2) + '\n' : report(result, bundleName));
    return result.verified ? 0 : 1;
  } catch (error) {
    if (!(error instanceof BundleError)) throw error;
    output.stderr.write(json ? JSON.stringify({ error: error.message }) + '\n' : `${error.message}\n`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  // A reader that stops early, such as `| head`, closes the pipe; that is not an error here.
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (error) => {
      if (error.code !== 'EPIPE') throw error;
      process.exit(process.exitCode ?? 0);
    });
  }
  process.exitCode = await main(process.argv.slice(2));
}
