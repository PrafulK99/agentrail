'use client';

import { useEffect, useRef, type ComponentType, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Activity,
  ArrowUpRight,
  Ban,
  Bot,
  CalendarDays,
  ChevronLeft,
  CircleCheck,
  Clock,
  Crosshair,
  Flag,
  Layers,
  MoreHorizontal,
  Shuffle,
  Tag,
  Target,
  Zap,
} from 'lucide-react';
import type {
  RecommendationDetail,
  RecommendationSummary,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@agentrail/ui/components/breadcrumb';
import { Button } from '@agentrail/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import { Pager } from '@agentrail/ui/components/pagination';
import { Progress } from '@agentrail/ui/components/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import type { useRecommendation } from '../../api/recommendations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { errorMessage } from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import { AgentLogo } from '../simulations/agent-logo';
import {
  CopyPromptButton,
  RecheckButton,
  RecommendationMenuItems,
} from './actions';
import { recommendationsCopy as copy } from './copy';
import { RecommendationDetailLoading } from './recommendations-loading';
import { RecommendationsError } from './recommendations-states';
import {
  pickedACompetitor,
  RecommendationStatusPill,
  shortDay,
} from './status';

type DetailQuery = ReturnType<typeof useRecommendation>;

/**
 * One recommendation as the whole page, addressed by `?recommendation=<id>`
 * on the list. The pager steps through the list as it is filtered; a deep
 * link to a recommendation outside that list shows no pager.
 */
export function RecommendationDetailPage({
  id,
  detail,
  summary,
  position,
  previousId,
  nextId,
  onNavigate,
  onBack,
}: {
  id: string;
  detail: DetailQuery;
  /** The row's own fields, so the header shows while the detail loads. */
  summary: RecommendationSummary | undefined;
  /** Where it sits in the filtered list, when it is in it. */
  position: { index: number; count: number } | undefined;
  previousId: string | undefined;
  nextId: string | undefined;
  onNavigate: (id: string) => void;
  onBack: () => void;
}) {
  const blocked = hasBlockingQueryError(detail);
  const item = blocked ? undefined : detail.data;
  const header = item ?? summary;
  const heading = useRef<HTMLHeadingElement>(null);

  // A new recommendation opens at its top, not where the last was scrolled,
  // and a keyboard or screen reader user lands on its headline.
  useEffect(() => {
    document.getElementById('main-content')?.scrollTo(0, 0);
    heading.current?.focus();
  }, [id]);

  return (
    <article
      className="flex flex-col gap-6"
      aria-busy={!blocked && item === undefined}
    >
      <DetailNav
        headline={header?.headline ?? copy.title}
        position={position}
        previousId={previousId}
        nextId={nextId}
        onNavigate={onNavigate}
        onBack={onBack}
      />

      <header className="flex flex-col gap-2">
        <div className="flex items-start gap-4">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
            <h2
              ref={heading}
              tabIndex={-1}
              className="text-[22px] leading-8 font-semibold break-words outline-none"
            >
              {header?.headline ?? copy.title}
            </h2>
            {header ? (
              <RecommendationStatusPill status={header.status} />
            ) : null}
          </div>
          {item ? <DetailActions item={item} /> : null}
        </div>
        {header ? (
          <p className="max-w-3xl text-sm leading-6 break-words text-muted-foreground">
            {header.line}
          </p>
        ) : null}
      </header>

      {blocked ? (
        <RecommendationsError
          title={copy.error.detailTitle}
          message={errorMessage(detail.error)}
          retry={() => {
            void detail.refetch();
          }}
        />
      ) : (
        <>
          {detail.isError && detail.data ? (
            <RequestError
              error={detail.error}
              message={errorMessage(detail.error)}
              presentation="refresh"
              retryLabel={copy.refresh}
              retry={() => {
                void detail.refetch();
              }}
            />
          ) : null}
          {item ? (
            <RecommendationDetailBody item={item} />
          ) : (
            <RecommendationDetailLoading />
          )}
        </>
      )}
    </article>
  );
}

/** The breadcrumb back to the list, and the pager through it. */
function DetailNav({
  headline,
  position,
  previousId,
  nextId,
  onNavigate,
  onBack,
}: {
  headline: string;
  position: { index: number; count: number } | undefined;
  previousId: string | undefined;
  nextId: string | undefined;
  onNavigate: (id: string) => void;
  onBack: () => void;
}) {
  return (
    <div className="flex items-center gap-4">
      <Breadcrumb className="min-w-0 flex-1">
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-muted-foreground"
                onClick={onBack}
              >
                <ChevronLeft aria-hidden="true" className="size-3.5" />
                {copy.backToList}
              </button>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem className="min-w-0">
            <BreadcrumbPage className="truncate text-foreground">
              {headline}
            </BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      {position ? (
        <Pager
          index={position.index}
          count={position.count}
          label={copy.position(position.index, position.count)}
          separator={copy.positionOf}
          previousLabel={copy.previous}
          nextLabel={copy.next}
          onPrevious={() => {
            if (previousId !== undefined) onNavigate(previousId);
          }}
          onNext={() => {
            if (nextId !== undefined) onNavigate(nextId);
          }}
        />
      ) : null}
    </div>
  );
}

/** Recheck when the API offers it, and the ⋯ menu. */
function DetailActions({ item }: { item: RecommendationDetail }) {
  const recheckOffered = item.actions.recheck !== null;
  return (
    <div className="flex shrink-0 items-center gap-2">
      {recheckOffered ? <RecheckButton id={item.id} /> : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="secondary"
            size="icon-sm"
            aria-label={copy.moreActions}
            data-tour="mark"
          >
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" width="actions">
          {/* Recheck is the button beside the menu, so it is not repeated. */}
          <RecommendationMenuItems
            id={item.id}
            status={item.status}
            recheckOffered={false}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function Section({
  title,
  tour,
  children,
}: {
  title: string;
  tour?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3" data-tour={tour}>
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

type Icon = ComponentType<{ className?: string; 'aria-hidden'?: 'true' }>;

function Figure({
  icon: FigureIcon,
  label,
  children,
}: {
  icon: Icon;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 px-5 py-4">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <FigureIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {label}
      </dt>
      <dd className="text-xl leading-7 font-semibold tabular-nums">
        {children}
      </dd>
    </div>
  );
}

/** A short bar of `part` out of `whole` beside the words that say it. */
function Share({
  part,
  whole,
  tone = 'you',
  children,
}: {
  part: number;
  whole: number;
  tone?: 'you' | 'competitor';
  children: ReactNode;
}) {
  return (
    <span className="flex items-center gap-2.5">
      <Progress
        aria-hidden="true"
        size="sm"
        tone={tone}
        value={whole === 0 ? 0 : Math.min(100, (part / whole) * 100)}
        className="w-12 shrink-0 rounded-full [&>[data-slot=progress-indicator]]:rounded-full"
      />
      <span className="tabular-nums">{children}</span>
    </span>
  );
}

const HTTP_REQUEST = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (\S+)$/u;

/**
 * Where the problem sits. A request place (`POST api.example.com/emails`)
 * shows its host, its method and its path; any other place is shown as is.
 */
function Place({ place }: { place: string }) {
  const match = HTTP_REQUEST.exec(place);
  const method = match?.[1];
  const address = match?.[2];
  if (method === undefined || address === undefined)
    return <span className="break-all">{place}</span>;
  const slash = address.indexOf('/');
  const host = slash < 0 ? address : address.slice(0, slash);
  const path = slash < 0 ? '' : address.slice(slash);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="break-all text-muted-foreground">{host}</span>
      <Badge variant="neutral" className="font-mono">
        {method}
      </Badge>
      {path ? <span className="break-all">{path}</span> : null}
    </span>
  );
}

/** "Claude Code · Opus 5.5" as the agent and its model. */
function splitPairName(name: string) {
  const at = name.indexOf(' · ');
  return at < 0
    ? { agent: name, model: undefined }
    : { agent: name.slice(0, at), model: name.slice(at + 3) };
}

function AgentName({ name }: { name: string }) {
  const { agent, model } = splitPairName(name);
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
      <AgentLogo
        agent={agent.toLowerCase().replaceAll(' ', '-')}
        provider={model ?? ''}
        className="size-4"
      />
      <span className="font-medium">{agent}</span>
      {model === undefined ? null : (
        <>
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
          <span className="font-mono text-xs">{model}</span>
        </>
      )}
    </span>
  );
}

/** One row per agent and model, joined across the three lists by its name. */
type AgentRow = {
  name: string;
  hit: { hit: number; reached: number } | undefined;
  choseYou: { chose: number; runs: number } | undefined;
  runs: RecommendationDetail['runs'];
};

function agentRows(item: RecommendationDetail): AgentRow[] {
  const rows = new Map<string, AgentRow>();
  const row = (name: string) => {
    const existing = rows.get(name);
    if (existing) return existing;
    const created: AgentRow = {
      name,
      hit: undefined,
      choseYou: undefined,
      runs: [],
    };
    rows.set(name, created);
    return created;
  };
  for (const pair of item.pairs)
    row(pair.name).hit = { hit: pair.hit, reached: pair.reached };
  for (const pair of item.choseProduct)
    row(pair.name).choseYou = { chose: pair.chose, runs: pair.runs };
  for (const run of item.runs)
    row(run.name).runs = [...row(run.name).runs, run];
  return [...rows.values()];
}

/** The runs that hit it, of the runs that reached its place, over every pair. */
function hitRunsOf(item: RecommendationDetail) {
  return item.pairs.reduce(
    (sum, pair) => ({
      hit: sum.hit + pair.hit,
      reached: sum.reached + pair.reached,
    }),
    { hit: 0, reached: 0 },
  );
}

function RecommendationDetailBody({ item }: { item: RecommendationDetail }) {
  const hitRuns = hitRunsOf(item);
  const agentsHit = item.pairs.filter((pair) => pair.hit > 0).length;
  const competitor = pickedACompetitor(item);
  const recheck = item.newestTest?.result?.recheck;
  return (
    <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col gap-7">
        <dl className="grid grid-cols-2 divide-x rounded-lg border bg-[var(--color-bg-subtle)] sm:grid-cols-4">
          <Figure
            icon={competitor ? Shuffle : Ban}
            label={competitor ? copy.chosenRuns : copy.hitRuns}
          >
            {copy.outOf(hitRuns.hit, hitRuns.reached)}
          </Figure>
          <Figure icon={CalendarDays} label={copy.daysSeen}>
            {copy.daysSeenValue(item.daysSeen)}
          </Figure>
          <Figure icon={Clock} label={copy.lastSeen}>
            {shortDay(item.lastSeenAt)}
          </Figure>
          <Figure icon={Bot} label={copy.agents}>
            {copy.outOf(agentsHit, item.pairs.length)}
          </Figure>
        </dl>

        <Section title={copy.place}>
          <div className="rounded-lg border bg-[var(--color-bg-surface)] px-4 py-3 font-mono text-sm">
            <Place place={item.place} />
          </div>
        </Section>

        {item.choices.length > 0 ? (
          <ChoseInstead item={item} reached={hitRuns.reached} />
        ) : null}

        <ByAgent item={item} />

        {recheck ? (
          <Section title={copy.recheckOutcomeTitle}>
            <p className="text-sm leading-6">
              {copy.recheckOutcome[recheck.outcome]}
            </p>
          </Section>
        ) : null}

        {item.proof ? (
          <Section title={copy.proof}>
            <p className="text-sm leading-6 break-words">
              {copy.proofCapability(item.proof.capabilityKey)}
            </p>
          </Section>
        ) : null}
      </div>

      <aside className="flex min-w-0 flex-col gap-6 self-start xl:sticky xl:top-0 xl:border-l xl:pl-8">
        <Section title={copy.fixPrompt} tour="fix">
          <div className="max-h-80 overflow-y-auto rounded-lg border bg-[var(--color-bg-subtle)] p-4 text-sm leading-6 break-words whitespace-pre-wrap">
            {item.prompt}
          </div>
          <div>
            <CopyPromptButton id={item.id} />
          </div>
        </Section>
        <div className="border-t" />
        <Section title={copy.details}>
          <DetailFacts item={item} />
        </Section>
      </aside>
    </div>
  );
}

/**
 * The products agents chose, each bar out of the runs that reached the place.
 * A quiet problem keeps its last picks while its reached count is worked out
 * again from the current pass, so it can fall below the picks (or to 0); the
 * bars then scale to the most picks, so none passes full.
 */
function ChoseInstead({
  item,
  reached,
}: {
  item: RecommendationDetail;
  reached: number;
}) {
  const scale = Math.max(reached, ...item.choices.map((choice) => choice.runs));
  const choseYou = item.choseProduct.reduce(
    (sum, pair) => ({
      chose: sum.chose + pair.chose,
      runs: sum.runs + pair.runs,
    }),
    { chose: 0, runs: 0 },
  );
  return (
    <Section title={copy.choices}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{copy.productColumn}</TableHead>
            <TableHead className="w-44">{copy.runsColumn}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {item.choices.map((choice) => (
            <TableRow key={choice.product}>
              <TableCell className="whitespace-normal break-words">
                {choice.product}
              </TableCell>
              <TableCell>
                <Share part={choice.runs} whole={scale} tone="competitor">
                  {copy.choiceRuns(choice.runs)}
                </Share>
              </TableCell>
            </TableRow>
          ))}
          {item.choseProduct.length > 0 ? (
            <TableRow>
              <TableCell className="font-semibold">
                {copy.yourProduct}
              </TableCell>
              <TableCell className="font-semibold">
                <Share part={choseYou.chose} whole={choseYou.runs}>
                  {copy.yourProductRuns(choseYou.chose, choseYou.runs)}
                </Share>
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </Section>
  );
}

function ByAgent({ item }: { item: RecommendationDetail }) {
  const agents = agentRows(item);
  if (agents.length === 0) return null;
  return (
    <Section title={copy.byAgent} tour="runs">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{copy.agentColumn}</TableHead>
            <TableHead className="w-40">{copy.hitColumn}</TableHead>
            <TableHead className="w-40">{copy.choseYouColumn}</TableHead>
            <TableHead className="w-32">{copy.runColumn}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {agents.map((agent) => (
            <TableRow key={agent.name}>
              <TableCell className="whitespace-normal">
                <AgentName name={agent.name} />
              </TableCell>
              <TableCell>
                {agent.hit ? (
                  <Share part={agent.hit.hit} whole={agent.hit.reached}>
                    {copy.runsOf(agent.hit.hit, agent.hit.reached)}
                  </Share>
                ) : (
                  copy.none
                )}
              </TableCell>
              <TableCell>
                {agent.choseYou ? (
                  <Share
                    part={agent.choseYou.chose}
                    whole={agent.choseYou.runs}
                  >
                    {copy.runsOf(agent.choseYou.chose, agent.choseYou.runs)}
                  </Share>
                ) : (
                  copy.none
                )}
              </TableCell>
              <TableCell>
                <span className="flex flex-wrap gap-1">
                  {agent.runs.map((run) => (
                    <Badge
                      key={run.runId}
                      variant="outline"
                      className="font-mono"
                      asChild
                    >
                      <Link
                        href={
                          run.seq === null
                            ? routes.execution(run.runId)
                            : routes.executionStep(run.runId, run.seq)
                        }
                        aria-label={
                          run.seq === null
                            ? copy.openRun(run.name)
                            : copy.openStep(run.name, run.seq)
                        }
                      >
                        {run.seq === null
                          ? copy.runChip
                          : copy.stepChip(run.seq)}
                        <ArrowUpRight aria-hidden="true" />
                      </Link>
                    </Badge>
                  ))}
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  );
}

function Fact({
  icon: FactIcon,
  label,
  children,
}: {
  icon: Icon;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-1.5">
      <dt className="flex items-center gap-2 text-muted-foreground">
        <FactIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {label}
      </dt>
      <dd className="min-w-0 text-right font-medium break-words">{children}</dd>
    </div>
  );
}

/** The recommendation's own classification, each a field the API sends. */
function DetailFacts({ item }: { item: RecommendationDetail }) {
  const impact = hitRunsOf(item);
  const recheck = item.newestTest?.result?.recheck;
  return (
    <dl className="flex flex-col text-sm">
      <Fact icon={CircleCheck} label={copy.detailStatus}>
        <RecommendationStatusPill status={item.status} />
      </Fact>
      <Fact icon={Target} label={copy.detailGoal}>
        {copy.goals[item.stage]}
      </Fact>
      <Fact icon={Flag} label={copy.detailStage}>
        {copy.stages[item.stage]}
      </Fact>
      <Fact icon={Tag} label={copy.detailType}>
        {copy.whatHappened[item.whatHappened]}
      </Fact>
      {item.cause ? (
        <Fact icon={Crosshair} label={copy.detailCause}>
          {copy.causes[item.cause]}
        </Fact>
      ) : null}
      <Fact icon={Activity} label={copy.detailSource}>
        {copy.testRuns}
      </Fact>
      <Fact icon={Zap} label={copy.detailImpact}>
        {impact.reached > 0
          ? copy.runsOf(impact.hit, impact.reached)
          : copy.noRunsReached}
      </Fact>
      {recheck ? (
        <Fact icon={Clock} label={copy.detailRechecked}>
          {copy.recheckOutcomeShort[recheck.outcome]}
        </Fact>
      ) : null}
      <Fact icon={Layers} label={copy.detailSurface}>
        {copy.surfaces[item.surface]}
      </Fact>
    </dl>
  );
}
