import {
  SIMULATION_JOURNEY_SOURCES,
  type SimulationJourneySite,
  type SimulationJourneySource,
  type SimulationJourneyStage,
  type SimulationJourneyStageView,
  type SimulationJourneyStep,
} from '@agentrail/contracts';
import { journeyCopy as copy } from './copy';
import {
  projectPath,
  shortAddress,
  stepsInOrder,
  type Journey,
  type PlacedStep,
} from './journey-view';

/**
 * Everything the journey's Report draws, worked out once from the journey the
 * API answered. Pure: the journey in,
 * the figures out; the playhead is applied by `stepAt`, `soFar` and
 * `dotState`.
 */

/** One stretch of steps in one stage, in the order the agent walked them. */
export interface ReportEntry {
  stage: SimulationJourneyStage;
  /** The stage left to come here; null for a stage's first entry. */
  after: SimulationJourneyStage | null;
  startSeconds: number;
  seconds: number;
  /** Each step's place in `order`. */
  steps: number[];
}

/** A branch of the map: one kind of thing the run touched. */
export const MAP_BRANCHES = [
  'files',
  'docs',
  'web',
  'packages',
  'checks',
  'network',
  'commands',
  'answer',
] as const;

export type MapBranch = (typeof MAP_BRANCHES)[number];

/** What a step did to a thing, as the map colours it. */
export type TouchKind = 'read' | 'edited' | 'ran' | 'connected' | 'failed';

/** A thing the run touched — a file, a page, a host — and every step that did. */
export interface MapThing {
  key: string;
  branch: MapBranch;
  label: string;
  touches: { index: number; kind: TouchKind }[];
}

export interface Share {
  /** A whole percentage, or null when the whole is nothing. */
  value: number | null;
}

export interface JourneyReport {
  order: PlacedStep[];
  /** Seconds from each step's start to the next step's; the last's to the run's end. */
  gaps: number[];
  seconds: number;
  entries: ReportEntry[];
  /** The entries that are a return to a stage. */
  returns: ReportEntry[];
  percentages: {
    checksPassed: Share & { passed: number; checks: number };
    beforeFirstEdit: Share & { at: number | null };
    afterGoingBack: Share & { returns: number; seconds: number };
  };
  /** Each failed check, and the step number where the same check later passed. */
  failedChecks: { index: number; passedAt: number | null }[];
  /** The three steps with the longest time until the next step started. */
  slowest: { index: number; seconds: number }[];
  /** Each host, by bytes received over the run, and the first step that reached it. */
  hosts: { host: string; received: number; first: number }[];
  /** Bytes received while each step ran. */
  received: number[];
  things: MapThing[];
  breakdowns: {
    time: {
      stage: SimulationJourneyStage;
      state: SimulationJourneyStageView['state'];
      share: Share;
    }[];
    found: { source: SimulationJourneySource; share: Share }[];
    sites: { site: SiteKind; share: Share }[];
    pages: number;
  };
}

export type SiteKind = 'workspace_product' | 'competitor' | 'other';

const SITE_KINDS: readonly SiteKind[] = [
  'workspace_product',
  'competitor',
  'other',
];

/** How many slowest steps the signal names. */
const SLOWEST = 3;

function share(part: number, whole: number): Share {
  return { value: whole === 0 ? null : Math.round((part / whole) * 100) };
}

