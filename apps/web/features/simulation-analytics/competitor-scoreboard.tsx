import { useId, useState } from 'react';
import type { z } from 'zod';
import type { simulationCompetitorComparisonSchema } from '@agentrail/contracts';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { Card } from '@agentrail/ui/components/card';
import { Progress } from '@agentrail/ui/components/progress';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@agentrail/ui/components/tooltip';
import { cn } from '@agentrail/ui/lib/utils';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { CompanyMark } from '../../components/named-logo';
import { routes } from '../../lib/routes';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import {
  BigPicture,
  HeadlineNumber,
  KpiCell,
  Takeaway,
  TakeawayText,
} from './big-picture';
import { periodAxis, periodLabel } from './period';
import { Section, SectionEmpty } from './section';
import { competitorCopy as copy } from './competitor-copy';

export type Comparison = z.infer<typeof simulationCompetitorComparisonSchema>;
export type Brand = Comparison['brands'][number];
type Rate = Brand['funnel']['chosen'];
type Stage = keyof Brand['funnel'];
export type Reason = Comparison['reasons'][number]['quotes'][number] & {
  competitorKey: string;
};

export const STAGES = [
  'discovered',
  'visitedDocs',
  'mentioned',
  'usedInCode',
  'chosen',
] as const;

const QUOTES_SHOWN = 6;
const INITIAL_COMPETITORS = 5;
/**
 * A share whose 95% interval is wider than this has too few runs to be
 * steady: the API's own "not enough runs yet" width.
 */
const FEW_RUNS_WIDTH = 0.5;

/** A brand's name: the one the Brand Vault had, archived brands included; its key when it never had one. */
export function brandName(brand: Pick<Brand, 'name' | 'key'> | undefined) {
  if (brand === undefined) return '';
  return brand.name ?? brand.key;
}

/** Whether any run of the view reached a brand at any stage. */
export function hasActivity(brand: Brand) {
  return STAGES.some((stage) => brand.funnel[stage].count > 0);
}

/**
 * The funnel's rows: the workspace's products always, competitors only
 * with activity unless asked for all, in the server's order; and how many
 * competitors are left out.
 */
export function activeBrands(brands: readonly Brand[], showInactive: boolean) {
  const inactive = brands.filter(
    (brand) => brand.kind === 'competitor' && !hasActivity(brand),
  );
  return {
    shown: showInactive
      ? brands
      : brands.filter((brand) => !inactive.includes(brand)),
    hidden: inactive.length,
  };
}

/** Every page's quotes, each with the competitor it was a reason for. */
export function reasonsOf(pages: readonly Comparison[]): Reason[] {
  return pages.flatMap((page) =>
    page.reasons.flatMap(({ competitorKey, quotes }) =>
      quotes.map((quote) => ({ ...quote, competitorKey })),
    ),
  );
}

function brandId(brand: Pick<Brand, 'kind' | 'key'>) {
  return `${brand.kind}:${brand.key}`;
}

/** A count over the runs it is counted of, as a share; null with no runs. */
function shareOf(count: number, runs: number) {
  return runs === 0 ? null : count / runs;
}

/** The workspace's products added up at each stage: their counts and the runs each is counted of. */
export function ownFunnel(brands: readonly Brand[]) {
  const own = brands.filter((brand) => brand.kind === 'workspace_product');
  const sum = (stage: Stage) => ({
    count: own.reduce((total, brand) => total + brand.funnel[stage].count, 0),
    runs: own.reduce((total, brand) => total + brand.funnel[stage].runs, 0),
  });
  return {
    discovered: sum('discovered'),
    visitedDocs: sum('visitedDocs'),
    mentioned: sum('mentioned'),
    usedInCode: sum('usedInCode'),
    chosen: sum('chosen'),
  };
}

/** Your products' share at each funnel stage, every product added up; null at a stage with no runs. */
export function ownShares(brands: readonly Brand[]) {
  const own = ownFunnel(brands);
  const at = (stage: Stage) => shareOf(own[stage].count, own[stage].runs);
  return {
    discovered: at('discovered'),
    visitedDocs: at('visitedDocs'),
    mentioned: at('mentioned'),
    usedInCode: at('usedInCode'),
    chosen: at('chosen'),
  };
}

/**
 * The tapered hero funnel's transition badge between two adjacent stage counts.
 * Guards against divide-by-zero (`from <= 0` returns null) and shows `+X%`
 * when a later stage exceeds an earlier one so it never reports >100% drops.
 */
export function funnelTransition(
  from: number,
  to: number,
): { kind: 'drop' | 'gain' | 'flat'; text: string } | null {
  const text = copy.stageDelta(from, to);
  if (text === null) return null;
  if (to < from) return { kind: 'drop', text };
  if (to > from) return { kind: 'gain', text };
  return { kind: 'flat', text };
}

/**
 * The comparison strip's badge for one stage: percentage-point delta for
 * Mentioned, and `X× competitors` for Discovered and Used in code when
 * you lead a non-zero rival share (falling back to percentage-point delta).
 */
export function stageDelta(
  stage: 'discovered' | 'mentioned' | 'usedInCode',
  you: number | null,
  rivals: number | null,
): { text: string; tone: 'positive' | 'negative' | 'neutral' } | null {
  if (you === null || rivals === null) return null;
  if (stage !== 'mentioned' && rivals > 0 && you > rivals) {
    return {
      text: copy.vsCompetitors(ratioText(you / rivals)),
      tone: 'positive',
    };
  }
  const gap = (you - rivals) * 100;
  return {
    text: copy.gap(gap),
    tone: gap > 0 ? 'positive' : gap < 0 ? 'negative' : 'neutral',
  };
}

