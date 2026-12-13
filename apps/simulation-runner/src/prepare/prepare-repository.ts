import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type {
  BuiltImage,
  PreparedImageBuilder,
} from '../container/agent-container.js';
import type {
  RepositoryClone,
  RepositoryRequest,
  RevisionResolution,
} from '../source/repository-checkout.js';

/**
 * One repository made into a prepared repository image: the sequence, and
 * nothing else. No Docker command and no git command appears in this file,
 * for the reason `execute-run.ts` has none: each lives in the one capability
 * that owns it, and this is the only place that knows the order they happen
 * in.
 *
 * It returns an outcome and never throws. A preparation is claimed beside
 * runs and runs beside them, so a fault that escaped here would reach the
 * claim loop and every run on the host with it.
 *
 * **Preparing the starting code is ours, and so is every way it fails.** A
 * source host that is down, a revision that names nothing, a setup command
 * that exits non-zero, a registry that refuses the push: each ends the
 * preparation `failed`, in the failing tool's own words, and no run is ever
 * started from it -- so none of them can be recorded as an agent failing.
 */
export interface PreparationRequest {
  readonly url: string;
  /** A branch, a tag, or a commit. */
  readonly ref: string;
  /** Absent: the image holds the repository's files only. */
  readonly setupCommand: string | undefined;
  /** The run base the image is built `FROM`. */
  readonly baseImage: string;
  /** `<repository>:<tag>`, the name the build gives the image. */
  readonly imageTag: string;
}

/**
 * Whoever asked for the preparation decides, once the commit is known,
 * whether it is built at all: an image of that commit on that base may
 * already exist, and building it again would only spend the setup command's
 * minutes to make a second copy.
 */
export type BuildDecision = 'build' | 'unchanged' | 'lost';

export type PreparationOutcome<Published> =
  | {
      readonly kind: 'built';
      readonly commit: string;
      readonly published: Published;
    }
  /** An image of this commit on this base exists, and nothing was built. */
  | { readonly kind: 'unchanged'; readonly commit: string }
  /**
   * Stopped being ours: the control plane said so, or the signal did. Nothing
   * more is sent, because whatever is said now would be refused.
   */
  | { readonly kind: 'abandoned' }
  /** In the failing tool's own words. Never capped. */
  | { readonly kind: 'failed'; readonly failure: string };

export interface PreparationDependencies<Published> {
  /** The preparation's own folder goes under here, beside the runs'. */
  readonly runRoot: string;
  readonly resolveRevision: (
    request: RepositoryRequest,
  ) => Promise<RevisionResolution>;
  readonly cloneRepository: (
    request: RepositoryRequest,
    into: string,
    signal: AbortSignal,
  ) => Promise<RepositoryClone>;
  /** Made current on this host before the build, which then uses it. */
  readonly pullBaseImage: (
    image: string,
  ) => Promise<
    | { readonly kind: 'present' }
    | { readonly kind: 'unavailable'; readonly dockerError: string }
  >;
  readonly buildImage: (
    request: Parameters<PreparedImageBuilder['build']>[0],
    signal: AbortSignal,
  ) => Promise<BuiltImage>;
  readonly decide: (commit: string) => Promise<BuildDecision>;
  /**
   * Makes the built image reachable by the hosts that will run it. The
   * daemon pushes it and reads back the registry's digest; `run-once` runs it
   * where it was built and publishes nothing.
   */
  readonly publish: (
    signal: AbortSignal,
  ) => Promise<
    | { readonly kind: 'published'; readonly published: Published }
    | { readonly kind: 'failed'; readonly reason: string }
  >;
  /** Housekeeping that went wrong. Never changes an outcome. */
  readonly problem: (error: PreparationCleanupError) => void;
}

/**
 * A preparation's folder would not go away: a host filling up, which nobody
 * discovers from an outcome.
 */
export class PreparationCleanupError extends Error {
  override readonly name = 'PreparationCleanupError';
}

/**
 * A preparation that ended failed, in the failing tool's own words -- git's,
 * Docker's, the setup command's. The control plane is told only that it
 * failed, and no run starts from it, so this report is how anyone learns why.
 */
export class PreparationFailedError extends Error {
  override readonly name = 'PreparationFailedError';
}

/**
 * What every caller shares: the steps that touch this host. What decides and
 * what publishes is the caller's own.
 */
export type PreparationSteps = Omit<
  PreparationDependencies<never>,
  'decide' | 'publish' | 'problem'
>;

