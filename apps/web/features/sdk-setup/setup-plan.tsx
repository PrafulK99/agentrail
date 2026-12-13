'use client';

import { useState } from 'react';
import type { SdkSetupGithub, SdkSetupPlanView } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { CheckboxOption } from '@agentrail/ui/components/checkbox-option';
import { MenuSearchField } from '@agentrail/ui/components/menu-search-field';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  useSdkSetupPlan,
  useSdkSetupRepositories,
} from '../../api/sdk-setup/queries';
import { isLiveCloudAttempt } from '../../api/sdk-setup/attempt-state';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { Panel } from '../simulation-analytics/dashboard-chrome';
import { sdkSetupCopy } from './copy';
import { PlanReview } from './plan-review';
import { useRepositoryTicks, type Choice } from './use-repository-ticks';

const copy = sdkSetupCopy.repositories;

type Connected = Extract<SdkSetupGithub, { state: 'connected' }>;

// Choosing repositories, then the review of what was found in them. Both
// read the plan, which is the one record of what is ticked. While the
// connection is paused, nothing can be chosen and the list is not read (the
// API refuses it); the review still shows the plan as it was left. Without
// leave to read code, nothing can be chosen or scanned.
export function SetupPlan({ github }: { github: Connected }) {
  const plan = useSdkSetupPlan(true);
  const planBlocked = hasBlockingQueryError(plan);
  const writable = !github.paused && github.capabilities.readCode;
  return (
    <>
      {plan.isError ? (
        <RequestError
          error={plan.error}
          message={readFailure(plan.error, sdkSetupCopy.review.planLoadFailed)}
          presentation={planBlocked ? 'inline' : 'refresh'}
          retry={() => void plan.refetch()}
        />
      ) : null}
      {/* Without the plan nothing can be ticked or reviewed. */}
      {planBlocked ? null : (
        <>
          {github.paused ? null : (
            <Panel title={copy.title} description={copy.description}>
              <RepositoryChoice plan={plan.data?.plan} writable={writable} />
            </Panel>
          )}
          {plan.data?.plan ? (
            <PlanReview plan={plan.data.plan} github={github} />
          ) : null}
        </>
      )}
    </>
  );
}

function RepositoryChoice({
  plan,
  writable,
}: {
  // Undefined while the plan is unread; null when the workspace has none.
  plan: SdkSetupPlanView | null | undefined;
  writable: boolean;
}) {
  const repositories = useSdkSetupRepositories(true);
  const blocked = hasBlockingQueryError(repositories);
  if (repositories.isError && blocked)
    return (
      <RequestError
        error={repositories.error}
        message={readFailure(repositories.error, copy.loadFailed)}
        retry={() => void repositories.refetch()}
      />
    );
  if (repositories.data === undefined || plan === undefined)
    return (
      <div role="status" className="flex flex-col gap-2">
        <span className="sr-only">{copy.loading}</span>
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  return (
    <>
      {repositories.isError ? (
        <RequestError
          error={repositories.error}
          message={readFailure(repositories.error, copy.loadFailed)}
          presentation="refresh"
          retry={() => void repositories.refetch()}
        />
      ) : null}
      <Choices
        choices={repositories.data.repositories}
        plan={plan}
        writable={writable}
      />
    </>
  );
}

function Choices({
  choices,
  plan,
  writable,
}: {
  choices: readonly Choice[];
  plan: SdkSetupPlanView | null;
  writable: boolean;
}) {
  const ticks = useRepositoryTicks(choices, plan);
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const shown = needle
    ? choices.filter((choice) => choice.fullName.toLowerCase().includes(needle))
    : choices;
  const locked = !writable || ticks.writing;
  const runningRepositories = new Set(
    plan?.repositories
      .filter((repository) => isLiveCloudAttempt(repository.latestAttempt))
      .map((repository) => repository.githubRepositoryId),
  );

  if (choices.length === 0)
    return <p className="text-sm text-muted-foreground">{copy.empty}</p>;
  return (
    <div className="flex flex-col gap-3">
      {ticks.failure ? (
        <div className="flex flex-col gap-1">
          {ticks.failure.fullName ? (
            <p className="text-sm font-medium">
              {ticks.failure.write === 'add'
                ? copy.notAdded(ticks.failure.fullName)
                : copy.notRemoved(ticks.failure.fullName)}
            </p>
          ) : null}
          <RequestError
            error={ticks.failure.error}
            message={writeErrorMessage(ticks.failure.error)}
          />
        </div>
      ) : null}
      <MenuSearchField
        placeholder={copy.search}
        onValueChange={setSearch}
        className="max-w-sm"
      />
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.noMatch}</p>
      ) : (
        <ul className="grid max-h-[420px] grid-cols-1 gap-2 overflow-y-auto lg:grid-cols-2">
          {shown.map((choice) => (
            <li key={choice.githubRepositoryId} className="grid">
              <ChoiceOption
                choice={choice}
                checked={ticks.ticked(choice)}
                disabled={
                  locked || runningRepositories.has(choice.githubRepositoryId)
                }
                onChange={(checked) => ticks.toggle(choice, checked)}
              />
            </li>
          ))}
        </ul>
      )}
      {ticks.proposal ? (
        <Button
          type="button"
          size="sm"
          className="self-start"
          disabled={locked || ticks.proposal.length === 0}
          onClick={ticks.sendProposal}
        >
          {ticks.writing ? copy.starting : copy.start(ticks.proposal.length)}
        </Button>
      ) : null}
    </div>
  );
}

function ChoiceOption({
  choice,
  checked,
  disabled,
  onChange,
}: {
  choice: Choice;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <CheckboxOption
      aria-label={copy.choose(choice.fullName)}
      checked={checked}
      disabled={disabled}
      onCheckedChange={(state) => onChange(state === true)}
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <span className="truncate">{choice.fullName}</span>
          {choice.private ? (
            <Badge variant="neutral">{copy.private}</Badge>
          ) : null}
        </span>
        {choice.suggestedReason ? (
          <span className="text-xs font-normal text-muted-foreground">
            {choice.suggestedReason}
          </span>
        ) : null}
      </span>
    </CheckboxOption>
  );
}