/** How many times more often agents choose you than every competitor added up: below 1, they choose rivals more. */
export function chosenRatio(report: Pick<Comparison, 'brands' | 'rivals'>) {
  // Counts, not shares: both are counted over the same runs, while each
  // share's runs are summed per brand, so a ratio of shares scales with how
  // many competitors and products the workspace tracks.
  const you = ownFunnel(report.brands).chosen.count;
  const rivals = report.rivals.chosen.count;
  if (you === 0 || rivals === 0) return null;
  return you / rivals;
}

/** A ratio as "9×" from 10 up, "1.5×" under it. */
export function ratioText(ratio: number) {
  return ratio >= 10 ? ratio.toFixed(0) : ratio.toFixed(1);
}

/** The two stages your products lose the most share between, in points; null when no stage loses any. */
export function steepestDrop(brands: readonly Brand[]) {
  const shares = ownShares(brands);
  let steepest: { from: Stage; to: Stage; points: number } | null = null;
  let prior: { stage: Stage; share: number } | null = null;
  for (const stage of STAGES) {
    const share = shares[stage];
    if (share === null) continue;
    if (prior !== null) {
      const points = (prior.share - share) * 100;
      if (points > 0 && points > (steepest?.points ?? 0))
        steepest = { from: prior.stage, to: stage, points };
    }
    prior = { stage, share };
  }
  return steepest;
}

/**
 * The Competitors tab's line under the stage comparison: how often agents
 * choose you against every competitor, then where your products lose the
 * most. Null when there is neither.
 */
export function competitorTakeaway(
  report: Pick<Comparison, 'brands' | 'rivals'>,
) {
  const words = copy.takeaway;
  const ratio = chosenRatio(report);
  const lead =
    ratio === null
      ? null
      : // A ratio that would print as 1.0× either way is no lead.
        ratioText(ratio) === '1.0' || ratioText(1 / ratio) === '1.0'
        ? words.asOftenAsRivals
        : ratio > 1
          ? words.moreThanRivals(ratioText(ratio))
          : words.lessThanRivals(ratioText(1 / ratio));
  const drop = steepestDrop(report.brands);
  const emphasis =
    drop === null
      ? null
      : (lead === null ? words.dropAlone : words.dropBut)(
          words.stageWords[drop.from],
          words.stageWords[drop.to],
        );
  if (lead === null && emphasis === null) return null;
  return { lead, emphasis };
}

/**
 * From found to chosen in percentage points: the share of runs that chose
 * minus the share that found. The two stages are counted apart, each over
 * its own runs, so this is never a conversion rate (a run can be chosen
 * without being counted as found). Null when either has no runs.
 */
export function foundToChosenPoints(funnel: {
  discovered: { count: number; runs: number };
  chosen: { count: number; runs: number };
}) {
  const found = shareOf(funnel.discovered.count, funnel.discovered.runs);
  const chosen = shareOf(funnel.chosen.count, funnel.chosen.runs);
  return found === null || chosen === null ? null : (chosen - found) * 100;
}

/**
 * The hero's headline from your products' counts, each stage counted on its
 * own: nothing found yet; fewer choices than finds; or both counts as they
 * are, never as a conversion.
 */
export function heroHeadline(own: {
  discovered: { count: number };
  chosen: { count: number };
}) {
  const found = own.discovered.count;
  const chosen = own.chosen.count;
  if (found === 0) return { kind: 'notFound', found, chosen } as const;
  return { kind: chosen < found ? 'fewer' : 'counts', found, chosen } as const;
}

/** Head-to-head runs added up over every matchup. */
export function pooledHeadToHead(matchups: Comparison['headToHead']) {
  const won = matchups.reduce((total, one) => total + one.won, 0);
  const lost = matchups.reduce((total, one) => total + one.lost, 0);
  const neither = matchups.reduce((total, one) => total + one.neither, 0);
  return { won, lost, neither, rate: shareOf(won, won + lost + neither) };
}

/** The competitor agents mentioned in the most runs; none when no run mentioned one. */
export function mostMentionedRival(brands: readonly Brand[]) {
  return brands
    .filter(
      (brand) =>
        brand.kind === 'competitor' && brand.funnel.mentioned.count > 0,
    )
    .reduce<Brand | undefined>(
      (best, brand) =>
        best === undefined ||
        brand.funnel.mentioned.count > best.funnel.mentioned.count
          ? brand
          : best,
      undefined,
    );
}

/** Whether a share comes from too few runs to be steady. */
export function fewRuns(rate: Rate) {
  if (rate.runs === 0) return false;
  return (
    rate.interval === null ||
    rate.interval.high - rate.interval.low > FEW_RUNS_WIDTH
  );
}

export const FUNNEL_SORTS = [
  'chosen',
  'pickRate',
  'found',
  'mentioned',
] as const;
export type FunnelSort = (typeof FUNNEL_SORTS)[number];

const SORT_VALUE = {
  chosen: (brand) => brand.funnel.chosen.count,
  pickRate: (brand) => brand.funnel.chosen.share ?? -1,
  found: (brand) => brand.funnel.discovered.count,
  mentioned: (brand) => brand.funnel.mentioned.count,
} satisfies Record<FunnelSort, (brand: Brand) => number>;

/** The funnel's rows in their two groups, each ordered by the chosen sort, highest first; ties keep the server's order. */
export function sortedGroups(brands: readonly Brand[], sort: FunnelSort) {
  const value = SORT_VALUE[sort];
  const order = (group: readonly Brand[]) =>
    group
      .map((brand, index) => ({ brand, index }))
      .sort((a, b) => value(b.brand) - value(a.brand) || a.index - b.index)
      .map(({ brand }) => brand);
  return {
    own: order(brands.filter((brand) => brand.kind === 'workspace_product')),
    competitors: order(brands.filter((brand) => brand.kind === 'competitor')),
  };
}

