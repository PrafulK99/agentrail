import type {
  SimulationAnalyticsContext,
  SimulationAnalyticsReport,
} from '@agentrail/contracts';
import { Progress } from '@agentrail/ui/components/progress';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { cn } from '@agentrail/ui/lib/utils';
import { CompanyMark } from '../../components/named-logo';
import { WHO_WINS_ID } from './kpis';
import { analyticsScreenCopy as copy } from './screen-copy';
import { Section, SectionEmpty } from './section';
import { whoWinsRows, type ChoiceCohort, type WinRow } from './measures';

const COHORTS: readonly ChoiceCohort[] = ['not_named', 'named', 'head_to_head'];

/** What the workspace's own products are called on the page: their one name, or "Your products". */
export interface OwnName {
  readonly name: string;
  readonly domain: string | undefined;
}

/** All displayed outcomes ranked together by share descending (ties keep original order). */
export function rankedRows(rows: readonly WinRow[]) {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => b.row.showed - a.row.showed || a.index - b.index)
    .map(({ row }, index) => ({ row, rank: index + 1 }));
}

/** Each final choice in one cohort: all outcomes ranked together by share. */
export function WhoWins({
  report,
  context,
  own,
  cohort,
  setCohort,
}: {
  report: SimulationAnalyticsReport;
  context: SimulationAnalyticsContext;
  own: OwnName;
  cohort: ChoiceCohort;
  setCohort: (cohort: ChoiceCohort) => void;
}) {
  const wins = whoWinsRows(report.metrics, cohort);
  return (
    <Section
      variant="plain"
      id={WHO_WINS_ID}
      title={copy.whoWins}
      hint={copy.whoWinsHint}
      action={
        <Select
          value={cohort}
          onValueChange={(value) => {
            const next = COHORTS.find((one) => one === value);
            if (next) setCohort(next);
          }}
        >
          <SelectTrigger
            aria-label={copy.whoWinsCohort}
            size="sm"
            className="w-auto"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {COHORTS.map((one) => (
                <SelectItem key={one} value={one}>
                  {copy.choiceCohorts[one]}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      }
    >
      {wins === null || wins.rows.length === 0 ? (
        <SectionEmpty title={copy.whoWinsNone(copy.choiceCohorts[cohort])} />
      ) : (
        <ol className="flex flex-col">
          {rankedRows(wins.rows).map(({ row, rank }) => (
            <li key={`${row.kind}:${row.key}`}>
              <WinLine
                row={row}
                rank={rank}
                runs={wins.runs}
                context={context}
                own={own}
              />
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

/** A row's name and the domain its mark is read from. */
function winName(
  row: WinRow,
  context: SimulationAnalyticsContext,
  own: OwnName,
) {
  switch (row.kind) {
    case 'own':
      return { name: own.name, domain: own.domain };
    case 'competitor': {
      const product = context.products.find(
        (item) =>
          item.kind === 'competitor' && item.key === row.metric.productKey,
      );
      return {
        name: product?.name ?? row.metric.productKey ?? row.key,
        domain: row.metric.productKey ?? undefined,
      };
    }
    case 'unlisted':
      return {
        name: row.metric.value ?? row.key,
        domain: undefined,
      };
    case 'other':
      return {
        name: copy.other(row.products),
        domain: undefined,
      };
    case 'diy':
      return { name: copy.diy, domain: undefined };
    case 'no_choice':
      return { name: copy.noChoiceRow, domain: undefined };
  }
}

function WinLine({
  row,
  rank,
  runs,
  context,
  own,
}: {
  row: WinRow;
  rank: number;
  runs: number;
  context: SimulationAnalyticsContext;
  own: OwnName;
}) {
  const { name, domain } = winName(row, context, own);
  return (
    <div className="grid grid-cols-[20px_minmax(0,30%)_minmax(0,1fr)_112px] items-center gap-4 py-2 text-sm">
      <span className="text-xs text-muted-foreground tabular-nums">{rank}</span>
      <span className="flex min-w-0 items-center gap-2">
        {row.kind === 'own' ||
        row.kind === 'competitor' ||
        row.kind === 'unlisted' ? (
          <CompanyMark name={name} domain={domain} />
        ) : (
          <span
            aria-hidden="true"
            className={cn(
              'mx-[5px] size-1.5 shrink-0 rounded-full',
              row.kind === 'no_choice'
                ? 'bg-[var(--color-progress-competitor)]'
                : 'bg-[var(--color-text-primary)]',
            )}
          />
        )}
        <span
          className={`min-w-0 truncate ${row.kind === 'own' ? 'font-semibold' : ''}`}
        >
          {name}
        </span>
      </span>
      <Progress
        size="lg"
        value={(row.showed / runs) * 100}
        tone="you"
        aria-label={copy.runsOf(row.showed, runs)}
      />
      <span className="text-right tabular-nums">
        <span className="font-semibold">{copy.pct(row.showed / runs)}</span>{' '}
        <span className="text-xs text-muted-foreground">
          {copy.shareOf(row.showed)}
        </span>
      </span>
    </div>
  );
}
