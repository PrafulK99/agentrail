'use client';

import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight, XIcon } from 'lucide-react';
import type {
  JourneyAlertAnswer,
  JourneyAlertLineKind,
  JourneyAlertPeriod,
  JourneyAlertsTableResponse,
  JourneyAlertStopTableResponse,
  JourneyAlertTableRow,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Sheet,
  SheetBody,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@agentrail/ui/components/sheet';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { toast } from '@agentrail/ui/components/sonner';
import {
  useSetJourneyAlertStopMuted,
  useSetJourneyAlertStopState,
} from '../../api/journey-alerts/mutations';
import { useJourneyAlertStop } from '../../api/journey-alerts/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { alertsCopy as copy, answerWords, groupWords, sentence } from './copy';
import { placeOf, type StopPlace } from './model';
import { JobPanel, OutsidePanel } from './panels';
import { StopInspector } from './stop-inspector';

const s = copy.sheet;
const formatCount = (value: number) => value.toLocaleString('en-US');

type Stop = JourneyAlertStopTableResponse;

/**
 * One alert in the right-hand sheet, addressed by `?stop=`: its number,
 * title, category and reason; the facts; where agents stopped; the evidence;
 * and Mute and Mark as expected pinned in the footer. Previous and next step
 * through the table as it is; for an alert outside it, both are off. The
 * sheet reads the alert itself, so it stays open when an action moves the
 * alert to another tab.
 */
export function AlertSheet({
  open,
  stopId,
  row,
  alerts,
  period,
  now,
  onPrevious,
  onNext,
  onSelectStop,
  onClose,
  restoreFocus,
}: {
  open: boolean;
  stopId: string;
  /** The alert's row in the table, when the table holds it. */
  row: JourneyAlertTableRow | undefined;
  alerts: JourneyAlertsTableResponse | undefined;
  period: JourneyAlertPeriod;
  now: Date;
  onPrevious: (() => void) | undefined;
  onNext: (() => void) | undefined;
  onSelectStop: (workflowId: string, stopId: string) => void;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const detail = useJourneyAlertStop(stopId, period);
  const blocked = hasBlockingQueryError(detail);
  const stop = blocked ? undefined : detail.data;
  const place = alerts === undefined ? undefined : placeOf(alerts, stopId);
  const header = headerOf(row, stop, place);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <SheetContent
        showCloseButton={false}
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <SheetHeader className="gap-2 pr-3 pl-3">
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={s.previous}
              disabled={onPrevious === undefined}
              onClick={onPrevious}
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={s.next}
              disabled={onNext === undefined}
              onClick={onNext}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
            {header.number === undefined ? null : (
              <span className="px-1 font-mono text-xs text-muted-foreground">
                {copy.number(header.number)}
              </span>
            )}
            <SheetClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="ml-auto"
                aria-label={s.close}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </SheetClose>
          </div>
          <div className="flex flex-col gap-1 px-2">
            <SheetTitle className="text-base leading-6 font-semibold break-words">
              {header.title ?? s.fallbackTitle}
            </SheetTitle>
            {header.category === undefined ? null : (
              <p className="text-xs text-muted-foreground">
                {s.subtitle(header.category, header.reason)}
              </p>
            )}
          </div>
        </SheetHeader>
        <SheetBody>
          {blocked ? (
            <RequestError
              error={detail.error}
              message={readFailure(detail.error, copy.inspector.loadFailed)}
              retry={() => void detail.refetch()}
            />
          ) : stop === undefined ? (
            <div role="status" className="flex flex-col gap-3">
              <span className="sr-only">{copy.inspector.loading}</span>
              <Skeleton aria-hidden="true" className="h-12 w-full" />
              <Skeleton aria-hidden="true" className="h-24 w-full" />
              <Skeleton aria-hidden="true" className="h-32 w-full" />
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-6">
              <Facts
                stop={stop}
                before={row?.previousStopped ?? previousOf(place)}
              />
              <WhereAgentsStopped stop={stop} reason={header.reason} />
              <Section heading={s.evidence}>
                <Evidence
                  stop={stop}
                  place={place}
                  period={period}
                  now={now}
                  onSelectStop={onSelectStop}
                />
              </Section>
            </div>
          )}
        </SheetBody>
        <SheetFooter>
          <Actions
            stopId={stopId}
            status={stop ?? row}
            muted={stop?.muted ?? row?.muted}
          />
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/**
 * The header's words: the table row's when the table holds the alert,
 * otherwise worked out from the alert's own read the way the table words
 * them.
 */
function headerOf(
  row: JourneyAlertTableRow | undefined,
  stop: Stop | undefined,
  place: StopPlace | undefined,
): {
  number: number | undefined;
  title: string | undefined;
  category: string | undefined;
  reason: string;
} {
  if (row)
    return {
      number: row.number,
      title: row.title,
      category: copy.triage.categories[row.category],
      reason: row.reason,
    };
  if (stop === undefined)
    return {
      number: undefined,
      title: undefined,
      category: undefined,
      reason: '',
    };
  if (stop.kind === 'outside')
    return {
      number: stop.number,
      title: stop.host ?? undefined,
      category: copy.triage.categories.outside,
      reason: stop.answer === null ? '' : groupWords(stop.answer),
    };
  const { line, stepKey } = stop;
  // The contract gives every job stop its line and step.
  if (line === null || stepKey === null)
    throw new Error(`Job alert ${stop.stopId} has no line or step.`);
  const stepTitle = stop.stepTitle ?? stepKey;
  return {
    number: stop.number,
    title:
      place?.kind === 'job' ? `${place.job.title} → ${stepTitle}` : stepTitle,
    category: copy.triage.categories[line],
    reason: jobReason(line, place?.kind === 'job' ? place.line.answers : []),
  };
}

/**
 * A job alert's reason as the API words it for the table: its one answer,
 * each answer with its count (`Rejected it as invalid (422) ×11, refused
 * access (403) ×3`), or how it stopped.
 */
function jobReason(
  line: JourneyAlertLineKind,
  answers: readonly JourneyAlertAnswer[],
): string {
  const [only] = answers;
  if (only === undefined) return copy.reasons[line];
  if (answers.length === 1) return groupWords(only.answer);
  return sentence(
    answers
      .map(({ answer, count }) => `${answerWords(answer)} ×${String(count)}`)
      .join(', '),
  );
}

function previousOf(place: StopPlace | undefined): number | undefined {
  if (place === undefined) return undefined;
  return place.kind === 'job'
    ? place.line.previousStopped
    : place.stop.previousStopped;
}

function Section({
  heading,
  children,
}: {
  heading: string;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-semibold">{heading}</h3>
      {children}
    </section>
  );
}

/** "ChatGPT agent, Perplexity +5": the first two named, then how many more. */
function agentsWords(agents: Stop['agents']): string {
  const names = [
    ...new Set(agents.map((agent) => agent.name ?? copy.unnamedAgent)),
  ];
  if (names.length === 0) return s.none;
  if (names.length <= 2) return names.join(', ');
  return copy.triage.moreAgents(names.slice(0, 2), names.length - 2);
}

function Facts({ stop, before }: { stop: Stop; before: number | undefined }) {
  return (
    <dl className="grid grid-cols-3 gap-4">
      <Fact label={s.stopped}>{formatCount(stop.stopped)}</Fact>
      <Fact label={s.before}>
        {before === undefined ? s.none : formatCount(before)}
      </Fact>
      <Fact label={s.agents}>{agentsWords(stop.agents)}</Fact>
    </dl>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium break-words tabular-nums">
        {children}
      </dd>
    </div>
  );
}

/**
 * Outside a job, each failing request and how many journeys made it. In a
 * job, the last steps of the most recent journey with their time from its
 * first, then where it stopped.
 */
function WhereAgentsStopped({ stop, reason }: { stop: Stop; reason: string }) {
  if (stop.kind === 'outside') {
    const requests = stop.outsideBreakdown?.topRequests ?? [];
    return (
      <Section heading={s.where}>
        {requests.length === 0 ? (
          <p className="text-sm text-muted-foreground">{s.noRequests}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {requests.map((item) => (
              <li key={item.request} className="font-mono text-xs break-all">
                {s.request(item.request, item.count)}
              </li>
            ))}
          </ul>
        )}
      </Section>
    );
  }
  const journey = stop.recentJourney;
  const [first] = journey?.steps ?? [];
  const start = first === undefined ? 0 : Date.parse(first.at);
  const how =
    stop.line === 'did_not_continue'
      ? s.noNextStep
      : stop.line === 'waiting_on_sign_in'
        ? answerWords('401')
        : `${reason.charAt(0).toLowerCase()}${reason.slice(1)}`;
  return (
    <Section heading={s.where}>
      {journey === null || journey.steps.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {copy.inspector.noRecent}
        </p>
      ) : (
        <ol className="flex flex-col gap-1 text-sm">
          {journey.steps.map((step, index) => (
            <li
              key={`${step.at}:${String(index)}`}
              className="flex min-w-0 items-baseline gap-2"
            >
              <span className="w-12 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                {s.offset(
                  Math.max(0, Math.round((Date.parse(step.at) - start) / 1000)),
                )}
              </span>
              <span className="min-w-0 break-words">
                {step.jobStepTitle ??
                  step.tool ??
                  ([step.method, step.path].filter(Boolean).join(' ') ||
                    step.surface)}
              </span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                {step.failed
                  ? step.status === null
                    ? s.failed
                    : String(step.status)
                  : s.ok}
              </span>
            </li>
          ))}
          <li className="text-sm font-medium">{s.stoppedHere(how)}</li>
        </ol>
      )}
    </Section>
  );
}

