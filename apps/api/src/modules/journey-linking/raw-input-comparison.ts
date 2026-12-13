import { createHash } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import canonicalize from 'canonicalize';
import type { DatabaseExecutor } from '@agentrail/db';

import {
  RawStoreQueryError,
  RawStoreStickyError,
  RawStoreUnavailableError,
} from '../../ports/raw-clickhouse.js';
import {
  RawStoreIncompleteError,
  type RawCall,
  type RawCallBound,
  type RawCallCounts,
  type RawEventStore,
  type WorkspaceScope,
} from '../../ports/raw-event-store.js';
import { ConfigurationError } from '../../errors/configuration-error.js';
import { InvariantViolationError } from '../../errors/index.js';
import {
  findRawWatermarkGap,
  hasRawCallsOutsideSnapshot,
} from './repository.js';

const INPUT_ORDER = [
  'new_events',
  'reopened_journey_ids',
  'member_events',
  'witnesses',
  'framed_pages',
  'frame_batch_facts',
  'frames',
  'span_counts',
  'spans',
  'log_summaries',
  'coverage_counts',
] as const;

type InputPart = (typeof INPUT_ORDER)[number];
export type LinkingInputs = Partial<Record<InputPart, readonly unknown[]>>;

export type LinkingInputComparison =
  | { readonly outcome: 'compared' }
  | {
      readonly outcome: 'differed';
      readonly part: InputPart;
      readonly expected: number;
      readonly found: number;
      readonly missing: number;
      readonly extra: number;
    }
  | { readonly outcome: 'skipped'; readonly reason: string };

export interface ComparisonFailure {
  readonly error: Error;
  readonly level: 'warn' | 'error';
}

class RawWatermarkTimeoutError extends Error {
  override readonly name = 'RawWatermarkTimeoutError';
}

class RawWatermarkDeadLetteredError extends Error {
  override readonly name = 'RawWatermarkDeadLetteredError';
  constructor(readonly callId: string) {
    super('A call in the raw comparison window was dead-lettered.');
  }
}

const POLL_MS = 250;
const WATERMARK_WAIT_MS = 10_000;
const COMPLETENESS_RETRIES = 8;
const COUNT_FIELDS = [
  'accepted',
  'frame_batches',
  'span_records',
  'log_records',
] as const;

export async function verifyCallCounts(
  raw: RawEventStore,
  scope: WorkspaceScope,
  calls: readonly (RawCall & RawCallCounts)[],
): Promise<void> {
  for (let retry = 0; ; retry++) {
    // eslint-disable-next-line no-await-in-loop -- retry a short read after replication catches up
    const counts = await raw.callCounts(scope, calls);
    let short = false;
    for (const call of calls) {
      const found = counts.get(call.id);
      if (found === undefined)
        throw new RawStoreIncompleteError(
          'ClickHouse returned no counts for a requested call.',
        );
      for (const field of COUNT_FIELDS) {
        if (found[field] > call[field])
          throw new RawStoreIncompleteError(
            'ClickHouse returned more raw rows for a call than its ledger records.',
          );
        short ||= found[field] < call[field];
      }
    }
    if (!short) return;
    if (retry === COMPLETENESS_RETRIES)
      throw new RawStoreIncompleteError(
        'ClickHouse is still missing raw rows for a call marked stored.',
      );
    // eslint-disable-next-line no-await-in-loop -- independent of the production transaction
    await setTimeout(POLL_MS);
  }
}

async function waitForWatermark(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  from: Date,
  bound: RawCallBound,
) {
  const deadline = performance.now() + WATERMARK_WAIT_MS;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- each poll observes a fresh committed ledger
    const gap = await findRawWatermarkGap(db, scope, from, bound);
    if (gap === undefined) return;
    if (gap.dead_lettered) throw new RawWatermarkDeadLetteredError(gap.id);
    const remaining = deadline - performance.now();
    if (remaining <= 0)
      throw new RawWatermarkTimeoutError(
        'The raw ingest watermark did not reach the linking snapshot.',
      );
    // eslint-disable-next-line no-await-in-loop -- poll storage readiness on the prescribed interval
    await setTimeout(Math.min(POLL_MS, remaining));
  }
}

function fingerprint(rows: readonly unknown[]) {
  const hash = createHash('sha256').update('[');
  for (const [index, row] of rows.entries()) {
    if (index > 0) hash.update(',');
    hash.update(canonicalJson(row));
  }
  return hash.update(']').digest('hex');
}

function firstDifference(expected: LinkingInputs, found: LinkingInputs) {
  for (const part of INPUT_ORDER) {
    const left = expected[part] ?? [];
    const right = found[part] ?? [];
    if (fingerprint(left) === fingerprint(right)) continue;
    const remaining = new Map<string, number>();
    for (const item of left) {
      const key = createHash('sha256')
        .update(canonicalJson(item))
        .digest('hex');
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
    }
    let common = 0;
    for (const item of right) {
      const key = createHash('sha256')
        .update(canonicalJson(item))
        .digest('hex');
      const count = remaining.get(key) ?? 0;
      if (count === 0) continue;
      common++;
      remaining.set(key, count - 1);
    }
    return {
      outcome: 'differed',
      part,
      expected: left.length,
      found: right.length,
      missing: left.length - common,
      extra: right.length - common,
    } as const;
  }
  return { outcome: 'compared' } as const;
}

/**
 * RFC 8785 canonical JSON of a stored row (`canonicalize`), the text the
 * raw archive keeps for it, so one value hashes the same in both reads.
 */
function canonicalJson(value: unknown): string {
  const text = canonicalize(value);
  if (text === undefined)
    throw new InvariantViolationError(
      'A linking input has no JSON text to compare.',
    );
  return text;
}
/** The shadow read starts after the production read's transaction closes. */
export async function compareLinkingInputs(input: {
  readonly db: DatabaseExecutor;
  readonly scope: WorkspaceScope;
  readonly from: Date;
  readonly bound: RawCallBound;
  readonly pgSnapshot: string;
  readonly expected: LinkingInputs;
  readonly read: () => Promise<{ parts: LinkingInputs; finished: boolean }>;
}): Promise<{
  readonly comparison: LinkingInputComparison;
  readonly failure?: ComparisonFailure;
}> {
  try {
    await waitForWatermark(input.db, input.scope, input.from, input.bound);
    const shadow = await input.read();
    const comparison = firstDifference(input.expected, shadow.parts);
    if (
      comparison.outcome === 'differed' &&
      (await hasRawCallsOutsideSnapshot(
        input.db,
        input.scope,
        input.bound,
        input.pgSnapshot,
      ))
    )
      return { comparison: { outcome: 'skipped', reason: 'late_commit' } };
    if (!shadow.finished && comparison.outcome === 'compared')
      throw new RawStoreIncompleteError(
        'The ClickHouse comparison could not finish reading the linking inputs.',
      );
    return { comparison };
  } catch (error: unknown) {
    if (
      error instanceof RawWatermarkTimeoutError ||
      error instanceof RawStoreUnavailableError
    )
      return {
        comparison: { outcome: 'skipped', reason: error.name },
        failure: { error, level: 'warn' },
      };
    if (
      error instanceof RawWatermarkDeadLetteredError ||
      error instanceof RawStoreStickyError ||
      error instanceof RawStoreQueryError ||
      error instanceof RawStoreIncompleteError ||
      error instanceof ConfigurationError
    )
      return {
        comparison: {
          outcome: 'skipped',
          reason:
            error instanceof RawWatermarkDeadLetteredError
              ? 'dead_lettered'
              : error.name,
        },
        failure: { error, level: 'error' },
      };
    throw error;
  }
}
