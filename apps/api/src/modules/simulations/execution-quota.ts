import type { ExecutionQuota } from '@agentrail/contracts';
import { sql, type DatabaseExecutor } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import type { ExecutionQuotaPort } from '../../ports/execution-quota.js';
/** The calendar month, in UTC, that a run started at `now` counts against. */
export function quotaPeriod(now: Date): {
  readonly start: Date;
  readonly end: Date;
} {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return {
    start: new Date(Date.UTC(year, month, 1)),
    end: new Date(Date.UTC(year, month + 1, 1)),
  };
}

async function usage(
  executor: DatabaseExecutor,
  orgIds: readonly string[],
  period: ReturnType<typeof quotaPeriod>,
) {
  return executor
    .selectFrom('organizations')
    .leftJoin('simulation_runs as run', (join) =>
      join
        .onRef('run.org_id', '=', 'organizations.id')
        .on('run.created_at', '>=', period.start)
        .on('run.created_at', '<', period.end)
        .on('run.run_kind', '=', 'scenario')
        .on('run.test_id', 'is', null)
        .on('run.uses_byok', '=', false)
        .on(
          sql<boolean>`not exists (
          select 1 from journey_alert_stops stop
          where stop.org_id = run.org_id
            and stop.workspace_id = run.workspace_id
            and run.id = any(stop.replay_run_ids)
        )`,
        )
        .on((eb) =>
          eb.or([
            eb('run.ending', 'is', null),
            eb('run.ending', 'not in', [
              'could_not_start',
              'interrupted',
              'cancelled',
            ]),
          ]),
        ),
    )
    .select([
      'organizations.id as org_id',
      sql<number>`count(run.id)::integer`.as('used'),
    ])
    .where('organizations.id', 'in', orgIds)
    .groupBy('organizations.id')
    .execute();
}

type QuotaInputs = Awaited<ReturnType<typeof usage>>[number];

/** Runs this month are counted; none is ever refused. */
function uncapped(row: QuotaInputs, resetsAt: string): ExecutionQuota {
  return {
    tier: 'free',
    used: row.used,
    limit: null,
    remaining: null,
    resetsAt,
    bookingUrl: null,
    isCapped: false,
  };
}

/**
 * Core's quota: every organization may start as many runs as it likes. The
 * month's runs are still counted, so the usage a person reads is true.
 */
export const unlimitedExecutionQuota: ExecutionQuotaPort = {
  async read(executor, orgId, at) {
    const period = quotaPeriod(at);
    const [row] = await usage(executor, [orgId], period);
    if (!row)
      throw new InvariantViolationError(
        'Organization missing while reading usage',
      );
    return uncapped(row, period.end.toISOString());
  },
  async readMany(executor: DatabaseExecutor, orgIds, at) {
    if (orgIds.length === 0) return new Map();
    const period = quotaPeriod(at);
    const rows = await usage(executor, orgIds, period);
    if (rows.length !== orgIds.length) {
      throw new InvariantViolationError(
        'Reading execution quotas failed: a requested organization is missing',
      );
    }
    const resetsAt = period.end.toISOString();
    return new Map(rows.map((row) => [row.org_id, uncapped(row, resetsAt)]));
  },
};
