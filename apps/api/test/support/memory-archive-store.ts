import { createHash } from 'node:crypto';

import {
  BlobConflictError,
  BlobNotFoundError,
  storageProfileId,
  type BlobBody,
  type BlobKey,
  type DeletableBlobStore,
} from '@agentrail/blob-storage';

export interface MemoryStore extends DeletableBlobStore {
  readonly objects: Map<string, Buffer>;
  /** How many times each key was created (a create of the same bytes counts). */
  readonly creates: string[];
}

async function collect(body: BlobBody): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/**
 * The S3 store's contract in memory: create-if-absent (the same bytes again
 * is fine, other bytes conflict), read, list and delete.
 */
export function createMemoryStore(): MemoryStore {
  const objects = new Map<string, Buffer>();
  const creates: string[] = [];
  const profileId = storageProfileId('test-archive');
  return {
    profileId,
    objects,
    creates,
    async create({ blobKey, body, integrity, mediaType }) {
      const bytes = await collect(body);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (
        sha256 !== integrity.sha256 ||
        BigInt(bytes.length) !== integrity.byteCount
      ) {
        throw new Error(`integrity mismatch for ${blobKey} (${mediaType})`);
      }
      const existing = objects.get(blobKey);
      if (existing !== undefined && !existing.equals(bytes)) {
        throw new BlobConflictError();
      }
      objects.set(blobKey, bytes);
      creates.push(blobKey);
      return {
        locator: { storageProfileId: profileId, blobKey },
        integrity,
        verification: { state: 'backend_read_back_verified', integrity },
      };
    },
    read(locator) {
      const bytes = objects.get(locator.blobKey);
      if (bytes === undefined) return Promise.reject(new BlobNotFoundError());
      return Promise.resolve(
        (async function* () {
          await Promise.resolve();
          yield bytes;
        })(),
      );
    },
    inspect(locator) {
      const bytes = objects.get(locator.blobKey);
      if (bytes === undefined) return Promise.resolve({ state: 'absent' });
      return Promise.resolve({
        state: 'available',
        integrity: {
          sha256: createHash('sha256').update(bytes).digest('hex'),
          byteCount: BigInt(bytes.length),
        },
        mediaType: 'application/octet-stream',
      } as never);
    },
    list(folder) {
      return Promise.resolve(
        [...objects.keys()]
          .filter((key) => key.startsWith(`${folder}/`))
          .sort() as BlobKey[],
      );
    },
    delete(keys) {
      for (const key of keys) objects.delete(key);
      return Promise.resolve();
    },
  };
}
