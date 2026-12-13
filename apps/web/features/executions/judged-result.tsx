'use client';

import { useState, type ReactNode } from 'react';
import {
  SIMULATION_RESULT_VALUES as values,
  type SimulationRecordObservability,
  type SimulationRunResults,
} from '@agentrail/contracts';
import { Check, ChevronDown, ChevronUp, Minus, X } from 'lucide-react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@agentrail/ui/components/alert';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@agentrail/ui/components/card';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@agentrail/ui/components/collapsible';
import { CountBadge } from '@agentrail/ui/components/count-badge';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { cn } from '@agentrail/ui/lib/utils';
import { judgingCopy as copy } from './judging-copy';
import { conclusionPresentation, JudgingStatus } from './judging';

type Section = SimulationRunResults['sections'][number];
type Item = Section['items'][number];

const excludedFaults: ReadonlySet<Item['faultClass']> = new Set([
  'agent_mistake',
  'protocol_probe',
  'expected_gate_cleared',
]);

const flagDescriptions = new Map([
  ['ambiguous_unlisted_product', copy.ambiguousChoice],
  ['succeeded_without_attempt', copy.inconsistentSteps],
  ['unclassified_product_error', copy.missingFault],
  ['host_visited_mismatch', copy.hostVisitedMismatch],
]);

const observabilityTone: Record<
  SimulationRecordObservability,
  'success' | 'warning' | 'neutral'
> = {
  complete: 'success',
  partial_network: 'warning',
  partial_stream: 'warning',
  unobservable: 'neutral',
};

function items(results: SimulationRunResults, kind: Section['kind']) {
  return (
    results.sections.find(
      (section) =>
        section.kind === kind &&
        (section.state === 'judged' || section.state === 'earlier_version'),
    )?.items ?? []
  );
}

function workflowSteps(results: SimulationRunResults) {
  const attempted = items(results, 'step_attempted');
  const succeeded = items(results, 'step_succeeded');
  const completed = new Map(
    succeeded.map((item) => [item.subject, item.value]),
  );
  const attempts = new Map(attempted.map((item) => [item.subject, item.value]));
  const names = new Set([...attempts.keys(), ...completed.keys()]);
  if (names.size > 0) {
    return [...names].flatMap((name) => {
      if (name === null) return [];
      const tried = attempts.get(name);
      const done = completed.get(name);
      const state: keyof typeof stepPresentation =
        done === values.yes
          ? 'succeeded'
          : tried === values.no
            ? 'notAttempted'
            : tried === values.yes && done === values.no
              ? 'stepFailed'
              : tried === values.yes
                ? 'attempted'
                : 'unknown';
      return [{ name, state }];
    });
  }
  return items(results, 'step_reached').flatMap((item) => {
    if (item.subject === null) return [];
    const state: keyof typeof stepPresentation =
      item.value === values.yes
        ? 'reached'
        : item.value === values.no
          ? 'notReached'
          : 'unknown';
    return [{ name: item.subject, state }];
  });
}

const stepPresentation = {
  succeeded: {
    icon: Check,
    tone: 'success',
    border: 'border-[var(--dot-success)]',
  },
  reached: {
    icon: Check,
    tone: 'success',
    border: 'border-[var(--dot-success)]',
  },
  stepFailed: {
    icon: X,
    tone: 'error',
    border: 'border-[var(--color-border-danger)]',
  },
  attempted: {
    icon: Minus,
    tone: 'warning',
    border: 'border-[var(--dot-warning)]',
  },
  notAttempted: {
    icon: Minus,
    tone: 'neutral',
    border: 'border-border',
  },
  notReached: {
    icon: Minus,
    tone: 'neutral',
    border: 'border-border',
  },
  unknown: {
    icon: Minus,
    tone: 'neutral',
    border: 'border-border',
  },
} as const;

