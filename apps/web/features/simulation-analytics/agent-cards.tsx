import {
  formatUsd,
  type SimulationAnalyticsContext,
  type SimulationAnalyticsReport,
} from '@agentrail/contracts';
import { Progress } from '@agentrail/ui/components/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { cn } from '@agentrail/ui/lib/utils';
import { agentPairs } from './filters';
import { analyticsScreenCopy as copy } from './screen-copy';
import { Label, Section } from './section';
import {
  atcrByPair,
  choseOwnShare,
  headToHeadShare,
  type Share,
} from './measures';
import { PairStack } from './pair-label';
import { LowSample, shareOf } from './share-value';

type Pair = SimulationAnalyticsContext['pairs'][number];
type Report = SimulationAnalyticsReport;

/**
 * The agents and models the view shows: those with runs in the range, never
 * the control agent, narrowed to the ones the Agents filter ticks.
 */
export function shownPairs(
  context: SimulationAnalyticsContext,
  selected: readonly string[],
): Pair[] {
  return agentPairs(context.pairs).filter(
    (pair) =>
      pair.runs > 0 && (selected.length === 0 || selected.includes(pair.id)),
  );
}

/** One agent and model's three shares: picks you organically, wins head-to-head, finishes the job. */
export function pairShares(report: Report, pairId: string) {
  const atcr = atcrByPair(report.metrics).get(pairId);
  return {
    picksYou: choseOwnShare(report.metrics, 'not_named', 'agent_model', pairId),
    headToHead: headToHeadShare(report.metrics, pairId),
    finishes: atcr ? shareOf(atcr.measure) : null,
  };
}

/**
 * Whether any of a pair's shares comes from too few runs to rank. The Agent
 * effort table reads this: its row shows steps, tokens and cost, not the
 * shares, so a thin share has nowhere else to show.
 */
export function lowSample(report: Report, pairId: string) {
  return Object.values(pairShares(report, pairId)).some(
    (share) => share !== null && !share.enoughRuns,
  );
}

/**
 * Whether every share a card shows comes from too few runs to rank. On the
 * Agents cards a single thin share is already greyed where it is shown;
 * flagging the whole card for it marked agents with hundreds of runs as a
 * low sample.
 */
export function cardLowSample(report: Report, pairId: string) {
  const shares = Object.values(pairShares(report, pairId)).filter(
    (share) => share !== null,
  );
  return shares.length > 0 && shares.every((share) => !share.enoughRuns);
}

/** What a finished job cost one pair: a dollar figure, unpriced, or nothing to say. */
export function pairCost(report: Report, pairId: string) {
  const usage = report.tokens.find((row) => row.agentModelId === pairId);
  if (usage?.tokens.kind !== 'per_finished_job') return null;
  return usage.tokens;
}

/** One row per agent and model: how often it picks you, wins head-to-head and finishes, and what a run takes. */
export function AgentTable({
  report,
  context,
  pairs,
}: {
  report: Report;
  context: SimulationAnalyticsContext;
  pairs: readonly Pair[];
}) {
  const labels = copy.agents;
  const mostSteps = Math.max(
    0,
    ...pairs.map(
      (pair) =>
        report.steps.find((row) => row.agentModelId === pair.id)?.medianSteps ??
        0,
    ),
  );
  return (
    <Section title={labels.title} hint={labels.hint}>
      <Table>
        <TableHeader>
          <TableRow className="whitespace-nowrap">
            <TableHead>{copy.pair}</TableHead>
            <TableHead>{labels.picksYou}</TableHead>
            <TableHead>{labels.headToHead}</TableHead>
            <TableHead>{labels.finishes}</TableHead>
            <TableHead className="text-right">{labels.runs}</TableHead>
            <TableHead>{labels.steps}</TableHead>
            <TableHead className="text-right">{labels.cost}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pairs.map((pair) => {
            const shares = pairShares(report, pair.id);
            const steps = report.steps.find(
              (row) => row.agentModelId === pair.id,
            );
            const cost = pairCost(report, pair.id);
            return (
              <TableRow key={pair.id}>
                <TableCell>
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <PairStack context={context} id={pair.id} />
                    {cardLowSample(report, pair.id) ? <LowSample /> : null}
                  </span>
                </TableCell>
                <ShareCell label={labels.picksYou} share={shares.picksYou} />
                <ShareCell
                  label={labels.headToHead}
                  share={shares.headToHead}
                />
                <ShareCell label={labels.finishes} share={shares.finishes} />
                <TableCell className="text-right tabular-nums">
                  {pair.runs.toLocaleString('en-US')}
                </TableCell>
                <TableCell>
                  {steps ? (
                    <span className="flex min-w-16 items-center gap-3 tabular-nums">
                      <span className="w-8 text-right font-semibold">
                        {steps.medianSteps.toLocaleString('en-US')}
                      </span>
                      <Progress
                        size="sm"
                        value={
                          mostSteps === 0
                            ? 0
                            : (steps.medianSteps / mostSteps) * 100
                        }
                        tone="you"
                        aria-label={labels.steps}
                      />
                    </span>
                  ) : (
                    <None />
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {cost === null ? (
                    <None />
                  ) : cost.cost === null ? (
                    <Label text={labels.unpriced} hint={labels.unpricedHint} />
                  ) : (
                    formatUsd(cost.cost)
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Section>
  );
}

function None() {
  return <span className="text-muted-foreground">{copy.none}</span>;
}

/** A share with its bar under it: red when the agent never showed it, the brand colour otherwise; a dash with nothing counted. */
function ShareCell({ label, share }: { label: string; share: Share | null }) {
  // A share from too few runs stays muted even at 0%: one run that missed
  // is not an agent that never does it.
  const never = share !== null && share.enoughRuns && share.rate === 0;
  return (
    <TableCell data-share={label}>
      <span className="flex min-w-16 flex-col gap-1.5">
        <span
          data-slot="share-value"
          className={cn(
            'font-numeric font-semibold tabular-nums',
            share === null && 'text-muted-foreground',
            share !== null && !share.enoughRuns && 'text-muted-foreground',
            never && 'text-[var(--color-text-danger)]',
          )}
        >
          {share === null ? copy.none : copy.pct(share.rate)}
        </span>
        {share === null ? null : (
          <Progress
            size="xs"
            value={share.rate * 100}
            tone={never ? 'low' : 'you'}
            aria-label={label}
          />
        )}
      </span>
    </TableCell>
  );
}
