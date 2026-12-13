import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createFilesystemBlobStore } from '../src/backends/filesystem.js';
import { blobIntegrity, blobKey, storageProfileId } from '../src/index.js';
import { blobStoreConformance } from './support/blob-store-conformance.js';

describe('filesystem blob store conformance', () => {
  blobStoreConformance(async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), 'argus-blob-store-'));
    return {
      store: await createFilesystemBlobStore({
        profileId: storageProfileId('test'),
        rootDirectory,
      }),
      cleanup: () => rm(rootDirectory, { recursive: true, force: true }),
    };
  });

  it.each(['beforeReadBack', 'afterReadBack'] as const)(
    'withholds verification when the %s fault seam interrupts create and reconciles replay',
    async (faultPoint) => {
      const rootDirectory = await mkdtemp(join(tmpdir(), 'argus-blob-store-'));
      let failOnce = true;
      try {
        const store = await createFilesystemBlobStore({
          profileId: storageProfileId('test'),
          rootDirectory,
          verificationHooks: {
            [faultPoint]: () => {
              if (failOnce) {
                failOnce = false;
                throw new Error(`synthetic ${faultPoint} fault`);
              }
            },
          },
        });
        const value = Buffer.from('verified replay');
        const integrity = blobIntegrity({
          sha256: createHash('sha256').update(value).digest('hex'),
          byteCount: BigInt(value.byteLength),
        });
        const input = {
          blobKey: blobKey(`faults/${faultPoint}.txt`),
          body: (async function* () {
            await Promise.resolve();
            yield value;
          })(),
          integrity,
          mediaType: 'text/plain',
        } as const;

        await expect(store.create(input)).rejects.toThrow(
          `synthetic ${faultPoint} fault`,
        );
        await expect(
          store.create({
            ...input,
            body: (async function* () {
              await Promise.resolve();
              yield value;
            })(),
          }),
        ).resolves.toMatchObject({
          integrity,
          verification: {
            state: 'backend_read_back_verified',
            integrity,
          },
        });
      } finally {
        await rm(rootDirectory, { recursive: true, force: true });
      }
    },
  );
});
