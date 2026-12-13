import { expect, it } from 'vitest';
import { Readable } from 'node:stream';

import {
  blobIntegrity,
  blobKey,
  storageProfileId,
  type BlobBody,
  type BlobStore,
} from '../../src/index.js';

const sha256 =
  'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9';

function body(value: string): BlobBody {
  return Readable.from([Buffer.from(value)]);
}

async function collect(stream: BlobBody): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

export function blobStoreConformance(
  createStore: () => Promise<{ store: BlobStore; cleanup(): Promise<void> }>,
): void {
  it('creates, inspects, and streams an immutable object', async () => {
    const fixture = await createStore();
    try {
      const key = blobKey('conformance/hello.txt');
      const integrity = blobIntegrity({ sha256, byteCount: 11n });

      const created = await fixture.store.create({
        blobKey: key,
        body: body('hello world'),
        integrity,
        mediaType: 'text/plain',
      });

      expect(created).toEqual({
        locator: { storageProfileId: storageProfileId('test'), blobKey: key },
        integrity,
        verification: {
          state: 'backend_read_back_verified',
          integrity,
        },
      });
      await expect(fixture.store.inspect(created.locator)).resolves.toEqual({
        state: 'available',
        integrity,
        mediaType: 'text/plain',
      });
      await expect(
        collect(await fixture.store.read(created.locator)),
      ).resolves.toBe('hello world');
    } finally {
      await fixture.cleanup();
    }
  });

  it('accepts a same-key same-hash replay and rejects different bytes', async () => {
    const fixture = await createStore();
    try {
      const key = blobKey('conformance/replay.txt');
      const integrity = blobIntegrity({ sha256, byteCount: 11n });
      const input = {
        blobKey: key,
        body: body('hello world'),
        integrity,
        mediaType: 'text/plain',
      } as const;
      await fixture.store.create(input);
      await expect(
        fixture.store.create({ ...input, body: body('hello world') }),
      ).resolves.toMatchObject({
        integrity,
        verification: {
          state: 'backend_read_back_verified',
          integrity,
        },
      });
      await expect(
        fixture.store.create({
          ...input,
          body: body('HELLO WORLD'),
          integrity: blobIntegrity({
            sha256:
              '787ec76dcafd20c1908eb0936a12f91edd105ab5cd7ecc2b1ae2032648345dff',
            byteCount: 11n,
          }),
        }),
      ).rejects.toThrow('different bytes');
    } finally {
      await fixture.cleanup();
    }
  });

  it('publishes nothing for a hash mismatch, a byte-count mismatch, or an interrupted source', async () => {
    const fixture = await createStore();
    async function* interruptedBody(): BlobBody {
      await Promise.resolve();
      yield Buffer.from('partial');
      throw new Error('source interrupted');
    }
    try {
      const hashMismatchKey = blobKey('conformance/hash-mismatch.txt');
      await expect(
        fixture.store.create({
          blobKey: hashMismatchKey,
          body: body('hello world'),
          integrity: blobIntegrity({ sha256: 'a'.repeat(64), byteCount: 11n }),
          mediaType: 'text/plain',
        }),
      ).rejects.toThrow('integrity');
      await expect(
        fixture.store.inspect({
          storageProfileId: storageProfileId('test'),
          blobKey: hashMismatchKey,
        }),
      ).resolves.toEqual({ state: 'absent' });

      const sizeMismatchKey = blobKey('conformance/size-mismatch.txt');
      await expect(
        fixture.store.create({
          blobKey: sizeMismatchKey,
          body: body('hello world'),
          integrity: blobIntegrity({ sha256, byteCount: 10n }),
          mediaType: 'text/plain',
        }),
      ).rejects.toThrow('integrity');
      await expect(
        fixture.store.inspect({
          storageProfileId: storageProfileId('test'),
          blobKey: sizeMismatchKey,
        }),
      ).resolves.toEqual({ state: 'absent' });

      // The source's own error surfaces, not an integrity error in its place.
      const interruptedKey = blobKey('conformance/interrupted.txt');
      await expect(
        fixture.store.create({
          blobKey: interruptedKey,
          body: interruptedBody(),
          integrity: blobIntegrity({ sha256, byteCount: 11n }),
          mediaType: 'text/plain',
        }),
      ).rejects.toThrow('source interrupted');
      await expect(
        fixture.store.inspect({
          storageProfileId: storageProfileId('test'),
          blobKey: interruptedKey,
        }),
      ).resolves.toEqual({ state: 'absent' });
    } finally {
      await fixture.cleanup();
    }
  });

  it('allows only one of two concurrent different-byte creators', async () => {
    const fixture = await createStore();
    try {
      const key = blobKey('conformance/concurrent.txt');
      const attempts = await Promise.allSettled([
        fixture.store.create({
          blobKey: key,
          body: body('hello world'),
          integrity: blobIntegrity({ sha256, byteCount: 11n }),
          mediaType: 'text/plain',
        }),
        fixture.store.create({
          blobKey: key,
          body: body('HELLO WORLD'),
          integrity: blobIntegrity({
            sha256:
              '787ec76dcafd20c1908eb0936a12f91edd105ab5cd7ecc2b1ae2032648345dff',
            byteCount: 11n,
          }),
          mediaType: 'text/plain',
        }),
      ]);

      expect(
        attempts.filter(({ status }) => status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        attempts.filter(({ status }) => status === 'rejected'),
      ).toHaveLength(1);
    } finally {
      await fixture.cleanup();
    }
  });

  it('allows concurrent same-key same-hash creators to converge', async () => {
    const fixture = await createStore();
    const key = blobKey('conformance/concurrent-replay.txt');
    const integrity = blobIntegrity({ sha256, byteCount: 11n });
    try {
      await expect(
        Promise.all([
          fixture.store.create({
            blobKey: key,
            body: body('hello world'),
            integrity,
            mediaType: 'text/plain',
          }),
          fixture.store.create({
            blobKey: key,
            body: body('hello world'),
            integrity,
            mediaType: 'text/plain',
          }),
        ]),
      ).resolves.toHaveLength(2);
    } finally {
      await fixture.cleanup();
    }
  });

  it('lists every object under a folder, in key order, and only those', async () => {
    const fixture = await createStore();
    try {
      // The sibling's key starts with the folder's name but is not inside it.
      for (const key of [
        'conformance/live/b',
        'conformance/live/a',
        'conformance/live/nested/c',
        'conformance/livery',
      ]) {
        await fixture.store.create({
          blobKey: blobKey(key),
          body: body('hello world'),
          integrity: blobIntegrity({ sha256, byteCount: 11n }),
          mediaType: 'text/plain',
        });
      }

      await expect(
        fixture.store.list(blobKey('conformance/live')),
      ).resolves.toEqual([
        'conformance/live/a',
        'conformance/live/b',
        'conformance/live/nested/c',
      ]);
      await expect(
        fixture.store.list(blobKey('conformance/empty')),
      ).resolves.toEqual([]);
    } finally {
      await fixture.cleanup();
    }
  });
}