export function journeyReport(journey: Journey): JourneyReport {
  const order = stepsInOrder(journey);
  const place = new Map(order.map(({ step }, index) => [step, index]));
  const indexOf = (step: SimulationJourneyStep) => place.get(step) ?? -1;
  const gaps = order.map(
    ({ step }, index) =>
      (order[index + 1]?.step.startSeconds ?? journey.seconds) -
      step.startSeconds,
  );

  const entries = journey.stages
    .flatMap((view) =>
      view.entries.map((entry): ReportEntry => ({
        stage: view.stage,
        after: entry.after,
        startSeconds: entry.startSeconds,
        seconds: entry.seconds,
        steps: entry.steps.map(indexOf),
      })),
    )
    .sort((one, other) => one.startSeconds - other.startSeconds);
  const returns = entries.filter((entry) => entry.after !== null);

  const checks = order
    .map((placed, index) => ({ ...placed, index }))
    .filter(({ step }) => step.action === 'check');
  const passed = checks.filter(({ step }) => !step.failed).length;
  const firstEdit = order.find(({ step }) => step.action === 'edit_files');
  const backSeconds = returns.reduce((sum, entry) => sum + entry.seconds, 0);

  const failedChecks = checks
    .filter(({ step }) => step.failed)
    .map(({ step, index }) => ({
      index,
      passedAt:
        checks.find(
          (later) =>
            later.index > index &&
            later.step.check === step.check &&
            !later.step.failed,
        )?.step.seq ?? null,
    }));

  const slowest = gaps
    .map((seconds, index) => ({ index, seconds }))
    .sort((one, other) => other.seconds - one.seconds)
    .slice(0, SLOWEST);

  const received = order.map(({ step }) =>
    step.network.reduce((sum, host) => sum + host.received, 0),
  );
  const hostTotals = new Map<string, { received: number; first: number }>();
  order.forEach(({ step }, index) => {
    for (const one of step.network) {
      const seen = hostTotals.get(one.host);
      hostTotals.set(one.host, {
        received: (seen?.received ?? 0) + one.received,
        first: seen?.first ?? index,
      });
    }
  });
  const hosts = [...hostTotals]
    .map(([host, total]) => ({ host, ...total }))
    .sort((one, other) => other.received - one.received);

  const pages = order.flatMap(({ step }) =>
    step.web?.kind === 'page' ? [step.web] : [],
  );
  const siteKind = (site: SimulationJourneySite | null): SiteKind =>
    site === null ? 'other' : site.kind;

  return {
    order,
    gaps,
    seconds: journey.seconds,
    entries,
    returns,
    percentages: {
      checksPassed: {
        ...share(passed, checks.length),
        passed,
        checks: checks.length,
      },
      beforeFirstEdit: {
        ...(firstEdit === undefined
          ? { value: null }
          : share(firstEdit.step.startSeconds, journey.seconds)),
        at: firstEdit?.step.startSeconds ?? null,
      },
      afterGoingBack: {
        ...share(backSeconds, journey.seconds),
        returns: returns.length,
        seconds: backSeconds,
      },
    },
    failedChecks,
    slowest,
    hosts,
    received,
    things: thingsOf(order),
    breakdowns: {
      time: journey.stages.map((view) => ({
        stage: view.stage,
        state: view.state,
        share: share(view.seconds, journey.seconds),
      })),
      found: SIMULATION_JOURNEY_SOURCES.map((source) => ({
        source,
        share: share(
          pages.filter((page) => page.found === source).length,
          pages.length,
        ),
      })),
      sites: SITE_KINDS.map((site) => ({
        site,
        share: share(
          pages.filter((page) => siteKind(page.site) === site).length,
          pages.length,
        ),
      })),
      pages: pages.length,
    },
  };
}

// A step's subject names several things joined with ", ".
const named = (subject: string | null) =>
  subject === null ? [] : subject.split(', ');

/** A thing a step touched, before the touches are gathered by thing. */
interface Touched {
  branch: MapBranch;
  key: string;
  label: string;
  kind: TouchKind;
}

// What each action touched, by the step's own fields.
const TOUCHED: Readonly<
  Record<
    SimulationJourneyStep['action'],
    (step: SimulationJourneyStep) => Touched[]
  >
