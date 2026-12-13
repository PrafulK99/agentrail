import type {
  WorkflowContentView,
  WorkflowSummary,
} from '@agentrail/contracts';

/** What a workflow's last attempt met, as the list filters it; `none` before any. */
export const LAST_ATTEMPT_FILTERS = [
  'done',
  'located',
  'stopped',
  'not_made',
  'none',
] as const;
export type LastAttemptFilter = (typeof LAST_ATTEMPT_FILTERS)[number];

/** Whether scheduled runs pick an item up, as the lists filter it. */
export const RUN_STATUSES = ['active', 'paused'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** The surfaces in the order the list groups them; a workflow with none comes last. */
const SURFACE_ORDER: readonly string[] = [
  'sign_up',
  'web_app',
  'api',
  'cli',
  'mcp_server',
];

/** The surfaces in the list's order, each once; any other after them. */
export function orderedSurfaces<Surface extends string>(
  surfaces: readonly Surface[],
): Surface[] {
  return [...new Set(surfaces)].toSorted(
    (a, b) => surfaceRank(a) - surfaceRank(b) || a.localeCompare(b),
  );
}

function surfaceRank(surface: string | null) {
  if (surface === null) return SURFACE_ORDER.length + 1;
  const at = SURFACE_ORDER.indexOf(surface);
  return at === -1 ? SURFACE_ORDER.length : at;
}

/** "Why?" is offered beside an attempt that found where the job is done or was stopped. */
export function asksWhy(result: string) {
  return result === 'located' || result === 'stopped';
}

/**
 * What Run now started, as its toast counts it: every run, and each agent
 * once however many of its models ran (two models on Codex are one agent).
 */
export function runsStarted(runs: readonly { readonly agent: string }[]) {
  return {
    runs: runs.length,
    agents: new Set(runs.map(({ agent }) => agent)).size,
  };
}

/**
 * The workflows grouped under their surface (decided 2026-11-21): the
 * surfaces in a fixed order, then any other, then the workflows from before
 * workflows had a surface. Each group keeps the list's order.
 */
export function groupBySurface<
  Workflow extends { readonly surface: WorkflowSummary['surface'] },
>(workflows: readonly Workflow[]) {
  return [...Map.groupBy(workflows, (workflow) => workflow.surface)]
    .map(([surface, items]) => ({ surface, items }))
    .toSorted(
      (a, b) =>
        surfaceRank(a.surface) - surfaceRank(b.surface) ||
        String(a.surface).localeCompare(String(b.surface)),
    );
}

/**
 * What tells apart workflows of one title, compared ignoring case (JobBoard'
 * "Get Started with JobBoard" and "Get started with JobBoard"): the
 * surface each runs on when they differ, else the sign-up each gets into
 * (`signUp`, from the API). A title shown once gets nothing; so does a twin
 * with nothing that differs.
 */
export function titleDistinctions<
  Workflow extends {
    readonly id: string;
    readonly title: string;
    readonly surface: WorkflowSummary['surface'];
    readonly signUp: string | null;
  },
>(
  workflows: readonly Workflow[],
  surfaceName: (surface: Workflow['surface']) => string,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const twins of Map.groupBy(workflows, ({ title }) =>
    title.toLowerCase(),
  ).values()) {
    if (twins.length < 2) continue;
    const surfacesDiffer =
      new Set(twins.map(({ surface }) => surface)).size === twins.length;
    for (const workflow of twins) {
      const distinction = surfacesDiffer
        ? surfaceName(workflow.surface)
        : workflow.signUp;
      if (distinction !== null) out.set(workflow.id, distinction);
    }
  }
  return out;
}

/**
 * Each workflow's running scenarios: held-out ones are not shown or counted
 * (decided 2026-11-21: "we shouldn't show them … as it would confuse the
 * user"). A workflow with none is absent.
 */
export function runningScenarioCounts(
  scenarios: readonly {
    readonly workflowId: string | null;
    readonly heldOut: boolean;
  }[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const { workflowId, heldOut } of scenarios)
    if (workflowId !== null && !heldOut)
      counts.set(workflowId, (counts.get(workflowId) ?? 0) + 1);
  return counts;
}

/**
 * The scenarios scheduled runs pick up: not held out, not paused, and not in
 * a paused workflow. Run settings estimates from these alone.
 */
export function scheduledScenarios<
  Scenario extends {
    readonly workflowId: string | null;
    readonly heldOut: boolean;
    readonly paused: boolean;
  },
>(
  scenarios: readonly Scenario[],
  pausedWorkflowIds: ReadonlySet<string>,
): Scenario[] {
  return scenarios.filter(
    (scenario) =>
      !scenario.heldOut &&
      !scenario.paused &&
      (scenario.workflowId === null ||
        !pausedWorkflowIds.has(scenario.workflowId)),
  );
}

/** A 1-based page over an already filtered list. A page past the end clamps. */
export function pageOf<T>(items: readonly T[], page: number, pageSize: number) {
  const size = pageSize > 0 ? pageSize : 1;
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, page), pageCount);
  const start = (current - 1) * size;
  return {
    page: current,
    pageCount,
    items: items.slice(start, start + size),
    range:
      items.length === 0
        ? '0'
        : `${String(start + 1)}–${String(Math.min(start + size, items.length))}`,
  };
}

/** A new content document with one step's title changed. Everything else stays. */
export function withStepTitle(
  content: WorkflowContentView,
  stepKey: string,
  title: string,
): WorkflowContentView {
  return {
    ...content,
    steps: content.steps.map((step) =>
      step.key === stepKey ? { ...step, title } : step,
    ),
  };
}
