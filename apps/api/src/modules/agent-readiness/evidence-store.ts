import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  BlobConflictError,
  BlobNotFoundError,
  blobIntegrity,
  blobKey,
  storageProfileId,
  type BlobBody,
  type BlobStore,
} from '@agentrail/blob-storage';
import type { BlobStoreConfiguration } from '@agentrail/blob-storage/construction';
import { NonRetriableError } from 'inngest';
import {
  agentReadinessCaptureBundleSchema,
  agentReadinessCollectorCoverageSchema,
  agentReadinessCollectorInputSchema,
  agentReadinessObservationSchema,
  currentObservation,
  readinessCheckAnswersSchema,
  readinessLookupsSchema,
  readinessResultSchema,
  readinessSiteFactsSchema,
  type CaptureBundle,
  type Observation,
  type ReadinessCheckAnswers,
  type ReadinessLookups,
  type ReadinessResult,
  type ReadinessSiteFacts,
} from '@agentrail/contracts';
import { bodyFrom, metadata, shareBodies } from '@agentrail/agent-readiness';
import { z } from 'zod';

import { jsonLines } from '@agentrail/contracts/json-lines';
import { ConfigurationError } from '../../errors/configuration-error.js';
import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import type { ReadinessConfig } from '../../plugins/config.js';
import {
  CHECK_ANSWERS_FILE,
  EVIDENCE_FILES,
  LOOKUPS_FILE,
  RESULT_FILE,
  SITE_FACTS_FILE,
} from './scan-policy.js';

/**
 * Where scan evidence is read and results written: the deployed bucket when
 * one is configured, the worker's local root otherwise. The profile id is only
 * checked for equality against the store's own, so the API names its own.
 */
export function evidenceStoreConfiguration(
  config: ReadinessConfig,
): BlobStoreConfiguration {
  const profileId = storageProfileId('readiness');
  if (config.evidenceBucket === undefined)
    return {
      backend: 'filesystem',
      profileId,
      rootDirectory: config.evidenceRoot,
    };
  if (config.evidenceRegion === undefined)
    throw new ConfigurationError(
      'READINESS_EVIDENCE_BUCKET is set, so READINESS_EVIDENCE_REGION has to be too',
    );
  // No credential here: the AWS SDK uses this task's own role.
  return {
    backend: 's3-compatible',
    profileId,
    bucket: config.evidenceBucket,
    region: config.evidenceRegion,
  };
}

/** What scoring wrote: the engine's result, whole. */
export type ScanResult = ReadinessResult;

function open(store: BlobStore, key: string): Promise<BlobBody> {
  return store.read({
    storageProfileId: store.profileId,
    blobKey: blobKey(key),
  });
}

/**
 * An evidence file the worker reported is not in storage. Asking again cannot
 * bring it back, so a job that meets it stops at once. Crossing from the
 * scoring thread, only its name survives.
 */
export class ReadinessEvidenceMissingError extends NonRetriableError {
  override readonly name = 'ReadinessEvidenceMissingError';
}

/** An evidence file, opened; one storage does not have is named. */
async function openEvidence(store: BlobStore, key: string): Promise<BlobBody> {
  try {
    return await open(store, key);
  } catch (error: unknown) {
    if (error instanceof BlobNotFoundError)
      throw new ReadinessEvidenceMissingError(
        `the evidence file ${key} is not in storage`,
        { cause: error },
      );
    throw error;
  }
}

/** An evidence file's text; one storage does not have is named. */
export async function readEvidence(
  store: BlobStore,
  key: string,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of await openEvidence(store, key)) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * One record of `observations.jsonl`, with the wire names it was stored under
 * read as the current ones (`currentObservation`): every read of stored
 * evidence goes through here, so a scan stored under the old names is read,
 * shown and scored as it was when it was made.
 */
function storedObservation(value: unknown): Observation {
  return agentReadinessObservationSchema.parse(currentObservation(value));
}

/**
 * Every record in `observations.jsonl` as stored, read a line at a time: a
 * large site's file is longer than one string can hold.
 */
export async function readStoredObservations(
  store: BlobStore,
  key: string,
): Promise<Observation[]> {
  const observations: Observation[] = [];
  const input = Readable.from(await openEvidence(store, key));
  for await (const line of jsonLines(input)) {
    if (line.length === 0) continue;
    observations.push(storedObservation(JSON.parse(line)));
  }
  return observations;
}

export async function readText(store: BlobStore, key: string): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of await open(store, key)) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** What the engine scores a scan from, beside its evidence. */
export interface ScoringInputs {
  readonly siteFacts: ReadinessSiteFacts;
  readonly lookups: ReadinessLookups;
  readonly checkAnswers: ReadinessCheckAnswers;
}

/**
 * The site facts, lookups and check answers scoring wrote beside a scan's
 * evidence before its engine runs; one storage does not have is named by its
 * key.
 */
export async function readScoringInputs(
  store: BlobStore,
  prefix: string,
): Promise<ScoringInputs> {
  const [siteFacts, lookups, checkAnswers] = await Promise.all([
    readEvidence(store, prefix + SITE_FACTS_FILE),
    readEvidence(store, prefix + LOOKUPS_FILE),
    readEvidence(store, prefix + CHECK_ANSWERS_FILE),
  ]);
  return {
    siteFacts: readinessSiteFactsSchema.parse(JSON.parse(siteFacts)),
    lookups: readinessLookupsSchema.parse(JSON.parse(lookups)),
    checkAnswers: readinessCheckAnswersSchema.parse(JSON.parse(checkAnswers)),
  };
}