/** One complete accessible description for the 3-stage hero funnel including stage counts and bounded stage-pair transitions. */
export function heroFunnelSummary(
  found: number,
  mentioned: number,
  chosen: number,
) {
  const first = funnelTransition(found, mentioned);
  const second = funnelTransition(mentioned, chosen);
  return copy.heroLabel(
    found,
    mentioned,
    chosen,
    first?.text ?? null,
    second?.text ?? null,
  );
}

/** A brand's name with its mark, and its Archived badge when archived. */
export function BrandLabel({ brand }: { brand: Brand }) {
  const name = brandName(brand);
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <CompanyMark name={name} domain={brand.key} />
      <span className="flex min-w-0 flex-col">
        <span className="flex flex-wrap items-center gap-1.5">
          <span
            className={
              brand.kind === 'workspace_product'
                ? 'font-semibold'
                : 'font-medium'
            }
          >
            {name}
          </span>
          {brand.archived ? <Badge>{copy.archived}</Badge> : null}
        </span>
        {brand.name !== null && brand.name !== brand.key ? (
          <span className="text-xs text-muted-foreground">{brand.key}</span>
        ) : null}
      </span>
    </span>
  );
}

const DASH = <span className="text-muted-foreground">—</span>;
const percentOrDash = (share: number | null) =>
  share === null ? DASH : copy.percent(share);

/** Where the funnel table sits, for the hero's link. */
const FUNNEL_ID = 'competitor-funnel';

/**
 * The big picture: how often agents found and chose your products, one
 * short sentence of what happened in between, the 3-stage tapered funnel
 * silhouette, and the four headline numbers along the bottom.
 */
function Hero({ report }: { report: Comparison }) {
  const own = ownFunnel(report.brands);
  const headline = heroHeadline(own);
  return (
    <BigPicture
      eyebrow={copy.bigPicture}
      title={
        headline.kind === 'notFound' ? (
          copy.headline.notFound
        ) : headline.kind === 'fewer' ? (
          <>
            {copy.headline.found(headline.found)} {copy.headline.chosenOnly}{' '}
            <HeadlineNumber bad>
              {headline.chosen.toLocaleString('en-US')}
            </HeadlineNumber>
            .
          </>
        ) : (
          <>
            {copy.headline.found(headline.found)}{' '}
            {copy.headline.chosenCount(headline.chosen)}.
          </>
        )
      }
      body={
        headline.kind === 'notFound'
          ? undefined
          : copy.story(own.visitedDocs.count, own.usedInCode.count)
      }
      actions={
        <>
          <Button asChild size="sm">
            <Link href={routes.recommendations}>
              {copy.seeFixes}
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
          <Button asChild size="sm" variant="secondary">
            <a href={`#${FUNNEL_ID}`}>{copy.seeDrops}</a>
          </Button>
        </>
      }
      aside={
        <HeroFunnel
          found={own.discovered.count}
          mentioned={own.mentioned.count}
          chosen={own.chosen.count}
        />
      }
      footer={{
        columns: 4,
        label: copy.stripLabel,
        cells: <HeroCells report={report} />,
      }}
    />
  );
}

const FUNNEL_W = 360;
const FUNNEL_H = 88;
const FUNNEL_CY = FUNNEL_H / 2;
const FUNNEL_MAX_HALF = 38;
const FUNNEL_MIN_HALF = 5;

/** Tapered cubic-Bezier silhouette connecting two vertical half-heights around `FUNNEL_CY`. */
function taperPath(x0: number, h0: number, x1: number, h1: number) {
  const dx = (x1 - x0) * 0.45;
  const cx0 = x0 + dx;
  const cx1 = x1 - dx;
  return [
    `M ${x0} ${FUNNEL_CY - h0}`,
    `C ${cx0} ${FUNNEL_CY - h0}, ${cx1} ${FUNNEL_CY - h1}, ${x1} ${FUNNEL_CY - h1}`,
    `L ${x1} ${FUNNEL_CY + h1}`,
    `C ${cx1} ${FUNNEL_CY + h1}, ${cx0} ${FUNNEL_CY + h0}, ${x0} ${FUNNEL_CY + h0}`,
    'Z',
  ].join(' ');
}

/**
 * 3-stage tapered SVG funnel: Found → Mentioned → Chosen, with bold stage
 * counts above vertical rules, smooth tapered fills, and centered drop
 * callout pills inside each transition.
 */
