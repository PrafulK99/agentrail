'use client';

import { journeyCopy as copy } from './copy';
import { mapLayout } from './journey-map-layout';
import { dotState, type JourneyReport } from './journey-report';
import { TOUCH_COLOURS, stageColour } from './journey-style';

const { map: words } = copy;

// The drawing, in its own units; it scales to the card's width.
const WIDTH = 900;
const HEIGHT = 820;
const HUB = 100;
const LEAF = 210;
const CX = WIDTH / 2;
const CY = HEIGHT / 2;
// How much of a long name a dot shows, keeping its end: a file's own name.
const NAME_CHARS = 26;

const at = (radius: number, angle: number) =>
  [CX + radius * Math.cos(angle), CY + radius * Math.sin(angle)] as const;

const shortName = (name: string) =>
  name.length > NAME_CHARS ? `…${name.slice(-(NAME_CHARS - 1))}` : name;

/**
 * The map: the agent in the centre,
 * a branch for each kind of thing the run touched and a dot for each thing,
 * coloured by what the agent had done to it by the playhead. The lines to
 * what the selected step touched are thick; a dot moves the replay to the
 * first step that touched it.
 */
export function JourneyMap({
  report,
  index,
  onSelect,
}: {
  report: JourneyReport;
  index: number;
  onSelect: (index: number) => void;
}) {
  const { hubs, leaves } = mapLayout(report.things);
  const current = report.order[index];
  const live =
    current === undefined ? 'var(--foreground)' : stageColour(current.stage);
  return (
    <div className="flex flex-col gap-3">
      <svg
        viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`}
        role="group"
        aria-label={words.label}
        className="block w-full"
      >
        {[HUB, LEAF].map((radius) => (
          <circle
            key={radius}
            cx={CX}
            cy={CY}
            r={radius}
            fill="none"
            stroke="var(--border)"
            strokeDasharray="2 4"
          />
        ))}
        {hubs.map((hub) => {
          const [x, y] = at(HUB, hub.angle);
          const own = leaves.filter((leaf) => leaf.thing.branch === hub.branch);
          const now = own.some((leaf) => dotState(leaf.thing, index).now);
          const seen = own.filter(
            (leaf) => dotState(leaf.thing, index).kind !== 'not_yet',
          ).length;
          const right = Math.cos(hub.angle) >= 0;
          return (
            <g key={hub.branch}>
              <line
                x1={CX}
                y1={CY}
                x2={x}
                y2={y}
                stroke={now ? live : 'var(--border)'}
                strokeWidth={now ? 2.5 : 1}
              />
              <circle cx={x} cy={y} r={3.5} fill="var(--muted-foreground)" />
              <text
                x={x + (right ? 8 : -8)}
                y={y - 6}
                textAnchor={right ? 'start' : 'end'}
                fontSize={10}
                fill="var(--muted-foreground)"
                paintOrder="stroke"
                stroke="var(--card)"
                strokeWidth={3}
              >
                {words.branchCount(
                  words.branches[hub.branch],
                  seen,
                  hub.things,
                )}
              </text>
            </g>
          );
        })}
        {leaves.map(({ thing, angle }) => {
          const hub = hubs.find((one) => one.branch === thing.branch);
          if (hub === undefined) return null;
          const [hx, hy] = at(HUB, hub.angle);
          const [x, y] = at(LEAF, angle);
          const state = dotState(thing, index);
          const seen = state.kind !== 'not_yet';
          return (
            <line
              key={`line-${thing.key}`}
              x1={hx}
              y1={hy}
              x2={x}
              y2={y}
              stroke={
                state.now
                  ? live
                  : seen
                    ? 'var(--muted-foreground)'
                    : 'var(--border)'
              }
              strokeWidth={state.now ? 2.5 : 1}
              strokeDasharray={seen ? undefined : '3 3'}
            />
          );
        })}
        {leaves.map(({ thing, angle }) => {
          const [x, y] = at(LEAF, angle);
          // Each label runs out along its branch, so neighbours never
          // overlap; on the left it is turned to read left to right.
          const [lx, ly] = at(LEAF + 12, angle);
          const degrees = (angle * 180) / Math.PI;
          const state = dotState(thing, index);
          const seen = state.kind !== 'not_yet';
          const colour =
            state.kind === 'not_yet'
              ? 'var(--card)'
              : TOUCH_COLOURS[state.kind];
          const right = Math.cos(angle) >= 0;
          const first = thing.touches[0]?.index ?? 0;
          return (
            <g
              key={thing.key}
              role="button"
              tabIndex={0}
              aria-label={words.dot(thing.label, words.kinds[state.kind])}
              className="cursor-pointer focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => onSelect(first)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                onSelect(first);
              }}
            >
              {state.now ? (
                <circle
                  cx={x}
                  cy={y}
                  r={10}
                  fill="none"
                  stroke="var(--foreground)"
                  strokeWidth={2}
                />
              ) : null}
              <circle
                cx={x}
                cy={y}
                r={5.5}
                fill={colour}
                stroke={
                  state.kind === 'not_yet' ? 'var(--muted-foreground)' : colour
                }
                strokeWidth={1.2}
              />
              <text
                x={lx}
                y={ly}
                dominantBaseline="middle"
                transform={`rotate(${String(right ? degrees : degrees + 180)} ${String(lx)} ${String(ly)})`}
                textAnchor={right ? 'start' : 'end'}
                fontSize={12.5}
                fill={seen ? 'var(--foreground)' : 'var(--muted-foreground)'}
                fontWeight={state.now ? 700 : 400}
                paintOrder="stroke"
                stroke="var(--card)"
                strokeWidth={3}
              >
                {shortName(thing.label)}
              </text>
            </g>
          );
        })}
        <circle cx={CX} cy={CY} r={17} fill="var(--foreground)" />
        <text
          x={CX}
          y={CY + 4}
          textAnchor="middle"
          fontSize={10}
          fontWeight={700}
          fill="var(--background)"
        >
          {words.agent}
        </text>
      </svg>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 border-t pt-3 text-[11px] text-muted-foreground">
        {(['read', 'edited', 'ran', 'connected', 'failed'] as const).map(
          (kind) => (
            <li key={kind} className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="size-2 rounded-full"
                style={{ background: TOUCH_COLOURS[kind] }}
              />
              {words.kinds[kind]}
            </li>
          ),
        )}
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-2 rounded-full border border-muted-foreground"
          />
          {words.kinds.not_yet}
        </li>
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-2.5 rounded-full outline-2 outline-offset-1 outline-foreground"
          />
          {words.thisStep}
        </li>
      </ul>
    </div>
  );
}