export async function prepareRepository<Published>(
  deps: PreparationDependencies<Published>,
  request: PreparationRequest,
  signal: AbortSignal,
): Promise<PreparationOutcome<Published>> {
  // A fresh folder every time, never one reused: a second attempt at the same
  // preparation can land on this host while the first one's folder is still
  // being removed.
  const folder = join(deps.runRoot, 'preparations', randomUUID());
  try {
    return await prepareSequence(deps, request, signal, folder);
  } catch (error: unknown) {
    // Nothing escapes. Every step below is injected and any of them may
    // throw rather than reject -- a run root that cannot be created, a host
    // out of file descriptors -- and none of those is the repository's fault
    // either, so the preparation says so in the error's own words.
    return { kind: 'failed', failure: describe(error) };
  } finally {
    // The clone is in the image now, or was never going to be. Nothing in
    // the folder is evidence of anything: unlike a run's, a preparation's
    // outcome is reported whole, in words.
    try {
      await rm(folder, { recursive: true, force: true });
    } catch (error: unknown) {
      deps.problem(
        new PreparationCleanupError(
          `deleting the preparation's folder failed: ${describe(error)}`,
          { cause: error },
        ),
      );
    }
  }
}

const ABANDONED = { kind: 'abandoned' } as const;

async function prepareSequence<Published>(
  deps: PreparationDependencies<Published>,
  request: PreparationRequest,
  signal: AbortSignal,
  folder: string,
): Promise<PreparationOutcome<Published>> {
  // Read through a function on every use, as `execute-run.ts` reads its own:
  // a property read is narrowed after the first check and then assumed
  // unchanged, which is exactly wrong for a signal.
  const abandoned = (): boolean => signal.aborted;
  const codeDir = join(folder, 'repository');
  // Only this process may read the clone before it is built.
  await mkdir(folder, { recursive: true, mode: 0o700 });

  const learned = await learnCommit(deps, request, codeDir, signal);
  if (learned.kind !== 'learned') return learned;
  const { commit } = learned;

  if (abandoned()) return ABANDONED;
  const decision = await deps.decide(commit);
  if (decision === 'unchanged') return { kind: 'unchanged', commit };
  if (decision === 'lost' || abandoned()) return ABANDONED;

  if (!learned.cloned) {
    // Checked out at the commit, never at the ref again: a branch that moved
    // since it was resolved would build an image of a commit nobody asked
    // about.
    const clone = await deps.cloneRepository(
      { url: request.url, revision: commit },
      codeDir,
      signal,
    );
    if (abandoned()) return ABANDONED;
    if (clone.kind === 'failed') {
      return { kind: 'failed', failure: clone.reason };
    }
  }

  // Pulled before the build rather than by it, so a base that is not there
  // says so in Docker's words about that image, not inside a build log --
  // and pulled every time, so a tag the base was pushed under again is what
  // this build starts from.
  const base = await deps.pullBaseImage(request.baseImage);
  if (abandoned()) return ABANDONED;
  if (base.kind === 'unavailable') {
    return {
      kind: 'failed',
      failure: `the run base image ${request.baseImage} could not be pulled: ${base.dockerError}`,
    };
  }

  const built = await deps.buildImage(
    {
      baseImage: request.baseImage,
      contextDir: folder,
      codeDir,
      setupCommand: request.setupCommand,
      commit,
      tag: request.imageTag,
    },
    signal,
  );
  // Before the failure is read: a build this host cut short fails too, and
  // that failure is ours, not the repository's.
  if (abandoned()) return ABANDONED;
  if (built.kind === 'failed') {
    return { kind: 'failed', failure: built.dockerError };
  }

  const published = await deps.publish(signal);
  if (abandoned()) return ABANDONED;
  if (published.kind === 'failed') {
    return { kind: 'failed', failure: published.reason };
  }
  return { kind: 'built', commit, published: published.published };
}

/**
 * The commit is what the control plane decides on, so it is learned before
 * anything is cloned. A revision no ref names -- a commit, perhaps
 * abbreviated -- can only be resolved by cloning, so that one is cloned
 * first and the commit it landed on is what is asked about.
 */
async function learnCommit(
  deps: PreparationDependencies<unknown>,
  request: PreparationRequest,
  codeDir: string,
  signal: AbortSignal,
): Promise<
  | {
      readonly kind: 'learned';
      readonly commit: string;
      readonly cloned: boolean;
    }
  | typeof ABANDONED
  | { readonly kind: 'failed'; readonly failure: string }
> {
  const repository = { url: request.url, revision: request.ref };
  const resolved = await deps.resolveRevision(repository);
  if (resolved.kind === 'failed') {
    return { kind: 'failed', failure: resolved.reason };
  }
  if (resolved.kind === 'resolved') {
    return { kind: 'learned', commit: resolved.commit, cloned: false };
  }
  const clone = await deps.cloneRepository(repository, codeDir, signal);
  if (signal.aborted) return ABANDONED;
  return clone.kind === 'failed'
    ? { kind: 'failed', failure: clone.reason }
    : { kind: 'learned', commit: clone.commit, cloned: true };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
