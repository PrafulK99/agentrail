'use client';

import { useState } from 'react';
import type {
  SdkSetupPlanView,
  SdkSetupRepositoryChoices,
} from '@agentrail/contracts';
import {
  useAddSdkSetupRepository,
  useRemoveSdkSetupRepository,
} from '../../api/sdk-setup/mutations';

export type Choice = SdkSetupRepositoryChoices['repositories'][number];

/**
 * Which repositories are ticked, and the writes a tick makes. The plan is the
 * one record of what is ticked. On a first visit, before the workspace has a
 * plan, the suggested ones are ticked as a proposal the Admin changes freely
 * and sends with one click, each added in turn. Once a plan exists, even one
 * the Admin has emptied, the ticks are the plan's: ticking adds a repository
 * at once and unticking removes it.
 */
export function useRepositoryTicks(
  choices: readonly Choice[],
  plan: SdkSetupPlanView | null,
) {
  const add = useAddSdkSetupRepository();
  const remove = useRemoveSdkSetupRepository();
  const [proposalTicks, setProposalTicks] = useState<Record<string, boolean>>(
    {},
  );
  // What is still to be added from a sent proposal, shown ticked meanwhile.
  const [queued, setQueued] = useState<readonly string[]>([]);
  const inPlan = new Map(
    (plan?.repositories ?? []).map((repository) => [
      repository.githubRepositoryId,
      repository.id,
    ]),
  );
  const proposing = plan === null && queued.length === 0;

  const ticked = (choice: Choice) =>
    inPlan.has(choice.githubRepositoryId) ||
    queued.includes(choice.githubRepositoryId) ||
    (proposing &&
      (proposalTicks[choice.githubRepositoryId] ?? choice.suggested));

  function addInTurn(ids: readonly string[]) {
    const [next, ...rest] = ids;
    setQueued(ids);
    if (next === undefined) return;
    add.mutate(next, {
      onSuccess: () => addInTurn(rest),
      // The rest are not sent: the Admin reads why, then ticks again.
      onError: () => setQueued([]),
    });
  }

  function toggle(choice: Choice, checked: boolean) {
    if (proposing) {
      setProposalTicks((current) => ({
        ...current,
        [choice.githubRepositoryId]: checked,
      }));
      return;
    }
    // A refusal shown is the latest write's; an older one is cleared.
    if (checked) {
      remove.reset();
      add.mutate(choice.githubRepositoryId);
      return;
    }
    const repositoryId = inPlan.get(choice.githubRepositoryId);
    if (plan && repositoryId !== undefined) {
      add.reset();
      remove.mutate({ planId: plan.id, repositoryId });
    }
  }

  const fullNameOf = (githubRepositoryId: string | undefined) =>
    choices.find((choice) => choice.githubRepositoryId === githubRepositoryId)
      ?.fullName;
  // The latest refusal, in the API's words, and the repository it was for
  // while that is still listed: a 409 says why a repository cannot be
  // unticked while it runs, or that the plan is full.
  const failure = add.isError
    ? {
        write: 'add' as const,
        error: add.error,
        fullName: fullNameOf(add.variables),
      }
    : remove.isError
      ? {
          write: 'remove' as const,
          error: remove.error,
          fullName: fullNameOf(
            plan?.repositories.find(
              (repository) => repository.id === remove.variables.repositoryId,
            )?.githubRepositoryId,
          ),
        }
      : null;

  const proposal = proposing
    ? choices.filter(ticked)
    : queued.length > 0
      ? choices.filter((choice) => queued.includes(choice.githubRepositoryId))
      : null;

  return {
    ticked,
    toggle,
    failure,
    writing: add.isPending || remove.isPending || queued.length > 0,
    // The proposal to send, while there is one; null once a plan exists.
    proposal,
    sendProposal: () => {
      remove.reset();
      addInTurn(
        proposing
          ? choices.filter(ticked).map((choice) => choice.githubRepositoryId)
          : [],
      );
    },
  };
}
