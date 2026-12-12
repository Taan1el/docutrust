import { File as NativeFile } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createIdentity, keyFingerprint as browserFingerprint, serializeBundle, signFile, type SignatureBundle } from '../local/signatures.js';
import { checkSignatures, describeFile, main, parseBundle, verifyBundle } from '../../../scripts/verify-bundle.mjs';

// Vitest runs the client tests from client/; under jsdom import.meta.url is not a file URL.
const script = resolve(process.cwd(), '../scripts/verify-bundle.mjs');

// The same fixed public-only vector as signatures.test.ts.
const fixedBytes = new Uint8Array([0, 255, 1, 128, 10]);
const fixedBundle: SignatureBundle = {
  version: 1,
  algorithm: 'ECDSA-P256-SHA256',
  file: { name: 'fixed-vector.bin', size: 5, sha256: '6d1dc71fb8c1d9f7786ddddd833d3f60835dd60e3b86b652e4458f780c6532f6' },
  signatures: [{
    signer: 'Vector Signer',
    signedAt: '2026-10-04T12:34:56.000Z',
    publicKeyJwk: {
      kty: 'EC', crv: 'P-256',
      x: 'axfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpY',
      y: 'T-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU',
      ext: true, key_ops: ['verify'],
    },
    signature: '1ScYhf5zwaulVvugwcVZz1i2jvZXzWv2kEzy6092+C9AmAm7haOm5OJS1FtGdkofcD2Zke71lPgr+4vYRqLo3Q==',
  }],
};
const fixedFingerprint = 'xx0BcA-wMohw8atYDJOe6peGModklG2wRHBlXHMvl0M';

let dir: string;

function write(name: string, contents: string | Uint8Array): string {
  const path = join(dir, name);
  writeFileSync(path, contents);
  return path;
}

function capture() {
  const out = { stdout: '', stderr: '' };
  return {
    out,
    output: {
      stdout: { write: (text: string) => { out.stdout += text; } },
      stderr: { write: (text: string) => { out.stderr += text; } },
    },
  };
}

function bundleText(bundle: unknown = fixedBundle): string {
  return JSON.stringify(bundle);
}

