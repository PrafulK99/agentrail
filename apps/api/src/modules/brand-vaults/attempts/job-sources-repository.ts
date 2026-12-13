import type { BrandFactOrigin } from '@agentrail/contracts';
import type { DatabaseExecutor, Json } from '@agentrail/db';

import type { AttemptScope } from './attempt-repository.js';

/** One source of a job's `job` fact, as the attempt agent's hints read it. */
export interface JobSourceRow {
  readonly origin: BrandFactOrigin;
  /** The captured or private document's address; null for an attempt. */
  readonly url: string | null;
  readonly excerpt: string | null;
  /** The exploring attempt's stored report, when the source is one. */
  readonly exploreReport: Json | null;
}

/**
 * The sources of the live `job` fact of one job (a capability entity),
 * scoped to the workspace: the page the job lister read it from, or the
 * exploring attempt it was seen in with that attempt's report. Empty when the job has no live `job` fact.
 */
export async function findJobSources(
  executor: DatabaseExecutor,
  scope: AttemptScope,
  capabilityKey: string,
): Promise<JobSourceRow[]> {
  const rows = await executor
    .selectFrom('brand_fact_evidence as evidence')
    .innerJoin('brand_facts as fact', (join) =>
      join
        .onRef('fact.org_id', '=', 'evidence.org_id')
        .onRef('fact.workspace_id', '=', 'evidence.workspace_id')
        .onRef('fact.id', '=', 'evidence.fact_id'),
    )
    .innerJoin('brand_entities as entity', (join) =>
      join
        .onRef('entity.org_id', '=', 'fact.org_id')
        .onRef('entity.workspace_id', '=', 'fact.workspace_id')
        .onRef('entity.id', '=', 'fact.entity_id'),
    )
    .leftJoin('brand_captures as capture', 'capture.id', 'evidence.capture_id')
    .leftJoin('brand_attempts as attempt', (join) =>
      join
        .onRef('attempt.org_id', '=', 'evidence.org_id')
        .onRef('attempt.workspace_id', '=', 'evidence.workspace_id')
        .onRef('attempt.id', '=', 'evidence.attempt_id'),
    )
    .select([
      'evidence.origin',
      'evidence.excerpt',
      'evidence.private_url',
      'capture.url as capture_url',
      'attempt.kind as attempt_kind',
      'attempt.report as attempt_report',
    ])
    .where('evidence.org_id', '=', scope.orgId)
    .where('evidence.workspace_id', '=', scope.workspaceId)
    .where('entity.kind', '=', 'capability')
    .where('entity.key', '=', capabilityKey)
    .where('fact.attribute', '=', 'job')
    .where('fact.status', '=', 'live')
    .orderBy('evidence.created_at')
    .execute();
  return rows.map((row) => ({
    origin: row.origin,
    url: row.capture_url ?? row.private_url,
    excerpt: row.excerpt,
    exploreReport: row.attempt_kind === 'explore' ? row.attempt_report : null,
  }));
}
