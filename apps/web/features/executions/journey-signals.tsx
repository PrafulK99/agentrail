import { CircleX, Clock, Network, Undo2 } from 'lucide-react';
import { BarList } from '@agentrail/ui/components/bar-list';
import { cn } from '@agentrail/ui/lib/utils';
import { journeyCopy as copy } from './copy';
import { bytes } from './execution-network';
import { secondsLabel } from './format';
import type { JourneyReport } from './journey-report';
import { JourneyPanel } from './journey-panel';
import { stageColour } from './journey-style';
import { clock, stepLabel, type Journey } from './journey-view';

const { signals: words } = copy;

/**
 * Four signals, each a card with its number: failed checks, the slowest
 * steps, the returns, and the hosts. Choosing an item moves the replay to
 * its step.
 */
export function JourneySignals({
  journey,
  report,
  onSelect,
}: {
  journey: Journey;
  report: JourneyReport;
  onSelect: (index: number) => void;
}) {
  const placed = (index: number) => report.order[index];
  return (
    <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
      <JourneyPanel
        title={words.failedChecks}
        icon={CircleX}
        figure={
          <span
            className={cn(report.failedChecks.length > 0 && 'text-destructive')}
          >
            {report.failedChecks.length}
          </span>
        }
        foot={words.failedFoot}
      >
        {report.failedChecks.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {words.noFailedChecks}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {report.failedChecks.map(({ index, passedAt }) => {
              const step = placed(index);
              if (step === undefined) return null;
              return (
                <li key={index}>
                  <button
                    type="button"
                    onClick={() => onSelect(index)}
                    className="flex w-full cursor-pointer items-center gap-2 border px-2 py-1.5 text-left font-mono text-xs hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-destructive"
                    />
                    <span className="min-w-0 break-words">
                      {stepLabel(step.step, step.stage)}
                    </span>
                    <span className="ml-auto shrink-0 text-muted-foreground">
                      #{step.step.seq} ·{' '}
                      {passedAt === null
                        ? words.notRerun
                        : words.passedAt(passedAt)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </JourneyPanel>
      <JourneyPanel
        title={words.slowest}
        icon={Clock}
        figure={secondsLabel(report.slowest[0]?.seconds ?? 0)}
        foot={words.slowestFoot}
      >
        <BarList
          emptyText={words.noSteps}
          items={report.slowest.flatMap(({ index, seconds }) => {
            const step = placed(index);
            return step === undefined
              ? []
              : [
                  {
                    key: String(index),
                    label: stepLabel(step.step, step.stage),
                    value: seconds,
                    display: secondsLabel(seconds),
                    colour: stageColour(step.stage),
                    onSelect: () => onSelect(index),
                  },
                ];
          })}
        />
      </JourneyPanel>
      <JourneyPanel
        title={words.wentBack}
        icon={Undo2}
        figure={report.returns.length}
        foot={words.wentBackFoot}
      >
        <Staircase journey={journey} report={report} onSelect={onSelect} />
      </JourneyPanel>
      <JourneyPanel
        title={words.network}
        icon={Network}
        figure={report.hosts.length}
        foot={words.networkFoot}
      >
        <BarList
          className="max-h-32 overflow-y-auto pr-1"
          emptyText={
            journey.networkRecorded === null
              ? copy.noNetworkRecord
              : words.noHosts
          }
          items={report.hosts.map((host) => ({
            key: host.host,
            label: host.host,
            value: host.received,
            display: bytes.format(host.received),
            colour: 'var(--chart-3)',
            onSelect: () => onSelect(host.first),
          }))}
        />
      </JourneyPanel>
    </div>
  );
}

// The stage the agent was in over the run, as a line that steps between the
// stages' rows, with a dot at each return.
const WIDTH = 300;
const HEIGHT = 104;
const LABELS = 66;

function Staircase({
  journey,
  report,
  onSelect,
}: {
  journey: Journey;
  report: JourneyReport;
  onSelect: (index: number) => void;
}) {
  const stages = journey.stages.map((view) => view.stage);
  const y = (stage: (typeof stages)[number]) =>
    8 +
    (stages.indexOf(stage) / Math.max(1, stages.length - 1)) * (HEIGHT - 16);
  const x = (seconds: number) =>
    LABELS +
    (report.seconds === 0 ? 0 : seconds / report.seconds) *
      (WIDTH - LABELS - 4);
  const path = report.entries
    .map((entry, place) =>
      place === 0
        ? `M${String(x(entry.startSeconds))},${String(y(entry.stage))}`
        : `H${String(x(entry.startSeconds))} V${String(y(entry.stage))}`,
    )
    .concat(`H${String(WIDTH - 4)}`)
    .join(' ');
  return (
    <svg
      viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`}
      role="group"
      aria-label={words.wentBackLabel(report.returns.length)}
      className="block w-full"
    >
      {stages.map((stage) => (
        <g key={stage}>
          <line
            x1={LABELS}
            x2={WIDTH}
            y1={y(stage)}
            y2={y(stage)}
            stroke="var(--border)"
            strokeDasharray="2 3"
          />
          <text
            x={0}
            y={y(stage) + 3}
            fontSize={9}
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
          >
            {copy.shortStages[stage]}
          </text>
        </g>
      ))}
      <path d={path} fill="none" stroke="var(--foreground)" strokeWidth={1.6} />
      {report.returns.map((entry) => {
        const select = () => onSelect(entry.steps[0] ?? 0);
        return (
          <g
            key={`${entry.stage}-${String(entry.startSeconds)}`}
            role="button"
            tabIndex={0}
            aria-label={words.returnDot(
              copy.stages[entry.stage],
              clock(entry.startSeconds),
            )}
            className="cursor-pointer focus-visible:outline-2 focus-visible:outline-ring"
            onClick={select}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              select();
            }}
          >
            <circle
              cx={x(entry.startSeconds)}
              cy={y(entry.stage)}
              r={4}
              fill="var(--destructive)"
            />
          </g>
        );
      })}
    </svg>
  );
}
