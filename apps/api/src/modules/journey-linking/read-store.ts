import type { SettledHistoryReader } from '../../ports/settled-journey-reader.js';
import {
  JOURNEY_COUNT_CAP,
  JOURNEY_SURFACES,
  type NormalizedJourneyFilters,
} from '@agentrail/contracts';
import type {
  DatabaseExecutor,
  DatabaseRuntime,
  JourneySurface,
} from '@agentrail/db';

import {
  settledReadCutoff,
  type RawStoreReader,
  type SettledJourneyListRow,
} from '../../adapters/raw-store/index.js';
import { ConfigurationError } from '../../errors/configuration-error.js';
import {
  isHiddenJourney,
  type HiddenJourneyWindow,
} from '../../domain/hidden-journey-windows.js';
import type { NumberedPage } from '../../domain/page-number.js';
import {
  countWorkspaceJourneys,
  findAccessibleJourneys,
  findJourneyHoldingEvent,
  findJourneyMembers,
  findJourneyStepDetail,
  findWorkspaceJourney,
  findWorkspaceJourneyHeads,
  listWorkspaceJourneysPage,
  summarizeJourneySurfaces,
  summarizeWorkspaceJourneys,
} from './journeys-repository.js';

/** PostgreSQL owns the hot window. An optional settled reader owns older rows.
 * Read the cutoff with the hot rows and finish the transaction before reading history. */
interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

export type JourneyListRow = Awaited<
  ReturnType<typeof listWorkspaceJourneysPage>
>[number];
export type JourneyDetailRow = NonNullable<
  Awaited<ReturnType<typeof findWorkspaceJourney>>
>;

/** What the journeys list and summary read: the filters and the flag's source. */
export interface JourneyReadInput {
  readonly filters: NormalizedJourneyFilters;
  readonly diagnosticColumn: boolean;
  /** Billing's hidden spans of `first_received_at` (`readHiddenJourneyWindows`). */
  readonly hiddenWindows: (
    executor: DatabaseExecutor,
    orgId: string,
  ) => Promise<readonly HiddenJourneyWindow[]>;
}

export interface JourneySummaryRead {
  readonly totals: {
    readonly total: number;
    readonly agents: number;
    readonly allProven: number;
    readonly withInferred: number;
    readonly withAmbiguous: number;
  };
  readonly surfaces: readonly {
    readonly surface: JourneySurface;
    readonly journeys: number;
  }[];
  readonly recent: JourneyListRow[];
}

/** A journey's columns, for a reader that names journeys by id. */
export type JourneyHead = JourneyListRow & {
  readonly run_id: string;
  readonly actor_model: string | null;
};

export interface JourneyReadStore {
  /** Where this workspace's settled journeys split off; null when none do. */
  settledCutoff(
    executor: DatabaseExecutor,
    scope: WorkspaceScope,
  ): Promise<Date | null>;
  /** One numbered page of the journeys list and its total, up to the cap. */
  listPage(
    scope: WorkspaceScope,
    input: JourneyReadInput & {
      readonly page: number;
      readonly pageSize: number;
    },
  ): Promise<NumberedPage<JourneyListRow>>;
  /** The journeys summary's totals, surfaces and latest journeys. */
  summarize(
    executor: DatabaseExecutor,
    scope: WorkspaceScope,
    input: JourneyReadInput & { readonly recent: number },
  ): Promise<JourneySummaryRead>;
  /** The journey under this id, with what its detail page adds; none when hidden. */
  findJourney(
    executor: DatabaseExecutor,
    scope: WorkspaceScope,
    input: {
      readonly journeyId: string;
      readonly diagnosticColumn: boolean;
      readonly hiddenWindows: JourneyReadInput['hiddenWindows'];
    },
  ): Promise<JourneyDetailRow | undefined>;
  /** The journey that holds this event now. */
  findJourneyHoldingEvent(
    executor: DatabaseExecutor,
    scope: WorkspaceScope,
    eventId: string,
  ): Promise<{ readonly journey_id: string } | undefined>;
  /** The part of a journey's stored detail these steps touch. */
  findJourneyStepDetail(
    executor: DatabaseExecutor,
    scope: WorkspaceScope,
    input: {
      readonly journeyId: string;
      readonly runId: string;
      readonly eventIds: readonly string[];
    },
  ): Promise<unknown>;
  /** Of these events, the ones in this journey. */
  findJourneyMembers(
    executor: DatabaseExecutor,
    scope: WorkspaceScope,
    input: { readonly journeyId: string; readonly eventIds: readonly string[] },
  ): Promise<{ readonly event_id: string }[]>;
  /** Of these journey ids, the ones the workspace holds. */
  findAccessibleJourneys(
    executor: DatabaseExecutor,
    scope: WorkspaceScope,
    ids: readonly string[],
  ): Promise<{ readonly id: string }[]>;
  /** The journey holding each of these events, for those one holds. */
  findJourneysOfEvents(
    executor: DatabaseExecutor,
    scope: WorkspaceScope,
    eventIds: readonly string[],
  ): Promise<Map<string, string>>;
  /**
   * These journeys' columns, by id, for those the workspace holds, from the
   * store that holds each: what a reader that joined `linked_journeys` by
   * id reads now.
   */
  findJourneyHeads(
    executor: DatabaseExecutor,
    scope: WorkspaceScope,
    ids: readonly string[],
  ): Promise<JourneyHead[]>;
}

