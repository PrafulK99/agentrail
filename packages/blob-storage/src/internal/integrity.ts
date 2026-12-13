import { Readable, addAbortSignal } from 'node:stream';
import { finished } from 'node:stream/promises';
import type { BlobReadOptions } from '../domain.js';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { blobIntegrity, type BlobBody, type BlobIntegrity } from '../domain.js';
import {
  BlobCancellationUnsupportedError,
  BlobIntegrityError,
  BlobInvalidInputError,
} from '../errors.js';

/** Signal-aware callers supply an owned Node stream; arbitrary iterators cannot promise cancellation. */
export async function* consumeBlobBody(
  body: BlobBody,
  options?: BlobReadOptions,
): BlobBody {
  const signal = options?.signal;
  if (signal && !(body instanceof Readable))
    throw new BlobCancellationUnsupportedError(
      'Streaming a blob body with cancellation failed: the body is not a readable stream',
    );
  if (body instanceof Readable && signal) addAbortSignal(signal, body);
  try {
    signal?.throwIfAborted();
    for await (const chunk of body) {
      signal?.throwIfAborted();
      yield chunk;
    }
    signal?.throwIfAborted();
  } finally {
    if (body instanceof Readable) {
      if (!body.readableEnded) body.destroy();
      // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: closing the body after reading stops; its own error already came through the loop above, and a destroyed body always reports a premature close
      await finished(body, { cleanup: true }).catch(() => undefined);
    }
  }
}

/**
 * Integrity read back from storage. A value the validators reject was damaged
 * where it was stored, not passed in wrong, so it is an integrity failure.
 */
export function storedIntegrity(input: {
  readonly sha256: string;
  readonly byteCount: bigint;
}): BlobIntegrity {
  try {
    return blobIntegrity(input);
  } catch (error) {
    if (error instanceof BlobInvalidInputError)
      throw new BlobIntegrityError({ cause: error });
    throw error;
  }
}

export interface SpooledBlobBody {
  readonly open: () => BlobBody;
  readonly cleanup: () => Promise<void>;
}

export async function spoolBlobBody(
  body: BlobBody,
  expected: BlobIntegrity,
  maximumBytes: bigint = expected.byteCount,
  options?: BlobReadOptions,
): Promise<SpooledBlobBody> {
  options?.signal?.throwIfAborted();
  const directory = await mkdtemp(
    join(tmpdir(), `argus-blob-${randomUUID()}-`),
  );
  const path = join(directory, 'body');
  try {
    const handle = await open(path, 'wx', 0o600);
    const hash = createHash('sha256');
    let byteCount = 0n;
    try {
      for await (const chunk of consumeBlobBody(body, options)) {
        byteCount += BigInt(chunk.byteLength);
        if (byteCount > expected.byteCount || byteCount > maximumBytes) {
          throw new BlobIntegrityError();
        }
        hash.update(chunk);
        await handle.write(chunk);
      }
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (
      byteCount !== expected.byteCount ||
      hash.digest('hex') !== expected.sha256
    ) {
      throw new BlobIntegrityError();
    }
    return {
      open: () => createReadStream(path, options),
      cleanup: () => rm(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export async function hashBlobBody(body: BlobBody): Promise<BlobIntegrity> {
  const hash = createHash('sha256');
  let byteCount = 0n;
  for await (const chunk of body) {
    hash.update(chunk);
    byteCount += BigInt(chunk.byteLength);
  }
  return blobIntegrity({ sha256: hash.digest('hex'), byteCount });
}

export async function* verifyBlobBody(
  body: BlobBody,
  expected: BlobIntegrity,
): BlobBody {
  const hash = createHash('sha256');
  let byteCount = 0n;
  for await (const chunk of body) {
    byteCount += BigInt(chunk.byteLength);
    if (byteCount > expected.byteCount) throw new BlobIntegrityError();
    hash.update(chunk);
    yield chunk;
  }
  if (
    byteCount !== expected.byteCount ||
    hash.digest('hex') !== expected.sha256
  ) {
    throw new BlobIntegrityError();
  }
}
