import {
  blobKey,
  type BlobBody,
  type BlobReadOptions,
  type BlobInspection,
  type BlobLocator,
  type DeletableBlobStore,
  type StorageProfileId,
} from '../domain.js';
import {
  BlobBackendError,
  BlobConflictError,
  BlobIntegrityError,
  BlobNotFoundError,
} from '../errors.js';
import { hashBlobBody, spoolBlobBody } from '../internal/integrity.js';

/**
 * A create S3 never answered (its connection failed), or answered 500
 * InternalError, whose words are "Please try again". A 503 asks for less
 * load, so it is not sent again at once.
 */
function resendable(error: unknown): boolean {
  if (!(error instanceof BlobBackendError)) return false;
  const { httpStatus, networkCode } = error.details;
  return httpStatus === null ? networkCode !== null : httpStatus === 500;
}

export interface S3TransportObject {
  readonly sha256: string;
  readonly byteCount: bigint;
  readonly mediaType: string;
}

export interface S3CompatibleTransport {
  head(
    key: string,
    options?: BlobReadOptions,
  ): Promise<S3TransportObject | null>;
  get(key: string, options?: BlobReadOptions): Promise<BlobBody | null>;
  create(
    input: {
      readonly key: string;
      readonly body: BlobBody;
      readonly object: S3TransportObject;
    },
    options?: BlobReadOptions,
  ): Promise<'created' | 'precondition_failed' | 'conditional_conflict'>;
  /** Every key that begins with `prefix`, in key order. */
  list(prefix: string, options?: BlobReadOptions): Promise<string[]>;
  /** Removes each key; a key that is already gone is not an error. */
  delete(keys: readonly string[], options?: BlobReadOptions): Promise<void>;
}

export function createS3CompatibleBlobStoreFromTransport(input: {
  readonly profileId: StorageProfileId;
  readonly transport: S3CompatibleTransport;
}): DeletableBlobStore {
  const { profileId, transport } = input;
  const locationFor = (blobKey: BlobLocator['blobKey']): BlobLocator => ({
    storageProfileId: profileId,
    blobKey,
  });
  const assertProfile = (location: BlobLocator): void => {
    if (location.storageProfileId !== profileId) throw new BlobNotFoundError();
  };
  const inspect = async (
    location: BlobLocator,
    options?: BlobReadOptions,
  ): Promise<BlobInspection> => {
    options?.signal?.throwIfAborted();
    assertProfile(location);
    const metadata = await transport.head(location.blobKey, options);
    if (!metadata) return { state: 'absent' };
    const body = await transport.get(location.blobKey, options);
    if (!body) throw new BlobIntegrityError();
    const actual = await hashBlobBody(body);
    if (
      actual.sha256 !== metadata.sha256 ||
      actual.byteCount !== metadata.byteCount
    ) {
      throw new BlobIntegrityError();
    }
    return {
      state: 'available',
      integrity: actual,
      mediaType: metadata.mediaType,
    };
  };

  return {
    profileId,
    inspect,
    list: async (folder, options) =>
      (await transport.list(`${folder}/`, options)).map((key) => blobKey(key)),
    delete: async (keys, options) => {
      if (keys.length > 0) await transport.delete(keys, options);
    },
    read: async (location, options) => {
      const inspection = await inspect(location, options);
      if (inspection.state === 'absent') throw new BlobNotFoundError();
      const body = await transport.get(location.blobKey, options);
      if (!body) throw new BlobIntegrityError();
      return body;
    },
    create: async ({ blobKey, body, integrity, mediaType }, options) => {
      const spooled = await spoolBlobBody(
        body,
        integrity,
        integrity.byteCount,
        options,
      );
      try {
        const object = {
          sha256: integrity.sha256,
          byteCount: integrity.byteCount,
          mediaType,
        };
        const send = () =>
          transport.create(
            { key: blobKey, body: spooled.open(), object },
            options,
          );
        // The SDK never resends a streamed body, so a connection S3 reset
        // before answering, or an answer asking to try again (one 500
        // InternalError lost a readiness scan's evidence), is
        // sent once more from the spool. `IfNoneMatch` keeps that safe: a
        // first send that did land answers 412, and the object is checked
        // below.
        let result = await send().catch((error: unknown) => {
          if (resendable(error)) return send();
          throw error;
        });
        if (result === 'conditional_conflict') {
          result = await transport.create(
            {
              key: blobKey,
              body: spooled.open(),
              object,
            },
            options,
          );
        }
        if (result !== 'created') {
          const existing = await inspect(locationFor(blobKey), options);
          if (
            existing.state === 'available' &&
            existing.integrity.sha256 === integrity.sha256 &&
            existing.integrity.byteCount === integrity.byteCount
          ) {
            return {
              locator: locationFor(blobKey),
              integrity,
              verification: {
                state: 'backend_read_back_verified',
                integrity,
              },
            };
          }
          throw new BlobConflictError();
        }
        const verified = await inspect(locationFor(blobKey), options);
        if (
          verified.state !== 'available' ||
          verified.integrity.sha256 !== integrity.sha256 ||
          verified.integrity.byteCount !== integrity.byteCount
        ) {
          throw new BlobIntegrityError();
        }
        return {
          locator: locationFor(blobKey),
          integrity,
          verification: {
            state: 'backend_read_back_verified',
            integrity,
          },
        };
      } finally {
        await spooled.cleanup();
      }
    },
  };
}
