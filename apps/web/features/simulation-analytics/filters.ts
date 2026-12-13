import type {
  AgentToolPeriod,
  SimulationAnalyticsContext,
} from '@agentrail/contracts';
import { routes } from '../../lib/routes';
import { periodWindow, type PeriodKey } from './period';

/** Analytics' tabs, each with its own `?view=`; Real traffic keeps its old value so links to it still open it. */
export const ANALYTICS_VIEWS = [
  'simulations',
  'effort',
  'competitors',
  'agent-tools',
] as const;
export type AnalyticsView = (typeof ANALYTICS_VIEWS)[number];

/** The tab a link asks for; Simulations when it names none or one that does not exist. */
export function readView(params: URLSearchParams): AnalyticsView {
  const requested = params.get('view');
  return ANALYTICS_VIEWS.find((view) => view === requested) ?? 'simulations';
}

/** The range slider's stops: one range shared by every tab, in the URL as `period`. */
export const RANGES = ['7d', '28d', '90d'] as const;
export type AnalyticsRange = (typeof RANGES)[number];
export const DEFAULT_RANGE: AnalyticsRange = '28d';

/** The link's range, the default when it names none, null when it names one the slider does not have. */
export function readRange(params: URLSearchParams): AnalyticsRange | null {
  const requested = params.get('period');
  if (requested === null) return DEFAULT_RANGE;
  return RANGES.find((range) => range === requested) ?? null;
}

const RANGE_PERIODS = {
  '7d': 'week',
  '28d': 'month',
  '90d': 'quarter',
} as const satisfies Record<AnalyticsRange, PeriodKey>;

/**
 * The window simulation reads cover for a range: the last 7 days by day, or
 * the last 4 or 13 weeks by week, starting on a Monday as the API's weeks do.
 */
export function rangeWindow(range: AnalyticsRange, now: Date) {
  const { from, interval } = periodWindow(RANGE_PERIODS[range], now);
  return { from: from.toISOString(), to: now.toISOString(), interval };
}

/** Real traffic's `period` for a range: the agent tool reads take the same three values. */
export function agentToolPeriod(range: AnalyticsRange): AgentToolPeriod {
  return range;
}

/** The agent models the link narrows to; none means every one. */
export function readAgentModels(params: URLSearchParams): string[] {
  return (params.get('pair') ?? '').split(',').filter((id) => id !== '');
}

/**
 * The control agent that does nothing, run beside the real agents to show
 * what happens without one. It is never listed as an agent. Its name is the
 * API's `DO_NOTHING_AGENT`.
 */
export const CONTROL_AGENT = 'do-nothing';

type Pair = SimulationAnalyticsContext['pairs'][number];

/** The real agents and models: every pair but the control agent's. */
export function agentPairs<Item extends Pick<Pair, 'agent'>>(
  pairs: readonly Item[],
): Item[] {
  return pairs.filter((pair) => pair.agent !== CONTROL_AGENT);
}

/** One agent with its models nested under it, as the Agents filter lists them. */
export interface AgentGroup {
  readonly agent: string;
  readonly name: string;
  readonly models: readonly Pair[];
}

/** The real agents, each with its models, in the order the context lists them. */
export function agentGroups(pairs: readonly Pair[]): AgentGroup[] {
  const groups = Map.groupBy(agentPairs(pairs), (pair) => pair.agent);
  return [...groups].map(([agent, models]) => ({
    agent,
    name: models[0]?.agentDisplayName ?? agent,
    models,
  }));
}

/**
 * A selection as the URL keeps it: none when every model is chosen, or when
 * the last one is unticked, so "All agents and models" is the only way to
 * have no filter.
 */
function normalise(selected: readonly string[], all: readonly string[]) {
  const chosen = all.filter((id) => selected.includes(id));
  return chosen.length === all.length ? [] : chosen;
}

/** Whether one model is ticked: every model is while nothing narrows the view. */
export function modelChecked(selected: readonly string[], id: string) {
  return selected.length === 0 || selected.includes(id);
}

/** An agent's box: ticked with all its models, half-filled with some. */
export function agentChecked(
  selected: readonly string[],
  group: AgentGroup,
): boolean | 'indeterminate' {
  const ticked = group.models.filter((model) =>
    modelChecked(selected, model.id),
  ).length;
  if (ticked === group.models.length) return true;
  return ticked === 0 ? false : 'indeterminate';
}

/** Ticks or unticks one model. */
export function toggleModel(
  selected: readonly string[],
  id: string,
  all: readonly string[],
) {
  const current = selected.length === 0 ? all : selected;
  return normalise(
    current.includes(id)
      ? current.filter((one) => one !== id)
      : [...current, id],
    all,
  );
}

/** Ticks an agent's models, or unticks them all when every one is ticked. */
export function toggleAgent(
  selected: readonly string[],
  group: AgentGroup,
  all: readonly string[],
) {
  const current = selected.length === 0 ? all : selected;
  const ids = group.models.map((model) => model.id);
  return normalise(
    agentChecked(selected, group) === true
      ? current.filter((id) => !ids.includes(id))
      : [...current, ...ids],
    all,
  );
}

