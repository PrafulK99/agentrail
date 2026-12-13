import type { SimulationAnalyticsReport } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { analyticsScreenCopy as copy } from './screen-copy';
import { KpiCell, KpiStrip, Takeaway, TakeawayText } from './big-picture';
import { Label } from './section';
import {
  choseOwnShare,
  headToHead,
  totalAtcr,
  type HeadToHead,
  type Share,
} from './measures';
import { LowSample, shareOf } from './share-value';
import { simulationTakeaway } from './takeaways';

const kpi = copy.kpis;

type Band = SimulationAnalyticsReport['kpiBands']['organicChoice'];

/** Each fixed band the API sends: its pill and the tone of the bar under the value. */
const BAND_LOOK = {
  losing: { badge: 'error', bar: 'low' },
  light: { badge: 'warning', bar: 'warning' },
  winning: { badge: 'success', bar: 'success' },
  strong: { badge: 'success', bar: 'success' },
} as const;

/** Where the takeaway's link goes: Who wins, further down the same tab. */
export const WHO_WINS_ID = 'who-wins';

/**
 * The four headline numbers in one strip, each said once on the page with
 * the band the API puts it in, and under them the line they add up to.
 */
export function Kpis({
  report,
  hasWorkflows,
  showOrganicChoices,
}: {
  report: SimulationAnalyticsReport;
  /** Whether the workspace runs any workflow: with none, job completion has nothing to measure. */
  hasWorkflows: boolean;
  /** Switches Who wins to Organic, for the takeaway's link. */
  showOrganicChoices: () => void;
}) {
  const organic = choseOwnShare(report.metrics, 'not_named');
  const matchups = headToHead(report.metrics);
  const atcr = totalAtcr(report.metrics);
  const completion = atcr ? shareOf(atcr.measure) : null;
  const { research, kpiBands } = report;
  return (
    <div className="flex flex-col gap-4">
      <KpiStrip columns={4} label={copy.kpisLabel}>
        <Kpi
          label={kpi.research}
          hint={kpi.researchHint}
          band={kpiBands.researchedBeforeAnswering}
          share={
            research.runs === 0 || research.rate === null
              ? null
              : {
                  showed: research.researchedRuns,
                  runs: research.runs,
                  rate: research.rate,
                  // The report gives research no sample check to flag.
                  enoughRuns: true,
                }
          }
          line={
            research.runs === 0
              ? kpi.researchNone
              : kpi.researchLine(research.avgSearches, research.avgPages) ||
                kpi.researchCounts(research.researchedRuns, research.runs)
          }
        />
        <Kpi
          label={kpi.organic}
          hint={kpi.organicHint}
          band={kpiBands.organicChoice}
          share={organic}
          line={
            organic
              ? kpi.organicLine(organic.showed, organic.runs)
              : kpi.organicNone
          }
        />
        <Kpi
          label={kpi.headToHead}
          hint={kpi.headToHeadHint}
          band={kpiBands.headToHeadWinRate}
          share={matchups}
          line={
            matchups
              ? kpi.headToHeadLine(
                  matchups.won,
                  matchups.lost,
                  matchups.neither,
                )
              : kpi.headToHeadNone
          }
        />
        <Kpi
          label={kpi.completion}
          hint={kpi.completionHint}
          band={kpiBands.jobCompletion}
          share={completion}
          line={
            completion
              ? copy.runsOf(completion.showed, completion.runs)
              : hasWorkflows
                ? kpi.noneReached
                : kpi.noWorkflows
          }
        />
      </KpiStrip>
      <SimulationTakeaway
        report={report}
        completion={completion}
        matchups={matchups}
        organic={organic}
        showOrganicChoices={showOrganicChoices}
      />
    </div>
  );
}

/** The line the four numbers add up to, read from their bands, with a link to Who wins when unprompted choice is the weak spot. */
function SimulationTakeaway({
  report,
  completion,
  matchups,
  organic,
  showOrganicChoices,
}: {
  report: SimulationAnalyticsReport;
  completion: Share | null;
  matchups: HeadToHead | null;
  organic: Share | null;
  showOrganicChoices: () => void;
}) {
  const { kpiBands } = report;
  const takeaway = simulationTakeaway({
    completion: {
      band: kpiBands.jobCompletion,
      rate: completion?.rate ?? null,
    },
    headToHead: {
      band: kpiBands.headToHeadWinRate,
      rate: matchups?.rate ?? null,
      lost: matchups?.lost ?? 0,
      neither: matchups?.neither ?? 0,
    },
    organic: { band: kpiBands.organicChoice, rate: organic?.rate ?? null },
  });
  if (takeaway === null) return null;
  return (
    <Takeaway
      action={
        takeaway.showChoice ? (
          <Button asChild variant="link" size="sm" className="h-auto px-0">
            <a
              href={`#${WHO_WINS_ID}`}
              onClick={(event) => {
                event.preventDefault();
                showOrganicChoices();
                document.getElementById(WHO_WINS_ID)?.scrollIntoView({
                  behavior: window.matchMedia(
                    '(prefers-reduced-motion: reduce)',
                  ).matches
                    ? 'auto'
                    : 'smooth',
                });
              }}
            >
              {copy.takeaway.seeChoices}
            </a>
          </Button>
        ) : undefined
      }
    >
      <TakeawayText lead={takeaway.lead} emphasis={takeaway.emphasis} />
    </Takeaway>
  );
}

function Kpi({
  label,
  hint,
  band,
  share,
  line,
}: {
  label: string;
  hint: string;
  band: Band;
  share: Share | null;
  line: string;
}) {
  const look = band === null ? null : BAND_LOOK[band];
  const unsettled = share === null || !share.enoughRuns;
  return (
    <KpiCell
      label={<Label text={label} hint={hint} />}
      value={share === null ? copy.none : copy.pct(share.rate)}
      muted={unsettled}
      badge={
        <span className="flex items-center gap-1.5">
          {share !== null && !share.enoughRuns ? <LowSample /> : null}
          {band === null || look === null ? null : (
            <Badge variant={look.badge}>{copy.bands[band]}</Badge>
          )}
        </span>
      }
      line={line}
      bar={{
        value: share === null ? 0 : share.rate,
        tone: look?.bar ?? 'you',
        label,
      }}
    />
  );
}
