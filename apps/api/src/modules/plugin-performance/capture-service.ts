import { isDeepStrictEqual } from 'node:util';
import type { DatabaseExecutor, DB, Insertable } from '@agentrail/db';
import type { PerformanceEvidence } from '@agentrail/contracts';
import {
  ConflictError,
  InvariantViolationError,
  ValidationError,
} from '../../errors/index.js';
import type { TrackingScope } from './tracking-repository.js';
import * as repository from './capture-repository.js';
import { rawStoreFor } from '../../adapters/raw-store/index.js';

export interface PerformanceEntry {
  readonly event: {
    readonly id: string;
    readonly start: number;
    readonly end: number | null;
  };
  readonly hashKeyId: string | null;
  readonly performance?: PerformanceEvidence;
}
export type PerformanceAuthorization = Awaited<
  ReturnType<typeof readPerformanceAuthorization>
>;

export async function readPerformanceAuthorization(
  db: DatabaseExecutor,
  scope: TrackingScope & { readonly sourceId: string },
  filter?: { readonly namespaceIds: string[]; readonly bindingIds: string[] },
) {
  const grants = await repository.sourceGrants(
    db,
    scope,
    scope.sourceId,
    filter?.namespaceIds,
  );
  const bindings = await repository.sourceBindings(
    db,
    scope,
    scope.sourceId,
    filter?.bindingIds,
  );
  return {
    grants,
    bindings: new Map(bindings.map((binding) => [binding.id, binding])),
  };
}

export function validatePerformanceEvidence(
  entry: PerformanceEntry,
  evidence: PerformanceEvidence,
  { grants, bindings }: PerformanceAuthorization,
): string | null | ValidationError {
  const grant =
    evidence.namespaceId === null
      ? undefined
      : grants.find(
          (g) =>
            g.namespace_id === evidence.namespaceId && g.role === evidence.role,
        );
  if (
    evidence.namespaceId !== null &&
    (grant === undefined || entry.hashKeyId === null)
  )
    return new ValidationError(
      'This source needs the milestone permission and the operation hash key ID to supply verified workflow evidence.',
    );
  if (
    evidence.plugin !== null &&
    bindings.get(evidence.plugin.bindingId)?.environment !==
      evidence.environment
  )
    return new ValidationError(
      'The plugin deployment must belong to this source and environment.',
    );
  return grant?.id ?? null;
}

/** Captures facts atomically and returns the number of new projection-work rows. */
export async function capturePerformanceFacts(
  tx: DatabaseExecutor,
  scope: TrackingScope & {
    sourceId: string;
    callId: string;
    receivedAt: Date;
    insertedEventIds: ReadonlySet<string>;
  },
  entries: readonly PerformanceEntry[],
): Promise<number> {
  if (
    entries.length === 0 ||
    (scope.insertedEventIds.size === entries.length &&
      entries.every((e) => e.performance === undefined))
  )
    return 0;
  const resends = entries.filter(
    ({ event }) => !scope.insertedEventIds.has(event.id),
  );
  const held = new Map(
    (resends.length === 0
      ? []
      : await rawStoreFor('postgres', tx).heldEvidence(
          scope,
          resends.map((e) => e.event.id),
        )
    ).map((row) => [row.event_id, row]),
  );
  const added: { entry: PerformanceEntry; evidence: PerformanceEvidence }[] =
    [];
  for (const entry of entries) {
    if (!scope.insertedEventIds.has(entry.event.id)) {
      const previous = held.get(entry.event.id);
      if (!previous)
        throw new InvariantViolationError(
          'Canonical ingestion did not persist an evidence event.',
        );
      if (
        !isDeepStrictEqual(previous.evidence, entry.performance ?? null) ||
        (entry.performance?.namespaceId != null &&
          previous.hash_key_id !== entry.hashKeyId)
      )
        throw new ConflictError(
          'Stored performance evidence cannot change on a resend. Send changed evidence under a new event ID.',
        );
    } else if (entry.performance !== undefined)
      added.push({ entry, evidence: entry.performance });
  }
  return writePerformanceFacts(tx, scope, added, (refusal) => {
    throw refusal;
  });
}

