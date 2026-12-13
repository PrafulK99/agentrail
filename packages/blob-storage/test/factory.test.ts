import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createBlobStore, storageProfileId } from '../src/construction.js';

describe('blob store factory', () => {
  it('rejects a pre-existing filesystem root with group or other access', async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), 'argus-blob-factory-'));
    try {
      await chmod(rootDirectory, 0o755);
      let failure: unknown;
      try {
        await createBlobStore({
          backend: 'filesystem',
          profileId: storageProfileId('local'),
          rootDirectory,
        });
      } catch (error) {
        failure = error;
      }
      expect(String(failure)).toContain('initialization failed');
      // Which check failed is kept, not only that one did.
      expect(failure).toMatchObject({
        cause: {
          message: 'Filesystem blob root has unsafe ownership or permissions',
        },
      });
    } finally {
      await rm(rootDirectory, { recursive: true, force: true });
    }
  });
});
