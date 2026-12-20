# DocuTrust

DocuTrust signs and verifies files in your browser with ECDSA P-256 and SHA-256. Keep a signing identity on this device, exchange signature bundles with other parties, and check a file without creating an identity. The agreement sample and optional Express API with SQLite storage are also included.

[![CI](https://github.com/Taan1el/docutrust/actions/workflows/ci.yml/badge.svg)](https://github.com/Taan1el/docutrust/actions/workflows/ci.yml)
[![Pages](https://github.com/Taan1el/docutrust/actions/workflows/pages.yml/badge.svg)](https://github.com/Taan1el/docutrust/actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Open the app:** https://taan1el.github.io/docutrust/

The Pages app runs entirely in your browser. It sends no requests to other hosts and needs no backend. Choose **Sample data** for the agreement examples or **Your workspace** for your files. Resetting sample agreements leaves your file workspace and signing key intact.

## Use it with your own data

1. Choose **Your workspace** and create a signing identity. Its private key is non-extractable and saved in IndexedDB. **Export public key** downloads a public JWK.
2. Drop any file, or use **Choose file**, then **Sign file**. The browser reads the file once and hashes the exact bytes without uploading or saving the original file. Files can be at most 128 MiB, because Web Crypto hashes a whole buffer held in memory; larger files are refused with a message that gives their size. File details and signatures are saved locally. If the chosen file does not match the selected bundle, signing starts a new bundle for it, or adds to the saved bundle that already holds the same bytes, and says which. A key can sign a bundle only once.
3. **Export bundle** downloads versioned signature JSON. Keep it with the original file outside this browser. Another party imports the bundle, selects the same file, creates their own identity, and adds a signature.
4. To verify, import the bundle and select the original file. No signing identity is needed. The result checks the size, the SHA-256 hash, and every signer record, and says whether the size or the content differs when they do not match. A different file name does not fail verification; it shows as a separate notice. Every signature and your own identity show a key fingerprint, the RFC 7638 JWK thumbprint (SHA-256, base64url) of the public key, with a copy button. Compare it with the signer through another channel, because the bundle cannot say who owns a key. A saved bundle can be deleted, and an invalid imported signature shows as invalid with a button to remove it. **Test changed bytes** uses the same verifier with altered file bytes.
5. Once you have compared a signer's fingerprint with them, **Save as known key** keeps that key under the signer's name. From then on their signatures, and their rows in the verification result, read "Known key: Ada Lind" instead of "Unknown key", and a bundle that names the signer differently says so ("The bundle names this signer Ada."). Your own key reads "Your signing key". The **Known keys** list shows each saved fingerprint with **Rename** and **Remove**. Rename changes only the name: the fingerprint and the date it was saved stay, and signatures by that key show the new name at once. **Export known keys** downloads the list as JSON for the command line verifier. **Import known keys** reads that file back, for example in another browser: keys you have not saved yet are added after a confirmation, keys saved under the same name are left alone, and a key you saved under another name keeps your name. The confirmation lists both names, so you can rename your entry if the name in the file is the right one. Import only a file you trust, since its names decide how signatures are labeled. Only valid signatures offer the button, saving needs a confirmation that repeats the fingerprint, and saving a key again renames it. Up to 500 keys are kept.

Your data stays in this browser. IndexedDB holds the signing key, bundles and known keys; file bytes stay in memory and must be selected again after a reload. Clearing browser data removes the private key permanently. It cannot be exported or moved between browsers. When an identity is created the app asks the browser to keep its storage and reports the answer beside the identity: either storage is marked persistent, or the browser may clear the key under storage pressure. Replacing an identity requires confirmation, and clearing bundles preserves the identity and the known keys. If another tab changes saved data, older tabs keep their changes exportable for that session and ask you to reload the saved workspace before writing. Unreadable saved data also blocks writes to protect the key.

After the first load, the app can be installed and used offline, including signing and verifying files. The Pages build precaches its assets under `/docutrust/` and applies a Content Security Policy that restricts connections and scripts to its own origin. Pages load from the network first and fall back to the saved copy when offline. When a new version has been installed, a quiet notice reads "A new version is ready." with a **Reload** button; nothing reloads until you use it, so unsaved input is not lost. Development mode keeps normal API and hot-reload behavior.

Signatures prove that a file matches what a key signed; they do not establish who owns that key. Signer names and timestamps are self-asserted, and a bundle does not prove that nobody removed a signer record. This tool does not establish a signer's identity or provide a trusted timestamp service.

### Signature bundle format

Bundles contain `version: 1`, `algorithm: "ECDSA-P256-SHA256"`, file `{name, size, sha256}`, and `signatures` containing `{signer, signedAt, publicKeyJwk, signature}`. `sha256` is lowercase hexadecimal; signatures are base64-encoded 64-byte IEEE P1363 ECDSA values. Only public P-256 JWKs are accepted. Bundles are limited to 2 MiB and 1,000 signatures. Imports report the filename and invalid field, reject unsupported versions or malformed records, and retain existing signature records when importing the same file again.

Each signature binds `{version, algorithm, file, signer, signedAt, publicKeyJwk}`. Object keys sort lexicographically at every level; arrays keep their order. SHA-256 hashes that canonical JSON's UTF-8 bytes, and ECDSA with SHA-256 signs the resulting digest bytes. Changing the filename, size, hash, signer name, timestamp, or public key invalidates that signature. This is a local file protocol, separate from the legacy agreement API's hex-hash payload.

### Verify a bundle without the browser

[`scripts/verify-bundle.mjs`](scripts/verify-bundle.mjs) checks a bundle and its file from the command line. It needs Node.js 20 or newer and no packages, so the single file can be copied and run anywhere, and the recipient of a file does not need this app or a browser to check it.

```bash
node scripts/verify-bundle.mjs contract.pdf.signatures.json contract.pdf
# or, from a checkout: npm run verify-bundle -- contract.pdf.signatures.json contract.pdf
```

Checking a copy of the file whose last byte changed (the fixed test vector from the client tests):

```
Bundle: fixed-vector.bin.signatures.json
Signed file: fixed-vector.bin, 5 bytes, SHA-256 6d1dc71fb8c1d9f7786ddddd833d3f60835dd60e3b86b652e4458f780c6532f6
File: changed.bin, 5 bytes
  Content differs: same size, but the SHA-256 is 9883c10cc210a3ec6540f154f75bb59c263319acebc1f928bd1ed763e256f528.
  Notice: the bundle names the file "fixed-vector.bin". A different name does not fail verification.
Signatures: 1 of 1 valid
  1. valid: Vector Signer, signed 2026-10-04T12:34:56.000Z
     key xx0B cA-w Mohw 8atY DJOe 6peG Modk lG2w RHBl XHMv l0M
Result: not verified: the file does not match the bundle.
Compare each key fingerprint with its signer through another channel: the bundle cannot say who owns a key.
```

The signature is still valid here because it covers the bundle's file details, not the bytes on disk; the size and SHA-256 check is what ties the bundle to the file.

It applies the same checks as the app: the bundle header and every record are validated with the same limits, the file is streamed through SHA-256 (so the 128 MiB browser limit does not apply), and each signature is verified with `node:crypto` (ECDSA P-256 with SHA-256, IEEE P1363 encoding) over the canonical JSON described above. Fingerprints are the same RFC 7638 thumbprints the app shows. A different file name is printed as a notice and does not fail verification; a bad record is reported as an invalid signature without hiding the others. Leave out the file to check the signatures alone. `--json` prints the result as JSON.

`--known-keys docutrust-known-keys.json` reads the list exported from the app and prints "known key: Ada Lind" or "unknown key" under each fingerprint; the JSON output adds `knownKey` (the saved name or `null`) to each signature and `allKnown` to the result. Add `--require-known` to fail unless every signature comes from a known key, for example in a script that accepts files only from people whose keys were checked:

```bash
node scripts/verify-bundle.mjs contract.pdf.signatures.json contract.pdf --known-keys docutrust-known-keys.json --require-known
```

The known keys file is `{ "format": "docutrust-known-keys", "version": 1, "keys": [{ "name", "fingerprint", "addedAt" }] }`, at most 256 KiB and 500 keys, with each fingerprint once.

Exit codes: `0` the file matches and every signature is valid (or, without a file, every signature is valid), `1` verification failed, or a key is not in the known keys file under `--require-known`, `2` wrong usage, or a bundle, file or known keys file that cannot be read or is not valid.

## Screenshots

![A locally signed file on a white sheet, with saved bundles on the left and the signing identity and verification result on the right](docs/screenshots/01-dashboard.png)

More screenshots: [the sample agreement with its tamper tester and audit trail](docs/screenshots/02-agreement.png), [a changed-file result](docs/screenshots/03-tamper.png), [the signing workspace at phone width, with a known key](docs/screenshots/04-mobile.png).

## What it is for

People who need portable evidence of which file bytes a key signed. Several parties can add signatures to the same file bundle. The separate agreement sample lets you edit signed text in the tamper tester and see verification fail.

## Agreement sample and API features

- Create an agreement with a title, text and one or more signers (name, email, role).
- Sign as each pending signer. Every signature uses a fresh ECDSA P-256 key pair; the private key is used once and not stored.
- Verify an agreement at any time. Verification re-hashes the current title and text and checks each stored signature against that hash.
- Tamper tester: writes a new title or text straight into storage without re-signing, then re-verifies.
- Audit trail of creation, signing, verification and tamper events, with truncated hashes and the full value on hover.
- The open agreement reads as a sheet on a desk: a slim agreements list on the left, signature blocks and the verification result in a margin column on the right, with key fingerprints and signature values in monospace.
- Pages build with sample agreements, a separate local file workspace, install support and offline assets.

## Getting started

### Prerequisites

- Node.js 22.5 or newer (the server uses the built-in `node:sqlite` module). Docker is optional.

### Install

```bash
git clone https://github.com/Taan1el/docutrust.git
cd docutrust
npm install
```

### Run

```bash
npm run dev
```

The API listens on http://127.0.0.1:4000 and the Vite dev server on http://localhost:5173, which proxies `/api` to the API. The first start seeds three sample agreements into an empty database.

For a production-style run: `npm run build`, then `npm start --workspace=server`. The server also serves the built client from `client/dist`.

### Environment variables

Server (see `server/.env.example`; nothing loads the file automatically, so export the values or use `node --env-file`):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4000` | Port the API listens on |
| `HOST` | `127.0.0.1` | Interface to bind. The API has no authentication, so it stays on loopback unless changed |
| `DOCUTRUST_DB_PATH` | `server/data/docutrust.db` | SQLite file location |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front of the server (0 to 10). With 0, `X-Forwarded-For` is ignored and the connection's address is used for rate limits and the audit record. It is never set to `true`, so a caller cannot choose its own address |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`. Logs are JSON lines on stdout, silent under the test runner |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Length of the rate limit window |
| `RATE_LIMIT_MAX` | `300` | Requests per window and address for any `/api` route |
| `RATE_LIMIT_EXPENSIVE_MAX` | `30` | Requests per window and address for signing, verifying, tampering and key generation |
| `SHUTDOWN_TIMEOUT_MS` | `10000` | How long a shutdown waits for running requests before it drops them |

The server checks these at startup and exits with a message if one is invalid.

Client (see `client/.env.example`):

| Variable | Default | Purpose |
|---|---|---|
| `VITE_API_TARGET` | `http://127.0.0.1:4000` | Where the Vite dev server proxies `/api` |

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | API with file watching plus the Vite dev server |
| `npm run build` | Compile the server and build the client into `client/dist` |
| `npm run build:pages` | Build the offline browser app into `client/dist-pages`, with base path `/docutrust/` |
| `npm run lint` | Type-check server and client |
| `npm test` | Run server and client tests |
| `npm run verify-bundle -- <bundle.json> [file] [--known-keys keys.json]` | Check a signature bundle and its file from the command line (see [Verify a bundle without the browser](#verify-a-bundle-without-the-browser)) |

## How the agreement sample and API work

1. **Canonical text.** `shared/canonical.ts` normalizes line endings to `\n`, trims the title and text, and JSON-encodes the pair `{title, content}`. Encoding both fields means a changed title is caught like a changed clause, and `("AB","C")` cannot collide with `("A","BC")`.
2. **Hash.** The document hash is SHA-256 of that string, stored as 64 hex characters when the agreement is created.
3. **Signature.** To sign, the server (or the browser in the demo) generates an ECDSA P-256 key pair and signs the hex hash string with SHA-256. It stores the signature, the public key (PEM), a key fingerprint (first 32 hex characters of the SHA-256 of the public key's DER bytes), the time and the requester's address and user agent. The crypto service can also sign and verify RSA-PSS keys passed through the API; the dashboard never uses them.
4. **Verification.** `GET /api/documents/:id/verify` re-hashes the stored title and text. If the hash differs from the stored one, the document is reported as tampered and every signature fails. Otherwise each signature is checked against the stored hash with that signer's public key.

What this covers: a change to the stored title or text after signing is detected, as long as the stored hash and signatures were not rewritten along with it. What it does not cover: the app does not verify who a signer is. Anyone who can call the sign endpoint for a pending signer produces a valid signature, and the private key is generated by the server for that request. Someone with write access to the database can replace the text, hash, public keys and signatures together and the result would verify. The audit trail and the recorded client address are plain database rows, and the address is the connection's own unless `TRUST_PROXY` names the number of proxies in front of the server, in which case it comes from `X-Forwarded-For` through those proxies; behind a proxy you do not control it can still be spoofed. This is a demonstration of the mechanism, not an electronic-signature service, and it makes no claim of legal validity.

### Project layout

```
client/            React dashboard (Vite)
  src/components/    agreements list, sheet view, tamper tester and result, dialogs
  src/services/      API client, demo adapter, Web Crypto helpers
  src/local/         IndexedDB workspace, file bundles, signing and offline registration
  src/styles/        design tokens
shared/            Code used by both server and demo: canonical text, validation, errors, types
server/
  src/               Express app, routes, controllers, signing and crypto services, SQLite repository, logger, rate limits, shutdown
  test/              API, crypto and validation tests
scripts/           verify-bundle.mjs, a standalone Node verifier for signature bundles
docs/adr/          Decision records
docs/screenshots/  README images
```

## API reference

Successful responses are `{ "success": true, "data": ... }`. Errors are `application/problem+json` ([RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)): `type`, `title`, `status`, `detail` and `instance` (the request id), plus `success: false` and `error`, which repeats `detail` for older callers. Every response carries an `X-Request-Id`; send your own (8 to 64 letters, digits, dots, underscores or hyphens) to follow a request through the logs.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Service status |
| GET | `/livez` | Liveness: answers while the process runs, no dependencies |
| GET | `/readyz` | Readiness: checks the database, and answers 503 once shutdown has started |
| GET | `/api/documents` | List agreements with signers |
| POST | `/api/documents` | Create an agreement. Body: `title`, `content`, `signers[]` |
| GET | `/api/documents/:id` | One agreement with its audit trail |
| POST | `/api/documents/:id/sign` | Sign as a signer. Body: `signerId` |
| GET | `/api/documents/:id/verify` | Re-hash and verify every signature |
| POST | `/api/documents/:id/tamper` | Overwrite title and/or text without re-signing. Body: `tamperedTitle`, `tamperedContent` |
| GET | `/api/crypto/keypair` | Generate a key pair (`?algorithm=` ECDSA_P256_SHA256 or RSA_PSS_SHA256; `?algo=` still works) |

Invalid input returns 400, unknown ids 404, a repeated signature 409, a failed precondition 412, a body that is not JSON 415, a body over the limit 413 and too many requests 429 with a `Retry-After` header. Unexpected errors return a generic 500 message without internal detail. Requests are checked against a fixed list of fields: unknown body fields, unknown query parameters and malformed ids are rejected, not ignored. Bodies are limited to 2 MB (16 KB for signing).

**Concurrent edits.** `GET /api/documents/:id` and the responses of create, sign and tamper carry a strong `ETag`. Send it back as `If-Match` on `sign` or `tamper` and the server answers 412 (with the current `ETag`) if the agreement changed in between, for example because another party signed. `If-Match` is optional; calls without it work as before.

**Rate limits.** Every `/api` route allows 300 requests per minute and address, and signing, verifying, tampering and key generation allow 30 (see the environment variables above). The probes are not limited.

**Headers.** Responses carry HSTS, `nosniff`, a strict referrer policy, a permissions policy that denies camera, microphone and geolocation, `Cross-Origin-Opener-Policy: same-origin` and no `X-Powered-By`; `/api` responses are `Cache-Control: no-store`. The server sends no CORS headers, so browsers keep the API to its own origin. The served client gets the same content security policy as the Pages build, plus `object-src 'none'` and `frame-ancestors 'none'`.

**Logs and shutdown.** One JSON line per request with the request id, method, path (no query string), status and time. Authorization headers, cookies and fields named like passwords, tokens, secrets or private keys are redacted, and bodies are never logged, so agreement text and private keys stay out of the logs. On `SIGTERM` or `SIGINT` the server marks itself not ready, stops accepting connections, closes idle ones, waits for running requests, closes the database and exits; after `SHUTDOWN_TIMEOUT_MS` it drops what is left.

`/api/documents/:id/tamper` and `/api/crypto/keypair` return key material and rewrite data, and the API has no authentication. Keep it on loopback or behind your own access control.

## Testing

```bash
npm test
```

Server tests (Vitest and Supertest) cover key generation, canonical hashing, sign and verify for both key types, the full create, sign and verify flow, tamper detection on title and text, validation limits and error responses, security headers, problem responses, body limits, rate limits, ETag and If-Match with two clients, health probes, shutdown, log redaction and schema upgrades from an older database, all against an in-memory database or a temporary file. Client tests (React Testing Library) cover the agreements list, create and sign dialogs, the tamper tester and the verification result, plus the demo data layer and Web Crypto helpers. No test uses real timers or sleeps.

The client suite also checks local key persistence, binary and empty files, fixed public signature vectors, metadata tampering, multiple signers, bundle round trips, known keys (saving, renaming, removal, export, import with name conflicts and the 500-key limit, unreadable saved entries), storage failures, recovery and mode isolation. Accessibility checks (axe-core through vitest-axe, WCAG 2 A and AA rules) cover the signing workspace, verification results, import dialog, mode switcher and existing agreement screens. Real-browser checks cover color contrast, three viewport widths, downloads and server-stopped reloads.

The command line verifier is tested against bundles signed by the browser code and against the fixed vector: matching files, changed size or content, renamed files, changed signer records and signatures, keys off the curve or with private material, JSON output and every exit code, including a run as a separate Node process. Known keys files exported by the browser code are read by the script, with labels, renamed signers, `--require-known` and invalid files covered.

## Deployment

### Docker

```bash
docker compose up --build
```

The image builds both workspaces, runs as the unprivileged `node` user and serves the API and the built client on port 4000. Its health check calls `/livez`. The compose file publishes the port on 127.0.0.1 only and keeps the SQLite file in a named volume.

### GitHub Pages

`.github/workflows/pages.yml` builds the browser app with `npm run build:pages` on every push to `main` and deploys it when the repository is public.

## Design notes and limitations

- SQLite through `node:sqlite` needs Node 22.5 or newer. Each connection uses WAL, `synchronous=NORMAL`, a 5 second busy timeout and foreign keys, and the schema is versioned with `PRAGMA user_version`, so an older database file is upgraded in place and a newer one is refused.
- The demo signs with Web Crypto, which encodes ECDSA signatures as raw r and s values rather than the DER form Node produces. Demo data and server data are not interchangeable.
- Demo agreements live in localStorage for one browser. Private browsing falls back to memory for the page view.
- One database, no accounts, no authentication, no email delivery to signers.
- No performance measurements have been taken, so none are claimed.

## Roadmap

- Signer authentication so a signature can only be made by the invited person.
- Client-side key generation for the agreement API, matching the local file workspace's key ownership.
- Signature timestamps from an external time source.
- Portable agreement exports in addition to the local file signature bundles.

## License

MIT. See [LICENSE](LICENSE).
