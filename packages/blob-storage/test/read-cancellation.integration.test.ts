import { expect, it } from 'vitest';
import { createBlobStore } from '../src/construction.js';
import { storageProfileId, blobKey, blobIntegrity } from '../src/domain.js';

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
it('filesystem read rejects pre-aborted acquisition and closes an aborted body stream', async () => {
  const rootDirectory = await mkdtemp(join(tmpdir(), 'blob-cancel-'));
  try {
    const store = await createBlobStore({
      backend: 'filesystem',
      profileId: storageProfileId('cancel-test'),
      rootDirectory,
    });
    const bytes = Buffer.alloc(2 * 1024 * 1024, 1);
    const key = blobKey('read/body');
    await store.create({
      blobKey: key,
      body: Readable.from([bytes]),
      integrity: blobIntegrity({
        sha256: createHash('sha256').update(bytes).digest('hex'),
        byteCount: BigInt(bytes.length),
      }),
      mediaType: 'application/octet-stream',
    });
    const controller = new AbortController();
    controller.abort(new Error('aborted acquisition'));
    await expect(
      store.read(
        { storageProfileId: store.profileId, blobKey: key },
        { signal: controller.signal },
      ),
    ).rejects.toThrow('aborted');
    const reading = new AbortController();
    const body = await store.read(
      { storageProfileId: store.profileId, blobKey: key },
      { signal: reading.signal },
    );
    if (!(body instanceof Readable))
      throw new Error('Expected filesystem stream');
    const error = new Promise((resolve) => body.once('error', resolve));
    const closed = new Promise((resolve) => body.once('close', resolve));
    reading.abort();
    await error;
    await closed;
    expect(body.destroyed).toBe(true);
    expect(body.closed).toBe(true);
  } finally {
    await rm(rootDirectory, { recursive: true, force: true });
  }
});