beforeAll(() => {
  vi.stubGlobal('crypto', webcrypto);
  dir = mkdtempSync(join(tmpdir(), 'docutrust-verify-'));
});
afterAll(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

describe('verify-bundle script', () => {
  it('verifies the fixed vector and reports the same fingerprint as the app', () => {
    const result = verifyBundle(parseBundle(bundleText()), { name: 'fixed-vector.bin', size: 5, sha256: fixedBundle.file.sha256 });
    expect(result.verified).toBe(true);
    expect(result.file).toMatchObject({ sizeMatches: true, contentMatches: true, nameMatches: true });
    expect(result.signatures).toEqual([{ index: 0, signer: 'Vector Signer', signedAt: '2026-10-04T12:34:56.000Z', fingerprint: fixedFingerprint, valid: true }]);
  });

  it('verifies a bundle signed by the browser workspace, with every signer', async () => {
    const contents = new TextEncoder().encode('Quarterly report\nfinal version\n');
    const file = new NativeFile([contents], 'report.txt') as unknown as File;
    const first = await createIdentity('Ada Example');
    const second = await createIdentity('Ben Example');
    const signed = await signFile(file, second, await signFile(file, first));
    const bundlePath = write('report.txt.signatures.json', serializeBundle(signed));
    const filePath = write('report.txt', contents);

    const result = verifyBundle(parseBundle(bundleText(signed)), await describeFile(filePath));
    expect(result.verified).toBe(true);
    expect(result.signatures.map((check) => check.signer)).toEqual(['Ada Example', 'Ben Example']);
    expect(result.signatures[0]?.fingerprint).toBe(await browserFingerprint(first.publicKeyJwk));

    const { out, output } = capture();
    expect(await main([bundlePath, filePath], output)).toBe(0);
    expect(out.stdout).toContain('Size and SHA-256 match.');
    expect(out.stdout).toContain('Signatures: 2 of 2 valid');
    expect(out.stdout).toContain('Result: verified.');
  });

  it('hashes the exact bytes of a file on disk', async () => {
    const path = write('fixed-vector.bin', fixedBytes);
    expect(await describeFile(path)).toEqual({ name: 'fixed-vector.bin', size: 5, sha256: fixedBundle.file.sha256 });
  });

  it('fails when the file differs in size or content, and says which', async () => {
    const bundlePath = write('fixed.json', bundleText());
    const longer = write('longer.bin', new Uint8Array([0, 255, 1, 128, 10, 0]));
    const changed = write('changed.bin', new Uint8Array([0, 255, 1, 128, 11]));

    let run = capture();
    expect(await main([bundlePath, longer], run.output)).toBe(1);
    expect(run.out.stdout).toContain('Size differs: the bundle records 5 bytes.');
    expect(run.out.stdout).toContain('Result: not verified: the file does not match the bundle.');

    run = capture();
    expect(await main([bundlePath, changed], run.output)).toBe(1);
    expect(run.out.stdout).toContain('Content differs: same size, but the SHA-256 is');

    const forged = structuredClone(fixedBundle);
    forged.signatures[0]!.signer = 'Someone Else';
    run = capture();
    expect(await main([write('forged.json', bundleText(forged)), changed], run.output)).toBe(1);
    expect(run.out.stdout).toContain('Signatures: 0 of 1 valid');
    expect(run.out.stdout).toContain('Result: not verified: the file does not match the bundle, and 1 of 1 signature is invalid.');
  });

  it('treats a different file name as a notice, not a failure', async () => {
    const bundlePath = write('fixed-name.json', bundleText());
    const renamed = write('renamed.bin', fixedBytes);
    const { out, output } = capture();
    expect(await main([bundlePath, renamed], output)).toBe(0);
    expect(out.stdout).toContain('Notice: the bundle names the file "fixed-vector.bin".');
  });

  it('reports a changed signer record or signature as invalid without hiding the others', () => {
    const bundle = structuredClone(fixedBundle) as unknown as { signatures: Record<string, unknown>[] };
    const original = bundle.signatures[0]!;
    bundle.signatures.push({ ...original, signer: 'Someone Else' });
    bundle.signatures.push({ ...original, signature: 'A'.repeat(86) + '==' });
    bundle.signatures.push({ ...original, signature: 'short' });
    const checks = checkSignatures(parseBundle(bundleText(bundle)));
    expect(checks.map((check) => check.valid)).toEqual([true, false, false, false]);
    expect(checks[1]?.error).toBe('The signature does not authenticate this file metadata and signer record.');
    expect(checks[2]?.error).toBe('The signature does not authenticate this file metadata and signer record.');
    expect(checks[3]?.error).toBe('Signature bundle: signatures[3].signature must be canonical base64.');
    expect(checks[1]?.fingerprint).toBe(fixedFingerprint);
  });

  it('rejects a key that is not on the curve and private key material', () => {
    const bundle = structuredClone(fixedBundle) as unknown as { signatures: Array<Record<string, unknown>> };
    const original = bundle.signatures[0]!;
    const key = original.publicKeyJwk as Record<string, unknown>;
    bundle.signatures.push({ ...original, publicKeyJwk: { ...key, y: 'A'.repeat(43) } });
    bundle.signatures.push({ ...original, publicKeyJwk: { ...key, d: 'A'.repeat(43) } });
    const checks = checkSignatures(parseBundle(bundleText(bundle)));
    expect(checks[1]).toMatchObject({ valid: false, error: 'The public key is not a valid P-256 point.' });
    expect(checks[2]).toMatchObject({ valid: false, error: 'Signature bundle: signatures[2].publicKeyJwk.d must not contain private key material.' });
  });

  it('checks the signatures alone when no file is given', async () => {
    const bundlePath = write('alone.json', bundleText());
    const { out, output } = capture();
    expect(await main([bundlePath], output)).toBe(0);
    expect(out.stdout).toContain('No file was given, so the file itself was not checked.');
  });

  it('prints JSON with --json', async () => {
    const bundlePath = write('json.json', bundleText());
    const filePath = write('json.bin', fixedBytes);
    const { out, output } = capture();
    expect(await main(['--json', bundlePath, filePath], output)).toBe(0);
    const result = JSON.parse(out.stdout) as { verified: boolean; file: { contentMatches: boolean }; signatures: Array<{ fingerprint: string }> };
    expect(result.verified).toBe(true);
    expect(result.file.contentMatches).toBe(true);
    expect(result.signatures[0]?.fingerprint).toBe(fixedFingerprint);
  });

  it('exits with 2 for wrong usage and for a bundle it cannot read', async () => {
    let run = capture();
    expect(await main([], run.output)).toBe(2);
    expect(run.out.stderr).toContain('Usage: node verify-bundle.mjs');

    run = capture();
    expect(await main(['--strict', 'a.json'], run.output)).toBe(2);
    expect(run.out.stderr).toContain('Unknown option --strict.');

    run = capture();
    expect(await main([join(dir, 'missing.json')], run.output)).toBe(2);
    expect(run.out.stderr).toBe('missing.json: cannot be read.\n');

    run = capture();
    expect(await main([write('broken.json', '{"version":')], run.output)).toBe(2);
    expect(run.out.stderr).toBe('broken.json: JSON is invalid.\n');

    run = capture();
    expect(await main([write('v2.json', bundleText({ ...fixedBundle, version: 2 }))], run.output)).toBe(2);
    expect(run.out.stderr).toBe('v2.json: version must be 1.\n');

    run = capture();
    expect(await main([write('big.json', ' '.repeat(2 * 1024 * 1024 + 1))], run.output)).toBe(2);
    expect(run.out.stderr).toBe('big.json: JSON must be no larger than 2 MiB.\n');

    run = capture();
    expect(await main([write('ok.json', bundleText()), join(dir, 'no-such-file.bin')], run.output)).toBe(2);
    expect(run.out.stderr).toBe('no-such-file.bin: cannot be read.\n');
  });

  it('runs as a command and sets the exit code', () => {
    const bundlePath = write('cli.json', bundleText());
    const good = write('cli.bin', fixedBytes);
    const bad = write('cli-bad.bin', new Uint8Array([1, 2, 3]));
    const ok = spawnSync(process.execPath, [script, bundlePath, good], { encoding: 'utf8' });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('key xx0B cA-w Mohw');
    expect(spawnSync(process.execPath, [script, bundlePath, bad], { encoding: 'utf8' }).status).toBe(1);
    expect(spawnSync(process.execPath, [script], { encoding: 'utf8' }).status).toBe(2);
  });
});