> = {
  read_project: (step) =>
    step.files.map((file) => ({
      branch: 'files',
      key: file,
      label: file,
      kind: 'read',
    })),
  edit_files: (step) =>
    named(step.subject)
      .map(projectPath)
      .map((file) => ({
        branch: 'files',
        key: file,
        label: file,
        kind: 'edited',
      })),
  read_package_docs: (step) =>
    named(step.subject).map((name) => ({
      branch: 'docs',
      key: name,
      label: copy.map.docs(name),
      kind: 'read',
    })),
  web_fetch: (step) =>
    step.web?.kind === 'page'
      ? [
          {
            branch: 'web',
            key: step.web.url,
            label: shortAddress(step.web.url),
            kind: 'read',
          },
        ]
      : [],
  web_search: (step) =>
    step.web?.kind === 'search'
      ? [
          {
            branch: 'web',
            key: `search:${step.web.query}`,
            label: copy.map.search(step.web.query),
            kind: 'read',
          },
        ]
      : [],
  // A page the browser reached is a page of the web like a fetched one.
  browse: (step) =>
    step.web?.kind === 'page'
      ? [
          {
            branch: 'web',
            key: step.web.url,
            label: shortAddress(step.web.url),
            kind: 'read',
          },
        ]
      : [],
  mcp_call: (step) => [
    {
      branch: 'commands',
      key: `mcp:${step.subject ?? String(step.seq)}`,
      label: step.subject ?? copy.labels.calledMcp,
      kind: 'ran',
    },
  ],
  install: (step) =>
    named(step.subject).map((name) => ({
      branch: 'packages',
      key: name,
      label: name,
      kind: 'ran',
    })),
  check: (step) => [
    {
      branch: 'checks',
      key: step.check ?? 'check',
      label:
        step.check === null
          ? copy.labels.check
          : copy.labels.checks[step.check],
      kind: 'ran',
    },
  ],
  command: (step) => [
    {
      branch: 'commands',
      key: String(step.seq),
      label: copy.map.command(step.seq),
      kind: 'ran',
    },
  ],
  final_answer: () => [
    {
      branch: 'answer',
      key: 'answer',
      label: copy.labels.finalAnswer,
      kind: 'ran',
    },
  ],
  // A message names products, not things the run touched.
  message: () => [],
};

/**
 * Every thing the run touched, a branch at a time, each with the steps that
 * touched it. A failed step's touches are failures, whatever it did.
 */
function thingsOf(order: readonly PlacedStep[]): MapThing[] {
  const things = new Map<string, MapThing>();
  order.forEach(({ step }, index) => {
    const touched: Touched[] = [
      ...TOUCHED[step.action](step).map((one) => ({
        ...one,
        kind: step.failed ? ('failed' as const) : one.kind,
      })),
      ...step.network.map((one) => ({
        branch: 'network' as const,
        key: one.host,
        label: one.host,
        kind: 'connected' as const,
      })),
    ];
    for (const { branch, key, label, kind } of touched) {
      const id = `${branch}:${key}`;
      const thing = things.get(id) ?? { key: id, branch, label, touches: [] };
      thing.touches.push({ index, kind });
      things.set(id, thing);
    }
  });
  return [...things.values()].sort(
    (one, other) =>
      MAP_BRANCHES.indexOf(one.branch) - MAP_BRANCHES.indexOf(other.branch),
  );
}

/**
 * The step the playhead is in: the last one started at or before it. Steps
 * that started at the same moment — the pages one Codex call opened — share
 * one playhead position, so the one `chosen` among them stays selected.
 */
export function stepAt(
  report: JourneyReport,
  playhead: number,
  chosen?: number,
) {
  const index = Math.max(
    report.order.findLastIndex(({ step }) => step.startSeconds <= playhead),
    0,
  );
  const at = report.order[index]?.step.startSeconds;
  return chosen !== undefined && report.order[chosen]?.step.startSeconds === at
    ? chosen
    : index;
}

/** A thing's colour on the map with the playhead at step `index`. */
export function dotState(thing: MapThing, index: number) {
  const seen = thing.touches.filter((touch) => touch.index <= index);
  const kind: TouchKind | 'not_yet' = seen.some(
    (touch) => touch.kind === 'failed',
  )
    ? 'failed'
    : seen.some((touch) => touch.kind === 'edited')
      ? 'edited'
      : (seen.at(-1)?.kind ?? 'not_yet');
  return { kind, now: thing.touches.some((touch) => touch.index === index) };
}

/** What the run had done by the end of step `index`, counted. */
export function soFar(report: JourneyReport, index: number) {
  const touched = (branch: MapBranch, kind?: TouchKind) =>
    report.things.filter(
      (thing) =>
        thing.branch === branch &&
        thing.touches.some(
          (touch) =>
            touch.index <= index && (kind === undefined || touch.kind === kind),
        ),
    ).length;
  const steps = report.order.slice(0, index + 1).map(({ step }) => step);
  return {
    filesRead: touched('files', 'read'),
    filesEdited: touched('files', 'edited'),
    checks: steps.filter((step) => step.action === 'check').length,
    failed: steps.filter((step) => step.failed).length,
    packages: touched('packages'),
    hosts: touched('network'),
  };
}
