import {
  BlobBackendError,
  BlobConflictError,
  BlobNotFoundError,
  blobIntegrity,
  blobKey,
  type BlobBody,
  type BlobStore,
} from '@agentrail/blob-storage';

/**
 * Where an attempt's record is kept: under `attempts/<attemptId>/`, in the
 * simulations' record store, so judging reads it with the store it reads
 * runs from. Storage never replaces a file:
 * the same bytes under the same name a second time are taken as stored, as a
 * journey's report is (`agent-journeys/record-store.ts`).
 */

export const recordPrefixOf = (attemptId: string) => `attempts/${attemptId}/`;

/** The record's file names: the runner's own closed set. */
const FIXED_NAMES = new Set([
  'stream.jsonl',
  'stderr.log',
  'network.jsonl',
  'setup.jsonl',
  'browser/pages.jsonl',
  'browser/cdp-commands.jsonl',
  'browser/address.txt',
  'browser/video.mp4',
  'browser/video-started.txt',
  'browser/recording-errors.log',
]);
const SCREENSHOT = /^browser\/screenshots\/\d+\.png$/u;

/**
 * Whether `name` is one of the record's names. `session/<path>` is Claude
 * Code's own files, kept as the runner keeps them; its path may not climb out
 * of the attempt's folder or name an empty part.
 */
export function isRecordName(name: string): boolean {
  if (FIXED_NAMES.has(name) || SCREENSHOT.test(name)) return true;
  if (!name.startsWith('session/')) return false;
  const parts = name.slice('session/'.length).split('/');
  return parts.every((part) => part !== '' && part !== '.' && part !== '..');
}

/**
 * Whether storage refused the request for good. S3 answered with a 4xx: the
 * request, its credentials or the bucket are wrong (`AccessDenied`,
 * `NoSuchBucket`, `InvalidAccessKeyId`), and sending it again gets the same
 * answer. The one 4xx a second try can pass is `RequestTimeout` (400), S3's
 * answer to a body that stalled on its way in. No answer at all, or a 5xx
 * (`InternalError`, `SlowDown`), can pass on a second try.
 */
export function isStorageRefusal(error: unknown): error is BlobBackendError {
  if (!(error instanceof BlobBackendError)) return false;
  const { httpStatus, providerCode } = error.details;
  return (
    httpStatus !== null &&
    httpStatus >= 400 &&
    httpStatus < 500 &&
    providerCode !== 'RequestTimeout'
  );
}

/**
 * The attempt's ending when storage refused its record: S3's own code, so
 * the operators' list says which refusal it was.
 */
export function storageRefusedCause(error: BlobBackendError): string {
  return `Storage refused the attempt's record: ${storageRefusedCode(error)}`;
}

/** S3's error code, or its status when it sent none. */
export function storageRefusedCode(error: BlobBackendError): string {
  const { providerCode, httpStatus } = error.details;
  return providerCode ?? `HTTP ${String(httpStatus)}`;
}

/**
 * Stores one record file. `stored` when it is kept, or was already kept with
 * the same bytes; `conflict` when the name holds other bytes.
 */
export async function storeRecordFile(
  store: BlobStore,
  attemptId: string,
  file: {
    readonly name: string;
    readonly body: BlobBody;
    readonly sha256: string;
    readonly byteCount: bigint;
    readonly mediaType: string;
  },
): Promise<'stored' | 'conflict'> {
  const key = blobKey(`${recordPrefixOf(attemptId)}${file.name}`);
  try {
    await store.create({
      blobKey: key,
      body: file.body,
      integrity: blobIntegrity({
        sha256: file.sha256,
        byteCount: file.byteCount,
      }),
      mediaType: file.mediaType,
    });
    return 'stored';
  } catch (error) {
    if (!(error instanceof BlobConflictError)) throw error;
    const stored = await store.inspect({
      storageProfileId: store.profileId,
      blobKey: key,
    });
    return stored.state === 'available' &&
      stored.integrity.sha256 === file.sha256
      ? 'stored'
      : 'conflict';
  }
}

/** A record file's text, or null when the attempt stored no such file. */
export async function readRecordText(
  store: BlobStore,
  attemptId: string,
  name: string,
): Promise<string | null> {
  try {
    const chunks: Uint8Array[] = [];
    for await (const chunk of await store.read({
      storageProfileId: store.profileId,
      blobKey: blobKey(`${recordPrefixOf(attemptId)}${name}`),
    }))
      chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  } catch (error) {
    if (error instanceof BlobNotFoundError) return null;
    throw error;
  }
}
