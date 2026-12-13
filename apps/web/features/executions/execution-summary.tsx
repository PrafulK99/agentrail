'use client';

import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Clock,
  Cpu,
  ExternalLink,
  File,
  GitBranch,
  GitPullRequest,
  Tag,
} from 'lucide-react';
import type {
  SimulationAttemptListResponse,
  SimulationRunHeader,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { cn } from '@agentrail/ui/lib/utils';
import type { useRunAttempts } from '../../api/simulations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { executionCopy, executionDetailCopy as copy } from './copy';
import { dateTime, durationOf, repositoryName } from './format';
import { usageDetail, usageFacts } from './usage';
import { readFailure } from '../../lib/api-error-message';

export type Attempt = SimulationAttemptListResponse['attempts'][number];

// What the run started from -- its repository -- and the facts of the
// attempt shown: each attempt keeps its own duration, outcome, spend and
// record.
export function ExecutionSummary({
  header,
  attempts,
  shown,
  onSelect,
  presentation = 'strip',
}: {
  header: SimulationRunHeader;
  attempts: ReturnType<typeof useRunAttempts>;
  shown: number | undefined;
  onSelect: (attempt: number) => void;
  presentation?: 'strip' | 'card';
}) {
  const retry = () => void attempts.refetch();
  const repository = (
    <Fact icon={File} label={copy.repository} wide={presentation === 'strip'}>
      <Repository repository={header.repository} />
    </Fact>
  );
  if (attempts.isPending)
    return (
      <div className="flex items-stretch divide-x divide-[var(--color-border-subtle)] overflow-x-auto">
        {repository}
        <div role="status" className="flex flex-1 items-center px-5">
          <span className="sr-only">{copy.loadingAttempts}</span>
          <Skeleton aria-hidden="true" className="h-9 w-72" />
        </div>
      </div>
    );
  if (hasBlockingQueryError(attempts) || !attempts.data)
    return (
      <div className="flex flex-col">
        <div className="flex divide-x divide-[var(--color-border-subtle)] overflow-x-auto">
          {repository}
        </div>
        <div className="px-5 py-3">
          <RequestError
            error={attempts.error}
            message={readFailure(attempts.error, copy.attemptsUnavailable)}
            retry={retry}
          />
        </div>
      </div>
    );
  const list = attempts.data;
  const selected = list.find((one) => one.attempt === shown);
  return (
    <div className="flex flex-col">
      <AttemptFacts
        repository={repository}
        list={list}
        selected={selected}
        onSelect={onSelect}
        presentation={presentation}
      />
      {attempts.isError ? (
        <div className="px-5 py-3">
          <RequestError
            error={attempts.error}
            message={readFailure(attempts.error, copy.attemptsUnavailable)}
            presentation="refresh"
            retry={retry}
          />
        </div>
      ) : null}
      {selected ? <AttemptNotes attempt={selected} /> : null}
    </div>
  );
}

function AttemptFacts({
  repository,
  list,
  selected,
  onSelect,
  presentation,
}: {
  repository: ReactNode;
  list: readonly Attempt[];
  selected: Attempt | undefined;
  onSelect: (attempt: number) => void;
  presentation: 'strip' | 'card';
}) {
  const facts = selected === undefined ? null : usageFacts(selected.usage);
  const detail = facts === null ? null : usageDetail(facts);
  return (
    <dl
      className={
        presentation === 'card'
          ? 'flex flex-col divide-y divide-[var(--color-border-subtle)]'
          : 'flex divide-x divide-[var(--color-border-subtle)] overflow-x-auto'
      }
    >
      {repository}
      {presentation === 'card' && selected ? (
        <Fact icon={Clock} label={copy.started}>
          <time dateTime={selected.startedAt}>
            {dateTime.format(new Date(selected.startedAt))}
          </time>
        </Fact>
      ) : null}
      {selected?.endedAt ? (
        <Fact icon={Clock} label={copy.duration}>
          {durationOf(selected.startedAt, selected.endedAt)}
        </Fact>
      ) : null}
      {facts === null ? null : <Spend usage={facts} detail={detail} />}
      {list.length > 1 && selected !== undefined ? (
        <Fact
          icon={GitPullRequest}
          label={copy.attempt}
          tip={tooltips.executions.attempt}
        >
          <Select
            value={String(selected.attempt)}
            onValueChange={(value) => onSelect(Number(value))}
          >
            <SelectTrigger size="sm" aria-label={copy.attempt} className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {list.map((one) => (
                <SelectItem key={one.attempt} value={String(one.attempt)}>
                  {copy.attemptOption(one.attempt, list.length)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Fact>
      ) : presentation === 'card' && selected ? (
        <Fact icon={GitPullRequest} label={copy.attempt}>
          {copy.attemptOption(selected.attempt, list.length)}
        </Fact>
      ) : null}
    </dl>
  );
}

function Spend({
  usage,
  detail,
}: {
  usage: ReturnType<typeof usageFacts>;
  detail: string | null;
}) {
  return (
    <>
      <Fact icon={Cpu} label={copy.tokens} tip={tooltips.glossary.tokens}>
        {usage.tokens ? (
          <span className="flex flex-col gap-1">
            {copy.tokensSpent(usage.tokens.in, usage.tokens.out)}
            {detail === null ? null : (
              <span className="text-xs font-normal break-words text-muted-foreground">
                {detail}
              </span>
            )}
          </span>
        ) : (
          <span className="font-normal text-muted-foreground">
            {copy.notCounted}
          </span>
        )}
      </Fact>
      <Fact icon={Tag} label={copy.cost}>
        {usage.cost ?? (
          <span className="font-normal text-muted-foreground">
            {copy.notCounted}
          </span>
        )}
      </Fact>
    </>
  );
}

function Fact({
  icon: Icon,
  label,
  tip,
  children,
  wide,
}: {
  icon: LucideIcon;
  label: string;
  tip?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex min-w-28 flex-1 flex-col gap-0.5 px-4 py-2.5',
        wide && 'w-64 min-w-64 flex-none',
      )}
    >
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon aria-hidden="true" className="size-3" />
        {label}
        {tip === undefined ? null : (
          <InfoTip label={aboutLabel(label)}>{tip}</InfoTip>
        )}
      </dt>
      <dd className="min-w-0 text-[13px] font-medium break-words text-foreground">
        {children}
      </dd>
    </div>
  );
}

// Why an attempt did not finish, and what its record is missing. A finished
// attempt's cause only says the agent exited, so it is not repeated here.
function AttemptNotes({ attempt }: { attempt: Attempt }) {
  const failed =
    attempt.ending && attempt.ending !== 'finished' && attempt.cause
      ? attempt.cause
      : null;
  const incomplete =
    attempt.evidence && !attempt.evidence.complete ? attempt.evidence : null;
  if (!failed && !incomplete) return null;
  return (
    <div className="flex flex-col gap-2 px-5 pb-4">
      {failed ? <p className="text-[13px] text-destructive">{failed}</p> : null}
      {incomplete ? (
        <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
          <Badge variant="warning">{copy.recordIncomplete}</Badge>
          {incomplete.note}
        </p>
      ) : null}
    </div>
  );
}

function Repository({
  repository,
}: {
  repository: SimulationRunHeader['repository'];
}) {
  if (!repository)
    return (
      <span className="font-normal text-muted-foreground">
        {executionCopy.emptyProject}
      </span>
    );
  return (
    <span className="flex flex-col gap-1">
      <a
        href={repository.url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex min-w-0 items-center gap-1.5 hover:underline"
      >
        <span className="truncate">{repositoryName(repository.url)}</span>
        <ExternalLink
          aria-hidden="true"
          className="size-3 shrink-0 text-[var(--color-icon-secondary)]"
        />
      </a>
      <span className="inline-flex items-center gap-1 font-mono text-[11px] font-normal text-[var(--color-text-muted-strong)]">
        <GitBranch aria-hidden="true" className="size-[11px]" />
        {`@ ${repository.revision}`}
      </span>
    </span>
  );
}
