import type { Inngest } from 'inngest';

import {
  CONNECTOR_USAGE_DUE,
  connectorUsageDueSchema,
  type ConnectorUsageService,
  type UsageUnit,
} from '../../../modules/connector-usage/index.js';
import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';
import { EventContractError } from '../../event-contract-error.js';

export const CONNECTOR_USAGE_SWEEP: ScheduledJob = {
  monitor: 'connector-usage-sweep',
  crontab: '0 * * * *',
};

/**
 * How long a call's receive time may precede its commit. A cursor never
 * passes a call still being written: each run counts only calls received
 * this long before it started.
 */
const SETTLE_MS = 5 * 60_000;

/** Units one page of the sweep hands out. */
const UNITS_PER_PAGE = 500;

/**
 * Batches one rollup counts at most (each up to 1,000 calls and 10,000
 * events); a longer backlog, such as the first 30 days, continues next hour.
 */
const BATCHES_PER_ROLLUP = 24;

/** Hourly: hands each (plugin, source) pair the same bound to count up to. */
export function createConnectorUsageSweepFunction(
  inngest: Inngest,
  usage: ConnectorUsageService,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'connector-usage-sweep',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: CONNECTOR_USAGE_SWEEP.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(CONNECTOR_USAGE_SWEEP),
      );
      const bound = await step.run('bound', () =>
        new Date(Date.now() - SETTLE_MS).toISOString(),
      );
      let after: UsageUnit | null = null;
      let count = 0;
      for (let index = 0; ; index += 1) {
        const page: UsageUnit | null = after;
        // eslint-disable-next-line no-await-in-loop -- keyset pages advance in order
        const units: UsageUnit[] = await step.run(
          `units-${String(index)}`,
          () =>
            withDatabaseErrorTranslation(() =>
              usage.units(page, UNITS_PER_PAGE),
            ),
        );
        if (units.length > 0) {
          // eslint-disable-next-line no-await-in-loop -- persist each bounded page's handoff before advancing
          await step.sendEvent(
            `due-${String(index)}`,
            units.map((unit) => ({
              name: CONNECTOR_USAGE_DUE,
              data: { schemaVersion: 1, ...unit, bound },
            })),
          );
        }
        count += units.length;
        const last = units.at(-1);
        if (units.length < UNITS_PER_PAGE || !last) break;
        after = last;
      }
      await step.run('check-in', () => {
        telemetry.checkIn(CONNECTOR_USAGE_SWEEP, checkInId);
      });
      return { units: count };
    },
  );
}

/** Counts one (plugin, source) pair's new calls, one committed batch per step. */
export function createConnectorUsageRollupFunction(
  inngest: Inngest,
  usage: ConnectorUsageService,
) {
  return inngest.createFunction(
    {
      id: 'connector-usage-rollup',
      retries: 4,
      concurrency: [
        {
          limit: 1,
          key: 'event.data.pluginId + "-" + event.data.sourceId',
        },
      ],
      triggers: [{ event: CONNECTOR_USAGE_DUE }],
    },
    async ({ event, step }) => {
      const parsed = connectorUsageDueSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'Connector usage requires a plugin, a source and a bound.',
          { cause: parsed.error },
        );
      const { orgId, workspaceId, pluginId, sourceId } = parsed.data;
      const unit = { orgId, workspaceId, pluginId, sourceId };
      const bound = new Date(parsed.data.bound);
      for (let index = 0; index < BATCHES_PER_ROLLUP; index += 1) {
        // eslint-disable-next-line no-await-in-loop -- each batch reads the cursor the one before it committed
        const result = await step.run(`count-${String(index)}`, () =>
          withDatabaseErrorTranslation(async () =>
            usage.commit(await usage.plan(unit, bound)),
          ),
        );
        if (result.kind !== 'counted' || result.drained) return result;
      }
      return { kind: 'counted', drained: false } as const;
    },
  );
}
