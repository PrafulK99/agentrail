import { Readable } from 'node:stream';

import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  createS3CompatibleBlobStoreFromTransport,
  type S3CompatibleTransport,
  type S3TransportObject,
} from '../src/backends/s3-compatible.js';
import {
  BlobBackendError,
  blobIntegrity,
  blobKey,
  storageProfileId,
  type BlobBody,
} from '../src/index.js';
import { blobStoreConformance } from './support/blob-store-conformance.js';

async function collect(body: BlobBody): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

class MemoryS3CompatibleTransport implements S3CompatibleTransport {
  readonly objects = new Map<string, S3TransportObject & { bytes: Buffer }>();

  head(key: string): Promise<S3TransportObject | null> {
    const value = this.objects.get(key);
    return Promise.resolve(
      value
        ? {
            sha256: value.sha256,
            byteCount: value.byteCount,
            mediaType: value.mediaType,
          }
        : null,
    );
  }

  get(key: string): Promise<BlobBody | null> {
    const value = this.objects.get(key);
    return Promise.resolve(
      value ? Readable.from([Buffer.from(value.bytes)]) : null,
    );
  }

  async create(input: {
    readonly key: string;
    readonly body: BlobBody;
    readonly object: S3TransportObject;
  }): Promise<'created' | 'precondition_failed' | 'conditional_conflict'> {
    const bytes = await collect(input.body);
    if (this.objects.has(input.key)) return 'precondition_failed';
    this.objects.set(input.key, { ...input.object, bytes });
    return 'created';
  }

  list(prefix: string): Promise<string[]> {
    return Promise.resolve(
      [...this.objects.keys()].filter((key) => key.startsWith(prefix)).sort(),
    );
  }

  delete(keys: readonly string[]): Promise<void> {
    for (const key of keys) this.objects.delete(key);
    return Promise.resolve();
  }
}

