export declare const SIGNATURE_ALGORITHM: 'ECDSA-P256-SHA256';
export declare const MAX_BUNDLE_BYTES: number;
export declare const MAX_SIGNATURES: number;
export declare const KNOWN_KEYS_FORMAT: 'docutrust-known-keys';
export declare const MAX_KNOWN_KEYS: number;
export declare const MAX_KNOWN_KEYS_BYTES: number;

export declare class BundleError extends Error {}

export interface BundleFile {
  name: string;
  size: number;
  sha256: string;
}

export interface ParsedBundle {
  version: 1;
  algorithm: 'ECDSA-P256-SHA256';
  file: BundleFile;
  /** Records are checked one by one by checkSignatures. */
  signatures: unknown[];
}

export interface SignatureCheck {
  index: number;
  signer: string;
  signedAt: string;
  valid: boolean;
  fingerprint?: string;
  error?: string;
  /** With known keys: the saved name of this key, or null when it is not in the list. */
  knownKey?: string | null;
}

export interface KnownKey {
  name: string;
  fingerprint: string;
  addedAt: string;
}

export interface FileFacts {
  name?: string;
  size: number;
  sha256?: string;
}

export interface VerificationResult {
  bundle: BundleFile;
  file: null | {
    name: string | null;
    size: number;
    sha256: string | null;
    sizeMatches: boolean;
    contentMatches: boolean;
    nameMatches: boolean;
  };
  signatures: SignatureCheck[];
  signaturesValid: boolean;
  /** With known keys: true when every signature's key is in the list. */
  allKnown?: boolean;
  verified: boolean;
}

export interface Output {
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
}

export declare function parseBundle(text: string, source?: string): ParsedBundle;
export declare function keyFingerprint(publicKeyJwk: { x: string; y: string }): string;
export declare function formatFingerprint(fingerprint: string): string;
export declare function checkSignatures(bundle: ParsedBundle): SignatureCheck[];
export declare function describeFile(path: string): Promise<Required<FileFacts>>;
export declare function parseKnownKeys(text: string, source?: string): KnownKey[];
export declare function verifyBundle(bundle: ParsedBundle, file?: FileFacts, knownKeys?: KnownKey[]): VerificationResult;
export declare function main(argv: string[], output?: Output): Promise<number>;
