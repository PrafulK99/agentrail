import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { gunzip as gunzipCallback, gzip as gzipCallback } from 'node:zlib';
import {
  BlobBackendError,
  BlobNotFoundError,
  blobIntegrity,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';

import {
  PayloadObjectMissingError,
  PayloadStorageFailedError,
  type PayloadRange,
  type PayloadStore,
  type StoredPayload,
} from '../ports/payload-store.js';

// Off the event loop: a payload has no size limit of ours.
const gzip = promisify(gzipCallback);
const gunzip = promisify(gunzipCallback);

/** A payload object is JSON text in gzip members, one per part. */
const MEDIA_TYPE = 'application/octet-stream';

/** One buffer as the stream a blob store reads. */
function once(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  return Readable.from([bytes]);
}

/**
 * What staging an object on local disk can fail with before it reaches S3:
 * the S3 store spools each upload to a temporary file first.
 */
const DISK_FAILURES: ReadonlySet<string> = new Set([
  'ENOSPC',
  'EDQUOT',
  'EIO',
  'EROFS',
  'EMFILE',
  'ENFILE',
]);

function isDiskFailure(error: unknown): error is NodeJS.ErrnoException & {
  code: string;
} {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    DISK_FAILURES.has(error.code)
  );
}

function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * How long object storage has to take one payload object. It is written
 * before the ingest call's transaction, inside the route's own deadline, and
 * a store that does not answer must cost the payloads, never the call.
 */
export const PAYLOAD_WRITE_TIMEOUT_MS = 20_000;

/**
 * Payloads in a blob store: one object per ingest call, named by its
 * workspace and its day so one workspace's or one day's objects share a
 * prefix. The store reads back what it wrote before it answers.
 */
export function createBlobPayloadStore(
  store: BlobStore,
  options: { readonly writeTimeoutMs?: number } = {},
): PayloadStore {
  const { writeTimeoutMs = PAYLOAD_WRITE_TIMEOUT_MS } = options;
  return {
    async put({ orgId, workspaceId, at, parts, signal }) {
      const objectKey = `${orgId}/${workspaceId}/${dayOf(at)}/${randomUUID()}`;
      // Each part compressed on its own and laid end to end in the order the
      // parts came, so each range is known before writing. One part at a
      // time: a 10,000-span export carries up to 20,000 parts, and
      // compressing them all at once held every part's zlib state together
      // (about 6 GiB, measured).
      const chunks: Buffer[] = [];
      let offset = 0;
      const place = async (
        text: string | null,
      ): Promise<PayloadRange | null> => {
        if (text === null) return null;
        // A request that ended (its client left, or its deadline passed)
        // starts no more compression: the rest would only hold buffers.
        signal?.throwIfAborted();
        const member = await gzip(Buffer.from(text, 'utf8'));
        chunks.push(member);
        const range = { offset, length: member.byteLength };
        offset += member.byteLength;
        return range;
      };
      const stored: StoredPayload[] = [];
      for (const part of parts) {
        // Sequential on purpose: one part's buffers at a time bound memory.
        // eslint-disable-next-line no-await-in-loop
        const request = await place(part.request);
        // eslint-disable-next-line no-await-in-loop
        const response = await place(part.response);
        stored.push({
          eventId: part.eventId,
          objectKey,
          request,
          response,
          requestTruncated: part.requestTruncated,
          responseTruncated: part.responseTruncated,
        });
      }
      if (offset === 0) return [];
      const body = Buffer.concat(chunks);
      // Our own deadline beside the request's: the request's still ends the
      // write when its client goes away, and that stays an abort.
      const deadline = AbortSignal.timeout(writeTimeoutMs);
      try {
        await store.create(
          {
            blobKey: blobKey(objectKey),
            body: once(body),
            integrity: blobIntegrity({
              sha256: createHash('sha256').update(body).digest('hex'),
              byteCount: BigInt(body.byteLength),
            }),
            mediaType: MEDIA_TYPE,
          },
          {
            signal:
              signal === undefined
                ? deadline
                : AbortSignal.any([signal, deadline]),
          },
        );
      } catch (error: unknown) {
        // Once our deadline has passed the write was given up on, whatever
        // the store raised as it stopped (the deadline's own reason, or a
        // stream it destroyed).
        if (deadline.aborted && signal?.aborted !== true)
          throw new PayloadStorageFailedError(
            `object storage did not take a payload object within ${String(writeTimeoutMs)} ms`,
            { cause: error },
          );
        if (error instanceof BlobBackendError)
          throw new PayloadStorageFailedError(
            `object storage did not take a payload object (${error.operation}, ${String(error.details.httpStatus)})`,
            { cause: error },
          );
        if (isDiskFailure(error))
          throw new PayloadStorageFailedError(
            `a payload object could not be staged on local disk (${error.code})`,
            { cause: error },
          );
        throw error;
      }
      return stored.filter(
        (part) => part.request !== null || part.response !== null,
      );
    },

    async read({ objectKey, parts, signal }) {
      // One read of the object for all of a payload's parts.
      const chunks: Uint8Array[] = [];
      try {
        const body = await store.read(
          {
            storageProfileId: store.profileId,
            blobKey: blobKey(objectKey),
          },
          signal === undefined ? undefined : { signal },
        );
        for await (const chunk of body) chunks.push(chunk);
      } catch (error: unknown) {
        if (error instanceof BlobNotFoundError)
          throw new PayloadObjectMissingError(
            `the payload object ${objectKey} is not in storage`,
            { cause: error },
          );
        throw error;
      }
      const object = Buffer.concat(chunks);
      const text = async (range: PayloadRange | null) =>
        range === null
          ? null
          : (
              await gunzip(
                object.subarray(range.offset, range.offset + range.length),
              )
            ).toString('utf8');
      const [request, response] = await Promise.all([
        text(parts.request),
        text(parts.response),
      ]);
      return { request, response };
    },
  };
}