/** What scoring wrote for a scan; one storage does not have is named by its key. */
export async function readResult(
  store: BlobStore,
  prefix: string,
): Promise<ScanResult> {
  return readinessResultSchema.parse(
    JSON.parse(await readEvidence(store, prefix + RESULT_FILE)),
  );
}

/**
 * The observations with these ids, each with its body. A record that shares
 * another's body is stored without it, so the records it names are read in a
 * second pass when they were not asked for.
 */
export async function readObservations(
  store: BlobStore,
  prefix: string,
  ids: ReadonlySet<string>,
): Promise<Map<string, Observation>> {
  const found = await findObservations(store, prefix, ids);
  const sources = new Set(
    [...found.values()]
      .map(bodyFrom)
      .filter((id): id is string => id !== null && !found.has(id)),
  );
  const read =
    sources.size === 0
      ? [...found.values()]
      : [
          ...found.values(),
          ...(await findObservations(store, prefix, sources)).values(),
        ];
  return new Map(
    shareBodies(read)
      .filter((o) => ids.has(o.id))
      .map((o) => [o.id, o]),
  );
}

/**
 * The observations with these ids as stored, read in one pass over
 * `observations.jsonl`, a line at a time: the file can be longer than one
 * string can hold, so it is never held whole. There is no index; one pass finds
 * every id asked for.
 */
async function findObservations(
  store: BlobStore,
  prefix: string,
  ids: ReadonlySet<string>,
): Promise<Map<string, Observation>> {
  const found = new Map<string, Observation>();
  if (ids.size === 0) return found;
  const input = Readable.from(
    await open(store, prefix + EVIDENCE_FILES.observations),
  );
  try {
    for await (const line of jsonLines(input)) {
      if (line.length === 0) continue;
      const value: unknown = JSON.parse(line);
      if (!ids.has(z.object({ id: z.string() }).parse(value).id)) continue;
      const observation = storedObservation(value);
      found.set(observation.id, observation);
      if (found.size === ids.size) break;
    }
  } finally {
    // Stopping early leaves the rest of the file unread; release it.
    input.destroy();
  }
  return found;
}

/** The operations whose files decide a site fact in code. */
const SITE_FACT_OPERATIONS = new Set([
  'api.description',
  'graphql.introspection',
  'mcp.runtime',
]);

/**
 * What the site facts are decided from, read in one pass over
 * `observations.jsonl`, a line at a time: the entry page as a plain agent got
 * it, and the files that show an OpenAPI description, a GraphQL endpoint or
 * an MCP server. The rest of the file is not kept.
 */
export async function readSiteFactsEvidence(
  store: BlobStore,
  prefix: string,
): Promise<CaptureBundle> {
  const scan = agentReadinessCollectorInputSchema.parse(
    JSON.parse(await readEvidence(store, prefix + EVIDENCE_FILES.scan)),
  );
  const coverage = agentReadinessCollectorCoverageSchema.parse(
    JSON.parse(await readEvidence(store, prefix + EVIDENCE_FILES.coverage)),
  );
  const entries = new Set(scan.surfaces.map((surface) => surface.url));
  const kept: Observation[] = [];
  const input = Readable.from(
    await openEvidence(store, prefix + EVIDENCE_FILES.observations),
  );
  try {
    for await (const line of jsonLines(input)) {
      if (line.length === 0) continue;
      const observation = storedObservation(JSON.parse(line));
      const operation = metadata(observation)?.operation ?? null;
      if (
        (observation.kind === 'http' &&
          (entries.has(observation.requestedUrl) ||
            // A /pricing page decides that the site sells something.
            /^\/pricing\/?$/u.test(
              new URL(observation.requestedUrl).pathname,
            ))) ||
        (operation !== null && SITE_FACT_OPERATIONS.has(operation))
      )
        kept.push(observation);
    }
  } finally {
    input.destroy();
  }
  return agentReadinessCaptureBundleSchema.parse({
    schemaVersion: 1,
    collectionVersion: coverage.collectionVersion,
    referenceTime: scan.referenceTime,
    surfaces: scan.surfaces,
    // A kept record that shares a body shares it with a record of its own
    // operation, kept too.
    observations: shareBodies(kept),
  });
}

/**
 * Writes a file beside the evidence once. A second write of the same bytes
 * (an earlier try wrote it, then failed) is the same file; different bytes
 * are a fault to report.
 */
export async function storeOnce(
  store: BlobStore,
  path: string,
  body: Buffer,
  mediaType = 'application/json',
): Promise<void> {
  const sha256 = createHash('sha256').update(body).digest('hex');
  const key = blobKey(path);
  try {
    await store.create({
      blobKey: key,
      body: Readable.from([body]),
      integrity: blobIntegrity({ sha256, byteCount: BigInt(body.byteLength) }),
      mediaType,
    });
  } catch (error: unknown) {
    if (!(error instanceof BlobConflictError)) throw error;
    const stored = await store.inspect({
      storageProfileId: store.profileId,
      blobKey: key,
    });
    if (stored.state !== 'available' || stored.integrity.sha256 !== sha256)
      throw new InvariantViolationError(
        `${path} already holds different content than this scan writes`,
        { cause: error },
      );
  }
}
