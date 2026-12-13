'use client';

import type { ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type {
  AgentReadinessOtherCheck,
  AgentReadinessScanCheck,
  AgentReadinessScanFinding,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import {
  countedCouldntCheck,
  familyName,
  type CheckEntry,
} from './check-groups';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { readinessTerms as terms, scanCopy as copy } from './copy';
import {
  FilteredFindingsTable,
  FindingsTable,
  FixSteps,
} from './findings-table';
import { CheckFixPrompt } from './fix-actions';
import { checkBadge, pointsText } from './format';

type FindingSelection = {
  scanId: string;
  selected: ReadonlySet<string>;
  onSelect: (findingIds: readonly string[], on: boolean) => void;
  onEvidence: (evidenceId: string) => void;
};

type Stepper = {
  // Where the check sits among those listed; none while the list hides it.
  position: { index: number; total: number } | undefined;
  onPrevious: (() => void) | undefined;
  onNext: (() => void) | undefined;
};

// The chosen check in full: its result and what it looked at, how to fix it,
// and its findings, which can be selected for the fix prompt. The head, with
// previous and next, stays put from check to check, so a pressed button
// keeps focus; the body below scrolls and opens each check at its top.
export function CheckDetail({
  entry,
  findings,
  position,
  onPrevious,
  onNext,
  ...selection
}: {
  entry: CheckEntry;
  findings: readonly AgentReadinessScanFinding[];
} & Stepper &
  FindingSelection) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-2.5 border-b px-6 pt-5 pb-4">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {entry.kind === 'check' ? (
              <CheckBadges check={entry.check} />
            ) : (
              <>
                <Badge variant="neutral">{copy.otherChecks}</Badge>
                <Badge variant="label">{copy.neverCounts}</Badge>
              </>
            )}
          </div>
          <CheckStepper
            position={position}
            onPrevious={onPrevious}
            onNext={onNext}
          />
        </div>
        <h2 className="text-lg leading-[26px] font-semibold break-words">
          {entry.kind === 'check' ? entry.check.name : familyName(entry.family)}
        </h2>
        {entry.kind === 'check' ? (
          <p className="text-[13px]">{entry.check.detail}</p>
        ) : null}
      </div>
      <div
        key={entry.id}
        className="flex min-h-0 flex-1 flex-col gap-[22px] overflow-y-auto px-6 pt-5 pb-7 text-[13px]"
      >
        {entry.kind === 'check' ? (
          <ScoredCheck check={entry.check} findings={findings} {...selection} />
        ) : (
          <Family family={entry.family} findings={findings} {...selection} />
        )}
      </div>
    </div>
  );
}

function CheckBadges({ check }: { check: AgentReadinessScanCheck }) {
  return (
    <>
      <Badge variant={checkBadge[check.status]}>
        {terms.checkStatuses[check.status]}
      </Badge>
      <Badge variant="neutral">{copy.tiers[check.tier]}</Badge>
      <InfoTip label={aboutLabel(copy.tier)}>{tooltips.glossary.tier}</InfoTip>
      {check.label ? (
        <>
          <Badge variant="label">{copy.labels[check.label]}</Badge>
          <InfoTip label={aboutLabel(copy.labels[check.label])}>
            {copy.notCountedHint}
          </InfoTip>
        </>
      ) : null}
      {check.bonus ? (
        <>
          <Badge variant="label">{copy.bonus}</Badge>
          <InfoTip label={aboutLabel(copy.bonus)}>{copy.bonusHint}</InfoTip>
        </>
      ) : null}
      <span className="text-xs text-[var(--color-text-tertiary)]">
        {terms.layers[check.layer]}
      </span>
    </>
  );
}

function CheckStepper({ position, onPrevious, onNext }: Stepper) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      {position ? (
        <span className="mr-1.5 text-xs text-[var(--color-text-tertiary)] tabular-nums">
          {copy.position(position.index, position.total)}
        </span>
      ) : null}
      <Button
        type="button"
        size="icon-xs"
        variant="secondary"
        aria-label={copy.previousCheck}
        title={copy.previousCheck}
        disabled={onPrevious === undefined}
        onClick={onPrevious}
      >
        <ChevronUp aria-hidden="true" />
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="secondary"
        aria-label={copy.nextCheck}
        title={copy.nextCheck}
        disabled={onNext === undefined}
        onClick={onNext}
      >
        <ChevronDown aria-hidden="true" />
      </Button>
    </div>
  );
}

// What a check earned. A not-applicable check, and a couldn't-check one that
// did not count, is left out of the score; an emerging or beta one never
// counts.
function pointsFact(check: AgentReadinessScanCheck) {
  if (
    check.status === 'not_applicable' ||
    (check.status === 'couldnt_check' && !countedCouldntCheck(check))
  )
    return copy.leftOutPoints;
  if (check.label) return copy.notCounted;
  return copy.earnedOf(pointsText(check.earned), check.points);
}

function ScoredCheck({
  check,
  findings,
  scanId,
  ...selection
}: {
  check: AgentReadinessScanCheck;
  findings: readonly AgentReadinessScanFinding[];
} & FindingSelection) {
  const gain = check.fixGain ?? 0;
  return (
    <>
      <dl className="grid grid-cols-3 rounded-md border">
        <Fact label={copy.points}>{pointsFact(check)}</Fact>
        <Fact label={copy.ifFixedTitle}>
          {gain > 0 ? (
            <>
              <span className="font-numeric text-[var(--color-text-success)]">
                +{String(gain)}
              </span>{' '}
              <span className="text-[13px] font-normal text-muted-foreground">
                {copy.toTheScore}
              </span>
            </>
          ) : (
            <span className="text-[var(--color-text-tertiary)]">—</span>
          )}
        </Fact>
        <Fact label={copy.findings}>
          <span className="font-numeric">{findings.length}</span>
        </Fact>
      </dl>
      <div className="flex flex-col gap-1">
        <h3 className="text-xs font-medium text-muted-foreground">
          {copy.whatWeChecked}
        </h3>
        <p>{check.whatWeChecked}</p>
      </div>
      <FixSteps fixes={check.fix} />
      <CheckFixPrompt
        scanId={scanId}
        findingIds={findings.map((finding) => finding.findingId)}
      />
      <div className="flex min-w-0 flex-col gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">
          {copy.checkFindings(findings.length)}
        </h3>
        {findings.length === 0 ? (
          <p className="text-muted-foreground">{copy.noCheckFindings}</p>
        ) : (
          <FindingsTable findings={findings} {...selection} />
        )}
      </div>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 border-l px-3.5 py-2.5 first:border-l-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-[15px] font-semibold">{children}</dd>
    </div>
  );
}

// An earlier family: its fix steps and its findings, filtered by result.
function Family({
  family,
  findings,
  scanId,
  ...selection
}: {
  family: AgentReadinessOtherCheck;
  findings: readonly AgentReadinessScanFinding[];
} & FindingSelection) {
  return (
    <>
      <FixSteps fixes={family.fix} />
      <CheckFixPrompt
        scanId={scanId}
        findingIds={findings.map((finding) => finding.findingId)}
      />
      <div className="flex min-w-0 flex-col gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">
          {copy.checkFindings(findings.length)}
        </h3>
        <FilteredFindingsTable findings={findings} {...selection} />
      </div>
    </>
  );
}
