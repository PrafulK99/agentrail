'use client';

import {
  formatUsd,
  type ConversationViewItem,
  type SimulationRunHeader,
  type SimulationRunStatus,
} from '@agentrail/contracts';
import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@agentrail/ui/components/button';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { useRunAttempts, useRunHeader } from '../../api/simulations/queries';
import { writeErrorMessage } from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import { STATUS_OF_ENDING, StatusBadge } from '../executions/status-badge';
import { useChat } from './chat-state';
import { runSpendOf } from './model';
import { askAgentrailCopy } from './copy';

const copy = askAgentrailCopy.card;

export type CardRun = Extract<
  ConversationViewItem,
  { kind: 'card_run' }
>['run'];

// An approved run-now card after its result is saved: why nothing ran, or
// the run it started, followed until it ends ( to).
export function CardRunOutcome({ run }: { run: CardRun }) {
  if (run.kind === 'not_run')
    return (
      <div className="flex flex-col gap-1">
        <p className="text-xs font-semibold">{copy.notRun}</p>
        <p className="text-xs text-muted-foreground">{run.reason}</p>
      </div>
    );
  return <FollowedRun runId={run.id} />;
}

// The run's status, read every five seconds as the run's own page reads it,
// until it ends; then what every attempt spent and Explain the result. No
// model call is made while it follows.
function FollowedRun({ runId }: { runId: string }) {
  const header = useRunHeader(runId);
  if (header.isPending)
    return (
      <div role="status">
        <span className="sr-only">{copy.runLoading}</span>
        <Skeleton className="h-5 w-40" />
      </div>
    );
  if (header.isError)
    return (
      <p className="text-xs text-muted-foreground">
        {copy.runUnavailable} {writeErrorMessage(header.error)}
      </p>
    );
  return <RunState header={header.data} />;
}

function RunState({ header }: { header: SimulationRunHeader }) {
  const ended = header.execution.state === 'ended';
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <StatusBadge status={statusOf(header.execution)} />
        <span>{header.agent + ' · ' + header.model}</span>
        {ended ? <RunSpend runId={header.runId} /> : null}
      </div>
      {ended ? (
        <>
          <Link
            href={routes.execution(header.runId)}
            className="text-xs underline underline-offset-2"
          >
            {copy.openRun}
          </Link>
          <ExplainResult
            runId={header.runId}
            name={header.agent + ' · ' + header.model}
          />
        </>
      ) : null}
    </div>
  );
}

// The word Executions shows for the run: Waiting until a runner claims it,
// Running until it ends, then how it ended.
function statusOf(
  execution: SimulationRunHeader['execution'],
): SimulationRunStatus {
  if (execution.state === 'queued') return 'waiting';
  if (execution.ending === null) return 'running';
  return STATUS_OF_ENDING[execution.ending];
}

// What the ended run spent with every attempt counted: "Nothing spent" when
// no attempt ran the agent, "Not priced" when any spend is unknown, never $0
//.
function RunSpend({ runId }: { runId: string }) {
  const attempts = useRunAttempts(runId, false);
  if (attempts.isPending) return <Skeleton className="h-4 w-16" />;
  if (attempts.isError)
    return (
      <span className="text-muted-foreground">
        {writeErrorMessage(attempts.error)}
      </span>
    );
  const spend = runSpendOf(attempts.data);
  if (spend.kind === 'nothing')
    return <span className="text-muted-foreground">{copy.nothingSpent}</span>;
  if (spend.kind === 'not_priced')
    return <span className="text-muted-foreground">{copy.notPricedSpend}</span>;
  return <span>{copy.spent(formatUsd(spend.usd))}</span>;
}

// Asks the chat, in this conversation, to explain the run, with the run as
// the record whatever page is open. It is a question, so a reached limit
// shows its note here as it does under Send.
function ExplainResult({ runId, name }: { runId: string; name: string }) {
  const chat = useChat();
  const [asked, setAsked] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <div>
        <Button
          size="sm"
          variant="outline"
          disabled={!chat.canAsk || chat.writing || chat.asking.isPending}
          onClick={() => {
            setAsked(true);
            chat.ask(copy.explainQuestion, {
              record: { kind: 'run', id: runId, name },
            });
          }}
        >
          {copy.explain}
        </Button>
      </div>
      {chat.unavailableReason ? (
        <p className="text-xs text-muted-foreground">
          {chat.unavailableReason}
        </p>
      ) : null}
      {asked && chat.asking.isError ? (
        <p role="alert" className="text-[12px] text-[var(--color-text-danger)]">
          {writeErrorMessage(chat.asking.error)}
        </p>
      ) : null}
    </div>
  );
}
