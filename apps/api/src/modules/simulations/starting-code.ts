import type { DatabaseExecutor } from '@agentrail/db';

import { findLiveStarter } from '../repositories/repository-lookup-repository.js';

/**
 * The code a launch's runs start from, decided at launch and frozen on each
 * run.
 *
 * **A run starts from its starter's prepared image or it is not created.**
 * The image holds the repository at one commit with its setup command already
 * run. A starter with no image yet -- still building, or its first build
 * failed -- cannot start a run, so the launch is refused, and the prompt schedule
 * leaves the prompt due for a later tick. When a newer build failed, the image
 * from the build before it is still the starter's, and runs start from that:
 * only the commit may lag, and the run records which one it was.
 *
 * Freezing it here rather than at claim is what makes every attempt of a run
 * start from the same code, and what lets the record say which code that was.
 */

/** What a run freezes about where its code came from. */
export interface PreparedCode {
  readonly starterId: string;
  readonly url: string;
  readonly ref: string;
  readonly commit: string;
  readonly imageReference: string;
  readonly imageDigest: string;
}

export type StartingCode =
  /** Null: an empty project. */
  | { readonly kind: 'ready'; readonly code: PreparedCode | null }
  /** The id names no live starter. */
  | { readonly kind: 'repository_not_found' }
  | {
      readonly kind: 'repository_not_ready';
      readonly repository: string;
      readonly preparing: boolean;
    };

/**
 * Why a launch on a starter with no prepared image was refused, and what to
 * do: the route and the agent tool both say it.
 */
export function repositoryNotReadyMessage(outcome: {
  readonly repository: string;
  readonly preparing: boolean;
}): string {
  return outcome.preparing
    ? `The repository ${outcome.repository} is still being prepared. Try again in a few minutes.`
    : `The repository ${outcome.repository} could not be prepared. Choose another starter repository.`;
}

export async function resolveStartingCode(
  executor: DatabaseExecutor,
  starterId: string | null,
): Promise<StartingCode> {
  if (starterId === null) return { kind: 'ready', code: null };

  const starter = await findLiveStarter(executor, starterId);
  if (!starter) return { kind: 'repository_not_found' };
  if (starter.preparedImage === null) {
    return {
      kind: 'repository_not_ready',
      repository: starter.displayName,
      preparing: starter.preparing,
    };
  }
  return {
    kind: 'ready',
    code: {
      starterId: starter.id,
      url: starter.url,
      ref: starter.ref,
      commit: starter.preparedImage.commit,
      imageReference: starter.preparedImage.reference,
      imageDigest: starter.preparedImage.digest,
    },
  };
}
