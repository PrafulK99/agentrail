import type { AgentToolSurface } from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { sql } from '@agentrail/db';

import { CLASSIFIER_VERSION } from './classify.js';

export interface StaleToolCallRow {
  readonly org_id: string;
  readonly workspace_id: string;
  readonly event_id: string;
  readonly surface: AgentToolSurface;
  readonly client_name: string | null;
  readonly user_agent: string | null;
  readonly session_id: string | null;
  readonly harness: string | null;
}

export interface ReclassifiedToolCallUpdate {
  readonly org_id: string;
  readonly workspace_id: string;
  readonly event_id: string;
  readonly clientClass: string;
  readonly harness: string | null;
}

/** A page's rows as the arrays an `unnest` over their keys takes. */
function keysOf(
  rows: readonly Pick<
    StaleToolCallRow,
    'org_id' | 'workspace_id' | 'event_id'
  >[],
) {
  return sql`${rows.map((row) => row.org_id)}::uuid[],
    ${rows.map((row) => row.workspace_id)}::uuid[],
    ${rows.map((row) => row.event_id)}::text[]`;
}

/**
 * Reads a bounded page of `agent_tool_calls` classified by an older version,
 * across workspaces.
 * Every row returned is updated to `CLASSIFIER_VERSION` or deleted in the same
 * chunk, so subsequent reads always advance.
 */
export async function findStaleToolCalls(
  executor: DatabaseExecutor,
  limit: number,
): Promise<StaleToolCallRow[]> {
  const { rows } = await sql<StaleToolCallRow>`
    select org_id, workspace_id, event_id, surface, client_name, user_agent, session_id, harness
    from agent_tool_calls
    where classifier_version < ${CLASSIFIER_VERSION}
    order by org_id, workspace_id, event_id
    limit ${limit}
  `.execute(executor);
  return rows;
}

/**
 * Deletes rows that are no call any more, and the payload row each holds:
 * ingest keeps no payload of a step that makes no call, and the object
 * expires with the rest.
 */
export async function deleteReclassifiedToolCalls(
  tx: DatabaseExecutor,
  rows: readonly Pick<
    StaleToolCallRow,
    'org_id' | 'workspace_id' | 'event_id'
  >[],
): Promise<void> {
  if (rows.length === 0) return;
  for (const table of ['agent_tool_payloads', 'agent_tool_calls'] as const)
    // The payload rows first: they hold their call by key.
    // eslint-disable-next-line no-await-in-loop
    await sql`
      delete from ${sql.table(table)} t
      using unnest(${keysOf(rows)}) as u(org_id, workspace_id, event_id)
      where t.org_id = u.org_id
        and t.workspace_id = u.workspace_id
        and t.event_id = u.event_id
    `.execute(tx);
}

/** Updates a page of kept rows to their new class/harness and `CLASSIFIER_VERSION`. */
export async function updateReclassifiedToolCalls(
  tx: DatabaseExecutor,
  updates: readonly ReclassifiedToolCallUpdate[],
): Promise<void> {
  if (updates.length === 0) return;
  await sql`
    update agent_tool_calls c
    set client_class = u.client_class::agent_tool_client_class,
      harness = u.harness,
      classifier_version = ${CLASSIFIER_VERSION}
    from unnest(
      ${keysOf(updates)},
      ${updates.map((row) => row.clientClass)}::text[],
      ${updates.map((row) => row.harness)}::text[]
    ) as u(org_id, workspace_id, event_id, client_class, harness)
    where c.org_id = u.org_id
      and c.workspace_id = u.workspace_id
      and c.event_id = u.event_id
  `.execute(tx);
}
