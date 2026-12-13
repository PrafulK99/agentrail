'use client';

import Link from 'next/link';
import type {
  SimulationExecution,
  SimulationRecordingSummary,
} from '@agentrail/contracts';
import { useState } from 'react';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@agentrail/ui/components/tooltip';
import { routes } from '../../lib/routes';
import { agentLabel, timeAgo } from '../executions/format';
import { clock } from '../executions/journey-view';
import { StatusBadge } from '../executions/status-badge';
import { AgentLogo } from '../simulations/agent-logo';
import { sessionReplayCopy as copy } from './copy';

const cardLayout =
  'grid grid-cols-[minmax(0,4fr)_minmax(6rem,1.05fr)_minmax(0,3fr)_minmax(3rem,0.65fr)] items-center gap-3 rounded-lg border bg-[var(--color-bg-surface)] px-4 py-3.5';

export function RecordingsList({
  recordings,
  loading,
}: {
  recordings: readonly SimulationExecution[];
  loading: boolean;
}) {
  const [now] = useState(() => Date.now());
  if (loading) {
    return (
      <div role="status" className={cardLayout}>
        <span className="sr-only">{copy.loading}</span>
        <Skeleton aria-hidden="true" className="h-8 w-3/4" />
        <Skeleton aria-hidden="true" className="h-5 w-16" />
        <Skeleton aria-hidden="true" className="h-6 w-full" />
        <Skeleton aria-hidden="true" className="h-4 w-8" />
      </div>
    );
  }
  return (
    <ul role="list" className="flex flex-col gap-2.5">
      {recordings.map((execution) => (
        <RecordingCard key={execution.runId} execution={execution} now={now} />
      ))}
    </ul>
  );
}

function RecordingCard({
  execution,
  now,
}: {
  execution: SimulationExecution;
  now: number;
}) {
  const { recording, recordingSummary } = execution;
  // The list asks for `recording=browser`, which answers every row with it.
  if (recording === undefined)
    throw new Error(`Run ${execution.runId} was listed without its recording.`);
  const href = routes.sessionReplayRun(
    execution.runId,
    recording.attemptNumber,
  );
  return (
    <li>
      <Link
        href={href}
        aria-label={execution.promptText}
        className={`${cardLayout} relative hover:bg-[var(--color-bg-highlight)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none`}
      >
        <div className="flex min-w-0 items-center gap-3">
          <div className="size-8 shrink-0">
            <AgentLogo
              agent={execution.agent}
              provider={execution.provider}
              className="size-8"
            />
          </div>
          <div className="min-w-0">
            <span className="line-clamp-2 text-sm leading-5 font-semibold break-words">
              {execution.promptText}
            </span>
            <p className="truncate text-xs text-muted-foreground">
              {agentLabel(execution.agent)} ·{' '}
              <time dateTime={execution.createdAt}>
                {timeAgo(execution.createdAt, now)}
              </time>
            </p>
          </div>
        </div>
        <StatusBadge status={execution.status} />
        <div className="min-w-0">
          {recordingSummary == null ||
          recordingSummary.segments.length === 0 ? (
            <div className="flex flex-col gap-1">
              <div aria-hidden="true" className="h-2 rounded-full bg-muted" />
              <p className="truncate text-xs text-muted-foreground">
                {copy.timelineUnavailable}
              </p>
            </div>
          ) : (
            <RecordingTimeline
              summary={recordingSummary}
              interrupted={execution.status === 'interrupted'}
            />
          )}
        </div>
        {recording.durationMs === null ? null : (
          <div className="text-right">
            <p className="text-xs text-muted-foreground">{copy.duration}</p>
            <p className="font-mono text-sm tabular-nums">
              {clock(recording.durationMs / 1000)}
            </p>
          </div>
        )}
      </Link>
    </li>
  );
}

function RecordingTimeline({
  summary,
  interrupted,
}: {
  summary: SimulationRecordingSummary;
  interrupted: boolean;
}) {
  const description = copy.summary(summary.pageCount, summary.endedOn);
  const scenes = summary.segments.map((segment, index) => {
    const dropOff = interrupted && index === summary.segments.length - 1;
    const detail = copy.scene(
      segment.label,
      clock(segment.durationSeconds),
      segment.failed && !dropOff,
    );
    return {
      ...segment,
      dropOff,
      detail: dropOff ? `${detail} · ${copy.interrupted}` : detail,
    };
  });
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <ol role="list" className="flex h-2 gap-0.5">
        {scenes.map((segment, index) => (
          <li
            key={index}
            className="min-w-px basis-0"
            style={{ flexGrow: segment.share }}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  aria-label={segment.detail}
                  className={
                    segment.dropOff
                      ? 'block h-full rounded-full bg-[var(--dot-warning)]'
                      : segment.failed
                        ? 'block h-full rounded-full border-b-2 border-current bg-[var(--color-bg-danger-solid)] text-[var(--color-bg-surface)]'
                        : segment.kind === 'terminal'
                          ? 'block h-full rounded-full bg-[var(--color-border-strong)]'
                          : 'block h-full rounded-full bg-[var(--color-border-strong)]/45'
                  }
                />
              </TooltipTrigger>
              <TooltipContent>{segment.detail}</TooltipContent>
            </Tooltip>
          </li>
        ))}
      </ol>
      <p className="truncate text-xs text-muted-foreground">{description}</p>
    </div>
  );
}