function HeroFunnel({
  found,
  mentioned,
  chosen,
}: {
  found: number;
  mentioned: number;
  chosen: number;
}) {
  const max = Math.max(found, mentioned, chosen, 1);
  const halfHeight = (value: number) =>
    value <= 0 ? 3 : Math.max(FUNNEL_MIN_HALF, (value / max) * FUNNEL_MAX_HALF);
  const h0 = halfHeight(found);
  const h1 = halfHeight(mentioned);
  const h2 = halfHeight(chosen);
  const x0 = 4;
  const x1 = FUNNEL_W / 2;
  const x2 = FUNNEL_W - 4;
  const firstDrop = funnelTransition(found, mentioned);
  const secondDrop = funnelTransition(mentioned, chosen);
  const chosenLow = found > 0 && chosen < found;
  const summary = heroFunnelSummary(found, mentioned, chosen);

  return (
    <figure
      role="img"
      aria-label={summary}
      data-slot="hero-funnel"
      className="flex min-w-0 flex-col gap-3"
    >
      <div aria-hidden="true" className="grid grid-cols-3 items-end gap-2">
        <div className="flex flex-col text-left">
          <span className="text-[11px] text-muted-foreground">
            {copy.heroStages.found}
          </span>
          <span className="font-numeric text-xl leading-7 font-semibold tabular-nums">
            {found.toLocaleString('en-US')}
          </span>
        </div>
        <div className="flex flex-col text-center">
          <span className="text-[11px] text-muted-foreground">
            {copy.heroStages.mentioned}
          </span>
          <span className="font-numeric text-xl leading-7 font-semibold tabular-nums">
            {mentioned.toLocaleString('en-US')}
          </span>
        </div>
        <div className="flex flex-col text-right">
          <span className="text-[11px] text-muted-foreground">
            {copy.heroStages.chosen}
          </span>
          <span
            className={cn(
              'font-numeric text-xl leading-7 font-semibold tabular-nums',
              chosenLow && 'text-[var(--color-text-danger)]',
            )}
          >
            {chosen.toLocaleString('en-US')}
          </span>
        </div>
      </div>
      <div aria-hidden="true" className="relative w-full">
        <svg
          viewBox={`0 0 ${String(FUNNEL_W)} ${String(FUNNEL_H)}`}
          className="block h-[88px] w-full overflow-visible"
          preserveAspectRatio="none"
        >
          <path d={taperPath(x0, h0, x1, h1)} fill="var(--color-bg-selected)" />
          <path
            d={taperPath(x1, h1, x2, h2)}
            fill="var(--color-bg-selected)"
            fillOpacity={0.75}
          />
          <line
            x1={x0}
            y1={FUNNEL_CY - h0}
            x2={x0}
            y2={FUNNEL_CY + h0}
            stroke="var(--color-text-primary)"
            strokeWidth={2}
            strokeLinecap="round"
          />
          <line
            x1={x1}
            y1={FUNNEL_CY - h1}
            x2={x1}
            y2={FUNNEL_CY + h1}
            stroke="var(--color-text-primary)"
            strokeWidth={2}
            strokeLinecap="round"
          />
          <line
            x1={x2}
            y1={FUNNEL_CY - h2}
            x2={x2}
            y2={FUNNEL_CY + h2}
            stroke="var(--color-text-primary)"
            strokeWidth={2}
            strokeLinecap="round"
          />
        </svg>
        {firstDrop ? (
          <Badge
            variant={
              firstDrop.kind === 'drop'
                ? 'error'
                : firstDrop.kind === 'gain'
                  ? 'success'
                  : 'neutral'
            }
            line
            size="xs"
            className="font-numeric pointer-events-none absolute top-1/2 left-1/4 -translate-x-1/2 -translate-y-1/2 tabular-nums"
          >
            {firstDrop.text}
          </Badge>
        ) : null}
        {secondDrop ? (
          <Badge
            variant={
              secondDrop.kind === 'drop'
                ? 'error'
                : secondDrop.kind === 'gain'
                  ? 'success'
                  : 'neutral'
            }
            line
            size="xs"
            className="font-numeric pointer-events-none absolute top-1/2 left-3/4 -translate-x-1/2 -translate-y-1/2 tabular-nums"
          >
            {secondDrop.text}
          </Badge>
        ) : null}
      </div>
    </figure>
  );
}

function HeroCells({ report }: { report: Comparison }) {
  const own = ownFunnel(report.brands);
  const chosen = shareOf(own.chosen.count, own.chosen.runs);
  const ownPoints = foundToChosenPoints(own);
  const rivalPoints = foundToChosenPoints(report.rivals);
  const found = shareOf(own.discovered.count, own.discovered.runs);
  const matchups = pooledHeadToHead(report.headToHead);
  const rival = mostMentionedRival(report.brands);
  const labels = copy.kpis;
  const mutedLabel = (text: string) => (
    <span className="font-normal text-muted-foreground">{text}</span>
  );
  return (
    <>
      <KpiCell
        label={mutedLabel(labels.chosen)}
        value={percentOrDash(chosen)}
        unit={copy.countsOf(own.chosen.count, own.chosen.runs)}
        line={copy.rivalsChosen(report.rivals.chosen.count)}
      />
      <KpiCell
        label={mutedLabel(labels.foundToChosen)}
        value={ownPoints === null ? DASH : copy.gap(ownPoints)}
        unit={labels.vsRivals(
          rivalPoints === null ? '—' : copy.gap(rivalPoints),
        )}
        line={
          found === null || chosen === null
            ? undefined
            : copy.foundThenChosen(copy.percent(found), copy.percent(chosen))
        }
      />
      <KpiCell
        label={mutedLabel(labels.headToHead)}
        value={percentOrDash(matchups.rate)}
        line={labels.record(matchups.won, matchups.lost, matchups.neither)}
      />
      <KpiCell
        label={mutedLabel(labels.rival)}
        value={
          rival ? (
            <span className="flex min-w-0 items-center gap-2 font-sans text-xl">
              <CompanyMark name={brandName(rival)} domain={rival.key} />
              <span className="truncate">{brandName(rival)}</span>
            </span>
          ) : (
            DASH
          )
        }
        line={
          rival
            ? copy.rivalLine(
                rival.funnel.mentioned.count,
                rival.funnel.chosen.count,
              )
            : undefined
        }
      />
    </>
  );
}

/** You against every rival added up, at the three stages before a choice, and the line they add up to. */
function StageComparison({ report }: { report: Comparison }) {
  const shares = ownShares(report.brands);
  const stages = ['discovered', 'mentioned', 'usedInCode'] as const;
  const takeaway = competitorTakeaway(report);
  return (
    <>
      <Card
        role="group"
        aria-label={copy.stagesTitle}
        className="grid grid-cols-3 gap-px bg-foreground/10 py-0"
      >
        {stages.map((stage) => {
          const you = shares[stage];
          const rivals = report.rivals[stage].share;
          const badge = stageDelta(stage, you, rivals);
          return (
            <div
              key={stage}
              className="flex min-w-0 flex-col gap-2 bg-card px-5 py-4"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-[13px] text-muted-foreground">
                  {copy.stages[stage]}
                </span>
                {badge ? (
                  <Badge
                    variant={
                      badge.tone === 'positive'
                        ? 'success'
                        : badge.tone === 'negative'
                          ? 'error'
                          : 'neutral'
                    }
                    className="font-numeric tabular-nums"
                  >
                    {badge.text}
                  </Badge>
                ) : null}
              </span>
              <span className="font-numeric text-[28px] leading-9 font-semibold tabular-nums">
                {percentOrDash(you)}
              </span>
              <StageBar label={copy.you} share={you} tone="you" />
              <StageBar
                label={copy.competitors}
                share={rivals}
                tone="competitor"
              />
            </div>
          );
        })}
      </Card>
      {takeaway ? (
        <Takeaway>
          <TakeawayText {...takeaway} />
        </Takeaway>
      ) : null}
    </>
  );
}