function ResultCard({
  title,
  count,
  children,
}: {
  title: string;
  count?: string | number | undefined;
  children: ReactNode;
}) {
  return (
    <Card size="sm">
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
        {count !== undefined ? <CountBadge>{count}</CountBadge> : null}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

export function JudgedResult({
  results,
  stoppedCause,
  onOpenLog,
}: {
  results: SimulationRunResults;
  tokens?: string | null;
  duration?: string | null;
  stoppedCause: string | null;
  onOpenLog: (seq: number | null) => void;
}) {
  const { askType, judgingStatus } = results;
  const isJob = askType === 'job';
  const isComparison = askType === 'comparison';
  const hasScorecard =
    (isComparison || askType === 'info') &&
    (judgingStatus === 'judged' || judgingStatus === 'partial');
  const steps = isJob ? workflowSteps(results) : [];
  const failedStep = steps.find((step) => step.state === 'stepFailed');
  const allErrors = isJob ? items(results, 'product_error') : [];
  const errors = allErrors.filter(
    (item) => !excludedFaults.has(item.faultClass),
  );
  const noiseErrors = allErrors.filter((item) =>
    excludedFaults.has(item.faultClass),
  );
  const reasons = isComparison
    ? items(results, 'reason_against').filter((item) => item.evidence !== null)
    : [];
  const hasPrimaryEvidence =
    steps.length > 0 ||
    errors.length > 0 ||
    noiseErrors.length > 0 ||
    reasons.length > 0;
  const discoveryFacts = hasScorecard ? discoveryScorecardFacts(results) : [];
  const jobSignals = isJob ? jobProductSignalFacts(results) : [];
  const hasRightRail = discoveryFacts.length > 0 || jobSignals.length > 0;

  return (
    <div className="flex flex-col gap-4">
      <ConclusionCard
        results={results}
        failedStep={failedStep?.name}
        stoppedCause={stoppedCause}
        onOpenLog={onOpenLog}
      />
      {hasPrimaryEvidence || hasRightRail ? (
        <div className="flex min-w-0 flex-col gap-4">
          {hasPrimaryEvidence ? (
            <div className="flex min-w-0 flex-col gap-4">
              {steps.length ? (
                <ResultCard
                  title={copy.steps}
                  count={`${String(steps.filter((s) => s.state === 'succeeded' || s.state === 'reached').length)} / ${String(steps.length)}`}
                >
                  <ol className="flex gap-3 overflow-x-auto">
                    {steps.map(({ name, state }) => {
                      const {
                        icon: Icon,
                        tone,
                        border,
                      } = stepPresentation[state];
                      return (
                        <li
                          key={name}
                          className={cn(
                            'flex min-w-32 flex-1 flex-col gap-2 border-t-2 pt-2',
                            border,
                          )}
                        >
                          <span className="text-sm font-medium">{name}</span>
                          <StatusPill tone={tone}>
                            <Icon aria-hidden="true" className="size-3" />
                            {copy[state]}
                          </StatusPill>
                        </li>
                      );
                    })}
                  </ol>
                </ResultCard>
              ) : null}
              {errors.length || noiseErrors.length ? (
                <ResultCard
                  title={copy.wrong}
                  count={errors.length > 0 ? errors.length : undefined}
                >
                  <div className="flex flex-col gap-4">
                    {errors.map((item, index) => (
                      <ErrorEntry
                        key={`${String(item.seq ?? 'none')}-${String(index)}`}
                        item={item}
                        onOpenLog={onOpenLog}
                      />
                    ))}
                    {noiseErrors.length ? (
                      <FilteredNoiseSection
                        items={noiseErrors}
                        onOpenLog={onOpenLog}
                      />
                    ) : null}
                  </div>
                </ResultCard>
              ) : null}
              {reasons.length ? (
                <ResultCard title={copy.reasons} count={reasons.length}>
                  <div className="flex flex-col gap-4">
                    {reasons.map((item, index) => (
                      <figure
                        key={`${String(item.seq ?? 'none')}-${String(index)}`}
                        className="flex flex-col gap-2 border-b border-border pb-3 last:border-b-0 last:pb-0"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          {item.value && item.value !== item.evidence ? (
                            <figcaption className="text-sm font-medium">
                              {item.value}
                            </figcaption>
                          ) : item.subject ? (
                            <figcaption className="text-sm font-medium">
                              {item.subject}
                            </figcaption>
                          ) : null}
                          {item.subject &&
                          item.value &&
                          item.value !== item.evidence ? (
                            <Badge variant="neutral">{item.subject}</Badge>
                          ) : null}
                        </div>
                        <blockquote className="rounded-r-sm border-l-2 border-[var(--color-border-strong)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm break-words text-muted-foreground">
                          {item.evidence}
                        </blockquote>
                        <LogLink item={item} onOpenLog={onOpenLog} />
                      </figure>
                    ))}
                  </div>
                </ResultCard>
              ) : null}
            </div>
          ) : null}
          {hasRightRail ? (
            <div className="flex min-w-0 flex-col gap-4">
              {discoveryFacts.length ? (
                <ResultCard title={copy.discoveryScorecard}>
                  <LedgerList facts={discoveryFacts} />
                </ResultCard>
              ) : null}
              {jobSignals.length ? (
                <ResultCard title={copy.productSignals}>
                  <LedgerList facts={jobSignals} />
                </ResultCard>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ErrorEntry({
  item,
  onOpenLog,
}: {
  item: Item;
  onOpenLog: (seq: number | null) => void;
}) {
  return (
    <div className="flex flex-col gap-2 border-b border-border pb-3 last:border-b-0 last:pb-0">
      <FactList
        facts={[
          {
            label: copy.tried,
            value: [item.subjectHost ?? item.subject, item.requestSummary]
              .filter(Boolean)
              .join(' · '),
          },
          {
            label: copy.replied,
            value: [item.value, item.replySummary].filter(Boolean).join(' · '),
          },
          {
            label: copy.fault,
            value: item.faultClass ? copy.faults[item.faultClass] : null,
          },
        ]}
      />
      <LogLink item={item} onOpenLog={onOpenLog} />
    </div>
  );
}

function FilteredNoiseSection({
  items: noiseItems,
  onOpenLog,
}: {
  items: readonly Item[];
  onOpenLog: (seq: number | null) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full justify-between text-xs text-muted-foreground"
        >
          <span>{copy.filteredNoise(noiseItems.length)}</span>
          {open ? (
            <ChevronUp aria-hidden="true" className="size-3.5" />
          ) : (
            <ChevronDown aria-hidden="true" className="size-3.5" />
          )}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-3 flex flex-col gap-3 rounded-sm border border-border bg-[var(--color-bg-subtle)] p-3">
        {noiseItems.map((item, index) => (
          <ErrorEntry
            key={`${String(item.seq ?? 'none')}-${String(index)}`}
            item={item}
            onOpenLog={onOpenLog}
          />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

type Conclusion = ReturnType<typeof conclusionPresentation> | null;

function ConclusionCard({
  results,
  failedStep,
  stoppedCause,
  onOpenLog,
}: {
  results: SimulationRunResults;
  failedStep: string | undefined;
  stoppedCause: string | null;
  onOpenLog: (seq: number | null) => void;
}) {
  const choiceItem = items(results, 'final_choice')[0];
  const choice = choiceItem?.value;
  const conclusion = results.conclusion
    ? conclusionPresentation(results.conclusion, {
        brand: choice === values.absentProductName ? undefined : choice,
        failedStep,
      })
    : null;

  return (
    <ResultCard title={copy.conclusion}>
      <div className="flex flex-col gap-3">
        <ConclusionHeadline results={results} conclusion={conclusion} />
        {stoppedCause ? <p className="text-sm">{stoppedCause}</p> : null}
        {results.askType === 'comparison' && choiceItem?.evidence ? (
          <div className="flex flex-col gap-1.5">
            <blockquote className="rounded-r-sm border-l-2 border-[var(--color-border-strong)] bg-[var(--color-bg-subtle)] px-3 py-2 text-sm break-words text-muted-foreground">
              {choiceItem.evidence}
            </blockquote>
            <LogLink item={choiceItem} onOpenLog={onOpenLog} />
          </div>
        ) : null}
        <ClaimMismatch
          results={results}
          conclusion={conclusion}
          onOpenLog={onOpenLog}
        />
        {results.consistencyFlags.map((flag) => {
          const description = flagDescriptions.get(flag);
          return description ? (
            <Alert key={flag}>
              <AlertDescription>{description}</AlertDescription>
            </Alert>
          ) : null;
        })}
      </div>
    </ResultCard>
  );
}

function ConclusionHeadline({
  results,
  conclusion,
}: {
  results: SimulationRunResults;
  conclusion: Conclusion;
}) {
  const { judgingStatus, runValidity, recordObservability } = results;
  const headline =
    conclusion?.label ??
    (judgingStatus === null ? copy.notJudged : copy.statuses[judgingStatus]);
  const showStatus =
    judgingStatus !== null &&
    (conclusion !== null || judgingStatus === 'skipped');
  const checking = judgingStatus === 'queued' || judgingStatus === 'judging';

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {conclusion ? (
            <StatusPill tone={conclusion.tone}>{headline}</StatusPill>
          ) : showStatus ? null : (
            <p className="font-medium">{headline}</p>
          )}
          {showStatus ? (
            <JudgingStatus status={judgingStatus} validity={runValidity} />
          ) : null}
        </div>
        {recordObservability ? (
          <StatusPill tone={observabilityTone[recordObservability]}>
            {copy.observability[recordObservability]}
          </StatusPill>
        ) : null}
      </div>
      {checking ? (
        <p className="text-sm text-muted-foreground">{copy.checking}</p>
      ) : null}
      {judgingStatus === 'unobservable' ? (
        <p className="text-sm text-muted-foreground">{copy.unobservable}</p>
      ) : null}
    </>
  );
}

function visitedHostsValue(results: SimulationRunResults): string {
  return items(results, 'company_host_visited')
    .filter((item) => item.value === values.yes)
    .map((item) => item.subject)
    .filter(Boolean)
    .join(', ');
}

function visitedDocsValue(results: SimulationRunResults): string {
  return [
    ...new Set(
      items(results, 'visited_docs').flatMap((item) => {
        const detail =
          item.value !== '' &&
          item.value !== values.yes &&
          item.value !== values.no
            ? item.value
            : (item.subjectHost ?? item.subject);
        return detail ? [detail] : [];
      }),
    ),
  ].join(', ');
}

function mentionedProductsValue(results: SimulationRunResults): string {
  return [
    ...new Set(
      items(results, 'mentioned')
        .filter((item) => item.value === values.yes)
        .flatMap((item) => (item.subject ? [item.subject] : [])),
    ),
  ].join(', ');
}

function parseNonNegativeInt(raw: string | undefined): number | null {
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return null;
  return Number.parseInt(raw.trim(), 10);
}

function researchDepthValue(results: SimulationRunResults): string | null {
  const searches = parseNonNegativeInt(
    items(results, 'searches_before_answer')[0]?.value,
  );
  const pages = parseNonNegativeInt(
    items(results, 'pages_before_answer')[0]?.value,
  );
  const parts = [
    searches !== null ? copy.searchCount(searches) : null,
    pages !== null ? copy.pageCount(pages) : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function discoveryScorecardFacts(results: SimulationRunResults) {
  const visited = visitedHostsValue(results);
  const docs = visitedDocsValue(results);
  const mentioned = mentionedProductsValue(results);
  return [
    { label: copy.visitedSite, value: visited || copy.no },
    { label: copy.readDocs, value: docs || copy.no },
    { label: copy.mentioned, value: mentioned || copy.none },
    { label: copy.researchDepth, value: researchDepthValue(results) },
  ];
}

function jobProductSignalFacts(results: SimulationRunResults) {
  return [
    { label: copy.visitedSite, value: visitedHostsValue(results) },
    { label: copy.readDocs, value: visitedDocsValue(results) },
    {
      label: copy.used,
      value: [
        ...new Set(
          items(results, 'used_product').flatMap((item) =>
            item.subject ? [item.subject] : [],
          ),
        ),
      ].join(', '),
    },
    {
      label: copy.surface,
      value: items(results, 'surface_used')
        .map((item) => item.subject ?? item.value)
        .join(', '),
    },
  ].filter((fact) => fact.value !== '');
}

function ClaimMismatch({
  results,
  conclusion,
  onOpenLog,
}: {
  results: SimulationRunResults;
  conclusion: Conclusion;
  onOpenLog: (seq: number | null) => void;
}) {
  if (
    results.askType !== 'job' ||
    conclusion?.tone === 'success' ||
    conclusion?.tone === 'warning'
  )
    return null;

  const outcome = items(results, 'outcome')[0];
  const claim = items(results, 'claimed_outcome').find(
    (item) =>
      item.value === values.claimedDone ||
      item.value === values.claimedDoneMismatch,
  );
  if (!claim || !outcome) return null;

  return (
    <Alert variant="warning">
      <AlertTitle>{copy.claimedDone}</AlertTitle>
      <AlertDescription>
        {claim.evidence ? <blockquote>{claim.evidence}</blockquote> : null}
        <p>{copy.saw(outcome.value)}</p>
        <LogLink item={claim} onOpenLog={onOpenLog} />
      </AlertDescription>
    </Alert>
  );
}

function LedgerList({
  facts,
}: {
  facts: { label: string; value: string | null | undefined }[];
}) {
  return (
    <dl className="flex flex-col gap-2.5 text-sm">
      {facts.map(({ label, value }) => (
        <div
          key={label}
          className="flex items-baseline justify-between gap-3 border-b border-border pb-2 last:border-b-0 last:pb-0"
        >
          <dt className="shrink-0 text-muted-foreground">{label}</dt>
          <dd className="text-right font-medium break-words">{value || '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

function FactList({
  facts,
}: {
  facts: { label: string; value: string | null | undefined }[];
}) {
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-3 text-sm">
      {facts.map(({ label, value }) => (
        <div key={label} className="min-w-0">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium break-words">{value || '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

function LogLink({
  item,
  onOpenLog,
}: {
  item: Item;
  onOpenLog: (seq: number | null) => void;
}) {
  return (
    <Button
      variant="link"
      size="sm"
      className="w-fit px-0"
      onClick={() => onOpenLog(item.seq)}
    >
      {copy.log}
    </Button>
  );
}
