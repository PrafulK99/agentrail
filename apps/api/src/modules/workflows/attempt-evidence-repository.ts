import {
  gettingInReportSchema,
  type BrandAttemptResult,
  type SimulationSurface,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { z } from 'zod';
import { sql } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/invariant-violation-error.js';

import type { Scope } from './repository.js';

/**
 * What generation reads of brand discovery's attempts.
 * Only attempts that ended with a result: one that failed on
 * our side (`failure_cause`) says nothing about the product, so an older
 * result still counts.
 */

export interface NewestJobAttempt {
  readonly id: string;
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly surface: SimulationSurface;
  readonly result: BrandAttemptResult;
  readonly stoppedBy: string | null;
  /** The job report's `notMadeReason`. */
  readonly notMadeReason: string | null;
  readonly endedAt: Date;
}

/** Per (line, job, surface), the newest job attempt with a result. */
export async function newestJobAttempts(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<NewestJobAttempt[]> {
  const rows = await executor
    .selectFrom('brand_attempts')
    .select([
      'id',
      'product_key',
      'capability_key',
      'surface',
      'result',
      'stopped_by',
      'ended_at',
      sql<string | null>`report -> 'agent' ->> 'notMadeReason'`.as(
        'not_made_reason',
      ),
    ])
    .distinctOn(['product_key', 'capability_key', 'surface'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', '=', 'job')
    .where('result', 'is not', null)
    .where('failure_cause', 'is', null)
    .orderBy('product_key')
    .orderBy('capability_key')
    .orderBy('surface')
    .orderBy('ended_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  return rows.flatMap((row) =>
    row.product_key === null ||
    row.capability_key === null ||
    row.surface === null ||
    row.result === null ||
    row.ended_at === null
      ? []
      : [
          {
            id: row.id,
            productKey: row.product_key,
            capabilityKey: row.capability_key,
            surface: row.surface,
            result: row.result,
            stoppedBy: row.stopped_by,
            notMadeReason: row.not_made_reason,
            endedAt: row.ended_at,
          },
        ],
  );
}

export interface GettingInAttempt {
  readonly id: string;
  readonly result: BrandAttemptResult;
  readonly stoppedBy: string | null;
  readonly endedAt: Date;
  /** The surface entity (`<kind>:<key>`) whose login it made; null when it made none. */
  readonly account: string | null;
  readonly surface: SimulationSurface | null;
  readonly productKey: string | null;
  /** It got in with a login it already had: no one got started in it. */
  readonly signedIn: boolean;
}

const storedGettingInSchema = z.object({
  agent: gettingInReportSchema.nullable(),
});

/**
 * Getting in's attempts with a result, newest first, each with the account
 * whose login it made: a test credential names the attempt it was made in,
 * and the surface entity it signs in to.
 */
export async function gettingInAttempts(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<GettingInAttempt[]> {
  const rows = await executor
    .selectFrom('brand_attempts as a')
    .leftJoin('simulation_test_credentials as c', (join) =>
      join
        .onRef('c.org_id', '=', 'a.org_id')
        .onRef('c.workspace_id', '=', 'a.workspace_id')
        .onRef('c.made_in_attempt_id', '=', 'a.id'),
    )
    .leftJoin('brand_entities as e', (join) =>
      join
        .onRef('e.org_id', '=', 'c.org_id')
        .onRef('e.workspace_id', '=', 'c.workspace_id')
        .onRef('e.id', '=', 'c.surface_entity_id'),
    )
    .select([
      'a.id',
      'a.result',
      'a.stopped_by',
      'a.ended_at',
      'a.surface',
      'a.product_key',
      'e.kind as entity_kind',
      'e.key as entity_key',
      'a.report',
    ])
    .where('a.org_id', '=', scope.orgId)
    .where('a.workspace_id', '=', scope.workspaceId)
    .where('a.kind', '=', 'getting_in')
    .where('a.result', 'is not', null)
    .where('a.failure_cause', 'is', null)
    .orderBy('a.ended_at', 'desc')
    .orderBy('a.id', 'desc')
    .execute();
  return rows.flatMap((row) =>
    row.result === null || row.ended_at === null
      ? []
      : [
          {
            id: row.id,
            result: row.result,
            stoppedBy: row.stopped_by,
            endedAt: row.ended_at,
            account:
              row.entity_kind === null || row.entity_key === null
                ? null
                : `${row.entity_kind}:${row.entity_key}`,
            surface: row.surface,
            productKey: row.product_key,
            signedIn: onlySignedIn(row.id, row.report),
          },
        ],
  );
}

/**
 * Whether a getting-in attempt only got in with a login it already had:
 * it signed in (`signed_in`) or found its stored session still valid
 * (`state_valid`); one that signed up or recovered the account made it.
 */
function onlySignedIn(attemptId: string, report: unknown): boolean {
  if (report === null) return false;
  const parsed = storedGettingInSchema.safeParse(report);
  // Every stored report was parsed with this schema when it ended.
  if (!parsed.success)
    throw new InvariantViolationError(
      `getting-in attempt ${attemptId} holds a report that is not its shape`,
    );
  const mode = parsed.data.agent?.mode;
  return mode === 'signed_in' || mode === 'state_valid';
}

/** The surfaces (`<kind>:<key>`) that have a live test credential. */
export async function surfacesWithLogin(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<Set<string>> {
  const rows = await executor
    .selectFrom('simulation_test_credentials as c')
    .innerJoin('brand_entities as e', (join) =>
      join
        .onRef('e.org_id', '=', 'c.org_id')
        .onRef('e.workspace_id', '=', 'c.workspace_id')
        .onRef('e.id', '=', 'c.surface_entity_id'),
    )
    .select(['e.kind', 'e.key'])
    .where('c.org_id', '=', scope.orgId)
    .where('c.workspace_id', '=', scope.workspaceId)
    .where('c.deleted_at', 'is', null)
    .execute();
  return new Set(rows.map(({ kind, key }) => `${kind}:${key}`));
}

/** When each of these attempts ended, by id; one of another workspace is not returned. */
export async function attemptsEndedAt(
  executor: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
): Promise<Map<string, Date>> {
  if (ids.length === 0) return new Map();
  const rows = await executor
    .selectFrom('brand_attempts')
    .select(['id', 'ended_at'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', ids)
    .execute();
  return new Map(
    rows.flatMap(({ id, ended_at }) =>
      ended_at === null ? [] : [[id, ended_at] as const],
    ),
  );
}

/** One attempt's surface and the agent's part of its stored report. */
export async function attemptReportOf(
  executor: DatabaseExecutor,
  scope: Scope,
  attemptId: string,
): Promise<{ surface: SimulationSurface | null; agent: unknown } | undefined> {
  const row = await executor
    .selectFrom('brand_attempts')
    .select(['surface', sql<unknown>`report -> 'agent'`.as('agent')])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', attemptId)
    .executeTakeFirst();
  return row && { surface: row.surface, agent: row.agent };
}
