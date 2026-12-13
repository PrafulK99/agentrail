import type { DatabaseExecutor } from '@agentrail/db';

import type { StoredPayload } from '../../ports/payload-store.js';
import { callOf, type RecordedStep } from './capture.js';
import { insertCalls, insertPayloads } from './repository.js';

/** How long a payload is kept: the bucket expires its object after a year. */
export const PAYLOAD_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Records the calls an ingest call's steps made, and where their payloads
 * were put, inside the transaction that stores the steps, so a stored step
 * and its call row commit together. Steps that are no MCP request, WebMCP
 * tool run or CLI call make no row. Returns how many payloads were kept.
 */
export async function recordAgentToolCalls(
  tx: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly sourceId: string;
    readonly callId: string;
    readonly receivedAt: Date;
    /** False for a browser source's steps: its key is public. */
    readonly verified: boolean;
    readonly steps: readonly RecordedStep[];
    readonly payloads: readonly StoredPayload[];
  },
): Promise<number> {
  const rows = input.steps.flatMap((step) => {
    const row = callOf(step, input.verified);
    return row === null ? [] : [row];
  });
  if (rows.length === 0) return 0;
  const scope = { orgId: input.orgId, workspaceId: input.workspaceId };
  await insertCalls(tx, {
    ...scope,
    sourceId: input.sourceId,
    callId: input.callId,
    rows,
  });
  const expiresAt = new Date(input.receivedAt.getTime() + PAYLOAD_RETENTION_MS);
  return insertPayloads(tx, {
    ...scope,
    rows: input.payloads.map((payload) => ({ ...payload, expiresAt })),
  });
}