/**
 * The ingest worker's half of capture for a call it writes the ledger of: facts for the
 * evidence the call first stored, which the worker read from ClickHouse
 * before its transaction. Capture refused invalid evidence already; a grant
 * or deployment removed since is skipped, never a reason to lose the call.
 * Returns the number of new projection-work rows.
 */
export async function captureQueuedPerformanceFacts(
  tx: DatabaseExecutor,
  scope: TrackingScope & {
    sourceId: string;
    callId: string;
    receivedAt: Date;
    /** The events this call was the first to store. */
    firstStored: ReadonlySet<string>;
  },
  entries: readonly PerformanceEntry[],
  onSkipped: (refusal: ValidationError) => void,
): Promise<number> {
  const added = entries.flatMap((entry) =>
    entry.performance !== undefined && scope.firstStored.has(entry.event.id)
      ? [{ entry, evidence: entry.performance }]
      : [],
  );
  return writePerformanceFacts(tx, scope, added, onSkipped);
}

async function writePerformanceFacts(
  tx: DatabaseExecutor,
  scope: TrackingScope & {
    sourceId: string;
    callId: string;
    receivedAt: Date;
  },
  added: readonly {
    readonly entry: PerformanceEntry;
    readonly evidence: PerformanceEvidence;
  }[],
  onRefused: (refusal: ValidationError) => void,
): Promise<number> {
  if (added.length === 0) return 0;
  // Validate new evidence against live grants and deployments. Identical
  // resends keep the original evidence and its provenance.
  const authorization = await readPerformanceAuthorization(tx, scope, {
    namespaceIds: [
      ...new Set(
        added.flatMap(({ evidence }) =>
          evidence.namespaceId === null ? [] : [evidence.namespaceId],
        ),
      ),
    ],
    bindingIds: [
      ...new Set(
        added.flatMap(({ evidence }) =>
          evidence.plugin === null ? [] : [evidence.plugin.bindingId],
        ),
      ),
    ],
  });
  const facts: Insertable<DB['workflow_event_facts']>[] = [];
  const work: Insertable<DB['plugin_projection_work']>[] = [];
  for (const { entry, evidence } of added) {
    const grantId = validatePerformanceEvidence(entry, evidence, authorization);
    if (grantId instanceof ValidationError) {
      onRefused(grantId);
      continue;
    }
    const hashKeyId = evidence.namespaceId === null ? null : entry.hashKeyId;
    facts.push({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      event_id: entry.event.id,
      source_id: scope.sourceId,
      namespace_id: evidence.namespaceId,
      operation_hash: evidence.operationHash,
      hash_key_id: hashKeyId,
      grant_id: grantId,
      role: evidence.role,
      environment: evidence.environment,
      event_name: evidence.eventName,
      binding_id: evidence.plugin?.bindingId ?? null,
      invocation_id: evidence.plugin?.invocationId ?? null,
      occurred_at: new Date(
        evidence.role === 'start'
          ? entry.event.start
          : (entry.event.end ?? entry.event.start),
      ),
      received_at: scope.receivedAt,
    });
    if (evidence.namespaceId !== null && hashKeyId !== null)
      work.push({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        namespace_id: evidence.namespaceId,
        environment: evidence.environment,
        hash_key_id: hashKeyId,
        operation_hash: evidence.operationHash,
        event_id: entry.event.id,
        work_key: `event:${entry.event.id}`,
      });
  }
  // Bound PostgreSQL parameter counts for OTLP's 10,000-entry batches.
  for (let at = 0; at < facts.length; at += 500) {
    // eslint-disable-next-line no-await-in-loop -- one transaction connection, bounded bulk inserts
    await repository.insertFacts(tx, facts.slice(at, at + 500));
  }
  for (let at = 0; at < work.length; at += 500) {
    // eslint-disable-next-line no-await-in-loop -- same transaction as canonical evidence and facts
    await repository.insertWork(tx, work.slice(at, at + 500));
  }
  return work.length;
}
