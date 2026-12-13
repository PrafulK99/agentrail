import { sql, type RawBuilder } from '@agentrail/db';
import { MCP_DIAGNOSTIC_METHODS } from '@agentrail/capture-schema';

import type { WorkspaceScope } from '../../ports/raw-event-store.js';

/*
 * Whether a stored journey is MCP transport diagnostics alone, read from its
 * stored events at query time: what the journeys list and summary read until
 * `linked_journeys.diagnostic_only` is backfilled and
 * `JOURNEYS_DIAGNOSTIC_COLUMN` is on. A correlated scan of every member's
 * event, behind the summary's statement timeouts; it goes once the column is
 * read everywhere.
 */

/**
 * Classify every member, including records produced before diagnostic isolation.
 * IS NOT TRUE keeps missing HTTP metadata in ordinary activity. Both joins use
 * the existing scoped member/journey index and scoped event primary key.
 */
function diagnosticEvent(event: RawBuilder<unknown>) {
  return sql<boolean>`(${event} ->> 'surface' = 'mcp'
    and ${event} -> 'http' ->> 'status' = '405'
    and ${event} -> 'http' ->> 'method' in (${sql.join(MCP_DIAGNOSTIC_METHODS)}))`;
}

/** The predicate, of the `linked_journeys` row in the enclosing query. */
export function storedEventsDiagnosticOnly(scope: WorkspaceScope) {
  return sql<boolean>`(exists (
    select 1 from journey_events entry
    where entry.org_id = ${scope.orgId}
      and entry.workspace_id = ${scope.workspaceId}
      and entry.event_id = linked_journeys.entry_event_id
      and ${diagnosticEvent(sql.ref('entry.event'))}
  ) and not exists (
    select 1 from linked_journey_members member
    join journey_events event
      on event.org_id = member.org_id
      and event.workspace_id = member.workspace_id
      and event.event_id = member.event_id
    where member.org_id = ${scope.orgId}
      and member.workspace_id = ${scope.workspaceId}
      and event.org_id = ${scope.orgId}
      and event.workspace_id = ${scope.workspaceId}
      and member.journey_id = linked_journeys.id
      and ${diagnosticEvent(sql.ref('event.event'))} is not true
  ))`;
}
