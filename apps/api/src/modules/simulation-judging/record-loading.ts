import { jsonLines } from '@agentrail/contracts/json-lines';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import {
  blobKey,
  storageProfileId,
  type BlobStore,
} from '@agentrail/blob-storage';
import type { DatabaseRuntime } from '@agentrail/db';
import { extract } from 'tar-stream';

import { InvariantViolationError } from '../../errors/index.js';
import {
  readWorkflowContent,
  type WorkflowContent,
} from '@agentrail/contracts';

import {
  findAttemptRecord,
  findRunToJudge,
  findWorkflowContent,
} from './judging-repository.js';
import {
  BINARY_PATCH,
  DIFF_HEADER,
  NEW_PATH,
  NULL_PATH,
  OLD_PATH,
  linesOf,
  sidePath,
} from '../simulations/patch-parsing.js';
import { CODEX_ROLLOUT } from '../simulations/run-read-service.js';
import { storedPartsSchema } from '../simulations/record-parts.js';
import { recordFromParts, type RecordParts } from './record-steps.js';
import type { JudgedRecord } from './workflow-evaluation.js';

/**
 * `loadRecord`: a run's current attempt, read from storage
 * into the plain record evaluation reads, so the gates can copy and alter it.
 * The repository's files at the end, from the workspace archive, are those
 * the agent's diff touched and those the run's workflow version checks, so a
 * check on a file the agent left unchanged still reads it. Before the agent,
 * only the touched files, by reversing the diff's hunks on them.
 *
 * Unverified until captured records of the new runtime exist.
 */

export interface RecordStorage {
  readonly database: DatabaseRuntime['db'];
  readonly store: BlobStore;
  readonly storageProfile: string;
}

/** The attempt stored no stream, so there is no record to read. */
export class RecordNotStoredError extends Error {
  override readonly name = 'RecordNotStoredError';
}

export async function loadRecord(
  storage: RecordStorage,
  scope: { readonly orgId: string; readonly workspaceId: string },
  runId: string,
): Promise<JudgedRecord> {
  return recordFromParts(await readRecordParts(storage, scope, runId));
}

/** A final empty element distinguishes a malformed line from an interrupted final write. */
export async function readLines(
  body: AsyncIterable<Uint8Array>,
): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of jsonLines(body, { trailingEmpty: true }))
    lines.push(line);
  return lines;
}

/** The attempt's parts, as stored; judging reads the stream from them too. */
export async function readRecordParts(
  storage: RecordStorage,
  scope: { readonly orgId: string; readonly workspaceId: string },
  runId: string,
  passExecutionId?: string,
): Promise<RecordParts> {
  const runScope = { ...scope, runId };
  const run = await findRunToJudge(storage.database, runScope);
  const executionId = passExecutionId ?? run?.current_execution_id;
  if (run === undefined || executionId == null) {
    throw new InvariantViolationError(
      `a record was asked for run ${runId}, which has no attempt in its workspace`,
    );
  }
  const { execution, artifacts, agentStartedAt } = await findAttemptRecord(
    storage.database,
    {
      ...runScope,
      executionId,
    },
  );
  const keyOf = (kind: (typeof artifacts)[number]['kind']) =>
    artifacts.find((one) => one.kind === kind)?.storage_key;
  const profile = storageProfileId(storage.storageProfile);
  const bodyOf = async (key: string) =>
    storage.store.read({ storageProfileId: profile, blobKey: blobKey(key) });
  const read = async (key: string) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of await bodyOf(key)) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  };
  const linesOfPart = async (key: string) => readLines(await bodyOf(key));
  // A part the attempt didn't store is null: evaluation reads it as unavailable.
  const textOf = async (key: string | undefined) =>
    key === undefined ? null : read(key);
  const jsonLinesOf = async (key: string | undefined) =>
    key === undefined ? null : linesOfPart(key);
  // The diff holds every file the agent left in the folder, so it has no
  // ceiling on its size: it is read a line at a time, never as one string.
  const changesOf = async (key: string | undefined) =>
    key === undefined ? null : changedFiles(await bodyOf(key));

  const streamKey = keyOf('stream');
  if (streamKey === undefined) {
    throw new RecordNotStoredError(
      'Reading the run record failed: the attempt stored no stream',
    );
  }
  const versionId = run.workflow_version_id;
  const browserKey = (file: string) =>
    artifacts.find(
      (one) =>
        one.kind === 'browser' && one.storage_key.endsWith(`/browser/${file}`),
    )?.storage_key;
  const pagesKey = browserKey('pages.jsonl');
  const commandsKey = browserKey('cdp-commands.jsonl');
  // The runner records this address after the browser stops.
  const addressKey = browserKey('address.txt');
  const [
    stream,
    network,
    stateRead,
    changes,
    content,
    browserPages,
    browserCommands,
    browserAddress,
  ] = await Promise.all([
    linesOfPart(streamKey),
    jsonLinesOf(keyOf('network')),
    textOf(keyOf('state_read')),
    changesOf(keyOf('diff')),
    versionId === null
      ? null
      : findWorkflowContent(storage.database, { ...scope, versionId }).then(
          readWorkflowContent,
        ),
    jsonLinesOf(pagesKey),
    jsonLinesOf(commandsKey),
    textOf(addressKey),
  ]);
  const workspaceKey = keyOf('workspace');
  const files =
    workspaceKey === undefined
      ? null
      : await filesAtEnd(
          await bodyOf(workspaceKey),
          new Set([
            ...(changes ?? []).map((one) => one.path),
            ...(content === null ? [] : checkedFiles(content)),
          ]),
        );

  const stored = storedPartsSchema.parse(execution.record_parts);
  return {
    agent: run.agent_name,
    // A state read counts items made after the agent started, never one a
    // seed made. A run that stopped before its agent started has no such
    // moment, and the runner reads the state only after an agent that ran, so
    // the attempt start is never what a state read is compared with.
    startedAt: agentStartedAt ?? execution.started_at,
    stream,
    network,
    stateRead,
    files,
    filesBefore:
      changes === null || files === null
        ? null
        : new Map(
            changes.map((change) => [change.path, before(change, files)]),
          ),
    simulatedUser: await Promise.all(
      artifacts
        .filter((one) => one.kind === 'simulated_user')
        .map((one) => read(one.storage_key)),
    ),
    browserPages,
    browserCommands,
    browserAddress: browserAddress === null ? null : browserAddress.trim(),
    codexSessions: await Promise.all(
      codexSessionKeys(artifacts, run.agent_name).map(linesOfPart),
    ),
    networkComplete: stored.network.state !== 'incomplete',
    streamComplete: stored.stream.state !== 'incomplete',
  };
}

