import {
  blobKey,
  BlobNotFoundError,
  storageProfileId,
} from '@agentrail/blob-storage';

import { InvariantViolationError } from '../../../errors/index.js';
import {
  RecordNotStoredError,
  type RecordStorage,
} from '../../simulation-judging/record-loading.js';
import { recordFromParts } from '../../simulation-judging/record-steps.js';
import type { JudgedRecord } from '../../simulation-judging/workflow-evaluation.js';
import { findAttempt, type AttemptScope } from './attempt-repository.js';

/**
 * An attempt's record in judging's record shape.
 * A run's loader finds its files through its execution and artifact rows; an
 * attempt has neither, so this reads the record's fixed names under the
 * row's `record_prefix` and hands them to judging's own second half,
 * `recordFromParts`, called and not copied. Fixed names, not a listing, so a
 * stray file under the prefix is never read.
 *
 * An attempt that stored no `stream.jsonl` (it failed before any upload) has
 * no record: `RecordNotStoredError`, as for a run, and the caller treats it
 * as an attempt with no record.
 */
export async function loadAttemptRecord(
  storage: RecordStorage,
  scope: AttemptScope,
  attemptId: string,
): Promise<JudgedRecord> {
  const row = await findAttempt(storage.database, scope, attemptId);
  if (row === undefined)
    throw new InvariantViolationError(
      `a record was asked for attempt ${attemptId}, which is not in its workspace`,
    );
  if (row.record_prefix === null)
    throw new RecordNotStoredError(
      'Reading the attempt record failed: the attempt never started',
    );
  const prefix = row.record_prefix;
  const profile = storageProfileId(storage.storageProfile);
  const textOf = async (name: string): Promise<string | null> => {
    try {
      const chunks: Uint8Array[] = [];
      for await (const chunk of await storage.store.read({
        storageProfileId: profile,
        blobKey: blobKey(`${prefix}${name}`),
      }))
        chunks.push(chunk);
      return Buffer.concat(chunks).toString('utf8');
    } catch (error) {
      if (error instanceof BlobNotFoundError) return null;
      throw error;
    }
  };
  const [stream, network, browserPages, browserCommands, address] =
    await Promise.all([
      textOf('stream.jsonl'),
      textOf('network.jsonl'),
      textOf('browser/pages.jsonl'),
      textOf('browser/cdp-commands.jsonl'),
      textOf('browser/address.txt'),
    ]);
  if (stream === null)
    throw new RecordNotStoredError(
      'Reading the attempt record failed: the attempt stored no stream',
    );
  const parts = row.record_parts as {
    readonly network?: { readonly state: string };
  } | null;
  return recordFromParts({
    // The discovery image's agent is Claude Code alone.
    agent: 'claude-code',
    startedAt: row.started_at,
    stream,
    network,
    // An attempt reads no state and has no repository.
    stateRead: null,
    files: null,
    filesBefore: null,
    simulatedUser: [],
    browserPages,
    browserCommands,
    networkComplete: parts?.network?.state !== 'incomplete',
    browserAddress: address?.trim() ?? null,
    codexSessions: [],
  });
}
