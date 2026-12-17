# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- `scripts/verify-bundle.mjs` checks a signature bundle and its file from the command line with Node.js and no packages: the same bundle checks as the app, the file's size and SHA-256 (streamed, so there is no size limit), every signature, and each key's fingerprint. A different file name is a notice, `--json` prints the result as JSON, and the exit code says whether the file verified. `npm run verify-bundle` runs it from a checkout.
- Known keys in the signing workspace. After comparing a signer's fingerprint with them, **Save as known key** keeps the key under the signer's name, and their signatures and verification rows then read "Known key: Ada Lind" instead of "Unknown key", with a note when a bundle names the signer differently. Your own key reads "Your signing key". The list can be edited and exported as JSON.
- `--known-keys <file>` names each key from that exported list in the command line verifier, and `--require-known` fails unless every signature comes from a known key. The JSON output adds `knownKey` and `allKnown`.
- **Import known keys** reads an exported known keys file into the signing workspace. New keys are added after a confirmation; a key already saved under another name keeps the saved name and both names are shown. An invalid file, or one that would take the list past 500 keys, changes nothing and says why.
- **Rename** on each known key changes the saved name in place. The fingerprint, the saved date and the key's place in the list stay the same, signatures show the new name at once, and a blank name is refused with a message next to the field. An import that keeps a saved name now points to Rename instead of remove-and-import-again.

## [1.1.1] - 2026-11-14

### Fixed
- A renamed file no longer fails verification. Verification depends on the file's size and SHA-256 only, a different name shows as a separate notice, and a failed check says whether the size or the content differs.
- Signing a new file as a returning user no longer fails against the first saved bundle. The signature goes into a new bundle, or into the saved bundle that already holds the same bytes, and the page says which.
- Verification results and the signature list now show the key fingerprint (RFC 7638 thumbprint) for every signature and for your own identity, with a copy button and a reminder to compare it with the signer through another channel.
- A file is read and hashed once per operation instead of two or three times. Files over 128 MiB are refused with a message that states the limit, and the page shows a busy state while it hashes.
- The app asks the browser to keep its storage when an identity is created and reports whether storage is persistent or may be cleared under storage pressure.
- One bad imported signature no longer blocks a bundle. It shows as invalid and can be removed, signing still works, and a single saved bundle can be deleted without clearing the workspace.
- A signing key can no longer sign the same bundle twice.
- The offline cache no longer keeps serving an old page. Pages load from the network first with the saved copy as the offline fallback, precaching bypasses the HTTP cache, and a quiet notice with a Reload button appears when a new version is ready.
- Downloads no longer risk being cancelled because the file link was released immediately. The link now stays valid for two seconds.

## [1.1.0] - 2026-10-05

### Added
- A test that checks every scrollable container (the agreement text and the dialog bodies) can be reached by keyboard and has a role and a name.
- Automated accessibility tests for the agreement sheet, the new agreement dialog and the tamper tester, using axe-core with the WCAG 2 A and AA rules. Color contrast is left out of these tests because jsdom cannot compute colors; it is checked separately.

### Fixed
- The bodies of the new agreement and signing dialogs can now be scrolled with the keyboard and are announced as named regions.

### Changed
- New visual identity built around paper and ink: a parchment desk, the open agreement shown as a white sheet in a serif face, and a margin column on the right holding signature blocks and the verification result. Agreements now sit in a slim list on the left, the tamper tester and audit trail sit under the sheet, and hashes and signatures are set in a typewriter face. The overview strip and table are gone; a one-line tally replaces them. Behavior and features are unchanged.

## [1.0.0] - 2026-10-02

### Added
- Express API for multi-party document signing: create an agreement, sign it per signer, verify every signature, and simulate tampering, backed by Node's native SQLite (`node:sqlite`, WAL mode).
- Canonical SHA-256 hashing of a document's title and content together (`shared/canonical.ts`), so retitling a signed document is caught the same way an edit to the body is.
- ECDSA P-256/SHA-256 signatures generated with `node:crypto` for every signature the UI produces; the crypto service also signs and verifies RSA-PSS 2048-bit keys supplied through the API, though the current UI never asks a signer to bring one.
- Verification re-hashes the current title and content and checks each signer's signature against that hash, so a tampered document reports every signature as broken, not just the one over the changed clause.
- React 19 dashboard: an agreements table, a document detail view with a dense signer list and audit trail, a sign flow, a create-agreement flow, and an inline tamper tester.
- In-browser demo mode for GitHub Pages: the same canonicalization, validation and hashing code from `shared/` runs against Web Crypto (ECDSA P-256/SHA-256) and a localStorage-backed store instead of the Express API, with deterministic sample agreements and a "Reset sample data" control.
- Docker image (multi-stage build, runs as a non-root user, serves the built client) and a Compose file for local use.
- CI workflow (lint, test, build, build:pages, Docker build) and a GitHub Pages deployment workflow, gated on the repository being public.

### Fixed
- The production build's entry point, database path resolution, and static client serving did not match what `npm start` and the Docker image actually produced, so a built image could not serve requests or persist data correctly.
- The README claimed eIDAS-style legal validity and a "Qualified Electronic Signature" style guarantee that the code does not implement; the docs and UI now describe only what the cryptography actually does (a key signed this hash, not a verified real-world identity).
- The dashboard's document list used non-interactive elements for selectable rows and had no accessible names for several controls; agreements are now real buttons in a table with correct ARIA roles, and every interactive element has a visible label.
- The tamper simulator lived behind a modal dialog even though its whole purpose is to be compared against the verification result next to it; it is now an always-visible form beside that result.