/** A settled row as the journeys pages' PostgreSQL rows have it. */
function listRowOf(row: SettledJourneyListRow): JourneyListRow {
  return {
    id: row.id,
    anchor_event_id: row.anchor_event_id,
    entry_event_id: row.entry_event_id,
    actor_kind: row.actor_kind,
    actor_name: row.actor_name,
    actor_basis: row.actor_basis,
    actor_signed_in: row.actor_signed_in,
    actor_harness: row.actor_harness,
    operator: row.operator,
    events: row.events,
    proven: row.proven,
    inferred: row.inferred,
    ambiguous: row.ambiguous,
    start_ms: row.start_ms,
    end_ms: row.end_ms,
    last_received_at: row.last_received_at,
    first_received_at: row.first_received_at,
    surfaces: row.surfaces,
    diagnostic: row.diagnostic,
  };
}

function detailRowOf(row: SettledJourneyListRow): JourneyDetailRow {
  return {
    ...listRowOf(row),
    anchor_basis: row.anchor_basis,
    run_id: row.run_id,
  };
}

/** The hot window's filters: every journey that last received at or after the split. */
function hotFilters(
  filters: NormalizedJourneyFilters,
  cutoff: Date,
): NormalizedJourneyFilters {
  const from =
    filters.from === null || new Date(filters.from) < cutoff
      ? cutoff.toISOString()
      : filters.from;
  return { ...filters, from };
}

/** Whether the filters ask only for journeys at or after the split: none settled. */
function onlyHot(filters: NormalizedJourneyFilters, cutoff: Date): boolean {
  return filters.from !== null && new Date(filters.from) >= cutoff;
}

const SURFACE_ORDER = new Map<string, number>(
  JOURNEY_SURFACES.map((surface, index) => [surface, index]),
);

/** The two stores' surface counts as one, ordered as PostgreSQL orders them. */
function mergeSurfaces(
  ...parts: readonly (readonly {
    readonly surface: JourneySurface;
    readonly journeys: number;
  }[])[]
) {
  const totals = new Map<JourneySurface, number>();
  for (const part of parts)
    for (const { surface, journeys } of part)
      totals.set(surface, (totals.get(surface) ?? 0) + journeys);
  return [...totals]
    .map(([surface, journeys]) => ({ surface, journeys }))
    .sort(
      (a, b) =>
        b.journeys - a.journeys ||
        (SURFACE_ORDER.get(a.surface) ?? 0) -
          (SURFACE_ORDER.get(b.surface) ?? 0),
    );
}