export const COHORTS = ['not_named', 'head_to_head', 'named'] as const;
export type Cohort = (typeof COHORTS)[number];

/** The filter sheet's values before Show results writes them to the URL. */
export interface FilterDraft {
  readonly period: AnalyticsRange;
  readonly pair: readonly string[];
  readonly topic: string | undefined;
  readonly tag: string | undefined;
  readonly mcp: 'found' | 'preinstalled';
  readonly interrupted: boolean;
  readonly cohort: Cohort | undefined;
  readonly product: string | undefined;
}

type DraftField = keyof FilterDraft;

/** The groups each tab's sheet holds: every filter that tab's reads take. */
export const SHEET_FIELDS = {
  simulations: ['period', 'pair', 'topic', 'tag', 'mcp', 'interrupted'],
  effort: ['period', 'pair', 'topic', 'tag', 'mcp', 'interrupted'],
  competitors: ['period', 'pair', 'cohort', 'product'],
  'agent-tools': ['period'],
} as const satisfies Record<AnalyticsView, readonly DraftField[]>;

export const DEFAULT_DRAFT: FilterDraft = {
  period: DEFAULT_RANGE,
  pair: [],
  topic: undefined,
  tag: undefined,
  mcp: 'found',
  interrupted: false,
  cohort: undefined,
  product: undefined,
};

/** The sheet's values as the link has them. */
export function readDraft(params: URLSearchParams): FilterDraft {
  return {
    period: readRange(params) ?? DEFAULT_RANGE,
    pair: readAgentModels(params),
    topic: params.get('topic') ?? undefined,
    tag: params.get('tag') ?? undefined,
    mcp: params.get('mcp') === 'preinstalled' ? 'preinstalled' : 'found',
    interrupted: params.get('interrupted') === 'yes',
    cohort: COHORTS.find((one) => one === params.get('cohort')),
    product: params.get('product') ?? undefined,
  };
}

/** Reset: the tab's own groups back to their defaults, the rest left as they are. */
export function resetDraft(
  draft: FilterDraft,
  view: AnalyticsView,
): FilterDraft {
  const fields: readonly DraftField[] = SHEET_FIELDS[view];
  const reset = (field: DraftField) => fields.includes(field);
  return {
    period: reset('period') ? DEFAULT_DRAFT.period : draft.period,
    pair: reset('pair') ? DEFAULT_DRAFT.pair : draft.pair,
    topic: reset('topic') ? DEFAULT_DRAFT.topic : draft.topic,
    tag: reset('tag') ? DEFAULT_DRAFT.tag : draft.tag,
    mcp: reset('mcp') ? DEFAULT_DRAFT.mcp : draft.mcp,
    interrupted: reset('interrupted')
      ? DEFAULT_DRAFT.interrupted
      : draft.interrupted,
    cohort: reset('cohort') ? DEFAULT_DRAFT.cohort : draft.cohort,
    product: reset('product') ? DEFAULT_DRAFT.product : draft.product,
  };
}

/** The URL writes for the tab's groups; a default value leaves its parameter out. */
export function draftChanges(
  draft: FilterDraft,
  view: AnalyticsView,
): Record<string, string | undefined> {
  const all = {
    period: draft.period === DEFAULT_RANGE ? undefined : draft.period,
    pair: draft.pair.length === 0 ? undefined : draft.pair.join(','),
    topic: draft.topic,
    tag: draft.tag,
    mcp: draft.mcp === 'found' ? undefined : draft.mcp,
    interrupted: draft.interrupted ? 'yes' : undefined,
    cohort: draft.cohort,
    product: draft.product,
  } satisfies Record<DraftField, string | undefined>;
  const fields: readonly DraftField[] = SHEET_FIELDS[view];
  return Object.fromEntries(fields.map((field) => [field, all[field]]));
}

/** How many of the tab's groups, besides the range the button already shows, narrow the view. */
export function activeFilterCount(
  params: URLSearchParams,
  view: AnalyticsView,
) {
  const changes = draftChanges(readDraft(params), view);
  return Object.entries(changes).filter(
    ([field, value]) => field !== 'period' && value !== undefined,
  ).length;
}

/** The filters every tab keeps when another tab opens; the rest belong to the tab they came from. */
const SHARED = ['period', 'pair', 'topic', 'tag', 'mcp', 'interrupted'];

/** A tab's link, carrying the shared filters across. */
export function viewHref(view: AnalyticsView, params: URLSearchParams) {
  const next = new URLSearchParams();
  if (view !== 'simulations') next.set('view', view);
  for (const name of SHARED) {
    const value = params.get(name);
    if (value !== null) next.set(name, value);
  }
  const query = next.toString();
  return query ? `${routes.analytics}?${query}` : routes.analytics;
}
