import type {
  SimulationAnalyticsReport,
  SimulationEfficiency,
} from '@agentrail/contracts';
import { choseOwnShare, headToHead, totalAtcr } from './measures';
import { analyticsScreenCopy } from './screen-copy';
import { shareOf } from './share-value';

type KpiBand = SimulationAnalyticsReport['kpiBands']['organicChoice'];

/** One headline number as the takeaway reads it: the API's band and the rate it shows. */
export interface KpiRead {
  readonly band: KpiBand;
  readonly rate: number | null;
}

/** A takeaway line: what goes well, then in bold what does not. */
export interface TakeawayLine {
  readonly lead: string | null;
  readonly emphasis: string | null;
}

const isGood = (read: KpiRead) =>
  read.band === 'winning' || read.band === 'strong';
const isWeak = (read: KpiRead) =>
  read.band === 'losing' || read.band === 'light';

const copy = analyticsScreenCopy.takeaway;

/**
 * The Simulations tab's one line, read from the API's bands only: the jobs
 * agents finish and the head-to-heads they win, then the weakest of
 * unprompted choice, completion and head-to-head, where a weak head-to-head
 * says rivals win only when they won more than ended with neither picked.
 * Null when no band says
 * anything either way.
 */
export function simulationTakeaway(reads: {
  completion: KpiRead;
  /** With its record: a weak head-to-head is rivals winning, or neither picked. */
  headToHead: KpiRead & { lost: number; neither: number };
  organic: KpiRead;
}): (TakeawayLine & { showChoice: boolean }) | null {
  const { completion, headToHead, organic } = reads;
  const good = [
    isGood(completion)
      ? completion.rate === 1
        ? copy.finishesEvery
        : copy.finishesMost
      : null,
    isGood(headToHead)
      ? headToHead.rate === 1
        ? copy.winsEvery
        : copy.winsMost
      : null,
  ].filter((part) => part !== null);
  const weak = isWeak(organic)
    ? organic.rate === 0
      ? copy.weak.organicNone
      : copy.weak.organicFew
    : isWeak(completion)
      ? copy.weak.completion
      : isWeak(headToHead)
        ? headToHead.lost > headToHead.neither
          ? copy.weak.headToHead
          : copy.weak.headToHeadNeither
        : null;
  if (good.length === 0 && weak === null) return null;
  const lead = good.length === 0 ? null : copy.agents(good);
  return {
    lead,
    emphasis: weak === null ? null : lead === null ? weak.alone : weak.but,
    showChoice: isWeak(organic),
  };
}

type Hero = NonNullable<SimulationEfficiency['effortHero']>;
export type EffortPhase = 'research' | 'verify' | 'understand';
export const EFFORT_PHASES: readonly EffortPhase[] = [
  'research',
  'verify',
  'understand',
];

/** A phase's share of the time and its seconds. */
export interface PhaseSlice {
  readonly phase: EffortPhase;
  readonly share: number;
  readonly seconds: number;
}

/**
 * What the Agent effort hero shows, or null when there is nothing to show:
 * no hero yet, or no counted run. Without timed phases (before the phase
 * backfill) the hero can use steps and cost.
 */
export function effortHeroView(hero: SimulationEfficiency['effortHero']) {
  if (hero === null || hero === undefined || hero.runCount === 0) return null;
  const { phases } = hero;
  const slices: PhaseSlice[] = [
    {
      phase: 'research',
      share: phases.researchShare,
      seconds: phases.researchSeconds,
    },
    {
      phase: 'verify',
      share: phases.verifyShare,
      seconds: phases.verifySeconds,
    },
    {
      phase: 'understand',
      share: phases.understandShare,
      seconds: phases.understandSeconds,
    },
  ];
  const dominant =
    hero.dominantPhase === null || phases.totalSeconds === 0
      ? null
      : (slices.find((slice) => slice.phase === hero.dominantPhase) ?? null);
  return {
    dominant,
    slices: dominant === null ? null : slices,
    totalSeconds: phases.totalSeconds,
    latest: hero.latestRun,
    story: effortStory(hero, dominant !== null),
    hero,
  };
}

/** "Good runs finish in about 9 steps. Failed runs take 12, and one workflow never gets done." */
export function effortStory(
  hero: Pick<
    Hero,
    'typicalSucceededSteps' | 'failedSteps' | 'blockedWorkflowCount'
  > &
    Partial<Pick<Hero, 'failedDeltaPercent'>>,
  hasTimedPhases = true,
) {
  const story = analyticsScreenCopy.effortHero.story;
  const parts = [
    hero.failedSteps === null
      ? null
      : story.failedTake(
          hero.failedDeltaPercent === -100 ? 0 : Math.round(hero.failedSteps),
        ),
    hero.blockedWorkflowCount === 0
      ? null
      : story.blocked(hero.blockedWorkflowCount),
  ].filter((part) => part !== null);
  return [
    hero.typicalSucceededSteps === null ||
    (!hasTimedPhases && Math.round(hero.typicalSucceededSteps) <= 1)
      ? null
      : story.goodFinish(Math.round(hero.typicalSucceededSteps)),
    parts.length === 0 ? null : story.sentence(parts),
  ]
    .filter((part) => part !== null)
    .join(' ');
}

/** A trend whose every run showed nothing: the runs behind it, so the chart can say so instead of drawing a flat zero. */
export type TrendMode = 'organic' | 'headToHead' | 'completion';

export function flatTrendRuns(
  mode: TrendMode,
  report: Pick<SimulationAnalyticsReport, 'metrics'>,
): number | null {
  const share =
    mode === 'organic'
      ? choseOwnShare(report.metrics, 'not_named')
      : mode === 'headToHead'
        ? headToHead(report.metrics)
        : (() => {
            const atcr = totalAtcr(report.metrics);
            return atcr ? shareOf(atcr.measure) : null;
          })();
  if (share === null || share.runs === 0 || share.showed > 0) return null;
  return share.runs;
}
