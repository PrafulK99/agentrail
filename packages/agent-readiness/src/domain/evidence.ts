import {
  agentReadinessCaptureBundleSchema,
  agentReadinessCollectorCoverageSchema,
  agentReadinessCollectorInputSchema,
  type CaptureBundle,
  type Observation,
} from '@agentrail/readiness-contracts';
import { EngineInvariantError } from './engine-error.js';

/** The collector died before it ended by itself, so its scan has no score. */
export class UnfinishedCollectionError extends Error {
  override readonly name = 'UnfinishedCollectionError';
}

/**
 * The payload field that names the record whose body this one shares. The
 * collector records a metadata file once for each page that links it, all
 * with the first capture's response; the body is stored once, with the first
 * capture, and each later record points at it. Without the pointer
 * surrealdb.com's 518 KB OpenAPI file was stored 729 times, 472 MB of
 * evidence in one scan.
 */
export const BODY_FROM = 'bodyFrom';

/** The id of the record whose body this one shares, or null. */
export function bodyFrom(observation: Observation): string | null {
  const payload = observation.payload;
  if (typeof payload !== 'object' || payload === null) return null;
  const id = (payload as Record<string, unknown>)[BODY_FROM];
  return typeof id === 'string' ? id : null;
}

/**
 * The line `observations.jsonl` stores for a record: one that shares a body
 * is stored without it.
 */
export function evidenceLine(observation: Observation): string {
  return (
    JSON.stringify(
      bodyFrom(observation) === null
        ? observation
        : { ...observation, response: { ...observation.response, text: null } },
    ) + '\n'
  );
}

/**
 * The records as the collector saw them: each one that shares a body gets
 * it back from the record it names. A pointer to a record that is not there
 * is broken evidence: it throws.
 */
export function shareBodies(
  observations: readonly Observation[],
): Observation[] {
  const byId = new Map(observations.map((o) => [o.id, o]));
  return observations.map((o) => {
    const from = bodyFrom(o);
    if (from === null) return o;
    const source = byId.get(from);
    if (!source)
      throw new EngineInvariantError(
        'Reading a shared response body failed: the evidence holds no record with its id',
      );
    return { ...o, response: { ...o.response, text: source.response.text } };
  });
}

/**
 * A scan's stored evidence as the bundle the checks read: what it was given
 * (`scan.json`), what it saw (`observations.jsonl`'s records as stored, each
 * read from its own line by the caller, since the file can be longer than
 * one string can hold; each shared body is given back to the records that
 * share it) and how far it got
 * (`coverage.json`). A collector that crashed or was killed wrote no
 * `coverage.json`, so its scan has no score; one that was stopped wrote it
 * too, so only the scan's ending says whether it finished.
 */
export function captureBundleFromEvidence(files: {
  scan: string;
  observations: readonly Observation[];
  coverage: string | null;
}): CaptureBundle {
  if (files.coverage === null)
    throw new UnfinishedCollectionError(
      'Reading the scan evidence failed: the collector did not end by itself (no coverage.json), so the scan has no score',
    );
  const scan = agentReadinessCollectorInputSchema.parse(JSON.parse(files.scan));
  const coverage = agentReadinessCollectorCoverageSchema.parse(
    JSON.parse(files.coverage),
  );
  return agentReadinessCaptureBundleSchema.parse({
    schemaVersion: 1,
    collectionVersion: coverage.collectionVersion,
    referenceTime: scan.referenceTime,
    surfaces: scan.surfaces,
    observations: shareBodies(files.observations),
  });
}
