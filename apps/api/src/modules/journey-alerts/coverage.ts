import {
  readWorkflowContent,
  type WorkflowStep,
  type WorkflowStepMatch,
} from '@agentrail/contracts';

import {
  ANY_PATH,
  normalizeHost,
  pathTemplatesOverlap,
} from '../../domain/request-path.js';
import { isMcpTransport } from './matcher.js';

/**
 * Whether each workflow in use can be matched against live traffic, read the
 * way the alerts matcher (`matcher.ts`) reads a step: only specific
 * alternatives count, a page step is a `GET` of its page whatever its query,
 * and an MCP tool is matched by its name alone. Pure: it reads the same rows
 * `alertJobsOf` does and says what the matcher will never see, or will see
 * for more than one workflow.
 */

export type WorkflowCoverageIssue =
  | { readonly code: 'zero_steps'; readonly message: string }
  | { readonly code: 'no_live_matchable_steps'; readonly message: string }
  | {
      readonly code: 'unmatchable_step';
      readonly stepKey: string;
      readonly message: string;
    }
  | {
      readonly code: 'shared_terminal_step' | 'shared_step';
      readonly stepKey: string;
      readonly siblingWorkflowIds: readonly string[];
      readonly message: string;
    }
  | {
      readonly code: 'generic_browser_page';
      readonly stepKey: string;
      readonly message: string;
    }
  | {
      readonly code: 'ambiguous_mcp_tool';
      readonly stepKey: string;
      readonly tool: string;
      readonly siblingWorkflowIds: readonly string[];
      readonly message: string;
    };

export type WorkflowCoverageCode = WorkflowCoverageIssue['code'];

export interface WorkflowCoverageReport {
  readonly workflowId: string;
  readonly workflowVersionId: string;
  readonly title: string | null;
  /** `unmatchable`: no live journey can ever count in this workflow. */
  readonly status: 'matchable' | 'unmatchable';
  readonly stepCount: number;
  readonly issues: readonly WorkflowCoverageIssue[];
}

/**
 * Workflows by outcome: `total` is `matchable + zeroStep + unmatchable`
 * (`unmatchable` counts workflows with steps, none of them matchable); each
 * `with…` counts workflows holding at least one issue of that code.
 */
export interface WorkflowCoverageSummary {
  readonly total: number;
  readonly matchable: number;
  readonly zeroStep: number;
  readonly unmatchable: number;
  readonly withSharedTerminal: number;
  readonly withSharedStep: number;
  readonly withGenericBrowserPage: number;
  readonly withAmbiguousMcpTool: number;
}

export interface WorkflowCoverage {
  readonly workflows: readonly WorkflowCoverageReport[];
  readonly summary: WorkflowCoverageSummary;
}

export interface WorkflowCoverageRow {
  readonly workflowId: string;
  readonly workflowVersionId: string;
  readonly title?: string | null | undefined;
  readonly content: unknown;
}

/**
 * What one specific alternative matches in live traffic. A `request` and a
 * page step both match HTTP calls (a request step also matches a browser
 * page's `GET`), so they share one kind; an MCP tool call matches only MCP
 * calls, so it never meets either.
 */
type LiveMatcher =
  | {
      readonly kind: 'http';
      /** Uppercased, or `*` for any method. */
      readonly method: string;
      /** Normalized, or `*` for any host. */
      readonly host: string;
      readonly path: string;
    }
  | { readonly kind: 'mcp'; readonly tool: string };

interface StepMatchers {
  readonly step: WorkflowStep;
  /** Every specific alternative the matcher can meet live. */
  readonly live: readonly LiveMatcher[];
  readonly page: boolean;
}

interface ReadWorkflow {
  readonly row: WorkflowCoverageRow;
  readonly steps: readonly StepMatchers[];
}

export function diagnoseWorkflowCoverage(
  rows: readonly WorkflowCoverageRow[],
): WorkflowCoverage {
  const read: ReadWorkflow[] = rows.map((row) => ({
    row,
    steps: readWorkflowContent(row.content).steps.map(matchersOf),
  }));
  const workflows = read.map((workflow) => reportOf(workflow, read));
  return { workflows, summary: summaryOf(workflows) };
}

function matchersOf(step: WorkflowStep): StepMatchers {
  // A tool-specific step can still have a real REST alternative. Ignore
  // only the MCP transport fallback, just as live matching does.
  const hasSpecificMcpCall = step.alternatives.some(
    ({ match }) => match.kind === 'mcp_call' && match.tool !== '*',
  );
  const live: LiveMatcher[] = [];
  let page = false;
  for (const { match } of step.alternatives) {
    if (hasSpecificMcpCall && match.kind === 'request' && isMcpTransport(match))
      continue;
    const matcher = liveMatcherOf(match);
    if (matcher === null) continue;
    live.push(matcher);
    if (match.kind === 'browser') page = true;
  }
  return { step, live, page };
}

/**
 * A specific alternative's live matcher; null for wildcards (a path of `*`
 * or `/*`, a tool of `*`) and for packages, commands and repositories,
 * which never reach live traffic.
 */