function StageBar({
  label,
  share,
  tone,
}: {
  label: string;
  share: number | null;
  tone: 'you' | 'competitor';
}) {
  return (
    <span className="grid grid-cols-[72px_minmax(0,1fr)_48px] items-center gap-2 text-xs">
      <span
        className={tone === 'you' ? 'font-medium' : 'text-muted-foreground'}
      >
        {label}
      </span>
      <Progress
        size="sm"
        value={share === null ? 0 : Math.min(share * 100, 100)}
        tone={tone}
        aria-label={label}
      />
      <span className="text-right text-muted-foreground tabular-nums">
        {percentOrDash(share)}
      </span>
    </span>
  );
}

const CURVE = { width: 240, height: 48, padX: 4, topY: 6, bottomY: 42 };

/**
 * Where each stage's point sits on a competitor card's curve. Every card
 * shares one 0–100% scale, so a competitor at 2% stays near the baseline:
 * scaling each curve to its own peak drew a full-height spike for a brand
 * found and chosen 0% of the time.
 */
export function funnelCurvePoints(funnel: Brand['funnel']) {
  const { width, padX, topY, bottomY } = CURVE;
  const usableW = width - padX * 2;
  return STAGES.map((stage, index) => ({
    x: padX + (index / (STAGES.length - 1)) * usableW,
    y: bottomY - (funnel[stage].share ?? 0) * (bottomY - topY),
  }));
}

/**
 * Smooth filled curve across the 5 funnel stages (Discovered → Visited docs
 * → Mentioned → Used in code → Chosen) on the shared 0–100% scale. Pointing
 * at it or focusing it shows every stage's percentage.
 */
function FunnelCurve({ brand }: { brand: Brand }) {
  const gradientId = useId();
  const name = brandName(brand);
  const { width, height, padX, bottomY } = CURVE;
  const coords = funnelCurvePoints(brand.funnel);
  const first = coords[0];
  const last = coords.at(-1);
  if (first === undefined || last === undefined) return null;
  const segments = coords.slice(1).map((point, idx) => {
    const prev = coords[idx] ?? first;
    const dx = (point.x - prev.x) * 0.45;
    return `C ${prev.x + dx} ${prev.y}, ${point.x - dx} ${point.y}, ${point.x} ${point.y}`;
  });
  const linePath = `M ${first.x} ${first.y} ${segments.join(' ')}`;
  const areaPath = `${linePath} L ${last.x} ${bottomY} L ${first.x} ${bottomY} Z`;
  const stages = STAGES.map((stage) => {
    const share = brand.funnel[stage].share;
    return {
      stage,
      label: copy.stages[stage],
      value: share === null ? null : copy.percent(share),
    };
  });

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          // Focusable so a keyboard reaches the same stage breakdown.
          tabIndex={0}
          data-funnel-curve={brand.key}
          className="block rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
        >
          <svg
            role="img"
            aria-label={copy.funnelShape(
              name,
              stages.map((one) =>
                copy.stagePart(one.label, one.value ?? copy.noShare),
              ),
            )}
            viewBox={`0 0 ${String(width)} ${String(height)}`}
            className="block h-12 w-full"
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="0%"
                  stopColor="var(--color-text-primary)"
                  stopOpacity={0.14}
                />
                <stop
                  offset="100%"
                  stopColor="var(--color-text-primary)"
                  stopOpacity={0.01}
                />
              </linearGradient>
            </defs>
            <path d={areaPath} fill={`url(#${gradientId})`} />
            <line
              x1={padX}
              y1={bottomY}
              x2={width - padX}
              y2={bottomY}
              stroke="var(--color-border-subtle)"
              strokeWidth={1}
            />
            <path
              d={linePath}
              fill="none"
              stroke="var(--color-text-primary)"
              strokeWidth={2}
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        </span>
      </TooltipTrigger>
      <TooltipContent>
        <dl
          data-funnel-tooltip={brand.key}
          className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5"
        >
          {stages.map((one) => (
            <div key={one.stage} className="contents">
              <dt>{one.label}</dt>
              <dd className="text-right font-semibold tabular-nums">
                {one.value ?? copy.none}
              </dd>
            </div>
          ))}
        </dl>
      </TooltipContent>
    </Tooltip>
  );
}

