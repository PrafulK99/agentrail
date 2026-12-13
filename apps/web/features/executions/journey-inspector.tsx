'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { Clock, Undo2 } from 'lucide-react';
import { cn } from '@agentrail/ui/lib/utils';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@agentrail/ui/components/tooltip';
import { routes } from '../../lib/routes';
import { executionDetailCopy, journeyCopy as copy } from './copy';
import { bytes } from './execution-network';
import { secondsLabel } from './format';
import { soFar, type JourneyReport } from './journey-report';
import { ACTION_ICONS, stageColour } from './journey-style';
import { clock, siteName, stepLabel } from './journey-view';

const { inspector: words } = copy;

// The selected step: its stage, label and time, the time until the next
// step, the stage it came back after, the call as recorded, whether it
// failed, how a page was found, what the run had done so
// far, the hosts it reached, and the way to it in the log.
export function JourneyInspector({
  runId,
  attempt,
  report,
  index,
  networkRecorded,
  onOpenLog,
}: {
  runId: string;
  // The attempt the journey read, whose log the link opens.
  attempt: number;
  report: JourneyReport;
  // The selected step's place in the report's order.
  index: number;
  // What the attempt's network record holds and leaves out; null with none.
  networkRecorded: string | null;
  // Called as the link is followed, so the log is what is shown.
  onOpenLog: () => void;
}) {
  const placed = report.order[index];
  if (placed === undefined) return null;
  const { step, stage } = placed;
  const Icon = ACTION_ICONS[step.action];
  const back = report.returns.find((entry) => entry.steps[0] === index);
  const page = step.web?.kind === 'page' ? step.web : null;
  return (
    <section
      aria-labelledby="journey-step"
      className="flex min-w-0 flex-col gap-3 self-start border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="flex items-center gap-1.5 font-semibold">
          <span
            aria-hidden="true"
            className="size-2"
            style={{ background: stageColour(stage) }}
          />
          {copy.stages[stage]}
        </span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {copy.stepPlace(clock(step.startSeconds), step.seq, step.lastSeq)}
        </span>
      </div>
      <h3
        id="journey-step"
        className={cn(
          'flex items-center gap-2 text-sm font-semibold',
          step.failed && 'text-destructive',
        )}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        {stepLabel(step, stage)}
      </h3>
      <ul className="flex flex-wrap gap-1.5 text-[11px]">
        <Tag icon={<Clock aria-hidden="true" className="size-3" />}>
          {words.untilNext(secondsLabel(report.gaps[index] ?? 0))}
        </Tag>
        {back?.after ? (
          <Tag icon={<Undo2 aria-hidden="true" className="size-3" />}>
            {words.backAfter(copy.stages[back.after])}
          </Tag>
        ) : null}
      </ul>
      <pre className="max-h-32 overflow-auto border bg-muted/40 px-2 py-1.5 font-mono text-xs whitespace-pre">
        {step.tool === null ? step.input : `${step.tool}(${step.input})`}
      </pre>
      {step.failed ? (
        <p className="text-[13px] text-destructive">{copy.failed}</p>
      ) : null}
      <SoFar counts={soFar(report, index)} />
      <div className="flex flex-col gap-3 border-t pt-3">
        {page ? (
          <Column label={copy.foundColumn}>
            <li>
              {page.site === null
                ? copy.found[page.found]
                : copy.foundOn(copy.found[page.found], siteName(page.site))}
            </li>
          </Column>
        ) : null}
        <StepNetwork step={step} networkRecorded={networkRecorded} />
      </div>
      <Link
        href={routes.executionStep(runId, step.seq, attempt)}
        scroll={false}
        onClick={onOpenLog}
        className="self-start text-xs text-muted-foreground hover:underline"
      >
        {copy.openInLog(step.seq)}
      </Link>
    </section>
  );
}

function Column({
  label,
  title,
  children,
}: {
  label: string;
  // What the column leaves out, in a tooltip on its label.
  title?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {title === undefined ? (
        <span className="text-xs text-muted-foreground">{label}</span>
      ) : (
        <Tooltip>
          <TooltipTrigger className="self-start text-xs text-muted-foreground underline decoration-dotted focus-visible:outline-2 focus-visible:outline-ring">
            {label}
          </TooltipTrigger>
          <TooltipContent>{title}</TooltipContent>
        </Tooltip>
      )}
      <ul className="flex flex-col gap-0.5 text-[13px]">{children}</ul>
    </div>
  );
}

function Tag({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-1 border px-1.5 py-0.5">
      {icon}
      {children}
    </li>
  );
}

// What the run had done by the end of the selected step.
function SoFar({ counts }: { counts: ReturnType<typeof soFar> }) {
  return (
    <div className="flex flex-col gap-1.5 border-t pt-3">
      <span className="font-mono text-[11px] tracking-[0.12em] text-muted-foreground uppercase">
        {words.soFar}
      </span>
      <dl className="grid grid-cols-3 gap-x-4 gap-y-2">
        {(
          [
            ['filesRead', counts.filesRead],
            ['filesEdited', counts.filesEdited],
            ['checks', counts.checks],
            ['failed', counts.failed],
            ['packages', counts.packages],
            ['hosts', counts.hosts],
          ] as const
        ).map(([key, count]) => (
          <div key={key} className="flex flex-col-reverse">
            <dt className="text-[11px] text-muted-foreground">
              {words.counts[key]}
            </dt>
            <dd
              className={cn(
                'font-mono text-lg font-semibold tabular-nums',
                key === 'failed' && count > 0 && 'text-destructive',
              )}
            >
              {count}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

// The hosts the network record shows while the step ran.
function StepNetwork({
  step,
  networkRecorded,
}: {
  step: JourneyReport['order'][number]['step'];
  networkRecorded: string | null;
}) {
  return (
    <Column label={words.networkDuring} title={networkRecorded ?? undefined}>
      {networkRecorded === null ? (
        <li className="text-muted-foreground">{copy.noNetworkRecord}</li>
      ) : step.network.length === 0 ? (
        <li className="text-muted-foreground">{copy.noConnections}</li>
      ) : (
        step.network.map((one) => (
          <li key={one.host} className="break-words">
            <span>
              {copy.networkHost(
                one.host,
                one.connections,
                executionDetailCopy.networkBytes(
                  bytes.format(one.sent),
                  bytes.format(one.received),
                ),
              )}
            </span>
          </li>
        ))
      )}
    </Column>
  );
}
