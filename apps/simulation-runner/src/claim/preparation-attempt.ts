import type {
  SimulationPreparationAssignment,
  SimulationPreparationReport,
} from '@agentrail/contracts';

import type { PushedImage } from '../container/agent-container.js';
import {
  PreparationFailedError,
  prepareRepository,
  type BuildDecision,
  type PreparationSteps,
} from '../prepare/prepare-repository.js';
import type { LoopObserver, RunningAttempt } from './claim-loop.js';
import { ControlPlaneError, type ControlClient } from './control-client.js';
import { LONGEST_WAIT_IN_BACKOFFS } from './run-attempt.js';

/**
 * One preparation, from claimed to reported: the second kind of work this
 * host takes, beside runs.
 *
 * It owns what `prepareRepository` deliberately does not: which base the
 * image is built on, where it is pushed, and how the control plane hears the
 * commit and the ending.
 *
 * Each call to the control plane is made once. A `lost` answer -- the lease
 * moved on, or the repository was edited and this build is no longer its
 * current one -- stops the preparation like a run's lost lease: nothing more
 * is built or sent. A call that does not get through is recorded, and the
 * preparation stops there too; its lease lapses and it is handed out again.
 */

/** What is reported for a built image: where it is, and its digest. */
export type PublishedImage = Extract<PushedImage, { kind: 'pushed' }>;

export interface PreparationAttemptDependencies {
  readonly runnerId: string;
  readonly control: ControlClient;
  readonly steps: PreparationSteps;
  /** The run base a prepared image is built `FROM`. */
  readonly baseImage: string;
  /** Where prepared images are pushed, without a tag. */
  readonly imageRepository: string;
  readonly push: (
    request: { readonly repository: string; readonly tag: string },
    signal: AbortSignal,
  ) => Promise<PushedImage>;
  readonly observe: LoopObserver;
  /** The run report's backoff: a build's report is retried the same way. */
  readonly reportBackoffMs: number;
  /** Cancellable, so a preparation that stops being ours stops waiting. */
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

export function prepareAttempt(
  deps: PreparationAttemptDependencies,
  preparation: SimulationPreparationAssignment,
): RunningAttempt {
  // Lost or stopping, a preparation ends the same way: the build is cut
  // short and nothing is sent. Unlike a run, an unfinished one has nothing
  // to keep, and the lease lapsing gives it to whichever host asks next.
  const abandoned = new AbortController();
  const { preparationId } = preparation;

  const finished = (async () => {
    const { baseImage, imageRepository: repository } = deps;
    const outcome = await prepareRepository(
      {
        ...deps.steps,
        decide: (commit) => decide(deps, preparationId, commit),
        publish: async (signal) => {
          const pushed = await deps.push(
            { repository, tag: preparationId },
            signal,
          );
          return pushed.kind === 'pushed'
            ? { kind: 'published', published: pushed }
            : { kind: 'failed', reason: pushed.dockerError };
        },
        problem: (error) => {
          deps.observe.problem(
            { message: 'a preparation could not tidy up', preparationId },
            error,
          );
        },
      },
      {
        url: preparation.url,
        ref: preparation.ref,
        setupCommand: preparation.setupCommand,
        baseImage,
        // Tagged with the preparation, so the tag says which one made it.
        // What a run pulls is the digest the registry returns, never this.
        imageTag: `${repository}:${preparationId}`,
      },
      abandoned.signal,
    );

    switch (outcome.kind) {
      case 'built':
        await deliver(deps, preparationId, abandoned.signal, {
          runnerId: deps.runnerId,
          preparationId,
          outcome: 'built',
          commit: outcome.commit,
          imageReference: outcome.published.imageReference,
          imageDigest: outcome.published.imageDigest,
        });
        return;
      case 'failed':
        // The control plane is told only that it failed. The failing tool's
        // own words -- git's, Docker's, the setup command's output -- are
        // logged and reported from here, where we read them.
        deps.observe.problem(
          { message: 'the preparation failed', preparationId },
          new PreparationFailedError(
            `Preparing a repository failed: ${outcome.failure}`,
          ),
        );
        await deliver(deps, preparationId, abandoned.signal, {
          runnerId: deps.runnerId,
          preparationId,
          outcome: 'failed',
        });
        return;
      case 'unchanged':
        // The control plane ended it when it answered: the repository's image
        // already holds this commit, and nothing is left to say.
        deps.observe.event({
          message: 'the repository is already prepared at this commit',
          preparationId,
          commit: outcome.commit,
        });
        return;
      case 'abandoned':
        deps.observe.event({
          message: 'the preparation stopped being ours, so nothing was sent',
          preparationId,
        });
        return;
    }
  })();

  return {
    finished,
    abandon: () => {
      abandoned.abort();
    },
  };
}

/** The commit, to the control plane, which answers whether to build it. */
async function decide(
  deps: PreparationAttemptDependencies,
  preparationId: string,
  commit: string,
): Promise<BuildDecision> {
  try {
    const answer = await deps.control.preparationResolved({
      runnerId: deps.runnerId,
      preparationId,
      commit,
    });
    return answer.kind;
  } catch (error: unknown) {
    // Not an answer, so nothing is built that nobody may take: the
    // preparation stops as if the lease were lost, and lapses.
    deps.observe.problem(
      {
        message: 'could not say which commit the ref resolved to',
        preparationId,
      },
      error,
    );
    return 'lost';
  }
}

/**
 * Delivers how the preparation ended, until it is taken or refused or the
 * preparation is abandoned -- as a run's report is, so a control plane that
 * is away for a moment does not throw a finished image away.
 */
async function deliver(
  deps: PreparationAttemptDependencies,
  preparationId: string,
  abandoned: AbortSignal,
  report: SimulationPreparationReport,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const answer = await deps.control.preparationReport(report);
      deps.observe.event({
        message: 'reported how the preparation ended',
        preparationId,
        outcome: report.outcome,
        answer: answer.kind,
      });
      return;
    } catch (error: unknown) {
      const ids = { preparationId, attempt };
      if (error instanceof ControlPlaneError && error.refused) {
        deps.observe.problem(
          {
            message: 'the control plane refused how the preparation ended',
            ...ids,
          },
          error,
        );
        return;
      }
      deps.observe.retrying(
        { message: 'could not deliver how the preparation ended', ...ids },
        error,
      );
      await deps.wait(
        deps.reportBackoffMs * Math.min(attempt, LONGEST_WAIT_IN_BACKOFFS),
        abandoned,
      );
      if (abandoned.aborted) {
        deps.observe.problem(
          {
            message: 'gave up delivering how the preparation ended',
            ...ids,
          },
          error,
        );
        return;
      }
    }
  }
}
