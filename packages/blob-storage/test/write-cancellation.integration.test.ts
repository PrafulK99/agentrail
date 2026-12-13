import { createServer, get } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { createBlobStore } from '../src/construction.js';
import { storageProfileId, blobKey, blobIntegrity } from '../src/domain.js';
import { BlobCancellationUnsupportedError } from '../src/errors.js';

it.each(['before body consumption', 'during body consumption'] as const)(
  'aborts a stalled HTTP upload %s and drains it before rejecting creation',
  async (phase) => {
    const rootDirectory = await mkdtemp(join(tmpdir(), 'blob-upload-'));
    const disconnected = Promise.withResolvers<void>();
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-length': '100' });
      response.write('x');
      response.once('close', () => disconnected.resolve());
    });
    onTestFinished(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(rootDirectory, { recursive: true, force: true });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Expected port');
    const store = await createBlobStore({
      backend: 'filesystem',
      profileId: storageProfileId('upload'),
      rootDirectory,
    });
    const body = await new Promise<import('node:http').IncomingMessage>(
      (resolve, reject) => {
        const request = get(`http://127.0.0.1:${address.port}`, resolve);
        request.on('error', reject);
      },
    );
    const consumed = Promise.withResolvers<void>();
    body.once('data', () => consumed.resolve());
    // Observe the store reading the first chunk without draining the HTTP body here.
    body.pause();
    const stop = new AbortController();
    const pending = store.create(
      {
        blobKey: blobKey('body'),
        body,
        integrity: blobIntegrity({ sha256: 'a'.repeat(64), byteCount: 100n }),
        mediaType: 'application/json',
      },
      { signal: stop.signal },
    );
    const rejected = expect(pending).rejects.toThrow(/abort/i);
    if (phase === 'during body consumption') await consumed.promise;
    stop.abort(new Error('upload aborted'));
    await rejected;
    expect(body.closed).toBe(true);
    expect(body.complete).toBe(false);
    expect(await readdir(join(rootDirectory, 'objects'))).toEqual([]);
    expect(await readdir(join(rootDirectory, '.uploads'))).toEqual([]);
    await disconnected.promise;
  },
);

import { createHash } from 'node:crypto';
it('rejects a cancellable create whose body is not an owned readable, writing nothing', async () => {
  const rootDirectory = await mkdtemp(join(tmpdir(), 'blob-unowned-body-'));
  try {
    const store = await createBlobStore({
      backend: 'filesystem',
      profileId: storageProfileId('unowned-body'),
      rootDirectory,
    });
    const bytes = Buffer.from('body');
    const unsupported: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        yield await Promise.resolve(bytes);
      },
    };
    await expect(
      store.create(
        {
          blobKey: blobKey('unsupported'),
          body: unsupported,
          integrity: blobIntegrity({
            sha256: createHash('sha256').update(bytes).digest('hex'),
            byteCount: 4n,
          }),
          mediaType: 'application/json',
        },
        { signal: new AbortController().signal },
      ),
    ).rejects.toBeInstanceOf(BlobCancellationUnsupportedError);
    expect(await readdir(join(rootDirectory, 'objects'))).toEqual([]);
    expect(await readdir(join(rootDirectory, '.uploads'))).toEqual([]);
  } finally {
    await rm(rootDirectory, { recursive: true, force: true });
  }
});
