import type { DatabaseRuntime } from '@agentrail/db';
import {
  linkageEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';

import { rawStoreFor } from '../../adapters/raw-store/index.js';
import { InconsistentLinkageError } from './output.js';
import {
  addMember,
  noMemberFacts,
  rawFactsOf,
  type MemberFacts,
} from './raw-facts.js';
import {
  countJourneysWithoutRawFacts,
  findJourneysWithoutRawFacts,
  writeRawFacts,
  type RawFactsRow,
} from './raw-facts-repository.js';
import { READ_PAGE } from './repository.js';
import type { WorkspaceScope } from './service.js';

/**
 * The raw facts (`raw-facts.ts`) of journeys stored before the linker kept
 * them, read from their stored events by the rule the linker writes them
 * with, and written where the run that stored each is still the one that
 * did: a journey a run relinked since carries that run's own. A page at a
 * time, each read and written on its own, so it never holds a transaction
 * open while it reads, and can run again: a second run finds nothing left.
 */

/* Sequential throughout: an operator's command, one page after another, so
   it never holds more than one page or races its own writes. */
/* eslint-disable no-await-in-loop */

/** Journeys one page reads and writes. */
const PAGE = 100;

export interface WorkspaceRawFacts {
  /** Journeys read with no facts. */
  readonly journeys: number;
  /** Of those, how many were written. */
  readonly written: number;
  /** Read, and relinked by a run (with its own facts) before they were written. */
  readonly relinked: number;
  /** Journeys of the workspace still without facts once it was done. */
  readonly left: number;
}

/** Each journey's facts, from every one of its members' stored events. */
async function membersFactsOf(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  journeyIds: readonly string[],
): Promise<Map<string, MemberFacts>> {
  const facts = new Map(journeyIds.map((id) => [id, noMemberFacts()]));
  const store = rawStoreFor('postgres', db);
  for (let after: string | null = null; ;) {
    const page = await store.memberEvents(scope, {
      journeyIds,
      after,
      limit: READ_PAGE,
    });
    for (const row of page) {
      const held = facts.get(row.journey_id);
      if (held === undefined)
        throw new InconsistentLinkageError(
          'A member read belongs to no journey asked for.',
        );
      addMember(held, linkageEventSchema.parse(row.event));
    }
    const last = page.at(-1);
    if (page.length < READ_PAGE || last === undefined) return facts;
    after = last.event_id;
  }
}

export async function backfillWorkspaceRawFacts(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
): Promise<WorkspaceRawFacts> {
  let journeys = 0;
  let written = 0;
  for (let after: string | null = null; ;) {
    const page = await findJourneysWithoutRawFacts(db, {
      ...scope,
      after,
      limit: PAGE,
    });
    const last = page.at(-1);
    if (last === undefined) break;
    const members = await membersFactsOf(
      db,
      scope,
      page.map((row) => row.id),
    );
    const entries = new Map<string, LinkageEvent>(
      (
        await rawStoreFor('postgres', db).eventsByIds(scope, [
          ...new Set(page.map((row) => row.entry_event_id)),
        ])
      ).map((row) => [row.event_id, linkageEventSchema.parse(row.event)]),
    );
    const rows: RawFactsRow[] = [];
    for (const row of page) {
      const entry = entries.get(row.entry_event_id);
      const held = members.get(row.id);
      if (entry === undefined || held === undefined)
        throw new InconsistentLinkageError(
          `A stored journey begins with an event the workspace does not hold: ${row.id}.`,
        );
      const facts = rawFactsOf(entry, held);
      // A journey a run replaced between the two reads, with no member left
      // under its id: the run that replaced it wrote its own facts.
      if (facts === null) continue;
      rows.push({ id: row.id, runId: row.run_id, ...facts });
    }
    journeys += page.length;
    written += await writeRawFacts(db, scope, rows);
    if (page.length < PAGE) break;
    after = last.id;
  }
  return {
    journeys,
    written,
    relinked: journeys - written,
    left: await countJourneysWithoutRawFacts(db, scope),
  };
}
