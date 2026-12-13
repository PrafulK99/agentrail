'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import type {
  SimulationAskType,
  SimulationExecution,
} from '@agentrail/contracts';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowLink,
  TableState,
} from '@agentrail/ui/components/table';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { routes } from '../../lib/routes';
import { AgentLogo } from '../simulations/agent-logo';
import { executionCopy as copy, executionDetailCopy } from './copy';
import { agentLabel, dateTime, timeAgo } from './format';
import { ranAt, resultPresentation } from './list-model';
import { ResultPill } from './result-pill';
import { conclusionPresentation, JudgingStatus, runGroup } from './judging';
import { judgingCopy } from './judging-copy';
import { usageFacts } from './usage';

function askTypeOf(execution: SimulationExecution): SimulationAskType | null {
  if (execution.askType !== null) return execution.askType;
  const group = runGroup(execution.conclusion);
  return group === 'other' ? null : group;
}

// Flat chronological Editorial Ledger: one row per run, never split into
// arbitrary per-page groups.
export function ExecutionTable({
  executions,
  readAt,
  loading,
  empty,
}: {
  executions: readonly SimulationExecution[];
  // When the list was read: times are told relative to it, so they move with
  // each refresh and none reads as still to come.
  readAt: number;
  loading: boolean;
  // What an empty list says; absent while it is not empty.
  empty?: { title: string; description?: string; action?: ReactNode };
}) {
  return (
    <Table presentation="people" className="min-w-[780px] table-fixed">
      <TableHeader data-tour="failedRun">
        <TableRow>
          <TableHead className="text-xs font-normal">{copy.prompt}</TableHead>
          <TableHead className="w-[11%] text-xs font-normal">
            {judgingCopy.typeColumn}
          </TableHead>
          <TableHead className="w-[15%] text-xs font-normal">
            {copy.agent}
          </TableHead>
          <TableHead className="w-[22%] text-xs font-normal">
            {judgingCopy.verdictColumn}
          </TableHead>
          <TableHead className="w-[9%] text-xs font-normal">
            {copy.spend}
          </TableHead>
          <TableHead className="w-[11%] text-xs font-normal">
            {copy.ran}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {executions.map((execution) => (
          <ExecutionRow
            key={execution.runId}
            execution={execution}
            now={readAt}
          />
        ))}
        {loading ? (
          <TableState columns={6} state="loading" title={copy.loading} />
        ) : null}
        {empty ? (
          <TableState
            columns={6}
            state="empty"
            illustration={<RaccoonIllustration />}
            {...empty}
          />
        ) : null}
      </TableBody>
    </Table>
  );
}

function VerdictCell({ execution }: { execution: SimulationExecution }) {
  const conclusion =
    execution.conclusion && conclusionPresentation(execution.conclusion);
  if (conclusion) {
    const sublabel =
      execution.judgingStatus === 'unobservable'
        ? judgingCopy.observability.unobservable
        : execution.judgingStatus !== null &&
            execution.judgingStatus !== 'judged' &&
            execution.judgingStatus !== 'skipped'
          ? judgingCopy.statuses[execution.judgingStatus]
          : null;
    return (
      <div className="flex flex-col items-start gap-1">
        <span
          className="text-sm font-medium"
          data-tone={conclusion.tone}
          style={{
            color: `var(--tone-${conclusion.tone}-ink, var(--color-text-primary))`,
          }}
        >
          {conclusion.label}
        </span>
        {sublabel ? (
          <span className="text-xs text-muted-foreground">{sublabel}</span>
        ) : null}
      </div>
    );
  }
  if (execution.judgingStatus !== null) {
    return (
      <JudgingStatus
        status={execution.judgingStatus}
        validity={execution.runValidity}
        presentation="text"
      />
    );
  }
  return <ResultPill result={resultPresentation(execution)} />;
}

function ExecutionRow({
  execution,
  now,
}: {
  execution: SimulationExecution;
  now: number;
}) {
  const at = ranAt(execution);
  const [title, ...excerptLines] = execution.promptText.trim().split(/\r?\n/u);
  const excerpt = excerptLines.join(' ').trim();
  const askType = askTypeOf(execution);
  const facts =
    execution.state === 'queued' ? null : usageFacts(execution.usage);
  return (
    <TableRow className="hover:bg-[var(--color-bg-highlight)]">
      <TableCell className="max-w-0 whitespace-normal">
        <TableRowLink>
          <Link
            href={routes.execution(execution.runId)}
            className="block text-sm leading-5 font-medium break-words whitespace-normal text-foreground"
          >
            <span className="line-clamp-2 font-semibold">{title}</span>
            {excerpt ? (
              <span className="mt-1 line-clamp-2 text-xs font-normal text-muted-foreground">
                {excerpt}
              </span>
            ) : null}
          </Link>
        </TableRowLink>
      </TableCell>
      <TableCell className="max-w-0">
        {askType ? (
          <span className="text-[13px] text-muted-foreground">
            {judgingCopy.askTypeBadge[askType]}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell className="max-w-0">
        <span className="flex min-w-0 items-center gap-2 text-[13px] font-medium">
          <AgentLogo
            agent={execution.agent}
            provider={execution.provider}
            className="size-4 shrink-0"
          />
          <span className="truncate">{agentLabel(execution.agent)}</span>
        </span>
      </TableCell>
      <TableCell className="whitespace-normal">
        <VerdictCell execution={execution} />
      </TableCell>
      <TableCell className="font-numeric text-sm font-semibold">
        {facts === null
          ? null
          : (facts.cost ?? (
              <span className="font-sans text-[13px] font-normal text-muted-foreground">
                {executionDetailCopy.notCounted}
              </span>
            ))}
      </TableCell>
      <TableCell className="text-[13px] text-muted-foreground">
        <span className="flex items-center justify-between gap-2">
          <time dateTime={at} title={dateTime.format(new Date(at))}>
            {timeAgo(at, now)}
          </time>
          <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />
        </span>
      </TableCell>
    </TableRow>
  );
}
