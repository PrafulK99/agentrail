import { Readable } from 'node:stream';
import { BlobBackendError, type BlobStore } from '@agentrail/blob-storage';
import { describe, expect, it } from 'vitest';

import { createBlobPayloadStore } from '../src/adapters/payload-store.js';
import { PayloadStorageFailedError } from '../src/ports/payload-store.js';

/** A store whose writes fail with the given error. */
function failingStore(error: Error): BlobStore {
  return {
    create: () => Promise.reject(error),
  } as unknown as BlobStore;
}

/**
 * A store that keeps what it is given in memory and counts its reads, as
 * object storage bills them.
 */
function memoryStore() {
  const objects = new Map<string, Buffer>();
  let reads = 0;
  const store = {
    profileId: 'agent-tool-payloads',
    async create({
      blobKey,
      body,
    }: {
      blobKey: string;
      body: AsyncIterable<Uint8Array>;
    }) {
      const chunks: Uint8Array[] = [];
      for await (const chunk of body) chunks.push(chunk);
      objects.set(blobKey, Buffer.concat(chunks));
      return {};
    },
    read({ blobKey }: { blobKey: string }) {
      reads += 1;
      const object = objects.get(blobKey);
      if (object === undefined) throw new Error('no such object');
      return Promise.resolve(Readable.from([object]));
    },
  } as unknown as BlobStore;
  return { store, reads: () => reads, objects: () => objects.size };
}

/**
 * A store that never answers a write, as an S3 that took the connection and
 * went quiet: it stops only when the write's signal does, as the S3
 * transport does, with the signal's reason.
 */
function silentStore(): BlobStore {
  return {
    create: (_input: unknown, options?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        const signal = options?.signal;
        if (signal === undefined) return;
        if (signal.aborted) reject(signal.reason as Error);
        signal.addEventListener('abort', () => {
          reject(signal.reason as Error);
        });
      }),
  } as unknown as BlobStore;
}

const PART = {
  eventId: 'e1',
  request: '{"a":1}',
  response: null,
  requestTruncated: false,
  responseTruncated: false,
};

const put = (
  store: BlobStore,
  options: { writeTimeoutMs?: number; signal?: AbortSignal } = {},
) =>
  createBlobPayloadStore(store, {
    ...(options.writeTimeoutMs === undefined
      ? {}
      : { writeTimeoutMs: options.writeTimeoutMs }),
  }).put({
    orgId: 'org',
    workspaceId: 'workspace',
    at: new Date('2026-11-13T00:00:00Z'),
    parts: [PART],
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

describe('the payload store', () => {
  // Fails if someone lets a full disk under the S3 store's spool escape as
  // itself: ingest would refuse the whole call instead of dropping payloads.
  it('names a storage or local disk failure as one ingest drops payloads for', async () => {
    const full = Object.assign(new Error('no space left on device'), {
      code: 'ENOSPC',
    });
    await expect(put(failingStore(full))).rejects.toBeInstanceOf(
      PayloadStorageFailedError,
    );
    const s3 = new BlobBackendError('create', {
      httpStatus: 503,
      providerCode: 'SlowDown',
      requestId: null,
      extendedRequestId: null,
      networkCode: null,
      sdkErrorName: null,
    });
    await expect(put(failingStore(s3))).rejects.toBeInstanceOf(
      PayloadStorageFailedError,
    );
    // Anything else is a defect of ours, and stays itself.
    await expect(put(failingStore(new TypeError('bug')))).rejects.toThrow(
      TypeError,
    );
  });

  // Fails if someone lets a write wait on S3 for as long as the route
  // allows: its abort is no storage failure, so ingest rethrows it and the
  // call's events are lost with its payloads. Fails too if a client that
  // went away is answered as storage failing: its call would be stored
  // without the payloads its retry carries again.
  it('gives a write that storage never answers up as a storage failure, and a client that left as an abort', async () => {
    await expect(
      put(silentStore(), { writeTimeoutMs: 20 }),
    ).rejects.toBeInstanceOf(PayloadStorageFailedError);
    const left = new AbortController();
    const writing = put(silentStore(), {
      writeTimeoutMs: 60_000,
      signal: left.signal,
    });
    left.abort(new Error('the client went away'));
    await expect(writing).rejects.toThrow('the client went away');
  });

  // Fails if someone stops checking the request's signal between parts: an
  // export whose client left, or whose deadline passed, would compress every
  // part it carried and write the object anyway.
  it('compresses and writes nothing for a request that already ended', async () => {
    const { store, objects } = memoryStore();
    const ended = new AbortController();
    ended.abort(new Error('the client went away'));
    await expect(put(store, { signal: ended.signal })).rejects.toThrow(
      'the client went away',
    );
    expect(objects()).toBe(0);
  });

  // Fails if someone reads a payload's object once per part again: each
  // read of the S3 store is a HEAD and a GET of the whole object, so a
  // payload of two parts cost two of each.
  it("reads a payload's parts from one read of its object", async () => {
    const { store, reads } = memoryStore();
    const payloads = createBlobPayloadStore(store);
    const [stored] = await payloads.put({
      orgId: 'org',
      workspaceId: 'workspace',
      at: new Date('2026-11-13T00:00:00Z'),
      // A second part after it, so a range that ignored its offset would
      // read the wrong part.
      parts: [
        { ...PART, response: '{"ok":true}' },
        { ...PART, eventId: 'e2', request: '{"after":true}' },
      ],
    });
    if (stored === undefined) throw new Error('nothing was stored');
    await expect(
      payloads.read({
        objectKey: stored.objectKey,
        parts: { request: stored.request, response: stored.response },
      }),
    ).resolves.toEqual({ request: '{"a":1}', response: '{"ok":true}' });
    expect(reads()).toBe(1);
  });
});
