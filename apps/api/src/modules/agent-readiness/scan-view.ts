import { gradeOf } from '@agentrail/agent-readiness';
import type { AgentReadinessScanView } from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';

import {
  findScan,
  findScanSurfaces,
  type ScanReadRow,
} from './scan-repository.js';

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

type Surface = Awaited<ReturnType<typeof findScanSurfaces>>[number];

function viewOf(
  row: ScanReadRow,
  surfaces: readonly Surface[],
): AgentReadinessScanView {
  return {
    id: row.id,
    state: row.state,
    ending: row.ending,
    endingCause: row.ending_cause,
    trigger: row.trigger,
    score: row.score === null ? null : Number(row.score),
    grade: row.score === null ? null : gradeOf(Number(row.score)),
    coverage: row.coverage,
    surfaces: surfaces
      .filter((surface) => surface.scan_id === row.id)
      .map((surface) => ({
        id: surface.surface_id,
        kind: surface.kind,
        url: surface.url,
      })),
    createdAt: row.created_at.toISOString(),
    claimedAt: row.claimed_at?.toISOString() ?? null,
    endedAt: row.ended_at?.toISOString() ?? null,
  };
}

/**
 * Scans as a member reads them, with the URLs each was given: one query for
 * the scans' surfaces however many scans there are.
 */
export async function scanViews(
  executor: DatabaseExecutor,
  scope: Scope,
  rows: readonly ScanReadRow[],
): Promise<AgentReadinessScanView[]> {
  const surfaces = await findScanSurfaces(executor, {
    ...scope,
    scanIds: rows.map((row) => row.id),
  });
  return rows.map((row) => viewOf(row, surfaces));
}

/** One scan's row as a member reads it. */
export async function scanViewOf(
  executor: DatabaseExecutor,
  scope: Scope,
  row: ScanReadRow,
): Promise<AgentReadinessScanView> {
  return viewOf(
    row,
    await findScanSurfaces(executor, { ...scope, scanIds: [row.id] }),
  );
}

/** One undeleted scan as a member reads it, or nothing. */
export async function scanView(
  executor: DatabaseExecutor,
  scan: Scope & { readonly scanId: string },
): Promise<AgentReadinessScanView | undefined> {
  const row = await findScan(executor, scan);
  if (!row) return undefined;
  return scanViewOf(executor, scan, row);
}