/**
 * The app's evidence for the alert: for a job, its per-day chart, funnel and
 * agents beside the stop's own read; outside a job, the per-day chart beside
 * it. An alert the period's read does not hold shows the stop's read alone.
 */
function Evidence({
  stop,
  place,
  period,
  now,
  onSelectStop,
}: {
  stop: Stop;
  place: StopPlace | undefined;
  period: JourneyAlertPeriod;
  now: Date;
  onSelectStop: (workflowId: string, stopId: string) => void;
}) {
  if (place?.kind === 'job')
    return (
      <JobPanel
        job={place.job}
        stopId={stop.stopId}
        period={period}
        now={now}
        embedded
        onLine={(id) => onSelectStop(place.job.workflowId, id)}
      />
    );
  if (place?.kind === 'outside')
    return (
      <OutsidePanel stop={place.stop} period={period} now={now} embedded />
    );
  return (
    <StopInspector
      key={stop.stopId}
      stopId={stop.stopId}
      period={period}
      answers={[]}
      embedded
    />
  );
}

/**
 * Mute (Unmute when muted) and Mark as expected (Mark as open when
 * resolved), for the whole workspace. Each keeps the sheet open, says what
 * it did, and says the API's own words when it fails.
 */
function Actions({
  stopId,
  status,
  muted,
}: {
  stopId: string;
  status: Pick<Stop, 'state'> | undefined;
  muted: boolean | undefined;
}) {
  const stateWrite = useSetJourneyAlertStopState();
  const muteWrite = useSetJourneyAlertStopMuted();
  const busy = stateWrite.isPending || muteWrite.isPending;
  const onError = (error: unknown) => {
    toast.error(writeErrorMessage(error));
  };
  const resolved = status?.state === 'resolved';
  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={muted === undefined || busy}
        onClick={() => {
          const next = muted !== true;
          muteWrite
            .mutateAsync({ stopId, input: next })
            .then(() => toast.success(next ? s.muted : s.unmuted), onError);
        }}
      >
        {muted === true ? s.unmute : s.mute}
      </Button>
      <Button
        type="button"
        disabled={status === undefined || busy}
        onClick={() => {
          const next = resolved ? 'open' : 'resolved';
          stateWrite
            .mutateAsync({ stopId, input: next })
            .then(
              () =>
                toast.success(
                  next === 'resolved' ? s.markedExpected : s.markedOpen,
                ),
              onError,
            );
        }}
      >
        {resolved ? s.markOpen : s.markExpected}
      </Button>
    </>
  );
}
