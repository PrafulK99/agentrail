import {
  journeyAlertStopJourneysQuerySchema,
  journeyAlertStopReadQuerySchema,
  journeyAlertsReadQuerySchema,
  journeyFilterQuerySchema,
  journeyListQuerySchema,
  paginationQuerySchema,
} from '@agentrail/contracts';

import { NotFoundError } from '../../errors/index.js';
import {
  UNTRUSTED_NOTICE,
  countOf,
  error,
  field,
  nextPage,
  required,
  result,
  workspaceResolver,
  type AgentToolServices,
  type ToolHandler,
} from './tool-kit.js';

const DEFAULT_LIMIT = 50;

/** Drops absent values so contract schemas apply their own defaults. */
function defined(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  );
}

function joinChoices(
  input: Record<string, unknown>,
  key: string,
): string | undefined {
  const values = field<readonly string[]>(input, key);
  return values === undefined ? undefined : values.join(',');
}

function journeyFiltersOf(
  input: Record<string, unknown>,
): Record<string, unknown> {
  return defined({
    activity: field<string>(input, 'activity'),
    q: field<string>(input, 'q'),
    who: joinChoices(input, 'who'),
    identity: joinChoices(input, 'identity'),
    surface: joinChoices(input, 'surface'),
    evidence: joinChoices(input, 'evidence'),
    from: field<string>(input, 'from'),
    to: field<string>(input, 'to'),
    minSteps: field<number>(input, 'minSteps'),
    maxSteps: field<number>(input, 'maxSteps'),
    minDuration: field<number>(input, 'minDuration'),
  });
}

export function createJourneysAlertsToolHandlers(
  services: AgentToolServices,
): Readonly<Record<string, ToolHandler>> {
  const workspaceOf = workspaceResolver(services.context);
  const { journeys, journeyAlerts } = services;
  return {
    async journeys_list(context, input) {
      const workspaceId = await workspaceOf(context, input);
      const view = field<string>(input, 'view') ?? 'list';
      if (view === 'summary') {
        const query = journeyFilterQuerySchema.parse(journeyFiltersOf(input));
        const summary = await journeys.summary(context, workspaceId, query);
        return result(
          `${String(summary.total)} journeys (${String(summary.agents)} by agents). ${UNTRUSTED_NOTICE}`,
          summary,
          true,
        );
      }
      const query = journeyListQuerySchema.parse(
        defined({
          ...journeyFiltersOf(input),
          page: field<number>(input, 'page'),
          pageSize: field<number>(input, 'pageSize'),
        }),
      );
      const page = await journeys.list(context, workspaceId, query);
      return result(
        `${countOf(page.items, 'journey')} on page ${String(page.page)} of ${String(page.total)} total. ${UNTRUSTED_NOTICE}`,
        page,
        true,
      );
    },

    async journeys_get(context, input) {
      const workspaceId = await workspaceOf(context, input);
      const journeyId = required(input, 'journeyId');
      try {
        const inspection = await journeys.inspect(context, {
          workspaceId,
          journeyId,
        });
        if ('movedTo' in inspection) {
          return result(
            `Journey ${journeyId} was merged into ${inspection.movedTo}. ${UNTRUSTED_NOTICE}`,
            inspection,
            true,
          );
        }
        return result(
          `Journey ${inspection.journey.id} (${inspection.journey.actor.kind}, ${String(inspection.journey.steps)} steps). ${UNTRUSTED_NOTICE}`,
          inspection,
          true,
        );
      } catch (failure: unknown) {
        if (failure instanceof NotFoundError) return error(failure.message);
        throw failure;
      }
    },

    async journeys_get_steps(context, input) {
      const workspaceId = await workspaceOf(context, input);
      const journeyId = required(input, 'journeyId');
      const paging = paginationQuerySchema.parse(
        defined({
          cursor: field<string>(input, 'cursor'),
          limit: field<number>(input, 'limit') ?? DEFAULT_LIMIT,
        }),
      );
      try {
        const page = await journeys.steps(
          context,
          { workspaceId, journeyId },
          paging,
        );
        return result(
          `${countOf(page.items, 'step')}.${nextPage(page)} ${UNTRUSTED_NOTICE}`,
          page,
          true,
        );
      } catch (failure: unknown) {
        if (failure instanceof NotFoundError) return error(failure.message);
        throw failure;
      }
    },

    async alerts_list(context, input) {
      const workspaceId = await workspaceOf(context, input);
      const query = journeyAlertsReadQuerySchema.parse(
        defined({
          period: field<string>(input, 'period'),
          view: 'table',
          tab: field<string>(input, 'tab'),
          kind: field<string>(input, 'kind'),
          q: field<string>(input, 'q'),
        }),
      );
      const alerts = await journeyAlerts.read(context, workspaceId, query);
      const count =
        'alerts' in alerts
          ? alerts.alerts.length
          : alerts.jobs.length + alerts.outside.length;
      return result(
        `${String(count)} ${count === 1 ? 'alert' : 'alerts'} (${alerts.period}). ${UNTRUSTED_NOTICE}`,
        alerts,
        true,
      );
    },

    async alerts_get_stop(context, input) {
      const workspaceId = await workspaceOf(context, input);
      const stopId = required(input, 'stopId');
      const query = journeyAlertStopReadQuerySchema.parse(
        defined({
          period: field<string>(input, 'period'),
          view: 'table',
        }),
      );
      try {
        const stop = await journeyAlerts.stop(
          context,
          { workspaceId, stopId },
          query,
        );
        return result(
          `Stop ${stop.stopId}: ${String(stop.stopped)} stopped (${query.period}). ${UNTRUSTED_NOTICE}`,
          stop,
          true,
        );
      } catch (failure: unknown) {
        if (failure instanceof NotFoundError) return error(failure.message);
        throw failure;
      }
    },

    async alerts_list_stop_journeys(context, input) {
      const workspaceId = await workspaceOf(context, input);
      const stopId = required(input, 'stopId');
      const query = journeyAlertStopJourneysQuerySchema.parse(
        defined({
          period: field<string>(input, 'period'),
          cursor: field<string>(input, 'cursor'),
          limit: field<number>(input, 'limit') ?? DEFAULT_LIMIT,
        }),
      );
      try {
        const page = await journeyAlerts.stopJourneys(
          context,
          { workspaceId, stopId },
          query,
        );
        return result(
          `${countOf(page.items, 'journey')}.${nextPage(page)} ${UNTRUSTED_NOTICE}`,
          page,
          true,
        );
      } catch (failure: unknown) {
        if (failure instanceof NotFoundError) return error(failure.message);
        throw failure;
      }
    },
  };
}
