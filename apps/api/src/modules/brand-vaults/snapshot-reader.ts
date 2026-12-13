import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  BlobConflictError,
  blobIntegrity,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';
import {
  readBrandVaultSnapshot,
  type BrandVaultSnapshot,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import { findCurrentVersionId, type Scope } from './repository.js';

/**
 * Reading a version: the file at
 * brand/<workspace>/versions/<id>.json, written once and never changed, parsed
 * with the shared contract. The same version always reads the same file.
 */

/** Where a version's snapshot lives. */
export function versionKey(workspaceId: string, versionId: string): string {
  return `brand/${workspaceId}/versions/${versionId}.json`;
}

/** Where a private document's bytes live: under the workspace, by hash. */
export function privateCaptureKey(workspaceId: string, sha256: string): string {
  return `brand/${workspaceId}/captures/${sha256}`;
}

export async function readBlobText(
  store: BlobStore,
  key: string,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of await store.read({
    storageProfileId: store.profileId,
    blobKey: blobKey(key),
  }))
    chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Writes bytes under a key once. The same bytes written again (a retried
 * step) is the same file; different bytes under the key are refused by the
 * store and thrown.
 */
export async function writeBlobOnce(
  store: BlobStore,
  input: {
    readonly key: string;
    readonly body: Buffer;
    readonly mediaType: string;
  },
): Promise<void> {
  const sha256 = createHash('sha256').update(input.body).digest('hex');
  try {
    await store.create({
      blobKey: blobKey(input.key),
      body: Readable.from([input.body]),
      integrity: blobIntegrity({
        sha256,
        byteCount: BigInt(input.body.byteLength),
      }),
      mediaType: input.mediaType,
    });
  } catch (error: unknown) {
    if (!(error instanceof BlobConflictError)) throw error;
    const stored = await store.inspect({
      storageProfileId: store.profileId,
      blobKey: blobKey(input.key),
    });
    if (stored.state === 'available' && stored.integrity.sha256 === sha256)
      return;
    throw error;
  }
}

export interface SnapshotReader {
  readVaultSnapshot(
    scope: Scope,
    versionId: string,
  ): Promise<BrandVaultSnapshot>;
  /** The newest version's id, or undefined before the first is published. */
  currentVersionId(scope: Scope): Promise<string | undefined>;
}

export function createSnapshotReader(input: {
  readonly database: DatabaseRuntime['db'];
  readonly store: BlobStore;
}): SnapshotReader {
  return {
    async readVaultSnapshot(scope, versionId) {
      const text = await readBlobText(
        input.store,
        versionKey(scope.workspaceId, versionId),
      );
      return readBrandVaultSnapshot(JSON.parse(text));
    },
    currentVersionId(scope) {
      return findCurrentVersionId(input.database, scope);
    },
  };
}
