import { BlobInvalidInputError } from './errors.js';

const STORAGE_PROFILE_ID = /^[a-z][a-z0-9_-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const MAX_BLOB_KEY_BYTES = 1024;

declare const storageProfileIdBrand: unique symbol;
declare const blobKeyBrand: unique symbol;
declare const blobSha256Brand: unique symbol;

export type StorageProfileId = string & {
  readonly [storageProfileIdBrand]: true;
};
export type BlobKey = string & { readonly [blobKeyBrand]: true };
export type BlobSha256 = string & { readonly [blobSha256Brand]: true };

export interface BlobLocator {
  readonly storageProfileId: StorageProfileId;
  readonly blobKey: BlobKey;
}

export interface BlobIntegrity {
  readonly sha256: BlobSha256;
  readonly byteCount: bigint;
}

export interface AvailableBlob {
  readonly state: 'available';
  readonly integrity: BlobIntegrity;
  readonly mediaType: string;
}

export type BlobInspection = { readonly state: 'absent' } | AvailableBlob;
export type BlobBody = AsyncIterable<Uint8Array>;

/**
 * A create acknowledgement is returned only after the backend has read the
 * published object back and verified its SHA-256 and byte count.
 */
export interface VerifiedBlobCreateAcknowledgement {
  readonly locator: BlobLocator;
  readonly integrity: BlobIntegrity;
  readonly verification: {
    readonly state: 'backend_read_back_verified';
    readonly integrity: BlobIntegrity;
  };
}

/** When supplied, cancellation must abort pending I/O and body iteration. */
export interface BlobReadOptions {
  readonly signal?: AbortSignal;
}

export interface BlobReader {
  read(locator: BlobLocator, options?: BlobReadOptions): Promise<BlobBody>;
}

export interface BlobWriter {
  create(
    input: {
      readonly blobKey: BlobKey;
      readonly body: BlobBody;
      readonly integrity: BlobIntegrity;
      readonly mediaType: string;
    },
    options?: BlobReadOptions,
  ): Promise<VerifiedBlobCreateAcknowledgement>;
}

export interface BlobInspector {
  inspect(
    locator: BlobLocator,
    options?: BlobReadOptions,
  ): Promise<BlobInspection>;
}

export interface BlobLister {
  /**
   * The key of every object under `folder` -- every key that begins with the
   * folder and a `/`, at any depth -- in key order. A folder that holds
   * nothing is an empty list, not an error.
   */
  list(folder: BlobKey, options?: BlobReadOptions): Promise<BlobKey[]>;
}

/**
 * Removing objects. Only the S3 store has it: what is written to the local
 * folder store stays.
 */
export interface BlobDeleter {
  /** Removes each object. One that is already gone is not an error. */
  delete(keys: readonly BlobKey[], options?: BlobReadOptions): Promise<void>;
}

export interface BlobStore
  extends BlobReader, BlobWriter, BlobInspector, BlobLister {
  readonly profileId: StorageProfileId;
}

export type DeletableBlobStore = BlobStore & BlobDeleter;

export function storageProfileId(value: string): StorageProfileId {
  if (!STORAGE_PROFILE_ID.test(value)) {
    throw new BlobInvalidInputError(
      'storageProfileId',
      'Invalid storage profile ID',
    );
  }
  return value as StorageProfileId;
}

export function blobKey(value: string): BlobKey {
  const byteLength = Buffer.byteLength(value, 'utf8');
  const segments = value.split('/');
  if (
    byteLength < 1 ||
    byteLength > MAX_BLOB_KEY_BYTES ||
    value.startsWith('/') ||
    value.includes('\\') ||
    CONTROL_CHARACTER.test(value) ||
    segments.some(
      (segment) => segment.length === 0 || segment === '.' || segment === '..',
    )
  ) {
    throw new BlobInvalidInputError('blobKey', 'Invalid blob key');
  }
  return value as BlobKey;
}

export function blobSha256(value: string): BlobSha256 {
  if (!SHA256.test(value))
    throw new BlobInvalidInputError('sha256', 'Invalid blob SHA-256');
  return value as BlobSha256;
}

export function blobIntegrity(input: {
  readonly sha256: string;
  readonly byteCount: bigint;
}): BlobIntegrity {
  if (input.byteCount < 0n)
    throw new BlobInvalidInputError('byteCount', 'Invalid blob byte count');
  return Object.freeze({
    sha256: blobSha256(input.sha256),
    byteCount: input.byteCount,
  });
}