export function createJourneyReadStore(deps: {
  readonly database: DatabaseRuntime['db'];
  /** Optional reader for settled history. */
  readonly rawReader?: RawStoreReader | undefined;
}): JourneyReadStore {
  const { database: db } = deps;
  const settledReader: SettledHistoryReader | undefined =
    deps.rawReader?.openSettledReader?.();

  function settled(): SettledHistoryReader {
    if (settledReader === undefined)
      throw new ConfigurationError(
        'This workspace reads settled history but the process has no settled journey reader',
      );
    return settledReader;
  }

  // Reuse the raw reader's snapshot where it owns one. A pool reader must
  // release its transaction before asking settled storage for the rest.
  function snapshot<T>(
    executor: DatabaseExecutor,
    read: (tx: DatabaseExecutor) => Promise<T>,
  ): Promise<T> {
    if (executor.isTransaction) return read(executor);
    return executor
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(read);
  }

  async function listPage(
    scope: WorkspaceScope,
    input: JourneyReadInput & {
      readonly page: number;
      readonly pageSize: number;
    },
  ): Promise<NumberedPage<JourneyListRow>> {
    const offset = (input.page - 1) * input.pageSize;
    // The list counts only up to the cap and offers pages only up to it, so
    // no read walks past it: a page past the cap answers no rows and the
    // count, as any page past the last does.
    const limit =
      offset >= JOURNEY_COUNT_CAP
        ? 0
        : Math.min(input.pageSize, JOURNEY_COUNT_CAP - offset);
    const hot = await snapshot(db, async (tx) => {
      // In the snapshot: a prune committed after it deletes nothing it
      // reads, and only journeys before the split it reads.
      const cutoff = await settledReadCutoff(tx, scope);
      const read = {
        ...scope,
        diagnosticColumn: input.diagnosticColumn,
        hiddenWindows: await input.hiddenWindows(tx, scope.orgId),
        filters:
          cutoff === null ? input.filters : hotFilters(input.filters, cutoff),
      };
      const rows =
        limit === 0
          ? []
          : await listWorkspaceJourneysPage(tx, { ...read, offset, limit });
      const total = await countWorkspaceJourneys(tx, read);
      return { cutoff, rows, total, hiddenWindows: read.hiddenWindows };
    });
    const { cutoff } = hot;
    const page = { page: input.page, pageSize: input.pageSize };
    if (cutoff === null || onlyHot(input.filters, cutoff))
      return { rows: hot.rows, total: hot.total, ...page };
    const reader = settled();
    const wanted = limit - hot.rows.length;
    const [settledRows, settledTotal] = await Promise.all([
      wanted <= 0 || offset + limit <= hot.total
        ? Promise.resolve([])
        : reader.listSettledJourneys(scope, {
            filters: input.filters,
            before: cutoff,
            hidden: hot.hiddenWindows,
            offset: Math.max(0, offset - hot.total),
            limit: wanted,
          }),
      reader.countSettledJourneysMatching(scope, {
        filters: input.filters,
        before: cutoff,
        hidden: hot.hiddenWindows,
        cap: JOURNEY_COUNT_CAP + 1 - hot.total,
      }),
    ]);
    return {
      rows: [...hot.rows, ...settledRows.map(listRowOf)],
      total: hot.total + settledTotal,
      ...page,
    };
  }

  /** The summary's PostgreSQL part: every journey, or the hot window's. */
  async function hotSummary(
    executor: DatabaseExecutor,
    scope: WorkspaceScope,
    input: JourneyReadInput & { readonly recent: number },
    cutoff: Date | null,
  ) {
    const read = {
      ...scope,
      diagnosticColumn: input.diagnosticColumn,
      hiddenWindows: await input.hiddenWindows(executor, scope.orgId),
      filters:
        cutoff === null ? input.filters : hotFilters(input.filters, cutoff),
    };
    const counts = await summarizeWorkspaceJourneys(executor, read);
    const surfaces = await summarizeJourneySurfaces(executor, read);
    const recent = await listWorkspaceJourneysPage(executor, {
      ...read,
      limit: input.recent,
      offset: 0,
    });
    return {
      hiddenWindows: read.hiddenWindows,
      totals: {
        total: Number(counts.total),
        agents: Number(counts.agents),
        allProven: Number(counts.allProven),
        withInferred: Number(counts.withInferred),
        withAmbiguous: Number(counts.withAmbiguous),
      },
      surfaces: surfaces.map((row) => ({
        surface: row.surface,
        journeys: Number(row.journeys),
      })),
      recent,
    };
  }

  async function summarize(
    executor: DatabaseExecutor,
    scope: WorkspaceScope,
    input: JourneyReadInput & { readonly recent: number },
  ): Promise<JourneySummaryRead> {
    const hot = await snapshot(executor, async (tx) => {
      const cutoff = await settledReadCutoff(tx, scope);
      return { cutoff, ...(await hotSummary(tx, scope, input, cutoff)) };
    });
    const { cutoff, totals, surfaces, recent } = hot;
    if (cutoff === null || onlyHot(input.filters, cutoff))
      return { totals, surfaces, recent };
    const reader = settled();
    const range = {
      filters: input.filters,
      before: cutoff,
      hidden: hot.hiddenWindows,
    };
    const [settledTotals, settledSurfaces, settledRecent] = await Promise.all([
      reader.summarizeSettledJourneys(scope, range),
      reader.summarizeSettledJourneySurfaces(scope, range),
      recent.length >= input.recent
        ? Promise.resolve([])
        : reader.listSettledJourneys(scope, {
            ...range,
            offset: 0,
            limit: input.recent - recent.length,
          }),
    ]);
    return {
      totals: {
        total: totals.total + settledTotals.total,
        agents: totals.agents + settledTotals.agents,
        allProven: totals.allProven + settledTotals.allProven,
        withInferred: totals.withInferred + settledTotals.withInferred,
        withAmbiguous: totals.withAmbiguous + settledTotals.withAmbiguous,
      },
      surfaces: mergeSurfaces(surfaces, settledSurfaces),
      recent: [...recent, ...settledRecent.map(listRowOf)],
    };
  }

  async function findJourneyHeads(
    executor: DatabaseExecutor,
    scope: WorkspaceScope,
    ids: readonly string[],
  ): Promise<JourneyHead[]> {
    if (ids.length === 0) return [];
    const hot: JourneyHead[] = await findWorkspaceJourneyHeads(executor, {
      ...scope,
      // Settled rows carry the stored column; so do these.
      diagnosticColumn: true,
      ids,
    });
    const held = new Set(hot.map((row) => row.id));
    const rest = ids.filter((id) => !held.has(id));
    const cutoff =
      rest.length === 0 ? null : await settledReadCutoff(executor, scope);
    if (cutoff === null) return hot;
    const settledRows = await settled().findSettledJourneyHeads(scope, rest, {
      before: cutoff,
    });
    return [
      ...hot,
      ...settledRows.map((row) => ({
        ...listRowOf(row),
        run_id: row.run_id,
        actor_model: row.actor_model,
      })),
    ];
  }

  return {
    settledCutoff: settledReadCutoff,
    listPage,
    summarize,
    findJourneyHeads,

    async findJourney(executor, scope, input) {
      const { stored, cutoff, hiddenWindows } = await snapshot(
        executor,
        async (tx) => {
          const hiddenWindows = await input.hiddenWindows(tx, scope.orgId);
          const stored = await findWorkspaceJourney(tx, {
            ...scope,
            diagnosticColumn: input.diagnosticColumn,
            journeyId: input.journeyId,
          });
          const cutoff =
            stored === undefined ? await settledReadCutoff(tx, scope) : null;
          return { stored, cutoff, hiddenWindows };
        },
      );
      const visible = (row: JourneyDetailRow | undefined) =>
        row === undefined ||
        isHiddenJourney(row.first_received_at, hiddenWindows)
          ? undefined
          : row;
      if (stored !== undefined) return visible(stored);
      if (cutoff === null) return undefined;
      const [row] = await settled().findSettledJourneyHeads(
        scope,
        [input.journeyId],
        { before: cutoff },
      );
      return visible(row === undefined ? undefined : detailRowOf(row));
    },

    async findJourneyHoldingEvent(executor, scope, eventId) {
      const stored = await findJourneyHoldingEvent(executor, {
        ...scope,
        eventId,
      });
      if (stored !== undefined) return stored;
      const cutoff = await settledReadCutoff(executor, scope);
      if (cutoff === null) return undefined;
      const [owner] = await settled().findSettledEventOwners(scope, [eventId], {
        before: cutoff,
      });
      return owner === undefined ? undefined : { journey_id: owner.journey_id };
    },

    async findJourneyStepDetail(executor, scope, input) {
      const stored: unknown = await findJourneyStepDetail(executor, {
        ...scope,
        ...input,
      });
      if (stored !== undefined) return stored;
      const cutoff = await settledReadCutoff(executor, scope);
      if (cutoff === null) return undefined;
      return settled().findSettledJourneyStepDetail(scope, {
        ...input,
        before: cutoff,
      });
    },

    async findJourneyMembers(executor, scope, input) {
      const stored = await findJourneyMembers(executor, { ...scope, ...input });
      const held = new Set(stored.map((row) => row.event_id));
      const rest = input.eventIds.filter((id) => !held.has(id));
      const cutoff =
        rest.length === 0 ? null : await settledReadCutoff(executor, scope);
      if (cutoff === null) return stored;
      const owners = await settled().findSettledEventOwners(scope, rest, {
        before: cutoff,
      });
      return [
        ...stored,
        ...owners
          .filter((owner) => owner.journey_id === input.journeyId)
          .map((owner) => ({ event_id: owner.event_id })),
      ];
    },

    async findAccessibleJourneys(executor, scope, ids) {
      const stored = await findAccessibleJourneys(executor, { ...scope, ids });
      const held = new Set(stored.map((row) => row.id));
      const rest = ids.filter((id) => !held.has(id));
      const cutoff =
        rest.length === 0 ? null : await settledReadCutoff(executor, scope);
      if (cutoff === null) return stored;
      const heads = await settled().findSettledJourneyHeads(scope, rest, {
        before: cutoff,
      });
      return [...stored, ...heads.map((head) => ({ id: head.id }))];
    },

    async findJourneysOfEvents(executor, scope, eventIds) {
      const owners = new Map<string, string>();
      if (eventIds.length === 0) return owners;
      const stored = await executor
        .selectFrom('linked_journey_members')
        .select(['event_id', 'journey_id'])
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('event_id', 'in', eventIds)
        .execute();
      for (const row of stored) owners.set(row.event_id, row.journey_id);
      const rest = eventIds.filter((id) => !owners.has(id));
      const cutoff =
        rest.length === 0 ? null : await settledReadCutoff(executor, scope);
      if (cutoff === null) return owners;
      for (const owner of await settled().findSettledEventOwners(scope, rest, {
        before: cutoff,
      }))
        owners.set(owner.event_id, owner.journey_id);
      return owners;
    },
  };
}
