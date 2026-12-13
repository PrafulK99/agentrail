import { lstat, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { RunWorkspace } from '../execution/run-workspace.js';

/**
 * What the image said about its own run, read back after the container exits.
 *
 * Two files, two audiences. The notes are ours: how the agent was launched,
 * whether we signalled it, what it exited with. They are operational and they
 * are never stored, because the record is what the agent produced and our
 * narration is not part of it.
 *
 * The version is what the agent said about ITSELF, which differs from what
 * was requested and is a fact the record owes separately. The runner cannot
 * obtain it: Claude Code puts it inside one of the JSON events it prints and
 * Codex does not print it at all, so reading either means knowing which agent
 * is running -- exactly the knowledge this application is built not to have.
 * The image already holds it, so the image writes it to a file and this reads
 * the file blindly, without knowing what an agent or a version is.
 *
 * The collection errors are the record's own honesty. The image guarantees it
 * copies what must be kept into `/output/session/`; this is where it says what
 * it could not, and a line here is what stops a run claiming to be complete
 * when part of it was never collected.
 *
 * `never-started` is the image saying it never got as far as running the
 * agent, and why. Preparing the agent is ours, so the run could not start and
 * is tried again, rather than being blamed on an agent that never executed.
 * The runner cannot work this out for itself: the container exits 1, which is
 * also what an agent that ran and failed exits with, and telling them apart
 * would mean knowing what a given image does before it starts its agent.
 */
export interface ImageNotes {
  readonly notes: readonly string[];
  readonly collectionProblems: readonly string[];
  /** Absent when the image wrote none, which is not a fault. */
  readonly agentReportedVersion: string | undefined;
  /**
   * Why the agent was never started, in the image's own words. Absent on every
   * run that reached the agent at all, which is nearly all of them.
   */
  readonly neverStarted: string | undefined;
  /**
   * Whether the image finished copying the session out. It marks that only
   * afterwards, so a container ended from outside before then -- a `docker
   * kill`, a client that died -- leaves no mark, while the `session/`
   * directory it created at the start is still there.
   */
  readonly sessionCollected: boolean;
}

export async function readImageNotes(
  workspace: RunWorkspace,
): Promise<ImageNotes> {
  const notRead: string[] = [];
  const [notes, collectionProblems, version, neverStarted, sessionCollected] =
    await Promise.all([
      readLines(join(workspace.output, 'entrypoint.log'), notRead),
      readLines(join(workspace.output, 'collection-errors.log'), notRead),
      readLines(join(workspace.output, 'agent-version'), notRead),
      readLines(join(workspace.output, 'never-started'), notRead),
      exists(join(workspace.output, 'session-collected')),
    ]);
  return {
    notes,
    // A file left unread makes the record short just as surely as one the
    // image could not copy, and the record says which.
    collectionProblems: [...collectionProblems, ...notRead],
    sessionCollected,
    neverStarted: neverStarted.join('; ') || undefined,
    // One line, bounded: the column holds 255 characters and an image that
    // wrote something enormous here has misunderstood the file, not given us
    // a version.
    agentReportedVersion: version[0]?.trim().slice(0, 255) || undefined,
  };
}

async function readLines(path: string, notRead: string[]): Promise<string[]> {
  try {
    // Looked at before it is read, because the agent writes `/output` as
    // freely as the image does and `readFile` follows a link. The link is
    // resolved on this host, not in the container: one to `/proc/self/environ`
    // puts this process's environment, its secret with it, into a note, the
    // version or the ending cause, and the last two reach the customer. A fifo
    // would hold the read, and this process's exit, open for ever. So only a
    // regular file is read, as in the session listing.
    if (!(await lstat(path)).isFile()) {
      notRead.push(`${path}: not a regular file, so it was not read`);
      return [];
    }
    return (await readFile(path, 'utf8'))
      .split('\n')
      .filter((line) => line.length > 0);
  } catch (error: unknown) {
    // A container killed before its entrypoint ran writes neither file, and an
    // image that had nothing to say writes an empty one. Neither is a fault.
    // Anything else is, and is reported as what it is rather than as silence.
    if (isMissing(error)) return [];
    return [`${path}: ${describe(error)}`];
  }
}

/**
 * Only "not there" is absence. Any other failure to look is thrown, and the
 * caller records it as a problem reading the image's files, rather than as a
 * session nobody collected.
 */
async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error: unknown) {
    if (isMissing(error)) return false;
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