/**
 * Codex's session files, where alone it logs what its web calls returned;
 * none for another agent.
 */
function codexSessionKeys(
  artifacts: readonly { readonly kind: string; readonly storage_key: string }[],
  agent: string,
): string[] {
  if (agent !== 'codex') return [];
  return artifacts
    .filter(
      (one) => one.kind === 'session' && CODEX_ROLLOUT.test(one.storage_key),
    )
    .map((one) => one.storage_key);
}

/** The files a version's steps and signals check. */
function checkedFiles(content: WorkflowContent): string[] {
  return [
    ...content.steps.flatMap((step) =>
      step.alternatives.flatMap((alternative) =>
        alternative.match.kind === 'repo' ? [alternative.match.file] : [],
      ),
    ),
    ...content.results.flatMap((result) =>
      result.signals.flatMap((signal) =>
        signal.kind === 'repo' ? [signal.file] : [],
      ),
    ),
  ];
}

/** The archive's content of the given paths, by path. */
async function filesAtEnd(
  body: AsyncIterable<Uint8Array>,
  paths: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const parser = extract();
  parser.on('entry', (header, entry, next) => {
    const path = header.name.replace(/^\.\//, '');
    if (header.type !== 'file' || !paths.has(path)) {
      entry.resume();
      entry.on('end', next);
      return;
    }
    const chunks: Buffer[] = [];
    entry.on('data', (chunk: Buffer) => chunks.push(chunk));
    entry.on('end', () => {
      files.set(path, Buffer.concat(chunks).toString('utf8'));
      next();
    });
  });
  await pipeline(Readable.from(body), parser);
  return files;
}

interface Hunk {
  readonly afterStart: number;
  afterLines: number;
  readonly beforeLines: string[];
}

interface FileChange {
  readonly path: string;
  readonly created: boolean;
  readonly deleted: boolean;
  readonly hunks: readonly Hunk[];
}

/**
 * The files a `git diff` touches, each with its hunks, read from the stored
 * patch a line at a time. A file's `---`/`+++` lines come before its first
 * hunk, and a binary file has none, so it is not listed. Lines are held whole
 * only where they are read: a file's header lines, and the removed and
 * unchanged lines of a file that existed before the agent, which `before`
 * puts back. An added line is only counted, and a created file's hunks are
 * never read -- it was nothing before -- so no line the agent wrote costs
 * more than its first characters here, however long it is.
 */
export async function changedFiles(
  body: AsyncIterable<Uint8Array>,
): Promise<FileChange[]> {
  const changes = new Map<string, FileChange>();
  // A type change deletes the old file and then adds the new one at the same path.
  const finish = () => {
    const change = file?.finish();
    if (change && !changes.has(change.path)) changes.set(change.path, change);
  };
  let file: FileBeingRead | undefined;
  for await (const raw of linesOf(
    body,
    (first) => file?.readsWholeLines(first) ?? false,
  )) {
    const line = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
    if (line.startsWith(DIFF_HEADER)) {
      finish();
      file = new FileBeingRead();
    } else {
      file?.add(line);
    }
  }
  finish();
  return [...changes.values()];
}

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/** One file's part of the patch, from its `diff --git` line to the next. */
class FileBeingRead {
  private from: string | undefined;
  private to: string | undefined;
  /** Set at the first hunk, or at a binary file's bytes. */
  private headed = false;
  private readonly hunks: Hunk[] = [];
  private current: Hunk | undefined;
  private lastWasBefore = false;

  /**
   * Header lines are read whole, and a kept file's removed and unchanged
   * lines, which `before` puts back. An added line is only counted, so it is
   * held as far as its first characters; a binary file's bytes and a created
   * file's lines are not read at all.
   */
  readsWholeLines(first: string): boolean {
    return !this.headed || (this.keepsHunks() && first !== '+');
  }

  add(line: string): void {
    if (!this.headed) {
      if (line.startsWith(BINARY_PATCH)) {
        this.headed = true;
        return;
      }
      if (this.from === undefined && line.startsWith(OLD_PATH))
        this.from = line.slice(OLD_PATH.length);
      else if (this.to === undefined && line.startsWith(NEW_PATH))
        this.to = line.slice(NEW_PATH.length);
    }
    const header = HUNK_HEADER.exec(line);
    if (header?.[1] !== undefined) {
      this.headed = true;
      if (!this.keepsHunks()) return;
      this.current = {
        afterStart: Number(header[1]) - (header[2] === '0' ? 0 : 1),
        afterLines: 0,
        beforeLines: [],
      };
      this.hunks.push(this.current);
    } else if (this.current !== undefined) {
      this.addHunkLine(this.current, line);
    }
  }

  private addHunkLine(hunk: Hunk, line: string): void {
    if (line.startsWith('+') || line.startsWith(' ')) hunk.afterLines++;
    if (line === '\\ No newline at end of file' && this.lastWasBefore) {
      hunk.beforeLines.pop();
    }
    this.lastWasBefore = line.startsWith('-') || line.startsWith(' ');
    // Keep the terminator separate so Git's no-newline marker can remove it.
    if (this.lastWasBefore) hunk.beforeLines.push(line.slice(1), '\n');
  }

  finish(): FileChange | undefined {
    const { from, to } = this;
    if (from === undefined || to === undefined) return undefined;
    // Git's own path rules: a quoted, octal-escaped path (`café.ts`), and
    // the tab after a path holding a space.
    const path = to === NULL_PATH ? sidePath(from, 'a/') : sidePath(to, 'b/');
    if (path === undefined) return undefined;
    return {
      path,
      created: from === NULL_PATH,
      deleted: to === NULL_PATH,
      hunks: this.hunks,
    };
  }

  /** A file with both sides named that existed before: `before` reads its hunks. */
  private keepsHunks(): boolean {
    return (
      this.from !== undefined &&
      this.to !== undefined &&
      this.from !== NULL_PATH
    );
  }
}

/** A touched file as it was before the agent: null where the agent created it. */
export function before(
  change: FileChange,
  files: ReadonlyMap<string, string>,
): string | null {
  if (change.created) return null;
  if (change.deleted)
    return change.hunks.map((hunk) => hunk.beforeLines.join('')).join('');
  const after = files.get(change.path);
  if (after === undefined) {
    throw new InvariantViolationError(
      `the diff changed ${change.path}, which the workspace archive does not hold`,
    );
  }
  const parts: string[] = [];
  let offset = 0;
  let line = 0;
  const advance = (to: number): void => {
    while (line < to && offset < after.length) {
      const newline = after.indexOf('\n', offset);
      offset = newline === -1 ? after.length : newline + 1;
      line++;
    }
  };
  for (const hunk of change.hunks) {
    const start = offset;
    advance(hunk.afterStart);
    parts.push(after.slice(start, offset), hunk.beforeLines.join(''));
    advance(hunk.afterStart + hunk.afterLines);
  }
  return parts.join('') + after.slice(offset);
}