describe('S3-compatible blob store conformance', () => {
  blobStoreConformance(() =>
    Promise.resolve({
      store: createS3CompatibleBlobStoreFromTransport({
        profileId: storageProfileId('test'),
        transport: new MemoryS3CompatibleTransport(),
      }),
      cleanup: () => Promise.resolve(),
    }),
  );

  it('replays the spooled body for one conditional-write conflict retry', async () => {
    const attempts: string[] = [];
    let callCount = 0;
    const transport = new MemoryS3CompatibleTransport();
    transport.create = async (input) => {
      attempts.push((await collect(input.body)).toString('utf8'));
      callCount += 1;
      if (callCount === 1) return 'conditional_conflict';
      transport.objects.set(input.key, {
        ...input.object,
        bytes: Buffer.from('hello world'),
      });
      return 'created';
    };
    const store = createS3CompatibleBlobStoreFromTransport({
      profileId: storageProfileId('test'),
      transport,
    });
    const value = 'hello world';

    await expect(
      store.create({
        blobKey: blobKey('retry/object'),
        body: Readable.from([Buffer.from(value)]),
        integrity: blobIntegrity({
          sha256: createHash('sha256').update(value).digest('hex'),
          byteCount: 11n,
        }),
        mediaType: 'text/plain',
      }),
    ).resolves.toBeDefined();
    expect(attempts).toEqual([value, value]);
  });

  // Fails if someone stops resending a create whose connection S3 reset
  // before answering, or that S3 answered 500 InternalError. The SDK never
  // resends a streamed body, so production's run records lost their
  // stderr.log on one ECONNRESET (2026-11-16), and a readiness scan lost all
  // its evidence on one 500 (2026-11-20). The second case of
  // each is the first send that did land: S3 answers 412 to the resend, and
  // the object already there is the one asked for.
  it.each([
    ['reset', 'the resend is created', 'created'],
    ['reset', 'the first send had landed', 'precondition_failed'],
    ['500', 'the resend is created', 'created'],
    ['500', 'the first send had landed', 'precondition_failed'],
  ] as const)('resends a create S3 %s: %s', async (failure, _case, second) => {
    const value = 'hello world';
    const reset = new BlobBackendError(
      'create',
      failure === 'reset'
        ? {
            httpStatus: null,
            providerCode: null,
            requestId: null,
            extendedRequestId: null,
            networkCode: 'ECONNRESET',
            sdkErrorName: null,
          }
        : {
            httpStatus: 500,
            providerCode: 'InternalError',
            requestId: '9JF7QJHPMDAE129K',
            extendedRequestId: null,
            networkCode: null,
            sdkErrorName: 'InternalError',
          },
    );
    const attempts: string[] = [];
    const transport = new MemoryS3CompatibleTransport();
    transport.create = async (input) => {
      attempts.push((await collect(input.body)).toString('utf8'));
      if (attempts.length === 1) {
        if (second === 'precondition_failed')
          transport.objects.set(input.key, {
            ...input.object,
            bytes: Buffer.from(value),
          });
        throw reset;
      }
      transport.objects.set(input.key, {
        ...input.object,
        bytes: Buffer.from(value),
      });
      return second;
    };
    const store = createS3CompatibleBlobStoreFromTransport({
      profileId: storageProfileId('test'),
      transport,
    });

    await expect(
      store.create({
        blobKey: blobKey('retry/reset'),
        body: Readable.from([Buffer.from(value)]),
        integrity: blobIntegrity({
          sha256: createHash('sha256').update(value).digest('hex'),
          byteCount: 11n,
        }),
        mediaType: 'text/plain',
      }),
    ).resolves.toBeDefined();
    expect(attempts).toEqual([value, value]);
  });

  // Fails if someone resends every create failure: S3 answered this one, so
  // sending it again could only repeat a refusal (403) or add load (503).
  it('does not resend a create S3 answered with a refusal', async () => {
    const value = 'hello world';
    let attempts = 0;
    const refused = new BlobBackendError('create', {
      httpStatus: 403,
      providerCode: 'AccessDenied',
      requestId: null,
      extendedRequestId: null,
      networkCode: null,
      sdkErrorName: null,
    });
    const transport = new MemoryS3CompatibleTransport();
    transport.create = async (input) => {
      await collect(input.body);
      attempts += 1;
      throw refused;
    };
    const store = createS3CompatibleBlobStoreFromTransport({
      profileId: storageProfileId('test'),
      transport,
    });

    await expect(
      store.create({
        blobKey: blobKey('retry/refused'),
        body: Readable.from([Buffer.from(value)]),
        integrity: blobIntegrity({
          sha256: createHash('sha256').update(value).digest('hex'),
          byteCount: 11n,
        }),
        mediaType: 'text/plain',
      }),
    ).rejects.toBe(refused);
    expect(attempts).toBe(1);
  });

  it.each(['read_fault', 'corrupt_read'] as const)(
    'withholds verification on $case and reconciles a same-hash replay',
    async (faultMode) => {
      const transport = new MemoryS3CompatibleTransport();
      const originalGet = transport.get.bind(transport);
      let failOnce = true;
      transport.get = (key) => {
        if (failOnce) {
          failOnce = false;
          if (faultMode === 'read_fault') {
            throw new Error('synthetic read-back fault');
          }
          return Promise.resolve(Readable.from([Buffer.from('corrupt')]));
        }
        return originalGet(key);
      };
      const store = createS3CompatibleBlobStoreFromTransport({
        profileId: storageProfileId('test'),
        transport,
      });
      const value = Buffer.from('verified replay');
      const integrity = blobIntegrity({
        sha256: createHash('sha256').update(value).digest('hex'),
        byteCount: BigInt(value.byteLength),
      });
      const input = {
        blobKey: blobKey(`faults/${faultMode}.txt`),
        body: Readable.from([value]),
        integrity,
        mediaType: 'text/plain',
      } as const;

      await expect(store.create(input)).rejects.toThrow();
      await expect(
        store.create({ ...input, body: Readable.from([value]) }),
      ).resolves.toMatchObject({
        integrity,
        verification: {
          state: 'backend_read_back_verified',
          integrity,
        },
      });
    },
  );
});
