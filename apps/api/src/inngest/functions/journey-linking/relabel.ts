import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  JOURNEY_LINKING_RELABEL,
  JOURNEY_LINKING_RELABEL_ALL,
  RELABELLED,
  journeyLinkingRelabelAllSchema,
  journeyLinkingRelabelSchema,
  type JourneyLinkingRelabel,
  type JourneyRelabelService,
  type RelabelCursor,
  type WorkspaceScope,
} from '../../../modules/journey-linking/index.js';
import { EventContractError } from '../../event-contract-error.js';

function stripInngestMetadata(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || !('_inngest' in raw)) {
    return raw;
  }
  return Object.fromEntries(
    Object.entries(raw).filter(([key]) => key !== '_inngest'),
  );
}

function parseEventData<T>(
  eventName: string,
  schema: {
    safeParse(
      input: unknown,
    ): { success: true; data: T } | { success: false; error: unknown };
  },
  raw: unknown,
): T {
  const parsed = schema.safeParse(stripInngestMetadata(raw));
  if (!parsed.success) {
    throw new EventContractError(`${eventName} payload did not match schema`, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

/** Default pages processed per Inngest step (5 × 200 = up to 1,000 journeys). */
const DEFAULT_PAGES_PER_STEP = 5;
/** Default rest between steps to bound Postgres/ClickHouse load. */
const DEFAULT_THROTTLE_MS = 500;
/** Max steps per single Inngest run before chaining a continuation event. */
const DEFAULT_MAX_CHUNKS_PER_RUN = 100;
/** Workspaces paged and queued per step in the fan-out job. */
const WORKSPACES_PER_PAGE = 500;

/**
 * Durably relabels one workspace's stored journeys (both PostgreSQL and
 * ClickHouse settled rows) in bounded pages, chaining a continuation event
 * with the latest cursor when `maxChunksPerRun` is reached.
 */
export function createJourneyLinkingRelabelFunction(
  inngest: Inngest,
  relabel: JourneyRelabelService,
  options?: { readonly maxChunksPerRun?: number },
) {
  const maxChunksPerRun =
    options?.maxChunksPerRun ?? DEFAULT_MAX_CHUNKS_PER_RUN;
  return inngest.createFunction(
    {
      id: 'journey-linking-relabel',
      retries: 4,
      concurrency: { limit: 1, key: 'event.data.workspaceId' },
      triggers: [{ event: JOURNEY_LINKING_RELABEL }],
    },
    async ({ event, step }) => {
      const data = parseEventData(
        JOURNEY_LINKING_RELABEL,
        journeyLinkingRelabelSchema,
        event.data,
      );
      const scope: WorkspaceScope = {
        orgId: data.orgId,
        workspaceId: data.workspaceId,
      };
      const dryRun = data.dryRun ?? false;
      const pagesPerStep = data.pagesPerStep ?? DEFAULT_PAGES_PER_STEP;
      const throttleMs = data.throttleMs ?? DEFAULT_THROTTLE_MS;

      let cursor: RelabelCursor = data.cursor ?? { phase: 'pg', after: null };
      let journeys = 0;
      let changed = 0;
      let written = 0;
      let relinked = 0;
      const byLabel = Object.fromEntries(
        RELABELLED.map((label) => [label, 0]),
      ) as Record<(typeof RELABELLED)[number], number>;

      for (let chunk = 0; chunk < maxChunksPerRun; chunk += 1) {
        const currentCursor = cursor;
        // Sequential: each chunk resumes from the cursor the previous one returned.
        // eslint-disable-next-line no-await-in-loop
        const outcome = await step.run(`relabel-chunk-${String(chunk)}`, () =>
          withDatabaseErrorTranslation(() =>
            relabel.relabelChunk(scope, {
              dryRun,
              cursor: currentCursor,
              maxPages: pagesPerStep,
            }),
          ),
        );
        journeys += outcome.journeys;
        changed += outcome.changed;
        written += outcome.written;
        relinked += outcome.relinked;
        for (const label of RELABELLED) {
          byLabel[label] += outcome.byLabel[label];
        }
        if (outcome.nextCursor === null) {
          return {
            status: 'done' as const,
            dryRun,
            journeys,
            changed,
            written,
            relinked,
            byLabel,
          };
        }
        cursor = outcome.nextCursor;
        if (throttleMs > 0) {
          // eslint-disable-next-line no-await-in-loop
          await step.sleep(`throttle-${String(chunk)}`, throttleMs);
        }
        if (chunk + 1 >= maxChunksPerRun) {
          const nextPayload: JourneyLinkingRelabel = {
            ...data,
            cursor,
          };
          // eslint-disable-next-line no-await-in-loop
          await step.sendEvent('continue-relabel', {
            name: JOURNEY_LINKING_RELABEL,
            data: nextPayload,
          });
          return {
            status: 'continued' as const,
            dryRun,
            journeys,
            changed,
            written,
            relinked,
            byLabel,
          };
        }
      }

      return {
        status: 'done' as const,
        dryRun,
        journeys,
        changed,
        written,
        relinked,
        byLabel,
      };
    },
  );
}

/**
 * Fans out one `journey-linking/relabel.requested` event per workspace holding
 * stored journeys (PostgreSQL or ClickHouse settled).
 */
export function createJourneyLinkingRelabelAllFunction(
  inngest: Inngest,
  relabel: JourneyRelabelService,
  pageSize = WORKSPACES_PER_PAGE,
) {
  return inngest.createFunction(
    {
      id: 'journey-linking-relabel-all',
      retries: 4,
      concurrency: 1,
      triggers: [{ event: JOURNEY_LINKING_RELABEL_ALL }],
    },
    async ({ event, step }) => {
      const data = parseEventData(
        JOURNEY_LINKING_RELABEL_ALL,
        journeyLinkingRelabelAllSchema,
        event.data,
      );
      let after: WorkspaceScope | null = null;
      let workspacesQueued = 0;
      for (let pageIndex = 0; ; pageIndex += 1) {
        const cursor: WorkspaceScope | null = after;
        // Sequential: keyset pagination over (orgId, workspaceId).
        // eslint-disable-next-line no-await-in-loop
        const scopes: WorkspaceScope[] = await step.run(
          `list-relabel-workspaces-${String(pageIndex)}`,
          () =>
            withDatabaseErrorTranslation(() =>
              relabel.listWorkspacesWithJourneys({
                after: cursor,
                limit: pageSize,
              }),
            ),
        );
        if (scopes.length > 0) {
          // eslint-disable-next-line no-await-in-loop
          await step.sendEvent(
            `queue-relabel-${String(pageIndex)}`,
            scopes.map((scope) => {
              const payload: JourneyLinkingRelabel = {
                schemaVersion: 1,
                orgId: scope.orgId,
                workspaceId: scope.workspaceId,
                ...(data.dryRun !== undefined ? { dryRun: data.dryRun } : {}),
                ...(data.pagesPerStep !== undefined
                  ? { pagesPerStep: data.pagesPerStep }
                  : {}),
                ...(data.throttleMs !== undefined
                  ? { throttleMs: data.throttleMs }
                  : {}),
              };
              return {
                name: JOURNEY_LINKING_RELABEL,
                data: payload,
              };
            }),
          );
        }
        workspacesQueued += scopes.length;
        const last = scopes.at(-1);
        if (scopes.length < pageSize || last === undefined) break;
        after = last;
      }
      return { workspacesQueued };
    },
  );
}