function liveMatcherOf(match: WorkflowStepMatch): LiveMatcher | null {
  switch (match.kind) {
    case 'request':
      return ANY_PATH.has(match.path)
        ? null
        : {
            kind: 'http',
            method: match.method === '*' ? '*' : match.method.toUpperCase(),
            host: match.host === '*' ? '*' : normalizeHost(match.host),
            path: match.path,
          };
    case 'browser':
      return ANY_PATH.has(match.path)
        ? null
        : {
            kind: 'http',
            method: 'GET',
            host: match.host === '*' ? '*' : normalizeHost(match.host),
            path: match.path,
          };
    case 'mcp_call':
      return match.tool === '*' ? null : { kind: 'mcp', tool: match.tool };
    case 'package_install':
    case 'command':
    case 'repo':
      return null;
  }
}

/** Whether one live call could match both. */
function overlaps(a: LiveMatcher, b: LiveMatcher): boolean {
  if (a.kind === 'mcp' || b.kind === 'mcp')
    return a.kind === 'mcp' && b.kind === 'mcp' && a.tool === b.tool;
  return (
    (a.method === '*' || b.method === '*' || a.method === b.method) &&
    (a.host === '*' || b.host === '*' || a.host === b.host) &&
    pathTemplatesOverlap(a.path, b.path)
  );
}

function reportOf(
  workflow: ReadWorkflow,
  all: readonly ReadWorkflow[],
): WorkflowCoverageReport {
  const { row, steps } = workflow;
  const base = {
    workflowId: row.workflowId,
    workflowVersionId: row.workflowVersionId,
    title: row.title ?? null,
    stepCount: steps.length,
  };
  if (steps.length === 0)
    return {
      ...base,
      status: 'unmatchable',
      issues: [
        {
          code: 'zero_steps',
          message:
            'The version in use has no steps, so Agentrail never matches a journey to this workflow and raises no alert for it.',
        },
      ],
    };

  const others = all.filter((each) => each.row.workflowId !== row.workflowId);
  const issues: WorkflowCoverageIssue[] = [];
  const matchable = steps.some((each) => each.live.length > 0);
  if (!matchable)
    issues.push({
      code: 'no_live_matchable_steps',
      message:
        'None of its steps names a specific API request, page or MCP tool, so no live journey can count in this workflow.',
    });

  steps.forEach((each, index) => {
    const stepKey = each.step.key;
    if (each.live.length === 0)
      issues.push({
        code: 'unmatchable_step',
        stepKey,
        message: `Step ${stepKey} names only wildcards, packages, commands or repository files, which Agentrail never sees in live traffic.`,
      });

    const siblings = siblingsSharing(each.live, others);
    if (siblings.length > 0) {
      const terminal = index === steps.length - 1;
      issues.push({
        code: terminal ? 'shared_terminal_step' : 'shared_step',
        stepKey,
        siblingWorkflowIds: siblings,
        message: terminal
          ? `The last step, ${stepKey}, matches the same calls as a step of ${countOf(siblings)}, so a call to this last step may overlap with ${siblings.length === 1 ? 'it' : 'them'} and cannot reliably attribute the journey on its own.`
          : `Step ${stepKey} matches the same calls as a step of ${countOf(siblings)}, so a journey reaching it may be counted in the wrong workflow.`,
      });
    }

    if (each.page)
      issues.push({
        code: 'generic_browser_page',
        stepKey,
        message: `Step ${stepKey} is reached by any page load of its page, which is weaker evidence than an API request, an MCP tool call or an action on the page.`,
      });

    for (const tool of new Set(
      each.live.flatMap((matcher) =>
        matcher.kind === 'mcp' ? [matcher.tool] : [],
      ),
    )) {
      const sharing = siblingsSharing([{ kind: 'mcp', tool }], others);
      if (sharing.length > 0)
        issues.push({
          code: 'ambiguous_mcp_tool',
          stepKey,
          tool,
          siblingWorkflowIds: sharing,
          message: `The MCP tool ${tool} is also named by ${countOf(sharing)}; live MCP calls carry the tool's name but not its server, so Agentrail cannot tell the workflows apart by it.`,
        });
    }
  });

  return {
    ...base,
    status: matchable ? 'matchable' : 'unmatchable',
    issues,
  };
}

/** The other workflows with a step one of these matchers overlaps. */
function siblingsSharing(
  matchers: readonly LiveMatcher[],
  others: readonly ReadWorkflow[],
): string[] {
  if (matchers.length === 0) return [];
  return others
    .filter((other) =>
      other.steps.some((step) =>
        step.live.some((theirs) =>
          matchers.some((ours) => overlaps(ours, theirs)),
        ),
      ),
    )
    .map((other) => other.row.workflowId);
}

function countOf(workflowIds: readonly string[]): string {
  return workflowIds.length === 1
    ? '1 other workflow'
    : `${String(workflowIds.length)} other workflows`;
}

function summaryOf(
  workflows: readonly WorkflowCoverageReport[],
): WorkflowCoverageSummary {
  const withCode = (code: WorkflowCoverageCode) =>
    workflows.filter((each) => each.issues.some((issue) => issue.code === code))
      .length;
  const zeroStep = withCode('zero_steps');
  const matchable = workflows.filter(
    (each) => each.status === 'matchable',
  ).length;
  return {
    total: workflows.length,
    matchable,
    zeroStep,
    unmatchable: workflows.length - matchable - zeroStep,
    withSharedTerminal: withCode('shared_terminal_step'),
    withSharedStep: withCode('shared_step'),
    withGenericBrowserPage: withCode('generic_browser_page'),
    withAmbiguousMcpTool: withCode('ambiguous_mcp_tool'),
  };
}
