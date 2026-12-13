import type { DatabaseRuntime } from '@agentrail/db';
import { CLI_SESSION_PREFIX } from '@agentrail/capture-schema';

import { classifyClient, cliOf } from './classify.js';
import {
  deleteReclassifiedToolCalls,
  findStaleToolCalls,
  updateReclassifiedToolCalls,
  type ReclassifiedToolCallUpdate,
  type StaleToolCallRow,
} from './reclassify-repository.js';

/** Default rows read and updated per transaction. */
export const RECLASSIFY_PAGE_SIZE = 1_000;

export interface ReclassifyChunkOutcome {
  readonly classed: number;
  readonly deleted: number;
  readonly hasMore: boolean;
}

export interface AgentToolCallsReclassifyService {
  reclassifyChunk(options?: {
    readonly pageSize?: number;
    readonly maxPages?: number;
  }): Promise<ReclassifyChunkOutcome>;
}

async function reclassifyOnePage(
  db: DatabaseRuntime['db'],
  pageSize: number,
): Promise<{
  readonly read: number;
  readonly classed: number;
  readonly deleted: number;
}> {
  const rows = await findStaleToolCalls(db, pageSize);
  if (rows.length === 0) return { read: 0, classed: 0, deleted: 0 };

  const gone: StaleToolCallRow[] = [];
  const updates: ReclassifiedToolCallUpdate[] = [];
  for (const row of rows) {
    const isCliSdkRow =
      row.surface === 'cli' &&
      row.session_id?.startsWith(CLI_SESSION_PREFIX) === true;
    if (
      row.surface === 'cli' &&
      !isCliSdkRow &&
      cliOf(row.user_agent) === null
    ) {
      gone.push(row);
      continue;
    }
    const classified = classifyClient(
      row.client_name,
      row.user_agent,
      row.surface,
    );
    updates.push({
      org_id: row.org_id,
      workspace_id: row.workspace_id,
      event_id: row.event_id,
      clientClass: row.surface === 'cli' ? 'cli' : classified.clientClass,
      harness: isCliSdkRow
        ? (row.harness ?? classified.harness)
        : classified.harness,
    });
  }

  await db.transaction().execute(async (tx) => {
    await deleteReclassifiedToolCalls(tx, gone);
    await updateReclassifiedToolCalls(tx, updates);
  });

  return { read: rows.length, classed: updates.length, deleted: gone.length };
}

/**
 * Reclassifies stale `agent_tool_calls` rows (`classifier_version < CLASSIFIER_VERSION`)
 * in bounded transaction pages, suitable for both durable Inngest steps and the CLI.
 */
export function createAgentToolCallsReclassifyService(
  db: DatabaseRuntime['db'],
): AgentToolCallsReclassifyService {
  return {
    async reclassifyChunk(options) {
      const pageSize = options?.pageSize ?? RECLASSIFY_PAGE_SIZE;
      const maxPages = options?.maxPages ?? 1;
      let classed = 0;
      let deleted = 0;
      for (let page = 0; page < maxPages; page += 1) {
        // Sequential: each page updates or deletes its rows so the next read advances.
        // eslint-disable-next-line no-await-in-loop
        const result = await reclassifyOnePage(db, pageSize);
        classed += result.classed;
        deleted += result.deleted;
        if (result.read < pageSize) {
          return { classed, deleted, hasMore: false };
        }
      }
      return { classed, deleted, hasMore: true };
    },
  };
}

/** Drains every stale `agent_tool_calls` row to completion (used by the operator CLI). */
export async function reclassifyAllAgentToolCalls(
  db: DatabaseRuntime['db'],
  pageSize = RECLASSIFY_PAGE_SIZE,
): Promise<{ readonly classed: number; readonly deleted: number }> {
  const service = createAgentToolCallsReclassifyService(db);
  let classed = 0;
  let deleted = 0;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const chunk = await service.reclassifyChunk({ pageSize, maxPages: 1 });
    classed += chunk.classed;
    deleted += chunk.deleted;
    if (!chunk.hasMore) return { classed, deleted };
  }
}
