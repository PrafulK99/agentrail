import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  BlobConflictError,
  blobIntegrity,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';

import { InvariantViolationError } from '../../errors/index.js';
import { journeyRecordSchema, type JourneyRecord } from './journey-record.js';

/**
 * Where a journey's record is kept: beside readiness evidence, in the same
 * store, under `journeys/<id>/`. Storage never replaces a file, so each
 * report is its own file, named by the report's number, and the newest --
 * the highest number -- is the whole record, as a running simulation's live
 * log is read (simulations/live-log.ts). Every report is kept.
 */

const folderOf = (journeyId: string) => `journeys/${journeyId}/`;
const REPORT_FILE = /\/report-(\d+)\.json$/u;

/**
 * Stores one report. The recorder numbers each report it sends, a retry
 * included, so each is a file of its own; one request that reaches the API
 * twice is the same bytes, and the same file. Different bytes under one
 * number never come from one recorder, and are a fault to report.
 */
export async function storeReport(
  store: BlobStore,
  journeyId: string,
  report: { readonly number: number; readonly body: Buffer },
): Promise<void> {
  const path = `${folderOf(journeyId)}report-${String(report.number)}.json`;
  const sha256 = createHash('sha256').update(report.body).digest('hex');
  try {
    await store.create({
      blobKey: blobKey(path),
      body: Readable.from([report.body]),
      integrity: blobIntegrity({
        sha256,
        byteCount: BigInt(report.body.byteLength),
      }),
      mediaType: 'application/json',
    });
  } catch (error) {
    if (!(error instanceof BlobConflictError)) throw error;
    const stored = await store.inspect({
      storageProfileId: store.profileId,
      blobKey: blobKey(path),
    });
    if (stored.state !== 'available' || stored.integrity.sha256 !== sha256)
      throw new InvariantViolationError(
        `${path} already holds a different report`,
        { cause: error },
      );
  }
}

/** The journey's newest report, or undefined before its first. */
export async function readNewestRecord(
  store: BlobStore,
  journeyId: string,
): Promise<JourneyRecord | undefined> {
  const keys = await store.list(blobKey(folderOf(journeyId).slice(0, -1)));
  let newest: { readonly key: string; readonly number: number } | undefined;
  for (const key of keys) {
    const match = REPORT_FILE.exec(key);
    // Only the report route writes under a journey's folder, and only these.
    if (match?.[1] === undefined)
      throw new InvariantViolationError(`a journey's folder holds ${key}`);
    const number = Number(match[1]);
    if (newest === undefined || number > newest.number)
      newest = { key, number };
  }
  if (newest === undefined) return undefined;
  const chunks: Uint8Array[] = [];
  for await (const chunk of await store.read({
    storageProfileId: store.profileId,
    blobKey: blobKey(newest.key),
  }))
    chunks.push(chunk);
  return journeyRecordSchema.parse(
    JSON.parse(Buffer.concat(chunks).toString('utf8')),
  );
}