/** One card per active competitor: smooth funnel-shape curve across stages, discovered & chosen shares, and largest drop. */
function CompetitorCards({ brands }: { brands: readonly Brand[] }) {
  const competitors = brands.filter(
    (brand) => brand.kind === 'competitor' && hasActivity(brand),
  );
  if (competitors.length === 0) return null;
  return (
    <Section variant="plain" title={copy.cards} subtitle={copy.cardsSubtitle}>
      <ul className="grid grid-cols-2 gap-4 xl:grid-cols-3">
        {competitors.map((brand) => {
          const name = brandName(brand);
          return (
            <li key={brandId(brand)}>
              <Card size="sm" className="h-full gap-4 px-4">
                <span className="flex min-w-0 items-center gap-2">
                  <CompanyMark name={name} domain={brand.key} />
                  <span className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium">
                        {name}
                      </span>
                      {brand.archived ? <Badge>{copy.archived}</Badge> : null}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {brand.key}
                    </span>
                  </span>
                </span>
                <FunnelCurve brand={brand} />
                <dl className="grid grid-cols-2 gap-3">
                  {(['discovered', 'chosen'] as const).map((stage) => (
                    <div key={stage} className="flex min-w-0 flex-col gap-1">
                      <dt className="truncate text-xs text-muted-foreground">
                        {copy.stages[stage]}
                      </dt>
                      <dd className="font-numeric text-lg leading-7 font-semibold tabular-nums">
                        {percentOrDash(brand.funnel[stage].share)}
                      </dd>
                    </div>
                  ))}
                </dl>
                {brand.largestDrop ? (
                  <p className="mt-auto border-t border-[var(--color-border-subtle)] pt-3 text-xs text-muted-foreground tabular-nums">
                    {copy.dropFootnote(
                      copy.stages[brand.largestDrop.stage],
                      brand.largestDrop.percentagePoints,
                    )}
                  </p>
                ) : null}
              </Card>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/** Found, mentioned and chosen per product in two groups, with the pick rate's bar and footer expand bar. */
function FunnelTable({
  brands,
  sort,
  setSort,
  hidden,
  showInactive,
  setShowInactive,
}: {
  brands: readonly Brand[];
  sort: FunnelSort;
  setSort: (sort: FunnelSort) => void;
  hidden: number;
  showInactive: boolean;
  setShowInactive: (show: boolean) => void;
}) {
  const [showAllActive, setShowAllActive] = useState(false);
  const groups = sortedGroups(brands, sort);
  const activeCompetitors = groups.competitors.filter(hasActivity);
  const canFoldActive = activeCompetitors.length > INITIAL_COMPETITORS;
  const shownCompetitors = showInactive
    ? groups.competitors
    : !showAllActive && canFoldActive
      ? activeCompetitors.slice(0, INITIAL_COMPETITORS)
      : groups.competitors;
  const showFooter = hidden > 0 || canFoldActive;
  const NUMBER = 'text-right tabular-nums';

  const row = (brand: Brand) => {
    const own = brand.kind === 'workspace_product';
    const { chosen } = brand.funnel;
    const inactiveOwn = own && !hasActivity(brand);
    return (
      <TableRow key={brandId(brand)}>
        <TableCell>
          <span className="flex flex-col gap-0.5">
            <BrandLabel brand={brand} />
            {own && !inactiveOwn && brand.funnel.discovered.count === 0 ? (
              <span className="text-xs text-muted-foreground">
                {copy.notFound}
              </span>
            ) : null}
          </span>
        </TableCell>
        {inactiveOwn ? (
          <TableCell
            colSpan={3}
            className="text-center text-xs text-muted-foreground"
          >
            {copy.notFound}
          </TableCell>
        ) : (
          <>
            <TableCell className={NUMBER}>
              {brand.funnel.discovered.count.toLocaleString('en-US')}
            </TableCell>
            <TableCell className={NUMBER}>
              {brand.funnel.mentioned.count.toLocaleString('en-US')}
            </TableCell>
            <TableCell className={NUMBER}>
              {chosen.count.toLocaleString('en-US')}
            </TableCell>
          </>
        )}
        <TableCell>
          <span className="flex min-w-36 items-center gap-2">
            <Progress
              value={
                chosen.share === null ? 0 : Math.min(chosen.share * 100, 100)
              }
              tone={own ? 'you' : 'competitor'}
              aria-label={copy.countsLong(chosen.count, chosen.runs)}
            />
            <span
              className={cn(
                'w-14 text-right font-medium tabular-nums',
                inactiveOwn && 'text-muted-foreground',
              )}
            >
              {percentOrDash(chosen.share)}
            </span>
            {fewRuns(chosen) ? (
              <Badge variant="warning" line>
                {copy.fewRuns}
              </Badge>
            ) : null}
          </span>
        </TableCell>
      </TableRow>
    );
  };
  const groupRow = (label: string) => (
    <TableRow key={label} className="hover:bg-transparent">
      <TableCell
        colSpan={5}
        className="pt-4 text-xs font-medium text-muted-foreground"
      >
        {label}
      </TableCell>
    </TableRow>
  );
  return (
    <Section
      id={FUNNEL_ID}
      title={copy.funnel}
      subtitle={copy.funnelSubtitle}
      action={
        <Select
          value={sort}
          onValueChange={(value) => {
            const next = FUNNEL_SORTS.find((one) => one === value);
            if (next) setSort(next);
          }}
        >
          <SelectTrigger aria-label={copy.sort} size="sm" className="w-auto">
            <span className="text-muted-foreground">{copy.sort}</span>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {FUNNEL_SORTS.map((one) => (
                <SelectItem key={one} value={one}>
                  {copy.sorts[one]}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      }
    >
      <Table>
        <TableHeader>
          <TableRow className="whitespace-nowrap">
            <TableHead>{copy.brand}</TableHead>
            <TableHead className="text-right">
              {copy.heroStages.found}
            </TableHead>
            <TableHead className="text-right">
              {copy.heroStages.mentioned}
            </TableHead>
            <TableHead className="text-right">
              {copy.heroStages.chosen}
            </TableHead>
            <TableHead>{copy.pickRate}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.own.length > 0 ? groupRow(copy.ownGroup) : null}
          {groups.own.map(row)}
          {shownCompetitors.length > 0 ? groupRow(copy.competitorGroup) : null}
          {shownCompetitors.map(row)}
        </TableBody>
      </Table>
      {showFooter ? (
        <div
          data-slot="funnel-footer"
          className="-mx-(--card-spacing) -mb-(--card-spacing) flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border-t border-[var(--color-border-subtle)] px-4 py-2.5 text-xs"
        >
          {canFoldActive ? (
            !showAllActive && !showInactive ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-auto px-2 py-0.5 text-xs font-medium"
                aria-pressed={showAllActive}
                onClick={() => setShowAllActive(true)}
              >
                {copy.showAllActive(activeCompetitors.length)}
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                className="h-auto px-2 py-0.5 text-xs font-medium"
                aria-pressed={showAllActive}
                onClick={() => {
                  setShowAllActive(false);
                  setShowInactive(false);
                }}
              >
                {copy.showFewer}
              </Button>
            )
          ) : null}
          {canFoldActive && hidden > 0 ? (
            <span aria-hidden="true" className="text-muted-foreground">
              ·
            </span>
          ) : null}
          {hidden > 0 ? (
            showInactive ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-auto px-2 py-0.5 text-xs text-muted-foreground"
                aria-pressed={showInactive}
                onClick={() => setShowInactive(false)}
              >
                {copy.hideInactive(hidden)}
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                className={cn(
                  'h-auto px-2 py-0.5 text-xs',
                  canFoldActive ? 'text-muted-foreground' : 'font-medium',
                )}
                aria-pressed={showInactive}
                onClick={() => setShowInactive(true)}
              >
                {copy.showInactiveOnly(hidden)}
              </Button>
            )
          ) : null}
        </div>
      ) : null}
    </Section>
  );
}

/** Per-product mini sparkline cards for own products' weekly/daily chosen share, plus a compact note for never-chosen products. */
/** A product's chosen share in each period of the axis, null where it had no run. */
export function chosenShareOnAxis(brand: Brand, axis: readonly string[]) {
  const byPeriod = new Map(
    brand.chosenShare.map((point) => [Date.parse(point.period), point.share]),
  );
  return axis.map((period) => byPeriod.get(Date.parse(period)) ?? null);
}

/**
 * Your products' chosen share over the filter's whole range: one row per
 * product with its name, a sparkline on the filter's periods and its latest
 * share.
 */
function ChosenShareByPeriod({
  report,
  from,
  to,
}: {
  report: Comparison;
  /** The page filter's range, which the card covers in full. */
  from: string;
  to: string;
}) {
  const own = report.brands.filter(
    (brand) => brand.kind === 'workspace_product',
  );
  const axis = periodAxis(from, to, report.granularity);
  const rows = own.map((brand) => ({
    brand,
    shares: chosenShareOnAxis(brand, axis),
  }));
  const scale = Math.max(
    0.1,
    ...rows.flatMap(({ shares }) => shares.filter((share) => share !== null)),
  );
  const title = report.granularity === 'day' ? copy.chartDay : copy.chart;
  const range = `${periodLabel(from)} – ${periodLabel(to)}`;
  const hasAnyPoints = own.some((brand) => brand.chosenShare.length > 0);
  return (
    <Section title={title} subtitle={copy.chartSubtitle(range)}>
      {hasAnyPoints ? (
        <Table>
          <TableHeader>
            <TableRow className="whitespace-nowrap">
              <TableHead>{copy.brand}</TableHead>
              <TableHead>{copy.trendCol}</TableHead>
              <TableHead className="text-right">{copy.latestCol}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ brand, shares }) => {
              const latest = shares.findLast((share) => share !== null);
              const latestText =
                latest === undefined ? copy.none : copy.compactPercent(latest);
              return (
                <TableRow key={brandId(brand)} data-chosen-share={brand.key}>
                  <TableCell>
                    <BrandLabel brand={brand} />
                  </TableCell>
                  <TableCell>
                    <ShareSparkline
                      shares={shares}
                      scale={scale}
                      label={copy.weeklySparklineLabel(
                        brandName(brand),
                        latestText,
                      )}
                    />
                  </TableCell>
                  <TableCell className="text-right font-numeric font-semibold tabular-nums">
                    {latestText}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : (
        <SectionEmpty title={copy.noTrend} />
      )}
    </Section>
  );
}

/**
 * A small line of shares across the filter's periods on the table's shared
 * scale. A period with no run is a gap; a value between two gaps is a dot.
 */
function ShareSparkline({
  shares,
  scale,
  label,
}: {
  shares: readonly (number | null)[];
  scale: number;
  label: string;
}) {
  const width = 120;
  const height = 24;
  const pad = 2;
  const x = (index: number) =>
    shares.length < 2
      ? width / 2
      : pad + (index / (shares.length - 1)) * (width - pad * 2);
  const y = (share: number) =>
    height - pad - (share / scale) * (height - pad * 2);
  // Runs of consecutive periods with a value, each drawn as one line.
  const runs: { index: number; share: number }[][] = [];
  shares.forEach((share, index) => {
    if (share === null) return;
    const current = runs.at(-1);
    const previous = current?.at(-1);
    if (current && previous && previous.index === index - 1)
      current.push({ index, share });
    else runs.push([{ index, share }]);
  });
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      className="block h-6 w-[120px] overflow-visible"
    >
      <line
        x1={pad}
        y1={height - pad}
        x2={width - pad}
        y2={height - pad}
        stroke="var(--color-border-subtle)"
        strokeWidth={1}
      />
      {runs.map((run) =>
        run.length === 1 && run[0] ? (
          <circle
            key={run[0].index}
            cx={x(run[0].index)}
            cy={y(run[0].share)}
            r={2}
            fill="var(--color-text-primary)"
          />
        ) : (
          <polyline
            key={run[0]?.index}
            points={run
              .map(
                (point) =>
                  `${String(x(point.index))},${String(y(point.share))}`,
              )
              .join(' ')}
            fill="none"
            stroke="var(--color-text-primary)"
            strokeWidth={1.5}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ),
      )}
    </svg>
  );
}

export function CompetitorScoreboard({
  report,
  brands,
  hidden,
  showInactive,
  setShowInactive,
  sort,
  setSort,
  reasons,
  from,
  to,
}: {
  report: Comparison;
  /** The page filter's range, as sent with the comparison read. */
  from: string;
  to: string;
  /** The funnel's rows, inactive competitors left out unless asked for. */
  brands: readonly Brand[];
  hidden: number;
  showInactive: boolean;
  setShowInactive: (show: boolean) => void;
  sort: FunnelSort;
  setSort: (sort: FunnelSort) => void;
  reasons: readonly Reason[];
}) {
  const byBrand = new Map(
    report.brands.map((brand) => [brandId(brand), brand]),
  );
  return (
    <>
      <Hero report={report} />
      <StageComparison report={report} />
      <CompetitorCards brands={report.brands} />
      <FunnelTable
        brands={brands}
        sort={sort}
        setSort={setSort}
        hidden={hidden}
        showInactive={showInactive}
        setShowInactive={setShowInactive}
      />
      <div className="grid grid-cols-2 items-start gap-4">
        <Section title={copy.headToHead} subtitle={copy.matchupSubtitle}>
          {report.headToHead.length === 0 ? (
            <SectionEmpty title={copy.noMatchups} />
          ) : (
            <>
              <ul className="flex flex-col divide-y">
                {report.headToHead.map(
                  ({ productKey, competitorKey, won, lost, neither }) => {
                    const rival = byBrand.get(
                      brandId({ kind: 'competitor', key: competitorKey }),
                    );
                    const own = byBrand.get(
                      brandId({ kind: 'workspace_product', key: productKey }),
                    );
                    return (
                      <li
                        key={JSON.stringify([productKey, competitorKey])}
                        className="py-3 first:pt-0"
                      >
                        <Matchup
                          ownName={own ? brandName(own) : productKey}
                          rivalName={rival ? brandName(rival) : competitorKey}
                          rivalDomain={competitorKey}
                          archived={rival?.archived ?? false}
                          won={won}
                          lost={lost}
                          neither={neither}
                        />
                      </li>
                    );
                  },
                )}
              </ul>
              <ul
                aria-label={copy.headToHeadLegend}
                className="flex flex-wrap items-center gap-4 pt-1 text-xs text-muted-foreground"
              >
                <li className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="size-2 rounded-full bg-[var(--tone-success-ink)]"
                  />
                  {copy.you}
                </li>
                <li className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="size-2 rounded-full bg-[var(--color-progress-competitor)]"
                  />
                  {copy.neitherLabel}
                </li>
                <li className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="size-2 rounded-full bg-[var(--tone-error-ink)]"
                  />
                  {copy.them}
                </li>
              </ul>
            </>
          )}
        </Section>
        <ChosenShareByPeriod report={report} from={from} to={to} />
      </div>
      <Section title={copy.reasons} subtitle={copy.reasonsSubtitle}>
        {reasons.length === 0 ? (
          <SectionEmpty
            title={copy.noReasons}
            description={copy.noReasonsDetail}
            illustration={<RaccoonIllustration />}
          />
        ) : (
          <ul className="grid grid-cols-2 gap-x-6 gap-y-4">
            {reasons.slice(0, QUOTES_SHOWN).map((reason) => (
              <li
                key={JSON.stringify([
                  reason.runId,
                  reason.productKey,
                  reason.competitorKey,
                ])}
              >
                <CompetitorQuote reason={reason} brands={report.brands} />
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

/** One matchup: rival logo and name, win share and record, and a proportional won · neither · lost bar. */
function Matchup({
  ownName,
  rivalName,
  rivalDomain,
  archived,
  won,
  lost,
  neither,
}: {
  ownName: string;
  rivalName: string;
  rivalDomain: string;
  archived: boolean;
  won: number;
  lost: number;
  neither: number;
}) {
  const total = won + lost + neither;
  const width = (count: number) =>
    `${String(total === 0 ? 0 : (count / total) * 100)}%`;
  return (
    <div className="flex w-full flex-col gap-2">
      <span className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          <CompanyMark name={rivalName} domain={rivalDomain} />
          <span className="truncate font-medium">
            {copy.vsRival(rivalName)}
          </span>
          {archived ? <Badge>{copy.archived}</Badge> : null}
        </span>
        <span className="shrink-0 tabular-nums">
          <span className="font-semibold">
            {copy.winPercent(total === 0 ? 0 : won / total)}
          </span>{' '}
          <span className="text-xs text-muted-foreground">
            {copy.matchupRecord(won, lost, neither)}
          </span>
        </span>
      </span>
      <span
        role="img"
        aria-label={copy.matchupLabel(ownName, rivalName, won, neither, lost)}
        className="flex h-1.5 w-full overflow-hidden rounded-[2px] bg-[var(--color-bg-surface-2)]"
      >
        <span
          className="h-full bg-[var(--tone-success-ink)]"
          style={{ width: width(won) }}
        />
        <span
          className="h-full bg-[var(--color-progress-competitor)]"
          style={{ width: width(neither) }}
        />
        <span
          className="h-full bg-[var(--tone-error-ink)]"
          style={{ width: width(lost) }}
        />
      </span>
    </div>
  );
}

/** A quote from a run that chose a competitor: the competitor, when, and a link to the step it was said in. */
export function CompetitorQuote({
  reason,
  brands,
}: {
  reason: Reason;
  brands: readonly Brand[];
}) {
  const competitor = brands.find(
    (brand) =>
      brand.kind === 'competitor' && brand.key === reason.competitorKey,
  );
  const competitorName = competitor
    ? brandName(competitor)
    : reason.competitorKey;
  const href =
    reason.seq === null
      ? routes.execution(reason.runId)
      : routes.executionStep(reason.runId, reason.seq);
  return (
    <figure className="flex flex-col gap-1.5 border-l-2 pl-3">
      <blockquote className="text-sm leading-5 break-words">
        “{reason.quote}”
      </blockquote>
      <figcaption className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge>{competitorName}</Badge>
        {competitor?.archived ? <Badge>{copy.archived}</Badge> : null}
        <span className="tabular-nums">{copy.date(reason.endedAt)}</span>
        <Button asChild variant="link" size="sm" className="h-auto px-0">
          <Link href={href}>{copy.openStep(reason.seq)}</Link>
        </Button>
      </figcaption>
    </figure>
  );
}
