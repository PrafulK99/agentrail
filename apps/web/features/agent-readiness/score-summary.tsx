'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { Map as MapIcon } from 'lucide-react';
import type {
  AgentReadinessScanDetail,
  AgentReadinessScanView,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { routes } from '../../lib/routes';
import { durationOf } from '../executions/format';
import { countedCouldntCheck } from './check-groups';
import { readinessCopy, scanCopy as copy } from './copy';
import { addressHost, nextFixes, scanWhen } from './format';
import {
  CoverageTerm,
  GainBadge,
  GradeName,
  hasPrevious,
  ScoreDelta,
  ScoreRing,
} from './score-parts';

type Result = NonNullable<AgentReadinessScanDetail['result']>;

// The checks the score left out: not applicable, and couldn't check where
// the failed read did not count.
function leftOutCount(result: Result) {
  return result.checks.filter(
    (check) =>
      check.status === 'not_applicable' ||
      (check.status === 'couldnt_check' && !countedCouldntCheck(check)),
  ).length;
}

// A finished scan's head: its score and grade, the host it read and how the
// score moved, the way to its resource map, and what this scan covered.
export function ScanHero({
  scan,
  scans,
  result,
}: {
  scan: AgentReadinessScanView;
  // The newest scans read, for the finished scan before this one.
  scans: readonly AgentReadinessScanView[];
  result: Result;
}) {
  const [surface] = scan.surfaces;
  const pages = result.pageCoverage;
  const showDelta = hasPrevious(scan, scans);
  return (
    <section
      aria-label={readinessCopy.score}
      className="flex min-w-0 flex-col gap-4 rounded-md border px-6 py-5"
    >
      <div className="flex items-center gap-4">
        <ScoreRing score={result.score} grade={result.grade} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="text-xl font-semibold">
              {copy.title(scanWhen(scan))}
            </h1>
            <GradeName grade={result.grade} className="text-[15px] leading-6" />
          </div>
          {surface || showDelta ? (
            <p className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted-foreground">
              {surface ? <span>{addressHost(surface.url)}</span> : null}
              {surface && showDelta ? <span aria-hidden="true">·</span> : null}
              {showDelta ? <ScoreDelta scan={scan} scans={scans} /> : null}
            </p>
          ) : null}
        </div>
        <Button asChild size="sm" variant="secondary" className="shrink-0">
          <Link href={routes.agentReadinessResourceMap(scan.id)}>
            <MapIcon aria-hidden="true" />
            {copy.resourceMap}
          </Link>
        </Button>
      </div>
      <div className="flex flex-col gap-2 border-t pt-4">
        <h2 className="text-xs font-medium text-muted-foreground">
          {copy.thisScan}
        </h2>
        <dl className="grid grid-cols-3 gap-6 text-[13px]">
          {scan.claimedAt && scan.endedAt ? (
            <HeroFact label={copy.finishedIn}>
              {durationOf(scan.claimedAt, scan.endedAt)}
            </HeroFact>
          ) : null}
          <HeroFact label={copy.pages}>
            <span className="flex flex-wrap items-center gap-x-2">
              <span>{copy.pagesOf(pages.captured, pages.found)}</span>
              {scan.coverage ? <CoverageTerm coverage={scan.coverage} /> : null}
            </span>
          </HeroFact>
          <HeroFact label={copy.leftOut}>{leftOutCount(result)}</HeroFact>
        </dl>
      </div>
      {result.summary === null ? null : (
        <p className="text-[13px] text-muted-foreground">{result.summary}</p>
      )}
    </section>
  );
}

function HeroFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

// Every check whose fix adds points, largest first, in two columns; each
// opens its check below.
export function ScanFixNext({
  result,
  onCheck,
}: {
  result: Result;
  onCheck: (checkId: string) => void;
}) {
  const fixes = nextFixes(result.checks);
  if (fixes.length === 0) return null;
  return (
    <section
      aria-labelledby="scan-fix-next"
      className="flex flex-col gap-2 rounded-md border px-6 py-4"
    >
      <h2 id="scan-fix-next" className="text-sm font-semibold">
        {readinessCopy.fixNext}
      </h2>
      <ol className="grid grid-cols-2 gap-x-8">
        {fixes.map(({ check, gain }) => (
          <li
            key={check.id}
            className="flex min-w-0 items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] py-1.5"
          >
            <Button
              type="button"
              variant="link"
              className="h-6 min-w-0 justify-start px-0 text-[13px] text-foreground"
              onClick={() => onCheck(check.id)}
            >
              <span className="truncate">{check.name}</span>
            </Button>
            <GainBadge gain={gain} />
          </li>
        ))}
      </ol>
    </section>
  );
}
